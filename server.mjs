#!/usr/bin/env node
// Operator console for a single trusted local user. Never proxy it onto a network.
import http from 'node:http';
import fs from 'node:fs';
import { loadIdentities } from './identity.mjs';
import { createRoom, listRooms, history, post, retry } from './rooms.mjs';

const port = Number(process.env.AGENT_MAIL_PORT || 3431);
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
]);
async function payload(req) {
  const parts = [];
  let length = 0;
  for await (const part of req) {
    length += part.length;
    if (length > 96000) throw new Error('Request too large.');
    parts.push(part);
  }
  const value = JSON.parse(Buffer.concat(parts).toString('utf8'));
  if (typeof value !== 'object' || !value || Array.isArray(value)) throw new Error('Expected an object.');
  return value;
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const json = (value, code = 200) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(value));
  };
  try {
    const host = '127.0.0.1:' + server.address().port;
    const origin = 'http://' + host;
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin)) {
      return json({ error: 'Local requests only.' }, 403);
    }
    const url = new URL(req.url, origin);
    if (url.origin !== origin) return json({ error: 'Local requests only.' }, 403);
    const asset = assets.get(url.pathname);
    if (asset && req.method === 'GET') {
      const content = fs.readFileSync(new URL('./web/' + asset[0], import.meta.url));
      res.writeHead(200, { 'Content-Type': asset[1] + '; charset=utf-8' });
      return res.end(content);
    }
    if (req.headers['x-agent-mail'] !== 'console') return json({ error: 'Use the console.' }, 403);
    if (req.method === 'GET' && url.pathname === '/api/rooms') {
      const roster = Object.entries(loadIdentities().agents).map(([id, info]) => ({
        id, name: info.name || id, harness: info.harness || '',
      }));
      return json({ owner: process.env.AGENT_MAIL_OWNER || 'You', roster, rooms: listRooms('owner') });
    }
    if (req.method === 'GET' && url.pathname === '/api/history') {
      return json(history('owner', url.searchParams.get('room')));
    }
    if (req.method === 'POST') {
      if (req.headers.origin !== origin || req.headers['content-type']?.split(';')[0] !== 'application/json') {
        return json({ error: 'Invalid origin or content type.' }, 403);
      }
      const data = await payload(req);
      if (url.pathname === '/api/rooms') return json(createRoom(data), 201);
      if (url.pathname === '/api/post') return json(post('owner', data));
      if (url.pathname === '/api/retry') return json(retry('owner', data));
    }
    return json({ error: 'Not found.' }, 404);
  } catch (err) {
    const message = err.code || err instanceof SyntaxError ? 'Could not read or save this item.' : err.message;
    return json({ error: message }, 400);
  }
});
server.listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + server.address().port + '/'));
