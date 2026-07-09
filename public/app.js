/* global io */
'use strict';

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const show = (el) => el.classList.remove('hidden');
const hide = (el) => el.classList.add('hidden');
const randInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));

function clientId() {
  let id = localStorage.getItem('zm_client_id');
  if (!id) {
    id = 'c_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    localStorage.setItem('zm_client_id', id);
  }
  return id;
}

function savedName() { return localStorage.getItem('zm_name') || ''; }
function saveName(n) { localStorage.setItem('zm_name', n); }

// ---------------------------------------------------------------------------
// Screens
// ---------------------------------------------------------------------------
const screens = {
  settings: $('screen-settings'),
  lobby: $('screen-lobby'),
  game: $('screen-game'),
  results: $('screen-results'),
};
function goto(name) {
  Object.values(screens).forEach(hide);
  show(screens[name]);
}

// ---------------------------------------------------------------------------
// Read settings from the form
// ---------------------------------------------------------------------------
function readSettings() {
  const num = (id) => parseInt($(id).value, 10) || 0;
  return {
    duration: parseInt($('duration').value, 10) || 120,
    addition: {
      on: $('add-on').checked,
      aMin: num('add-a-min'), aMax: num('add-a-max'),
      bMin: num('add-b-min'), bMax: num('add-b-max'),
    },
    subtraction: { on: $('sub-on').checked },
    multiplication: {
      on: $('mul-on').checked,
      aMin: num('mul-a-min'), aMax: num('mul-a-max'),
      bMin: num('mul-b-min'), bMax: num('mul-b-max'),
    },
    division: { on: $('div-on').checked },
  };
}

// ---------------------------------------------------------------------------
// Problem generator (mirrors zetamac semantics)
// ---------------------------------------------------------------------------
function buildOps(s) {
  const ops = [];
  if (s.addition && s.addition.on) ops.push('add');
  if (s.subtraction && s.subtraction.on) ops.push('sub');
  if (s.multiplication && s.multiplication.on) ops.push('mul');
  if (s.division && s.division.on) ops.push('div');
  if (ops.length === 0) ops.push('add');
  return ops;
}

function makeProblem(s, ops) {
  const op = ops[randInt(0, ops.length - 1)];
  const add = s.addition, mul = s.multiplication;
  if (op === 'add') {
    const a = randInt(add.aMin, add.aMax);
    const b = randInt(add.bMin, add.bMax);
    return { text: `${a} + ${b}`, answer: a + b };
  }
  if (op === 'sub') {
    // reverse of addition: (a+b) - a = b  (result stays >= 0)
    const a = randInt(add.aMin, add.aMax);
    const b = randInt(add.bMin, add.bMax);
    const sum = a + b;
    return { text: `${sum} - ${a}`, answer: b };
  }
  if (op === 'mul') {
    const a = randInt(mul.aMin, mul.aMax);
    const b = randInt(mul.bMin, mul.bMax);
    return { text: `${a} × ${b}`, answer: a * b };
  }
  // div: reverse of multiplication: (a*b) / a = b
  const a = randInt(Math.max(1, mul.aMin), Math.max(1, mul.aMax));
  const b = randInt(mul.bMin, mul.bMax);
  const prod = a * b;
  return { text: `${prod} ÷ ${a}`, answer: b };
}

// ---------------------------------------------------------------------------
// Game engine (used for both solo and multiplayer)
// ---------------------------------------------------------------------------
const game = {
  active: false,
  score: 0,
  ops: [],
  settings: null,
  current: null,
  endAt: 0,
  tickTimer: null,
  onScore: null,   // callback(score)
  onEnd: null,     // callback(finalScore)
};

function newProblem() {
  game.current = makeProblem(game.settings, game.ops);
  $('problem').textContent = game.current.text + ' =';
  $('answer').value = '';
}

function onAnswerInput() {
  if (!game.active || !game.current) return;
  const raw = $('answer').value.trim();
  if (raw === '' || raw === '-') return;
  const val = Number(raw);
  if (!Number.isFinite(val)) return;
  if (val === game.current.answer) {
    game.score += 1;
    $('score').textContent = game.score;
    if (game.onScore) game.onScore(game.score);
    newProblem();
  }
}

function gameTick() {
  const remaining = Math.max(0, Math.ceil((game.endAt - Date.now()) / 1000));
  $('time-left').textContent = remaining;
  if (remaining <= 0) endGame();
}

function startGameEngine(settings, endAt) {
  game.active = true;
  game.score = 0;
  game.settings = settings;
  game.ops = buildOps(settings);
  game.endAt = endAt;
  $('score').textContent = '0';
  $('time-left').textContent = Math.ceil((endAt - Date.now()) / 1000);
  newProblem();
  $('answer').focus();
  if (game.tickTimer) clearInterval(game.tickTimer);
  game.tickTimer = setInterval(gameTick, 100);
}

