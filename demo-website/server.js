// Demo company website - shows how a real website connects to the CRM.
//   Browser form  ->  THIS server (/api/enquiry, holds the secret API key)  ->  CRM  POST /api/v1/public/enquiries
// The API key never reaches the visitor's browser.
//
// Run:  CRM_API_KEY=crm_live_xxx node server.js        (PowerShell: $env:CRM_API_KEY="crm_live_xxx"; node server.js)
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 5050;
// Listen on this computer only unless told otherwise (a live website sets HOST=0.0.0.0 behind its web server).
const HOST = process.env.HOST || '127.0.0.1';
const CRM_URL = process.env.CRM_URL || 'http://127.0.0.1:4000';
const CRM_API_KEY = process.env.CRM_API_KEY;
if (!CRM_API_KEY) {
  console.error('Set CRM_API_KEY (create one in CRM > Settings > Website forms & API keys)');
  process.exit(1);
}

const readBody = (req) => new Promise((resolve, reject) => {
  let data = '';
  req.on('data', (c) => { data += c; if (data.length > 100_000) reject(new Error('too large')); });
  req.on('end', () => resolve(data));
});

// Protection headers on every answer: no framing, no sniffing, scripts only from this site.
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'self'; object-src 'none'",
};

// Simple spam brake: at most 10 enquiries per minute from one address.
const hits = new Map();
function tooMany(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 60_000);
  list.push(now); hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return list.length > 10;
}

http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  if (req.method === 'GET' && (req.url === '/' || req.url.startsWith('/?'))) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
  }

  // One page per project: /project3 shows Project 3 and sends its enquiries with Product ID PR003.
  if (req.method === 'GET' && /^\/project3\/?(\?.*)?$/.test(req.url)) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(fs.readFileSync(path.join(__dirname, 'project3.html')));
  }

  // The product list comes from the CRM, so a new product appears on the website by itself.
  if (req.method === 'GET' && req.url === '/api/products') {
    try {
      const crm = await fetch(`${CRM_URL}/api/v1/public/products`, { headers: { 'X-API-Key': CRM_API_KEY } });
      res.writeHead(crm.status, { 'Content-Type': 'application/json' });
      return res.end(await crm.text());
    } catch (e) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'Could not reach the CRM' } }));
    }
  }

  if (req.method === 'POST' && req.url === '/api/enquiry') {
    if (tooMany(req.socket.remoteAddress || '')) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'Too many enquiries. Please try again in a minute.' } }));
    }
    try {
      const body = JSON.parse(await readBody(req));
      // The browser checks these too, but a server check cannot be skipped.
      const missing = [['name', 'Full name'], ['email', 'Email'], ['phone', 'Phone number'], ['productId', 'Project'], ['message', 'Message'], ['heardFrom', 'How you know about us']]
        .filter(([k]) => !String(body[k] ?? '').trim()).map(([, label]) => label);
      if (missing.length) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: `Required: ${missing.join(', ')}` } }));
      }
      const crm = await fetch(`${CRM_URL}/api/v1/public/enquiries`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': CRM_API_KEY, 'Idempotency-Key': body.submissionId || '' },
        body: JSON.stringify({
          ...body,
          formKey: 'contact-us',
          clientIp: req.socket.remoteAddress,
          clientUserAgent: req.headers['user-agent'],
        }),
      });
      res.writeHead(crm.status, { 'Content-Type': 'application/json' });
      return res.end(await crm.text());
    } catch (e) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'Could not reach the CRM' } }));
    }
  }

  res.writeHead(404);
  res.end('Not found');
}).listen(PORT, HOST, () => console.log(`Demo website on http://${HOST}:${PORT}  ->  CRM ${CRM_URL}`));
