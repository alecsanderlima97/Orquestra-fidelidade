-- The hosted project received this idempotent policy pass after the initial
-- cloud schema. Keep this migration for reproducible future environments.
drop policy if exists events_owner_insert on public.events;
create policy events_owner_insert on public.events
for insert to authenticated
with check (exists (
  select 1 from public.businesses b
  where b.id = events.business_id and b.owner_id = (select auth.uid())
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

revoke all on public.businesses, public.customers, public.events, public.wallet_sync from anon;
revoke insert, delete on public.businesses, public.customers, public.events, public.wallet_sync from authenticated;
