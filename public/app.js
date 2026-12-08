import { bidText, canBid, matches, presets } from './rules.js';

const app = document.querySelector('#app');
const feedback = document.querySelector('#feedback');
const dialog = document.querySelector('#rules-dialog');
const landing = app.innerHTML;
const storageKey = 'liars-dice-seat';
const pips = [[], [5], [1, 9], [1, 5, 9], [1, 3, 7, 9], [1, 3, 5, 7, 9], [1, 3, 4, 6, 7, 9]];
let game = null;
let session = null;
let connected = false;
let connection;
let pending = false;
let nameDraft = '';
let settingsDraft = null;
let bidDraft = null;
let rendered = '';

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

function die(face, classes = '', hidden = false) {
  const access = hidden ? 'aria-hidden="true"' : `role="img" aria-label="Die showing ${face}"`;
  const dots = Array.from({ length: 9 }, (_, index) =>
    `<span class="pip${pips[face].includes(index + 1) ? '' : ' empty'}"></span>`).join('');
  return `<span class="die ${classes}" ${access}>${dots}</span>`;
}

function status(text = '', error = false) {
  feedback.textContent = text;
  feedback.dataset.error = error;
}

function mountLanding(resetFocus = false) {
  rendered = 'landing';
  app.innerHTML = landing;
  document.querySelector('.cover-dice').innerHTML = die(5, '', true) + die(3, '', true);
  document.querySelector('.entry').append(feedback);
  document.querySelector('#name').value = nameDraft;
  if (resetFocus) document.querySelector('#name').focus();
}

function storage(value) {
  try {
    if (value === undefined) return JSON.parse(sessionStorage.getItem(storageKey));
    if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
    else sessionStorage.removeItem(storageKey);
  } catch {
    // The active seat stays usable in tabs that block storage.
  }
}

function exitRoom(message = '', error = false) {
  connection?.abort();
  session = game = settingsDraft = bidDraft = null;
  connected = false;
  storage(null);
  mountLanding(true);
  status(message, error);
}

async function request(path, data, credentials = null) {
  const response = await fetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(credentials ? { Authorization: `Bearer ${credentials.token}` } : {}),
    },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(10_000),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error);
  return payload;
}

function actionPath({ code }, endpoint) {
  return `/api/rooms/${code}/${endpoint}`;
}

function receive(next) {
  if (game && next.version < game.version) return;
  const previouslyConnected = connected;
  if (!connected) status();
  connected = true;
  if (!previouslyConnected || JSON.stringify(game) !== JSON.stringify(next)) update(next);
}

function wait(milliseconds, signal) {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    }
    const timer = setTimeout(finish, milliseconds);
    signal.addEventListener('abort', finish, { once: true });
  });
}

async function connect(credentials) {
  connection?.abort();
  const controller = new AbortController();
  connection = controller;
  let delay = 400;
  while (!controller.signal.aborted) {
    try {
      const response = await fetch(actionPath(credentials, 'events'), {
        headers: { Authorization: `Bearer ${credentials.token}` },
        signal: controller.signal,
      });
      if (response.status === 401 || response.status === 404) {
        exitRoom((await response.json()).error, true);
        return;
      }
      if (!response.ok) throw new Error('Connection unavailable.');
      if (response.headers.get('content-type')?.startsWith('application/json')) {
        receive(await response.json());
        delay = 400;
        await wait(document.hidden ? 6_000 : 1_000, controller.signal);
        continue;
      }
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      while (!controller.signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        let end;
        while ((end = buffer.indexOf('\n\n')) !== -1) {
          const event = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (event.startsWith('event: expired')) {
            exitRoom('This room closed after two hours of inactivity.', true);
            return;
          }
          if (event.startsWith('event: removed')) {
            exitRoom('You left the table.');
            return;
          }
          if (!event.startsWith('data: ')) continue;
          delay = 400;
          receive(JSON.parse(event.slice(6)));
        }
      }
    } catch {
      // A new stream retrieves the current table and restores this seat.
    }
    if (controller.signal.aborted) return;
    connected = false;
    if (game) render();
    status('Reconnecting to your table…', true);
    await wait(delay, controller.signal);
    delay = Math.min(delay * 2, 5000);
  }
}

