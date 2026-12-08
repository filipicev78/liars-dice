import test from 'node:test';
import assert from 'node:assert/strict';
import { newRoom, play, player, removePlayer, snapshot } from '../game.js';
import { canBid } from '../public/rules.js';

function table(preset, hands) {
  const players = hands.map((_, index) => ({ ...player(`Player ${index + 1}`), online: true }));
  const room = newRoom('ABC234', players[0]);
  room.players = players;
  play(room, players[0], { action: 'settings', preset });
  play(room, players[0], { action: 'start' });
  players.forEach((person, index) => Object.assign(person, { dice: hands[index], count: hands[index].length }));
  room.turn = players[0].id;
  return { room, players };
}

function action(room, person, name, values) {
  play(room, person, { action: name, version: room.version, ...values });
}

test('standard raises and wild-one transitions follow their quantity and face rules', () => {
  const bid = { quantity: 5, face: 4 };
  assert.equal(canBid(bid, 5, 5, 10, false), true);
  assert.equal(canBid(bid, 5, 3, 10, false), false);
  assert.equal(canBid(bid, 6, 1, 10, false), true);
  assert.equal(canBid(bid, 11, 6, 10, false), false);
  assert.equal(canBid(null, 1, 1, 10, true), false);
  assert.equal(canBid(bid, 2, 1, 10, true), false);
  assert.equal(canBid(bid, 3, 1, 10, true), true);
  assert.equal(canBid({ quantity: 3, face: 1 }, 6, 2, 10, true), false);
  assert.equal(canBid({ quantity: 3, face: 1 }, 7, 2, 10, true), true);
});

test('only the viewer sees their dice until a challenge, and stale and out-of-turn actions fail', () => {
  const { room, players: [first, second] } = table('standard', [[6, 6], [1, 3]]);
  const view = snapshot(room, first);
  assert.deepEqual(view.hand, [6, 6]);
  assert.equal(view.reveal, null);
  assert.ok(view.players.every(person => !('dice' in person) && !('token' in person)));
  assert.throws(() => action(room, second, 'bid', { quantity: 1, face: 2 }), /moved on/);
  action(room, first, 'bid', { quantity: 2, face: 6 });
  assert.throws(() => play(room, second, { action: 'liar', version: view.version }), /moved on/);
  action(room, second, 'liar');
  assert.deepEqual(snapshot(room, second).reveal.hands.map(hand => hand.dice), [[6, 6], [1, 3]]);
  assert.equal(second.count, 1);
  assert.equal(room.turn, second.id);
  action(room, second, 'next');
  assert.equal(room.round, 2);
  assert.equal(room.reveal, null);
  assert.equal(second.dice.length, 1);
});

test('a caught bluff eliminates the bidder and the host can reopen for a rematch', () => {
  const { room, players: [first, second] } = table('wild', [[1], [2, 4]]);
  action(room, first, 'bid', { quantity: 3, face: 2 });
  action(room, second, 'liar');
  assert.equal(room.reveal.count, 2);
  assert.equal(first.count, 0);
  assert.equal(room.phase, 'finished');
  assert.equal(room.winner, second.id);
  assert.throws(() => action(room, second, 'rematch'), /Only the host/);
  action(room, first, 'rematch');
  assert.equal(room.phase, 'lobby');
  assert.equal(room.winner, null);
  assert.equal(room.rules.preset, 'wild');
});

test('exact calls regain a die up to the preset cap or lose one when wrong', () => {
  for (const [hand, quantity, expected] of [[[4], 2, 2], [[4, 2, 2], 2, 3], [[4], 3, 0]]) {
    const { room, players: [first, second] } = table('quick', [[4, 6], hand]);
    action(room, first, 'bid', { quantity, face: 4 });
    action(room, second, 'exact');
    assert.equal(second.count, expected);
  }
});

test('a departed host passes ownership and their active seat to remaining players', () => {
  const { room, players: [first, second, third] } = table('standard', [[3], [5, 6], [2]]);
  removePlayer(room, first);
  assert.equal(room.host, second.id);
  assert.equal(room.turn, second.id);
  assert.equal(room.round, 2);
  assert.equal(room.phase, 'playing');
  removePlayer(room, second);
  assert.equal(room.phase, 'finished');
  assert.equal(room.winner, third.id);
});
