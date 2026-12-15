create extension if not exists pgcrypto;

create table if not exists public.businesses (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null unique references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 100),
  goal smallint not null default 8 check (goal between 2 and 20),
  reward text not null default 'Uma recompensa especial' check (char_length(reward) between 1 and 180),
  logo text not null default '' check (char_length(logo) <= 700000),
  color text not null default '#254d38' check (color ~ '^#[0-9a-fA-F]{6}$'),
  headline text not null default 'Faça parte do nosso programa de fidelidade' check (char_length(headline) between 1 and 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 100),
  secret_hash text not null unique check (secret_hash ~ '^[0-9a-f]{64}$'),
  visits smallint not null default 0 check (visits >= 0 and visits <= 20),
  created_at timestamptz not null default now()
);

create table if not exists public.events (
  id text primary key check (char_length(id) between 20 and 100),
  business_id uuid not null references public.businesses(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  kind text not null check (kind in ('Selo', 'Resgate')),
  payment text not null default '' check (payment in ('', 'Pix', 'Débito', 'Crédito', 'Dinheiro', 'Outro')),
  created_at timestamptz not null default now()
);

create table if not exists public.wallet_sync (
  customer_id uuid primary key references public.customers(id) on delete cascade,
  pending boolean not null default true,
  updated_at timestamptz not null default now()
);

create index if not exists customers_business_id_idx on public.customers(business_id);
create index if not exists events_business_created_idx on public.events(business_id, created_at desc);
create index if not exists events_customer_created_idx on public.events(customer_id, created_at desc);
create index if not exists wallet_sync_pending_idx on public.wallet_sync(pending) where pending = true;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists businesses_set_updated_at on public.businesses;
create trigger businesses_set_updated_at
before update on public.businesses
for each row execute function public.set_updated_at();

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.businesses (owner_id, name)
  values (
    new.id,
    coalesce(nullif(left(new.raw_user_meta_data ->> 'business_name', 100), ''), 'Meu estabelecimento')
  )
  on conflict (owner_id) do nothing;
  return new;
end;
$$;

revoke all on function public.handle_new_user() from public, anon, authenticated;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

alter table public.businesses enable row level security;
alter table public.customers enable row level security;
alter table public.events enable row level security;
alter table public.wallet_sync enable row level security;

drop policy if exists businesses_owner_select on public.businesses;
create policy businesses_owner_select on public.businesses
for select to authenticated
using ((select auth.uid()) = owner_id);

drop policy if exists businesses_owner_update on public.businesses;
create policy businesses_owner_update on public.businesses
for update to authenticated
using ((select auth.uid()) = owner_id)
with check ((select auth.uid()) = owner_id);

drop policy if exists customers_owner_select on public.customers;
create policy customers_owner_select on public.customers
for select to authenticated
using (exists (
  select 1 from public.businesses b
  where b.id = customers.business_id and b.owner_id = (select auth.uid())
));

drop policy if exists customers_owner_update on public.customers;
create policy customers_owner_update on public.customers
for update to authenticated
using (exists (
  select 1 from public.businesses b
  where b.id = customers.business_id and b.owner_id = (select auth.uid())
))
with check (exists (
  select 1 from public.businesses b
  where b.id = customers.business_id and b.owner_id = (select auth.uid())
));

drop policy if exists events_owner_select on public.events;
create policy events_owner_select on public.events
for select to authenticated
using (exists (
  select 1 from public.businesses b
  where b.id = events.business_id and b.owner_id = (select auth.uid())
));

drop policy if exists events_owner_insert on public.events;
create policy events_owner_insert on public.events
for insert to authenticated
with check (exists (
  select 1 from public.businesses b
  where b.id = events.business_id and b.owner_id = (select auth.uid())
));

drop policy if exists wallet_sync_owner_select on public.wallet_sync;
create policy wallet_sync_owner_select on public.wallet_sync
for select to authenticated
using (exists (
  select 1 from public.customers c
  join public.businesses b on b.id = c.business_id
  where c.id = wallet_sync.customer_id and b.owner_id = (select auth.uid())
));

drop policy if exists wallet_sync_owner_insert on public.wallet_sync;
create policy wallet_sync_owner_insert on public.wallet_sync
for insert to authenticated
with check (exists (
  select 1 from public.customers c
  join public.businesses b on b.id = c.business_id
  where c.id = wallet_sync.customer_id and b.owner_id = (select auth.uid())
));

drop policy if exists wallet_sync_owner_update on public.wallet_sync;
create policy wallet_sync_owner_update on public.wallet_sync
for update to authenticated
using (exists (
  select 1 from public.customers c
  join public.businesses b on b.id = c.business_id
  where c.id = wallet_sync.customer_id and b.owner_id = (select auth.uid())
))
with check (exists (
  select 1 from public.customers c
  join public.businesses b on b.id = c.business_id
  where c.id = wallet_sync.customer_id and b.owner_id = (select auth.uid())
));

create or replace function public.get_public_business(p_business_id uuid)
returns table (id uuid, name text, goal smallint, reward text, color text, headline text, logo text)
language sql
security definer
set search_path = public, pg_temp
as $$
  select b.id, b.name, b.goal, b.reward, b.color, b.headline, b.logo
  from public.businesses b
  where b.id = p_business_id;
$$;

create or replace function public.join_business(p_business_id uuid, p_name text)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_secret text;
  v_business_id uuid;
begin
  if p_name is null or char_length(btrim(p_name)) not between 1 and 100 then
    raise exception using message = 'Nome inválido.';
  end if;

  select b.id into v_business_id from public.businesses b where b.id = p_business_id;
  if v_business_id is null then
    raise exception using message = 'Estabelecimento não encontrado.';
  end if;

  v_secret := encode(gen_random_bytes(24), 'hex');
  insert into public.customers (business_id, name, secret_hash)
  values (v_business_id, btrim(p_name), encode(digest(v_secret, 'sha256'), 'hex'));
  return v_secret;
end;
$$;

create or replace function public.get_customer_card(p_secret_hash text)
returns table (
  customer_id uuid,
  business_id uuid,
  business_name text,
  goal smallint,
  reward text,
  color text,
  headline text,
  logo text,
  customer_name text,
  visits smallint
)
language sql
security definer
set search_path = public, pg_temp
as $$
  select c.id, b.id, b.name, b.goal, b.reward, b.color, b.headline, b.logo, c.name, c.visits
  from public.customers c
  join public.businesses b on b.id = c.business_id
  where c.secret_hash = p_secret_hash;
$$;

create or replace function public.apply_customer_operation(
  p_business_id uuid,
  p_customer_id uuid,
  p_operation text,
  p_kind text,
  p_payment text default ''
)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_business public.businesses%rowtype;
  v_customer public.customers%rowtype;
  v_event public.events%rowtype;
begin
  if p_operation is null or p_operation !~ '^[a-zA-Z0-9-]{20,100}$' then
    raise exception using message = 'Operação inválida.';
  end if;
  if p_kind not in ('stamp', 'redeem') then
    raise exception using message = 'Tipo de operação inválido.';
  end if;
  if p_payment not in ('', 'Pix', 'Débito', 'Crédito', 'Dinheiro', 'Outro') then
    raise exception using message = 'Forma de pagamento inválida.';
  end if;

  select * into v_business
  from public.businesses
  where id = p_business_id and owner_id = (select auth.uid());
  if v_business.id is null then
    raise exception using message = 'Estabelecimento não encontrado.';
  end if;

  select * into v_customer
  from public.customers
  where id = p_customer_id and business_id = p_business_id
  for update;
  if v_customer.id is null then
    raise exception using message = 'Cliente não encontrado.';
  end if;

  select * into v_event from public.events where id = p_operation;
  if v_event.id is not null then
    if v_event.business_id <> p_business_id then
      raise exception using message = 'Operação inválida.';
    end if;
    return jsonb_build_object('ok', true, 'idempotent', true, 'visits', v_customer.visits);
  end if;

  if p_kind = 'stamp' then
    if v_customer.visits >= v_business.goal then
      raise exception using message = 'Recompensa disponível. Registre o resgate primeiro.';
    end if;
    update public.customers set visits = visits + 1 where id = v_customer.id;
    insert into public.events (id, business_id, customer_id, kind, payment)
    values (p_operation, p_business_id, p_customer_id, 'Selo', p_payment);
  else
    if v_customer.visits < v_business.goal then
      raise exception using message = 'Meta ainda não atingida.';
    end if;
    update public.customers set visits = 0 where id = v_customer.id;
    insert into public.events (id, business_id, customer_id, kind, payment)
    values (p_operation, p_business_id, p_customer_id, 'Resgate', '');
  end if;

  insert into public.wallet_sync (customer_id, pending, updated_at)
  values (p_customer_id, true, now())
  on conflict (customer_id) do update set pending = true, updated_at = now();

  select * into v_customer from public.customers where id = p_customer_id;
  return jsonb_build_object('ok', true, 'idempotent', false, 'visits', v_customer.visits);
end;
$$;

revoke all on function public.get_public_business(uuid) from public;
grant execute on function public.get_public_business(uuid) to anon, authenticated;

revoke all on function public.join_business(uuid, text) from public;
grant execute on function public.join_business(uuid, text) to anon, authenticated;

revoke all on function public.get_customer_card(text) from public;
grant execute on function public.get_customer_card(text) to anon, authenticated;

revoke all on function public.apply_customer_operation(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.apply_customer_operation(uuid, uuid, text, text, text) to authenticated;

grant usage on schema public to anon, authenticated;
grant select, update on public.businesses to authenticated;
grant select, update on public.customers to authenticated;
grant select on public.events to authenticated;
grant select on public.wallet_sync to authenticated;
revoke all on public.businesses, public.customers, public.events, public.wallet_sync from anon;
revoke insert, delete on public.businesses, public.customers, public.events, public.wallet_sync from authenticated;