function update(next) {
  const changedRound = next.phase === 'playing' && (game?.phase !== 'playing' || next.round !== game.round);
  if (game?.version !== next.version) bidDraft = null;
  if (settingsDraft && (next.phase !== 'lobby' || game?.rules !== undefined &&
      JSON.stringify(game.rules) !== JSON.stringify(next.rules))) settingsDraft = null;
  game = next;
  nameDraft = game.players.find(person => person.id === game.self).name;
  render(changedRound);
}

function personName(id) {
  return escapeHtml(game.players.find(person => person.id === id)?.name ?? 'A player');
}

function roster() {
  const host = game.self === game.host;
  return `<aside class="roster" aria-labelledby="roster-title">
    <h2 id="roster-title">At the table <span class="muted">${game.players.length}/6</span></h2>
    <ul>${game.players.map(person => {
      const labels = [
        person.id === game.self && 'You', person.id === game.host && 'Host',
        !person.online && 'Disconnected', game.phase === 'playing' && person.id === game.turn && 'Bidding',
        game.phase !== 'lobby' && !person.count && 'Out',
      ].filter(Boolean).join(' · ');
      return `<li><div class="roster-person"><span class="roster-name">${escapeHtml(person.name)}</span>
        ${game.phase !== 'lobby' ? `<span class="roster-count">${person.count} ${person.count === 1 ? 'die' : 'dice'}</span>` : ''}
        </div>${labels ? `<span class="roster-meta">${labels}</span>` : ''}
        ${host && person.id !== game.self && !person.online ? `<button class="link-button" data-action="remove" data-target="${person.id}" ${connected ? '' : 'disabled'}>Remove <span class="roster-name">${escapeHtml(person.name)}</span></button>` : ''}
        </li>`;
    }).join('')}</ul></aside>`;
}

function lobby() {
  const host = game.self === game.host;
  const canStart = host && connected && !settingsDraft && game.players.length >= 2 &&
    game.players.every(person => person.online);
  const note = !host ? 'The host will start the game.' : game.players.length < 2 ?
    'Waiting for at least one more player.' : game.players.some(person => !person.online) ?
      'Waiting for disconnected players.' : 'Everyone is ready.';
  const rules = settingsDraft ?? game.rules;
  return `<section class="table lobby" aria-labelledby="table-title">
    <div><h2 id="table-title">Your room code</h2><p class="muted">Share this code with the people you want at your table.</p>
      <strong class="invite-code">${game.code}</strong>
    </div>
    <div class="control-row"><button type="button" class="secondary" data-action="copy">Copy code</button>
      ${host ? `<button type="button" class="call" data-action="start" ${canStart ? '' : 'disabled'}>Start game</button>` : ''}
    </div>
  </section>
  <section class="controls" aria-labelledby="settings-title">
    <h2 id="settings-title">Table rules</h2>
    <p class="muted" id="rule-summary">${presets[rules.preset].description}</p>
    ${host ? `<form class="rule-settings" id="settings-form">
        <div><label for="preset">Rule set</label><select id="preset" name="preset">
          ${Object.entries(presets).map(([key, rule]) => `<option value="${key}" ${key === rules.preset ? 'selected' : ''}>${rule.label}</option>`).join('')}
        </select></div>
        <fieldset class="custom-options" id="custom-options" ${rules.preset === 'custom' ? '' : 'hidden'}>
          <legend>Custom options</legend>
          <div><label for="dice">Starting dice</label><select name="dice" id="dice">
            ${[2, 3, 4, 5, 6].map(number => `<option ${number === rules.dice ? 'selected' : ''}>${number}</option>`).join('')}
          </select></div>
          <label><input type="checkbox" name="wild" id="wild" ${rules.wild ? 'checked' : ''}> Wild Ones</label>
          <label><input type="checkbox" name="exact" id="exact" ${rules.exact ? 'checked' : ''}> Exact calls</label>
        </fieldset>
        <button class="primary" id="save-settings" ${connected && settingsDraft ? '' : 'disabled'}>Save rules</button>
      </form>` : `<p>${game.rules.dice} dice each · ${game.rules.wild ? 'Wild ones' : 'Exact faces'} · Exact calls ${game.rules.exact ? 'enabled' : 'off'}</p>`}
    <p class="muted lobby-note" role="status">${note}</p>
  </section>`;
}

