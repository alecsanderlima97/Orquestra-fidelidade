const crypto = require('node:crypto');
const { createClient } = require('@supabase/supabase-js');
const wallet = require('../google-wallet.cjs');

const MAX_BODY = 400000;
const PAYMENT_METHODS = ['', 'Pix', 'Débito', 'Crédito', 'Dinheiro', 'Outro'];
const attempts = new Map();

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function env(name) {
  const value = process.env[name];
  if (!value) fail(503, `Configuração ausente no servidor: ${name}.`);
  return value;
}

function supabaseClient(accessToken) {
  const url = env('SUPABASE_URL');
  const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!key) fail(503, 'Configure SUPABASE_PUBLISHABLE_KEY no servidor.');
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
    ...(accessToken ? { global: { headers: { Authorization: `Bearer ${accessToken}` } } } : {})
  });
}

const hash = value => crypto.createHash('sha256').update(value).digest('hex');

function json(res, status, data, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers
  });
  res.end(JSON.stringify(data));
}

function stringValue(value, max = 100) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function cookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').map(part => {
    const index = part.indexOf('=');
    return index < 0 ? ['', ''] : [part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1).trim())];
  }).filter(([name]) => name));
}

function sessionCookie(accessToken, refreshToken) {
  const value = Buffer.from(JSON.stringify({ accessToken, refreshToken })).toString('base64url');
  return `session=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`;
}

function clearSessionCookie() {
  return `session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`;
}

function parseSession(req) {
  const value = cookies(req).session;
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    return parsed.accessToken && parsed.refreshToken ? parsed : null;
  } catch {
    return null;
  }
}

async function requestBody(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > MAX_BODY) fail(413, 'Dados muito grandes.');
  }
  try {
    return JSON.parse(body || '{}');
  } catch {
    fail(400, 'JSON inválido.');
  }
}

function limit(key, max = 30) {
  const now = Date.now();
  let entry = attempts.get(key);
  if (!entry || entry.until < now) {
    entry = { count: 0, until: now + 60000 };
    attempts.set(key, entry);
  }
  if (++entry.count > max) fail(429, 'Muitas tentativas. Aguarde um minuto.');
  if (attempts.size > 10000) {
    for (const [currentKey, current] of attempts) if (current.until < now) attempts.delete(currentKey);
  }
}

function checkOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return;
  const expected = process.env.PUBLIC_URL
    ? new URL(process.env.PUBLIC_URL).origin
    : `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host}`;
  if (origin !== expected) fail(403, 'Origem inválida.');
}

function publicBusiness(row) {
  return {
    id: row.id,
    name: row.name,
    goal: row.goal,
    reward: row.reward,
    color: row.color,
    headline: row.headline,
    logo: row.logo || ''
  };
}

function supabaseError(error, fallback = 'Falha ao acessar os dados.') {
  if (!error) return;
  const message = String(error.message || '');
  if (/duplicate|already registered|unique/i.test(message)) fail(409, 'E-mail já cadastrado.');
  if (/invalid login credentials/i.test(message)) fail(401, 'Credenciais inválidas.');
  if (/not found|does not exist/i.test(message)) fail(404, 'Registro não encontrado.');
  console.error('Supabase:', message);
  fail(500, fallback);
}

async function ownerContext(req, res) {
  const current = parseSession(req);
  if (!current) fail(401, 'Entre na sua conta.');

  let accessToken = current.accessToken;
  let client = supabaseClient(accessToken);
  let { data: { user } = {}, error } = await client.auth.getUser();

  if (error && current.refreshToken) {
    const refreshed = await supabaseClient().auth.refreshSession({ refresh_token: current.refreshToken });
    if (!refreshed.error && refreshed.data.session) {
      accessToken = refreshed.data.session.access_token;
      client = supabaseClient(accessToken);
      user = refreshed.data.user;
      res.setHeader('Set-Cookie', sessionCookie(accessToken, refreshed.data.session.refresh_token));
    }
  }
  if (!user) fail(401, 'Sessão expirada. Entre novamente.');

  const result = await client.from('businesses')
    .select('id,name,goal,reward,color,headline,logo,owner_id')
    .eq('owner_id', user.id)
    .maybeSingle();
  supabaseError(result.error);
  if (!result.data) fail(403, 'Estabelecimento não encontrado para esta conta.');
  return { client, user, business: result.data };
}

