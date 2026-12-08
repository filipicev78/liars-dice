import { createServer } from 'node:http';
import { randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { newRoom, play, player, removePlayer, requireGame, snapshot } from './game.js';

const rooms = new Map();
const streams = new Map();
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const roomLifetime = 2 * 60 * 60 * 1000;
const assets = new Map([
  ['/', 'text/html; charset=utf-8'],
  ['/style.css', 'text/css; charset=utf-8'],
  ['/app.js', 'text/javascript; charset=utf-8'],
  ['/rules.js', 'text/javascript; charset=utf-8'],
]);
const connections = new Map();
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '127.0.0.1';

function json(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(data));
}

async function body(request) {
  requireGame(request.headers['content-type']?.split(';')[0] === 'application/json', 'Send a JSON request.', 415);
  requireGame(Number(request.headers['content-length'] ?? 0) <= 2048, 'Request is too large.', 413);
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 2048) {
      request.resume();
      requireGame(false, 'Request is too large.', 413);
    }
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString());
    if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error();
    return value;
  } catch {
    requireGame(false, 'Send a valid JSON object.');
  }
}

function sendState(response, room, person) {
  if (response.writableLength > 64 * 1024) {
    response.destroy();
    return;
  }
  response.write(`data: ${JSON.stringify(snapshot(room, person))}\n\n`);
}

function broadcast(room) {
  for (const person of room.players) {
    for (const response of streams.get(person.id) ?? []) sendState(response, room, person);
  }
}

function subscribe(response, room, person) {
  const tabs = streams.get(person.id) ?? new Set();
  requireGame(tabs.size < 4, 'Close an extra game tab and try again.', 429);
  response.writeHead(200, {
    'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  });
  response.flushHeaders();
  tabs.add(response);
  streams.set(person.id, tabs);
  const wasOnline = person.online;
  person.online = true;
  if (wasOnline) sendState(response, room, person);
  else broadcast(room);
  response.on('close', () => {
    tabs.delete(response);
    if (tabs.size) return;
    streams.delete(person.id);
    person.online = false;
    if (rooms.has(room.code) && room.players.includes(person)) broadcast(room);
  });
}

function remove(room, person) {
  removePlayer(room, person);
  for (const response of streams.get(person.id) ?? []) {
    response.end('event: removed\ndata: {}\n\n');
  }
  if (room.players.length) broadcast(room);
  else rooms.delete(room.code);
}

function limitEntry(request) {
  const address = request.socket.remoteAddress;
  const now = Date.now();
  const previous = connections.get(address);
  const entry = previous?.until > now ? previous : { attempts: 0, until: now + 60_000 };
  connections.set(address, entry);
  requireGame(++entry.attempts <= 40, 'Too many room attempts. Try again in a minute.', 429);
}

async function api(request, response, pathname) {
  if (request.method === 'POST' && ['/api/rooms', '/api/join'].includes(pathname)) {
    limitEntry(request);
    const data = await body(request);
    const person = player(data.name);
    let room;
    if (pathname === '/api/rooms') {
      requireGame(rooms.size < 500, 'The server is full. Try again later.', 503);
      let code;
      do {
        code = Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join('');
      } while (rooms.has(code));
      room = newRoom(code, person);
      rooms.set(code, room);
    } else {
      const code = typeof data.code === 'string' ? data.code.trim().toUpperCase() : '';
      room = rooms.get(code);
      requireGame(room, 'Room not found. Check the six-character code.', 404);
      requireGame(room.phase === 'lobby', 'That game has already started.', 409);
      requireGame(room.players.length < 6, 'That table is full.', 409);
      requireGame(!room.players.some(member => member.name.toLowerCase() === person.name.toLowerCase()),
        'That name is taken at this table.');
      room.players.push(person);
      broadcast(room);
    }
    room.updated = Date.now();
    json(response, 200, { token: person.token, state: snapshot(room, person) });
    return;
  }

  const match = /^\/api\/rooms\/([A-Z2-9]{6})\/(events|actions)$/.exec(pathname);
  requireGame(match, 'That page could not be found.', 404);
  const [, code, endpoint] = match;
  const room = rooms.get(code);
  requireGame(room, 'This room has closed.', 404);
  const auth = request.headers.authorization;
  const person = room.players.find(member => auth === `Bearer ${member.token}`);
  requireGame(person, 'Your seat is no longer available.', 401);
  if (endpoint === 'events' && request.method === 'GET') {
    subscribe(response, room, person);
    return;
  }
  requireGame(endpoint === 'actions' && request.method === 'POST', 'Method unavailable.', 405);
  const data = await body(request);
  requireGame(rooms.get(code) === room && room.players.includes(person), 'Your seat is no longer available.', 401);
  room.updated = Date.now();
  if (data.action === 'leave') {
    remove(room, person);
  } else if (data.action === 'remove') {
    const target = room.players.find(member => member.id === data.target);
    requireGame(person.id === room.host && target && target !== person && !target.online,
      'The host can remove disconnected players.', 409);
    remove(room, target);
  } else {
    play(room, person, data);
    broadcast(room);
  }
  json(response, 200, {});
}

const server = createServer(async (request, response) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  try {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname.startsWith('/api/')) return await api(request, response, pathname);
    const font = /^\/fonts\/[a-z0-9-]+\.woff2$/.test(pathname);
    const icon = pathname === '/dice.svg';
    const type = assets.get(pathname) ?? (font ? 'font/woff2' : icon ? 'image/svg+xml' : null);
    requireGame(type && ['GET', 'HEAD'].includes(request.method), 'That page could not be found.', 404);
    const file = font ? `fonts/${basename(pathname)}` : pathname === '/' ? 'index.html' : basename(pathname);
    const contents = await readFile(new URL(`./public/${file}`, import.meta.url));
    response.writeHead(200, { 'Content-Type': type, 'Cache-Control': font ? 'public, max-age=86400' : 'no-cache' });
    response.end(request.method === 'HEAD' ? undefined : contents);
  } catch (error) {
    if (response.headersSent || response.destroyed) return response.destroy();
    const status = error.status ?? (error.code === 'ENOENT' ? 404 : 500);
    if (status === 500) console.error(error);
    json(response, status, error.status ? { error: error.message } : { error: status === 404 ? 'File not found.' : 'Something went wrong. Try again.' });
  }
});

setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    if (now - room.updated > roomLifetime) {
      rooms.delete(room.code);
      for (const person of room.players) {
        for (const response of streams.get(person.id) ?? []) response.end('event: expired\ndata: {}\n\n');
      }
    }
  }
  for (const tabs of streams.values()) {
    for (const response of tabs) {
      if (response.writableLength > 64 * 1024) response.destroy();
      else response.write(': ping\n\n');
    }
  }
  for (const [address, entry] of connections) {
    if (entry.until < now) connections.delete(address);
  }
}, 15_000).unref();

server.listen(port, host, () => console.log(`Liar's Dice running on http://${host}:${server.address().port}`));