function totalDice() {
  return game.players.reduce((total, person) => total + person.count, 0);
}

function quantitiesFor(face) {
  const total = totalDice();
  return Array.from({ length: total }, (_, index) => index + 1)
    .filter(quantity => canBid(game.bid, quantity, face, total, game.rules.wild));
}

function bidFields() {
  const faces = [1, 2, 3, 4, 5, 6];
  const options = faces.map(quantitiesFor);
  const face = bidDraft?.face ?? faces.find(candidate => options[candidate - 1].length);
  if (!face) return '<p class="muted">No higher bid is possible. Make a call.</p>';
  const quantities = options[face - 1];
  const quantity = quantities.includes(bidDraft?.quantity) ? bidDraft.quantity : quantities[0];
  return `<form class="bid-form" id="bid-form">
    <div class="bid-inputs"><div><label for="quantity">Quantity</label><select id="quantity" name="quantity">
      ${quantities.map(number => `<option ${number === quantity ? 'selected' : ''}>${number}</option>`).join('')}
    </select></div>
    <fieldset><legend>Face value</legend><div class="face-list">
      ${faces.map(value => `<button type="button" class="face-button" data-face="${value}" aria-label="Face ${value}" aria-pressed="${value === face}" ${options[value - 1].length ? '' : 'disabled'}>${die(value, '', true)}</button>`).join('')}
    </div></fieldset></div>
    <div class="control-row"><button class="primary" type="submit" id="place-bid">${game.bid ? 'Raise bid' : 'Place bid'}</button>
      ${callButtons()}
    </div>
  </form>`;
}

function callButtons() {
  if (!game.bid) return '';
  return `<button type="button" class="secondary" data-action="liar">Call Liar</button>
    ${game.rules.exact ? '<button type="button" class="secondary" data-action="exact">Call Exact</button>' : ''}`;
}

function playing(rolled) {
  const ownTurn = game.turn === game.self;
  const action = ownTurn ? 'Your turn' : `${personName(game.turn)}’s turn`;
  const legal = [1, 2, 3, 4, 5, 6].some(face => quantitiesFor(face).length);
  return `<section class="table" aria-labelledby="table-title">
    <div class="round-info"><span>Round ${game.round}</span><span>${totalDice()} dice on the table</span></div>
    <div class="bid-line">
      <h2 id="table-title">${game.bid ? bidText(game.bid) : 'No bid yet'}</h2>
      ${game.bid ? die(game.bid.face, 'die-large') : ''}
    </div>
    <p class="muted">${game.bid ? `Bid by ${escapeHtml(game.bid.name)}` : 'The first bid sets the round in motion.'}</p>
    <p class="hand-label">Your dice</p>
    ${game.hand.length ? `<div class="dice-row ${rolled ? 'rolled' : ''}">${game.hand.map(value => die(value, 'die-large')).join('')}</div>` :
      '<p class="muted">You’re out. You can watch the rest of the game.</p>'}
  </section>
  <section class="controls" aria-labelledby="turn-title">
    <h2 id="turn-title"><span role="status">${action}</span></h2>
    ${ownTurn && connected ? legal ? bidFields() : `${bidFields()}<div class="control-row">${callButtons()}</div>` : ''}
  </section>`;
}