async function authRegister(req, res) {
  limit(`${req.socket?.remoteAddress || 'unknown'}:auth`, 15);
  const body = await requestBody(req);
  const email = stringValue(body.email, 254).toLowerCase();
  const password = body.password;
  const name = stringValue(body.name);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || typeof password !== 'string' || password.length < 8 || password.length > 128) {
    fail(400, 'Informe e-mail válido e senha de 8 a 128 caracteres.');
  }
  if (!name) fail(400, 'Informe o nome do estabelecimento.');

  const result = await supabaseClient().auth.signUp({
    email,
    password,
    options: { data: { business_name: name } }
  });
  supabaseError(result.error, 'Não foi possível criar a conta.');
  if (!result.data.user) fail(500, 'A conta não foi criada.');
  if (!result.data.session) return json(res, 200, { ok: true, requiresConfirmation: true });
  res.setHeader('Set-Cookie', sessionCookie(result.data.session.access_token, result.data.session.refresh_token));
  return json(res, 200, { ok: true });
}

async function authLogin(req, res) {
  limit(`${req.socket?.remoteAddress || 'unknown'}:auth`, 15);
  const body = await requestBody(req);
  const email = stringValue(body.email, 254).toLowerCase();
  const password = body.password;
  if (!email || typeof password !== 'string' || password.length > 128) fail(400, 'Informe suas credenciais.');
  const result = await supabaseClient().auth.signInWithPassword({ email, password });
  supabaseError(result.error, 'Não foi possível entrar.');
  if (!result.data.session) fail(401, 'Credenciais inválidas.');
  res.setHeader('Set-Cookie', sessionCookie(result.data.session.access_token, result.data.session.refresh_token));
  return json(res, 200, { ok: true });
}

async function dashboard(req, res) {
  const context = await ownerContext(req, res);
  const [customersResult, eventsResult] = await Promise.all([
    context.client.from('customers').select('id,name,visits,created_at').eq('business_id', context.business.id).order('created_at', { ascending: false }),
    context.client.from('events').select('id,kind,created_at,payment,customer_id').eq('business_id', context.business.id).order('created_at', { ascending: false }).limit(100)
  ]);
  supabaseError(customersResult.error);
  supabaseError(eventsResult.error);
  const names = new Map(customersResult.data.map(customer => [customer.id, customer.name]));
  return json(res, 200, {
    business: publicBusiness(context.business),
    customers: customersResult.data.map(customer => ({ ...customer, created: customer.created_at })),
    events: eventsResult.data.map(event => ({ kind: event.kind, created: event.created_at, payment: event.payment, name: names.get(event.customer_id) || 'Cliente' }))
  });
}

async function updateConfig(req, res) {
  const context = await ownerContext(req, res);
  const body = await requestBody(req);
  const goal = Number(body.goal);
  const reward = stringValue(body.reward, 180);
  if (!Number.isInteger(goal) || goal < 2 || goal > 20 || !reward) fail(400, 'Meta de 2 a 20 e recompensa são obrigatórias.');
  const maxResult = await context.client.from('customers').select('visits').eq('business_id', context.business.id).order('visits', { ascending: false }).limit(1).maybeSingle();
  supabaseError(maxResult.error);
  if (maxResult.data && maxResult.data.visits >= goal && goal < context.business.goal) fail(409, 'Resgate os cartões que já atingiram a nova meta antes de reduzir.');
  const color = /^#[0-9a-fA-F]{6}$/.test(body.color || '') ? body.color : context.business.color;
  const headline = stringValue(body.headline, 100) || context.business.headline;
  let logo = context.business.logo;
  if (typeof body.logo === 'string') {
    if (body.logo && !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(body.logo)) fail(400, 'Logotipo inválido.');
    logo = body.logo;
  }
  const result = await context.client.from('businesses').update({ goal, reward, color, headline, logo }).eq('id', context.business.id).eq('owner_id', context.user.id);
  supabaseError(result.error);
  return json(res, 200, { ok: true });
}

function publicBase(req) {
  return process.env.PUBLIC_URL || `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host}`;
}

async function business(req, res, id) {
  const result = await supabaseClient().rpc('get_public_business', { p_business_id: id });
  supabaseError(result.error, 'Estabelecimento não encontrado.');
  if (!result.data?.[0]) fail(404, 'Estabelecimento não encontrado.');
  return json(res, 200, publicBusiness(result.data[0]));
}

async function join(req, res) {
  limit(`${req.socket?.remoteAddress || 'unknown'}:join`, 20);
  const body = await requestBody(req);
  const businessId = stringValue(body.business, 64);
  const name = stringValue(body.name, 100);
  if (!businessId || !name || body.consent !== true) fail(400, 'Informe seu nome e aceite o cadastro.');
  const result = await supabaseClient().rpc('join_business', { p_business_id: businessId, p_name: name });
  supabaseError(result.error, 'Não foi possível criar o cartão.');
  if (!result.data) fail(404, 'Estabelecimento não encontrado.');
  return json(res, 200, { secret: result.data });
}