function endGame() {
  if (!game.active) return;
  game.active = false;
  if (game.tickTimer) { clearInterval(game.tickTimer); game.tickTimer = null; }
  $('answer').blur();
  const finalScore = game.score;
  if (game.onEnd) game.onEnd(finalScore);
}

$('answer').addEventListener('input', onAnswerInput);

// ---------------------------------------------------------------------------
// SOLO mode
// ---------------------------------------------------------------------------
$('settings-form').addEventListener('submit', (e) => {
  e.preventDefault();
  startSolo();
});

function startSolo() {
  const settings = readSettings();
  hide($('mp-scoreboard'));
  hide($('countdown'));
  goto('game');
  game.onScore = null;
  game.onEnd = (finalScore) => {
    showSoloResults(finalScore);
  };
  startGameEngine(settings, Date.now() + settings.duration * 1000);
}

function showSoloResults(finalScore) {
  goto('results');
  $('results-body').innerHTML = `<tr><td>1</td><td>You</td><td>${finalScore}</td></tr>`;
  hide($('btn-back-lobby'));
  hide($('btn-play-again'));
  show($('solo-again'));
}
$('btn-solo-again').addEventListener('click', startSolo);
$('btn-solo-home').addEventListener('click', () => goto('settings'));

// ---------------------------------------------------------------------------
// MULTIPLAYER
// ---------------------------------------------------------------------------
const socket = io();
let room = null;              // latest room snapshot
let iAmSpectator = false;
let countdownTimer = null;

// prefill name
$('name-input').value = savedName();

function myName() {
  const n = $('name-input').value.trim();
  if (n) saveName(n);
  return n || savedName() || 'Player';
}

function mpError(msg) { $('mp-error').textContent = msg || ''; }

$('btn-create').addEventListener('click', () => {
  mpError('');
  socket.emit('room:create',
    { clientId: clientId(), name: myName(), settings: readSettings() },
    (res) => {
      if (!res || res.error) return mpError(res && res.error || 'Could not create room.');
      enterRoom(res.room);
    });
});

$('btn-join').addEventListener('click', () => {
  mpError('');
  const code = $('join-code').value.trim().toUpperCase();
  if (!code) return mpError('Enter a room code.');
  socket.emit('room:join',
    { clientId: clientId(), name: myName(), code },
    (res) => {
      if (!res || res.error) return mpError(res && res.error || 'Could not join.');
      enterRoom(res.room);
    });
});

// Auto-join via ?room=CODE
(function autoJoin() {
  const params = new URLSearchParams(location.search);
  const code = (params.get('room') || '').toUpperCase();
  if (code) $('join-code').value = code;
})();

function enterRoom(snapshot) {
  room = snapshot;
  goto('lobby');
  renderRoom();
}

$('btn-leave').addEventListener('click', () => {
  socket.emit('room:leave');
  room = null;
  history.replaceState(null, '', location.pathname);
  goto('settings');
});

$('btn-copy').addEventListener('click', () => {
  const url = `${location.origin}${location.pathname}?room=${room.code}`;
  navigator.clipboard.writeText(url).then(() => {
    $('btn-copy').textContent = 'Copied!';
    setTimeout(() => ($('btn-copy').textContent = 'Copy invite link'), 1500);
  }).catch(() => {
    prompt('Copy this invite link:', url);
  });
});

$('btn-start-race').addEventListener('click', () => {
  // Host may have tweaked the settings form; push them first.
  socket.emit('room:setSettings', { settings: readSettings() });
  socket.emit('race:start');
});

$('btn-back-lobby').addEventListener('click', () => {
  goto('lobby');
  renderRoom();
});
$('btn-play-again').addEventListener('click', () => {
  socket.emit('room:setSettings', { settings: readSettings() });
  socket.emit('race:start');
});

function isHost() {
  return room && room.hostClient === clientId();
}

