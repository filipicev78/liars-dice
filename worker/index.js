import assets from 'game-assets';
import { joinRoom, newRoom, play, player, removePlayer, requireGame, snapshot } from '../game.js';
import { randomBelow } from '../random.js';

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const roomLifetime = 2 * 60 * 60 * 1_000;
const heartbeatInterval = 8_000;
const presenceLifetime = 26_000;
const headers = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

function json(data, status = 200) {
  return Response.json(data, { status, headers: { ...headers, 'Cache-Control': 'no-store' } });
}

async function readBody(request) {
  requireGame(request.headers.get('content-type')?.split(';')[0] === 'application/json',
    'Send a JSON request.', 415);
  requireGame(request.body && Number(request.headers.get('content-length') ?? 0) <= 2048,
    'Send a request of at most 2048 bytes.', 413);
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let input = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 2048) {
      await reader.cancel();
      requireGame(false, 'Request is too large.', 413);
    }
    input += decoder.decode(value, { stream: true });
  }
  let value;
  try {
    value = JSON.parse(input + decoder.decode());
  } catch {
    requireGame(false, 'Send a valid JSON object.');
  }
  requireGame(value && !Array.isArray(value) && typeof value === 'object', 'Send a valid JSON object.');
  return value;
}

async function limitEntry(db, request, now) {
  const address = request.headers.get('CF-Connecting-IP') ?? 'local';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(address));
  const client = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  const minute = Math.floor(now / 60_000);
  const [count] = await db.batch([
    db.prepare(`INSERT INTO room_entries (client, minute, attempts) VALUES (?, ?, 1)
      ON CONFLICT (client, minute) DO UPDATE SET attempts = room_entries.attempts + 1
      RETURNING attempts`).bind(client, minute),
    db.prepare('DELETE FROM room_entries WHERE minute < ?').bind(minute - 1),
    db.prepare('DELETE FROM rooms WHERE expires_at <= ?').bind(now),
  ]);
  requireGame(count.results[0].attempts <= 40, 'Too many room attempts. Try again in a minute.', 429);
}

async function createRoom(db, person, now) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = Array.from({ length: 6 }, () => alphabet[randomBelow(alphabet.length)]).join('');
    const room = newRoom(code, person);
    const result = await db.prepare('INSERT OR IGNORE INTO rooms (code, state, expires_at) VALUES (?, ?, ?)')
      .bind(code, JSON.stringify(room), now + roomLifetime).run();
    if (result.meta.changes) return room;
  }
  requireGame(false, 'Could not create a room. Try again.', 503);
}

async function updateRoom(db, code, now, update, missingMessage = 'This room has closed.') {
  // Presence and game actions can come from different Workers. Only commit changes
  // against the revision that was read, then retry against the current room on a collision.
  for (let attempt = 0; attempt < 6; attempt++) {
    const row = await db.prepare('SELECT state, revision, expires_at FROM rooms WHERE code = ? AND expires_at > ?')
      .bind(code, now).first();
    requireGame(row, missingMessage, 404);
    const room = JSON.parse(row.state);
    for (const member of room.players) member.online = now - (member.lastSeen ?? 0) < presenceLifetime;
    const { data, changed, extend } = update(room);
    if (!changed) return data;
    const statement = room.players.length ?
      db.prepare('UPDATE rooms SET state = ?, revision = revision + 1, expires_at = ? WHERE code = ? AND revision = ?')
        .bind(JSON.stringify(room), extend ? now + roomLifetime : row.expires_at, code, row.revision) :
      db.prepare('DELETE FROM rooms WHERE code = ? AND revision = ?').bind(code, row.revision);
    if ((await statement.run()).meta.changes) return data;
  }
  requireGame(false, 'The table is busy. Try again.', 409);
}

async function api(request, db, path) {
  const now = Date.now();
  if (request.method === 'POST' && (path === '/api/rooms' || path === '/api/join')) {
    await limitEntry(db, request, now);
    const input = await readBody(request);
    const person = player(input.name);
    if (path === '/api/rooms') {
      const room = await createRoom(db, person, now);
      return json({ token: person.token, state: snapshot(room, person) });
    }
    const code = typeof input.code === 'string' ? input.code.trim().toUpperCase() : '';
    const state = await updateRoom(db, code, now, room => {
      joinRoom(room, person);
      return { data: snapshot(room, person), changed: true, extend: true };
    }, 'Room not found. Check the six-character code.');
    return json({ token: person.token, state });
  }

  const match = /^\/api\/rooms\/([A-Z2-9]{6})\/(events|actions)$/.exec(path);
  requireGame(match, 'That page could not be found.', 404);
  const [, code, endpoint] = match;
  const poll = endpoint === 'events' && request.method === 'GET';
  requireGame(poll || (endpoint === 'actions' && request.method === 'POST'), 'Method unavailable.', 405);
  const input = poll ? null : await readBody(request);
  const auth = request.headers.get('Authorization');
  const data = await updateRoom(db, code, now, room => {
    const person = room.players.find(member => auth === `Bearer ${member.token}`);
    requireGame(person, 'Your seat is no longer available.', 401);
    if (poll) {
      const changed = now - (person.lastSeen ?? 0) >= heartbeatInterval;
      if (changed) person.lastSeen = now;
      person.online = true;
      return { data: snapshot(room, person), changed };
    }
    if (input.action === 'leave') {
      removePlayer(room, person);
    } else if (input.action === 'remove') {
      const target = room.players.find(member => member.id === input.target);
      requireGame(person.id === room.host && target && target !== person && !target.online,
        'The host can remove disconnected players.', 409);
      removePlayer(room, target);
    } else {
      play(room, person, input);
    }
    const data = input.action === 'settings' ? { state: snapshot(room, person) } : {};
    return { data, changed: true, extend: true };
  });
  return json(data);
}

export default {
  async fetch(request, env) {
    try {
      const path = new URL(request.url).pathname;
      if (path.startsWith('/api/')) return await api(request, env.DB, path);
      const asset = Object.hasOwn(assets, path) ? assets[path] : null;
      requireGame(asset && ['GET', 'HEAD'].includes(request.method), 'That page could not be found.', 404);
      return new Response(request.method === 'HEAD' ? null : Uint8Array.from(atob(asset.data), char => char.charCodeAt(0)), {
        headers: {
          ...headers,
          'Content-Type': asset.type,
          'Cache-Control': asset.type === 'font/woff2' ? 'public, max-age=86400' : 'no-cache',
        },
      });
    } catch (error) {
      if (!error.status) console.error(error);
      return json({ error: error.status ? error.message : 'Something went wrong. Try again.' }, error.status ?? 500);
    }
  },
};