async function card(req, res) {
  const body = await requestBody(req);
  const secret = stringValue(body.secret, 100);
  if (!secret) fail(404, 'Cartão não encontrado.');
  const result = await supabaseClient().rpc('get_customer_card', { p_secret_hash: hash(secret) });
  supabaseError(result.error, 'Não foi possível carregar o cartão.');
  const row = result.data?.[0];
  if (!row) fail(404, 'Cartão não encontrado.');
  return json(res, 200, {
    business: { id: row.business_id, name: row.business_name, goal: row.goal, reward: row.reward, color: row.color, headline: row.headline, logo: row.logo || '' },
    customer: { name: row.customer_name, visits: row.visits },
    googleWallet: Boolean(wallet.config())
  });
}

async function walletCard(req, res) {
  limit(`${req.socket?.remoteAddress || 'unknown'}:wallet`, 15);
  const body = await requestBody(req);
  const secret = stringValue(body.secret, 100);
  const result = await supabaseClient().rpc('get_customer_card', { p_secret_hash: hash(secret) });
  supabaseError(result.error, 'Não foi possível carregar o cartão.');
  const row = result.data?.[0];
  if (!row) fail(404, 'Cartão não encontrado.');
  if (!wallet.config()) fail(503, 'Google Wallet não configurada.');
  const businessData = { id: row.business_id, name: row.business_name, goal: row.goal, reward: row.reward };
  const customerData = { id: row.customer_id, name: row.customer_name, visits: row.visits };
  return json(res, 200, { link: await wallet.ensure(businessData, customerData) });
}

async function operation(req, res, kind) {
  const context = await ownerContext(req, res);
  const body = await requestBody(req);
  const payment = kind === 'stamp' ? stringValue(body.payment, 30) : '';
  if (!PAYMENT_METHODS.includes(payment)) fail(400, 'Forma de pagamento inválida.');
  const result = await context.client.rpc('apply_customer_operation', {
    p_business_id: context.business.id,
    p_customer_id: stringValue(body.customer, 64),
    p_operation: stringValue(body.operation, 100),
    p_kind: kind,
    p_payment: payment
  });
  if (result.error) {
    const message = String(result.error.message || '');
    if (/recompensa disponível|meta ainda não atingida|não encontrado|operação inválida|forma de pagamento inválida/i.test(message)) fail(409, message);
    supabaseError(result.error, 'Não foi possível registrar a operação.');
  }
  return json(res, 200, result.data || { ok: true });
}

async function handler(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;
  try {
    if (req.method === 'POST') {
      checkOrigin(req);
      if (!(req.headers['content-type'] || '').startsWith('application/json')) fail(415, 'Use JSON.');
    }
    if (req.method === 'POST' && path === '/api/register') return await authRegister(req, res);
    if (req.method === 'POST' && path === '/api/login') return await authLogin(req, res);
    if (req.method === 'POST' && path === '/api/logout') {
      res.setHeader('Set-Cookie', clearSessionCookie());
      return json(res, 200, { ok: true });
    }
    if (req.method === 'GET' && path === '/api/dashboard') return await dashboard(req, res);
    if (req.method === 'POST' && path === '/api/config') return await updateConfig(req, res);
    if (req.method === 'GET' && path === '/api/qr') {
      const context = await ownerContext(req, res);
      const QR = require('../vendor/QRCode');
      const level = require('../vendor/QRCode/QRErrorCorrectLevel');
      const base = new URL(publicBase(req));
      base.searchParams.set('join', context.business.id);
      const qrcode = new QR(-1, level.M);
      qrcode.addData(base.toString());
      qrcode.make();
      const size = qrcode.getModuleCount();
      let pathData = '';
      for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) if (qrcode.isDark(row, col)) pathData += `M${col + 4} ${row + 4}h1v1h-1z`;
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' });
      return res.end(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size + 8} ${size + 8}"><rect width="100%" height="100%" fill="white"/><path d="${pathData}" fill="black"/></svg>`);
    }
    if (req.method === 'GET' && path.startsWith('/api/business/')) return await business(req, res, path.split('/').pop());
    if (req.method === 'POST' && path === '/api/join') return await join(req, res);
    if (req.method === 'POST' && path === '/api/card') return await card(req, res);
    if (req.method === 'POST' && path === '/api/google-wallet') return await walletCard(req, res);
    if (req.method === 'POST' && path === '/api/stamp') return await operation(req, res, 'stamp');
    if (req.method === 'POST' && path === '/api/redeem') return await operation(req, res, 'redeem');
    fail(404, 'Página não encontrada.');
  } catch (error) {
    if (!res.headersSent) json(res, error.status || 500, { error: error.status ? error.message : 'Erro interno.' });
    else res.end();
    if (!error.status) console.error(error);
  }
}

module.exports = handler;