function renderRoom() {
  if (!room) return;
  $('lobby-code').textContent = room.code;

  // players
  const ul = $('lobby-players');
  ul.innerHTML = '';
  room.players.forEach((p) => {
    const li = document.createElement('li');
    const you = p.clientId === clientId() ? ' <span class="you">(you)</span>' : '';
    const host = p.isHost ? ' <span class="tag">host</span>' : '';
    li.innerHTML = `<span class="dot ${p.connected ? '' : 'off'}"></span>` +
      `<span class="pname"></span>${host}${you}`;
    li.querySelector('.pname').textContent = p.name;
    ul.appendChild(li);
  });

  // host vs waiting
  if (isHost()) {
    show($('host-controls'));
    hide($('waiting-note'));
  } else {
    hide($('host-controls'));
    show($('waiting-note'));
  }

  // standings
  const tbody = $('standings-body');
  tbody.innerHTML = '';
  room.standings.forEach((s, i) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${i + 1}</td><td class="sname"></td><td>${s.points}</td><td>${s.wins}</td><td>${s.best}</td>`;
    tr.querySelector('.sname').textContent = s.name;
    tbody.appendChild(tr);
  });

  // settings view
  renderSettingsView();
}

function renderSettingsView() {
  const s = room.settings;
  const parts = [];
  if (s.addition.on) parts.push(`Addition: ${s.addition.aMin}–${s.addition.aMax} + ${s.addition.bMin}–${s.addition.bMax}`);
  if (s.subtraction.on) parts.push('Subtraction: reverse of addition');
  if (s.multiplication.on) parts.push(`Multiplication: ${s.multiplication.aMin}–${s.multiplication.aMax} × ${s.multiplication.bMin}–${s.multiplication.bMax}`);
  if (s.division.on) parts.push('Division: reverse of multiplication');
  parts.push(`Duration: ${s.duration}s`);
  $('lobby-settings-view').innerHTML = parts.map((p) => `<div>${p}</div>`).join('');
}

// Live room updates
socket.on('room:update', (snapshot) => {
  room = snapshot;
  if (!screens.lobby.classList.contains('hidden')) renderRoom();
  if (!screens.game.classList.contains('hidden')) renderScoreboard();
});

// Race start (countdown)
socket.on('race:start', (data) => {
  iAmSpectator = !!data.spectator;
  room && (room.settings = data.settings);
  startMultiplayerRace(data.startAt, data.endAt, data.settings);
});

socket.on('race:results', (data) => {
  showMultiplayerResults(data.results);
});

// ---------------------------------------------------------------------------
// Multiplayer race flow
// ---------------------------------------------------------------------------
function startMultiplayerRace(startAt, endAt, settings) {
  goto('game');
  show($('mp-scoreboard'));
  renderScoreboard();

  const answer = $('answer');
  answer.disabled = false;

  if (iAmSpectator) {
    // Watch only; join next round.
    show($('countdown'));
    $('countdown-num').textContent = 'Watching…';
    $('problem').textContent = '';
    answer.disabled = true;
    return;
  }

  // Countdown then start engine exactly at startAt.
  game.onScore = (sc) => socket.emit('race:score', { score: sc });
  game.onEnd = (finalScore) => socket.emit('race:finish', { score: finalScore });

  runCountdown(startAt, () => {
    hide($('countdown'));
    socket.emit('race:began');
    startGameEngine(settings, endAt);
  });
}

function runCountdown(startAt, done) {
  show($('countdown'));
  $('problem').textContent = '';
  $('answer').value = '';
  if (countdownTimer) clearInterval(countdownTimer);
  const update = () => {
    const ms = startAt - Date.now();
    if (ms <= 0) {
      clearInterval(countdownTimer);
      countdownTimer = null;
      done();
      return;
    }
    $('countdown-num').textContent = Math.ceil(ms / 1000);
  };
  update();
  countdownTimer = setInterval(update, 100);
}

function renderScoreboard() {
  if (!room) return;
  const board = $('mp-scoreboard');
  const players = [...room.players].sort((a, b) => b.liveScore - a.liveScore);
  const lead = players.length ? players[0].liveScore : 0;
  board.innerHTML = '';
  players.forEach((p) => {
    const chip = document.createElement('div');
    chip.className = 'mp-chip';
    if (p.clientId === clientId()) chip.classList.add('self');
    if (p.liveScore === lead && lead > 0) chip.classList.add('lead');
    const nameSpan = document.createElement('span');
    nameSpan.textContent = p.name + ' ';
    const scoreSpan = document.createElement('span');
    scoreSpan.className = 'cs';
    scoreSpan.textContent = p.liveScore;
    chip.appendChild(nameSpan);
    chip.appendChild(scoreSpan);
    board.appendChild(chip);
  });
}

function showMultiplayerResults(results) {
  goto('results');
  const tbody = $('results-body');
  tbody.innerHTML = '';
  const ordinal = (n) => (['1st', '2nd', '3rd'][n - 1] || `${n}th`);
  results.forEach((r) => {
    const tr = document.createElement('tr');
    if (r.place === 1) tr.className = 'place-1';
    tr.innerHTML = `<td>${ordinal(r.place)}</td><td class="rn"></td><td>${r.score}</td>`;
    tr.querySelector('.rn').textContent = r.name;
    tbody.appendChild(tr);
  });
  hide($('solo-again'));
  show($('btn-back-lobby'));
  if (isHost()) show($('btn-play-again')); else hide($('btn-play-again'));
}

// If the socket reconnects while we thought we were in a room, the server will
// have dropped us; send the user back home gracefully.
socket.on('disconnect', () => {
  if (room && screens.game.classList.contains('hidden')) {
    // stay put; lobby will refresh on reconnect if room still exists
  }
});
