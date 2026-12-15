const { test } = require('node:test');
const assert = require('node:assert/strict');
const handler = require('./api/index.cjs');

test('API cloud é exportada para Vercel', () => {
  assert.equal(typeof handler, 'function');
});

test('rota protegida não aceita sessão ausente', async () => {
  const response = await new Promise(resolve => {
    const req = { method: 'GET', url: '/api/dashboard', headers: {}, socket: {} };
    const res = {
      headersSent: false,
      setHeader() {},
      writeHead(status, headers) { this.status = status; this.headers = headers; },
      end(body) { resolve({ status: this.status, body: JSON.parse(body) }); }
    };
    handler(req, res);
  });
  assert.equal(response.status, 401);
  assert.equal(response.body.error, 'Entre na sua conta.');
});