function reveal() {
  const finished = game.phase === 'finished';
  const result = game.reveal;
  const heading = finished ? game.winner ? `${personName(game.winner)} wins` : 'Game over' :
    result.kind === 'exact' ? (result.correct ? 'Exact call landed' : 'Exact call missed') :
      result.correct ? 'Bluff caught' : 'The bid holds';
  const verb = result?.change === -1 ? 'loses a die' : result?.change === 1 ? 'gains a die' : 'is at the starting dice limit';
  const title = result?.kind === 'exact' ? 'Exact' : 'Liar';
  return `<section class="table" aria-labelledby="table-title">
    <div class="round-info"><span>Round ${game.round}</span><span>${finished ? 'Game over' : 'Dice revealed'}</span></div>
    <h2 id="table-title"><span role="status">${heading}</span></h2>
    ${result ? `<p>${escapeHtml(result.caller)} called ${title} on ${bidText(game.bid)}.
      The table had ${result.count} matching ${result.count === 1 ? 'die' : 'dice'}. ${escapeHtml(result.affected)} ${verb}.</p>
      <ul class="revealed">${result.hands.map(hand => `<li><strong>${escapeHtml(hand.name)}</strong>
        <div class="dice-row">${hand.dice.map(value => die(value, matches(game.bid.face, value, game.rules.wild) ? 'match' : '')).join('')}</div></li>`).join('')}</ul>` : ''}
    <div class="reveal-actions">
      ${finished ? game.host === game.self ?
        `<button class="call" data-action="rematch" ${connected ? '' : 'disabled'}>Back to lobby</button>` :
        '<p class="muted">The host can reopen the lobby for a rematch.</p>' :
        game.host === game.self || game.turn === game.self ?
          `<button class="call" data-action="next" ${connected ? '' : 'disabled'}>Roll next round</button>` :
          `<p class="muted">Waiting for the next roll. ${personName(game.turn)} opens.</p>`}
    </div>
  </section>`;
}

function history() {
  return game.history.length ? `<section class="controls" aria-label="Recent bids"><h2>Recent bids</h2><ol class="bid-history">
    ${[...game.history].reverse().map(bid => `<li><span>${escapeHtml(bid.name)}</span><strong>${bidText(bid)}</strong></li>`).join('')}
    </ol></section>` : '';
}

function focusKey(element) {
  if (element.id) return `#${element.id}`;
  if (element.dataset.face) return `[data-face="${element.dataset.face}"]`;
  if (element.dataset.action) return `[data-action="${element.dataset.action}"]${element.dataset.target ?
    `[data-target="${element.dataset.target}"]` : ''}`;
  return '';
}

function render(rolled = false, focus = '') {
  const active = document.activeElement;
  const key = focus || (app.contains(active) ? focusKey(active) : '');
  const inRoom = rendered !== 'landing' && rendered !== '';
  const changedPhase = rendered !== game.phase;
  rendered = game.phase;
  app.innerHTML = `<div class="room">
    <header class="room-top"><div><h1 tabindex="-1" id="room-heading">${game.phase === 'lobby' ? 'Room lobby' : 'The table'}</h1>
    <p class="muted">${presets[game.rules.preset].label} · ${game.rules.dice} starting dice${game.rules.wild ? ' · Wild ones' : ''}${game.rules.exact ? ' · Exact calls' : ''}</p>
    </div><div class="room-top-actions">
      ${game.phase !== 'lobby' ? `<button class="secondary" data-action="copy" aria-label="Copy code ${game.code}">${game.code} · Copy</button>` : ''}
      <button class="link-button" data-action="leave" ${connected ? '' : 'disabled'}>Leave room</button>
    </div></header>
    <div class="room-message"></div>
    ${game.notice ? `<p class="notice muted" role="status">${escapeHtml(game.notice)}</p>` : ''}
    <div class="room-grid"><div>${game.phase === 'lobby' ? lobby() : game.phase === 'playing' ? playing(rolled) : reveal()}</div>
    <div>${roster()}${history()}</div></div></div>`;
  document.querySelector('.room-message').append(feedback);
  if (!inRoom) document.querySelector('#room-heading').focus();
  else if (key) {
    const replacement = app.querySelector(key);
    if (replacement && !replacement.disabled) replacement.focus({ preventScroll: true });
    else if (changedPhase) document.querySelector('#room-heading').focus({ preventScroll: true });
  }
}

