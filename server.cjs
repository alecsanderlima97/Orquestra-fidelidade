const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const handler = require('./api/index.cjs');

const publicDir = path.join(__dirname, 'public');

function serveStatic(req, res) {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  const file = pathname === '/' ? 'index.html' : pathname.replace(/^\//, '');
  const target = path.resolve(publicDir, file);
  if (!target.startsWith(path.resolve(publicDir) + path.sep)) {
    res.writeHead(400);
    return res.end('Bad request');
  }
  try {
    const body = fs.readFileSync(target);
    res.writeHead(200, { 'Content-Type': target.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
}

const server = http.createServer((req, res) => {
  if (req.url.startsWith('/api/')) return handler(req, res);
  return serveStatic(req, res);
});

if (require.main === module) server.listen(Number(process.env.PORT || 3000), '0.0.0.0', () => console.log(`Orquestra Fidelidade disponível na porta ${process.env.PORT || 3000}`));

module.exports = { server, handler };
