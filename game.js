import { randomBelow } from './random.js';
import { canBid, matches, presets } from './public/rules.js';

export function requireGame(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}

export function player(name) {
  name = typeof name === 'string' ? name.trim() : '';
  requireGame(name.length >= 1 && name.length <= 20 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(name),
    'Enter a name between 1 and 20 characters.');
  return { id: crypto.randomUUID(), token: crypto.randomUUID(), name, dice: [], count: 0, online: false };
}

export function rulesFor({ preset, dice, wild, exact }) {
  requireGame(typeof preset === 'string' && Object.hasOwn(presets, preset), 'Choose a rule set.');
  if (preset !== 'custom') ({ dice, wild, exact } = presets[preset]);
  requireGame(Number.isInteger(dice) && dice >= 2 && dice <= 6 &&
    typeof wild === 'boolean' && typeof exact === 'boolean', 'Choose valid custom rules.');
  return { preset, dice, wild, exact };
}

export function newRoom(code, host) {
  return {
    code, host: host.id, players: [host], rules: rulesFor({ preset: 'standard' }),
    phase: 'lobby', round: 0, turn: null, bid: null, history: [],
    reveal: null, winner: null, notice: '', version: 0,
  };
}

export function joinRoom(room, person) {
  requireGame(room, 'Room not found. Check the six-character code.', 404);
  requireGame(room.phase === 'lobby', 'That game has already started.', 409);
  requireGame(room.players.length < 6, 'That table is full.', 409);
  requireGame(!room.players.some(member => member.name.toLowerCase() === person.name.toLowerCase()),
    'That name is taken at this table.');
  room.players.push(person);
}

function nextAlive(room, id) {
  const start = room.players.findIndex(person => person.id === id);
  for (let offset = 1; offset <= room.players.length; offset++) {
    const person = room.players[(start + offset) % room.players.length];
    if (person.count > 0) return person.id;
  }
  return null;
}

function roll(room, opener) {
  room.phase = 'playing';
  room.round++;
  room.turn = opener;
  room.bid = null;
  room.reveal = null;
  room.history = [];
  for (const person of room.players) {
    person.dice = Array.from({ length: person.count }, () => randomBelow(6) + 1);
  }
}

function finishIfWon(room) {
  const remaining = room.players.filter(person => person.count > 0);
  if (remaining.length > 1) return false;
  room.phase = 'finished';
  room.winner = remaining[0]?.id ?? null;
  room.turn = null;
  return true;
}

export function removePlayer(room, person) {
  const next = nextAlive(room, person.id);
  room.players = room.players.filter(member => member !== person);
  if (!room.players.length) return;
  if (room.host === person.id) {
    room.host = (room.players.find(member => member.online) ?? room.players[0]).id;
  }
  room.notice = `${person.name} left the table.`;
  if (room.phase === 'playing' || room.phase === 'reveal') {
    if (!finishIfWon(room) && person.count > 0) {
      room.notice += ' The remaining players rerolled.';
      roll(room, room.turn === person.id ? next : room.turn);
    }
  } else if (room.winner === person.id) {
    room.winner = null;
  }
  room.version++;
}

export function play(room, person, data) {
  const host = room.host === person.id;
  switch (data.action) {
    case 'settings':
      requireGame(host && room.phase === 'lobby', 'Only the host can change rules before the game starts.', 409);
      room.rules = rulesFor(data);
      break;
    case 'start':
      requireGame(host && room.phase === 'lobby', 'Only the host can start from the lobby.', 409);
      requireGame(room.players.length >= 2 && room.players.every(member => member.online),
        'At least two players must be at the table, and everyone must be connected.', 409);
      for (const member of room.players) member.count = room.rules.dice;
      roll(room, room.players[randomBelow(room.players.length)].id);
      break;
    case 'bid': {
      requireTurn(room, person, data);
      const total = room.players.reduce((sum, member) => sum + member.count, 0);
      requireGame(canBid(room.bid, data.quantity, data.face, total, room.rules.wild),
        'Choose a legal raise.');
      room.bid = { quantity: data.quantity, face: data.face, player: person.id, name: person.name };
      room.history.push(room.bid);
      room.turn = nextAlive(room, person.id);
      break;
    }
    case 'liar':
    case 'exact':
      requireTurn(room, person, data);
      requireGame(room.bid, 'Place a bid before making a call.');
      requireGame(data.action !== 'exact' || room.rules.exact, 'Exact calls are disabled.');
      resolve(room, person, data.action);
      break;
    case 'next':
      requireGame(room.phase === 'reveal' && (person.id === room.turn || host) && data.version === room.version,
        'The next round is no longer available to start.', 409);
      roll(room, room.turn);
      break;
    case 'rematch':
      requireGame(host && room.phase === 'finished', 'Only the host can reopen the lobby.', 409);
      Object.assign(room, { phase: 'lobby', round: 0, turn: null, bid: null, history: [], reveal: null, winner: null });
      for (const member of room.players) Object.assign(member, { count: 0, dice: [] });
      break;
    default:
      requireGame(false, 'Choose a valid game action.');
  }
  room.notice = '';
  room.version++;
}

function requireTurn(room, person, data) {
  requireGame(room.phase === 'playing' && room.turn === person.id && data.version === room.version,
    'The table has moved on. Check whose turn it is.', 409);
}

function resolve(room, caller, kind) {
  const bid = room.bid;
  const hands = room.players.filter(person => person.dice.length).map(({ id, name, dice }) => ({ id, name, dice }));
  const count = hands.flatMap(hand => hand.dice).filter(die => matches(bid.face, die, room.rules.wild)).length;
  const exact = kind === 'exact';
  const correct = exact ? count === bid.quantity : count < bid.quantity;
  const bidder = room.players.find(person => person.id === bid.player);
  const affected = !exact && correct ? bidder : caller;
  const change = exact && correct ? Number(affected.count < room.rules.dice) : -1;
  affected.count += change;
  room.reveal = { kind, correct, count, caller: caller.name, affected: affected.name, change, hands };
  if (!finishIfWon(room)) {
    room.phase = 'reveal';
    room.turn = affected.count > 0 ? affected.id : nextAlive(room, affected.id);
  }
}

export function snapshot(room, viewer) {
  return {
    code: room.code, host: room.host, self: viewer.id, rules: room.rules, phase: room.phase,
    round: room.round, turn: room.turn, bid: room.bid, history: room.history.slice(-10),
    reveal: room.reveal, winner: room.winner, notice: room.notice, version: room.version,
    players: room.players.map(({ id, name, count, online }) => ({ id, name, count, online })),
    hand: room.phase === 'playing' ? viewer.dice : [],
  };
}