function readSettings(form) {
  return {
    preset: form.elements.preset.value,
    dice: Number(form.elements.dice.value),
    wild: form.elements.wild.checked,
    exact: form.elements.exact.checked,
  };
}

async function sendAction(action, data = {}) {
  if (!session || !connected || pending) return;
  pending = true;
  status();
  const credentials = session;
  try {
    const result = await request(actionPath(credentials, 'actions'), { action, version: game.version, ...data }, credentials);
    if (action === 'leave' && session === credentials) exitRoom('You left the table.');
    if (action === 'settings' && session === credentials) {
      settingsDraft = null;
      if (result.state) receive(result.state);
      render();
      status('Table rules saved.');
    }
  } catch (error) {
    if (session === credentials) status(error.message, true);
  } finally {
    pending = false;
  }
}

app.addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.target;
  if (form.id === 'entry-form') {
    if (pending || session) return;
    const joining = event.submitter?.value === 'join';
    nameDraft = form.elements.name.value.trim();
    if (!nameDraft) {
      status('Enter your name.', true);
      form.elements.name.focus();
      return;
    }
    pending = true;
    form.querySelectorAll('button').forEach(button => { button.disabled = true; });
    status(joining ? 'Joining the room…' : 'Creating your room…');
    try {
      const { token, state } = await request(joining ? '/api/join' : '/api/rooms', {
        name: nameDraft, code: form.elements.code.value,
      });
      session = { token, code: state.code };
      storage(session);
      update(state);
      void connect(session);
    } catch (error) {
      status(error.message, true);
      form.querySelectorAll('button').forEach(button => { button.disabled = false; });
    } finally {
      pending = false;
    }
  } else if (form.id === 'settings-form') {
    await sendAction('settings', readSettings(form));
  } else if (form.id === 'bid-form') {
    await sendAction('bid', {
      quantity: Number(form.elements.quantity.value),
      face: Number(form.querySelector('[aria-pressed=true]').dataset.face),
    });
  }
});

app.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.isComposing && event.target.id === 'code') {
    event.preventDefault();
    event.target.form.requestSubmit(document.querySelector('#join'));
  }
});

app.addEventListener('change', event => {
  if (event.target.form?.id === 'settings-form') {
    const form = event.target.form;
    const draft = readSettings(form);
    settingsDraft = draft;
    document.querySelector('#custom-options').hidden = draft.preset !== 'custom';
    document.querySelector('#rule-summary').textContent = presets[draft.preset].description;
    document.querySelector('#save-settings').disabled = !connected;
    document.querySelector('[data-action=start]').disabled = true;
  } else if (event.target.id === 'quantity') {
    bidDraft = { face: Number(app.querySelector('[aria-pressed=true]').dataset.face), quantity: Number(event.target.value) };
  }
});

app.addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button || !game) return;
  if (button.dataset.face) {
    bidDraft = { face: Number(button.dataset.face), quantity: Number(app.querySelector('#quantity').value) };
    render(false, focusKey(button));
    return;
  }
  const { action, target } = button.dataset;
  if (!action) return;
  if (action === 'copy') {
    try {
      await navigator.clipboard.writeText(game.code);
      status(`Code ${game.code} copied.`);
    } catch {
      status(`Room code: ${game.code}. Select it to copy manually.`);
    }
  } else if (action === 'leave') {
    if (['playing', 'reveal'].includes(game.phase) &&
        game.players.find(person => person.id === game.self).count > 0 &&
        !window.confirm('Leave and forfeit your seat in this game?')) return;
    await sendAction('leave');
  } else {
    await sendAction(action, { target });
  }
});

for (const id of ['rules-button', 'footer-rules']) {
  document.getElementById(id).addEventListener('click', () => dialog.showModal());
}

mountLanding();
const saved = storage();
if (saved && /^[A-Z2-9]{6}$/.test(saved.code) && typeof saved.token === 'string') {
  session = saved;
  status('Returning to your table…');
  void connect(session);
}
