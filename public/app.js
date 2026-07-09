/* global io */
'use strict';

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const show = (el) => el.classList.remove('hidden');
const hide = (el) => el.classList.add('hidden');

// Seeded RNG so every player in a room draws the identical problem sequence.
// Defaults to Math.random for solo play (no seed).
function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
let rng = Math.random;
const randInt = (min, max) => min + Math.floor(rng() * (max - min + 1));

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
  startMs: 0,
  duration: 120,
  events: [],      // [{ t: secondsSinceStart, p: problemText }] for the last game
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
    game.events.push({ t: (Date.now() - game.startMs) / 1000, p: game.current.text });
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

function startGameEngine(settings, endAt, seed) {
  game.active = true;
  game.score = 0;
  game.settings = settings;
  game.ops = buildOps(settings);
  game.endAt = endAt;
  game.duration = settings.duration;
  game.startMs = Date.now();
  game.events = [];
  // Same seed across a room => identical problem sequence for everyone.
  rng = (seed == null) ? Math.random : mulberry32(seed >>> 0);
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
// Results chart: cumulative score over time, all players overlaid on one graph
// (like points scored over the course of a game).
// ---------------------------------------------------------------------------
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function niceMax(v) {
  if (v <= 5) return 5;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  const m = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return m * p;
}

const CHART_COLORS = ['#06c', '#2ca02c', '#d62728', '#9467bd', '#ff7f0e', '#0899a5', '#e377c2', '#8c564b'];

// Build a single overlaid line chart: each player's running score vs. time.
function raceChartHTML(players, duration) {
  duration = Math.max(1, Number(duration) || 120);

  const lines = players.map((pl, idx) => {
    const times = (Array.isArray(pl.events) ? pl.events : [])
      .map((e) => Number(e.t) || 0)
      .filter((t) => t >= 0 && t <= duration)
      .sort((a, b) => a - b);
    // running score: (0,0) then step up by 1 at each answer time, held to the end
    const pts = [[0, 0]];
    times.forEach((t, i) => pts.push([t, i + 1]));
    const finalScore = Number(pl.score);
    const endY = Number.isFinite(finalScore) ? finalScore : times.length;
    pts.push([duration, endY]);
    return {
      name: pl.name || 'Player',
      score: endY,
      color: CHART_COLORS[idx % CHART_COLORS.length],
      pts,
    };
  });

  const yMax = niceMax(Math.max(1, ...lines.map((l) => l.score)));

  const W = 640, H = 300, padL = 40, padR = 16, padT = 16, padB = 34;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const xAt = (t) => padL + (t / duration) * plotW;
  const yAt = (v) => padT + plotH - (v / yMax) * plotH;

  // horizontal gridlines + y ticks
  let grid = '';
  [0, 0.25, 0.5, 0.75, 1].forEach((f) => {
    const val = yMax * f;
    const y = yAt(val);
    grid += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" class="ch-grid"/>`;
    grid += `<text x="${padL - 6}" y="${(y + 3).toFixed(1)}" class="ch-ytick">${Math.round(val)}</text>`;
  });
  // x ticks (seconds)
  let xlab = '';
  [0, 0.25, 0.5, 0.75, 1].forEach((f) => {
    const x = padL + f * plotW;
    xlab += `<text x="${x.toFixed(1)}" y="${H - 10}" class="ch-xtick">${Math.round(duration * f)}s</text>`;
  });

  const paths = lines.map((l) => {
    const pts = l.pts.map(([t, v]) => `${xAt(t).toFixed(1)},${yAt(v).toFixed(1)}`).join(' ');
    const end = l.pts[l.pts.length - 1];
    const dot = `<circle cx="${xAt(end[0]).toFixed(1)}" cy="${yAt(end[1]).toFixed(1)}" r="3.2" fill="${l.color}"/>`;
    return `<polyline points="${pts}" class="ch-line" style="stroke:${l.color}"/>${dot}`;
  }).join('');

  const legend = lines.map((l) =>
    `<span class="lg"><span class="sw" style="background:${l.color}"></span>${escapeHtml(l.name)} <b>${l.score}</b></span>`
  ).join('');

  return `
    <h2 class="charts-title">Score over time</h2>
    <div class="chart-card">
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Running score over time for each player">
        <text x="11" y="${padT + plotH / 2}" class="ch-axis-label" transform="rotate(-90 11 ${padT + plotH / 2})">score</text>
        ${grid}
        ${xlab}
        ${paths}
      </svg>
      <div class="chart-legend">${legend}</div>
    </div>`;
}

// Per-operation solve time = gap between consecutive correct answers.
function opDurations(events) {
  const list = (Array.isArray(events) ? events : [])
    .map((e) => ({ p: e.p || '', t: Number(e.t) || 0 }))
    .filter((e) => Number.isFinite(e.t) && e.t >= 0)
    .sort((a, b) => a.t - b.t);
  let prev = 0;
  return list.map((e) => {
    const dur = Math.max(0, e.t - prev);
    prev = e.t;
    return { p: e.p, dur };
  });
}

function opListHTML(items) {
  if (!items.length) return '<li class="op-empty">—</li>';
  return items.map((o) =>
    `<li><span class="op-p">${escapeHtml(o.p)}</span><span class="op-t">${o.dur.toFixed(2)}s</span></li>`
  ).join('');
}

// One player's fastest-5 / slowest-5 operations.
function playerOpsHTML(pl) {
  const ops = opDurations(pl.events);
  const byDur = [...ops].sort((a, b) => a.dur - b.dur);
  const fastest = byDur.slice(0, 5);
  const slowest = byDur.slice(-5).reverse();
  const empty = ops.length === 0
    ? '<p class="hint" style="text-align:center">No answers recorded.</p>' : '';
  return `
    <div class="ops-card">
      <div class="ops-name">${escapeHtml(pl.name || 'Player')}</div>
      ${empty}
      <div class="ops-cols">
        <div class="ops-col">
          <div class="ops-h">5 fastest</div>
          <ul class="ops-list">${opListHTML(fastest)}</ul>
        </div>
        <div class="ops-col">
          <div class="ops-h">5 slowest</div>
          <ul class="ops-list">${opListHTML(slowest)}</ul>
        </div>
      </div>
    </div>`;
}

function opBreakdownsHTML(players) {
  return '<h2 class="charts-title">Fastest &amp; slowest operations</h2>' +
    players.map(playerOpsHTML).join('');
}

function renderPlayerCharts(players, duration) {
  const host = $('player-charts');
  if (!players || !players.length) { host.innerHTML = ''; return; }
  host.innerHTML = raceChartHTML(players, duration) + opBreakdownsHTML(players);
}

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
  renderPlayerCharts([{ name: 'You', score: finalScore, events: game.events }], game.duration);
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
  startMultiplayerRace(data.startAt, data.endAt, data.settings, data.seed);
});

socket.on('race:results', (data) => {
  showMultiplayerResults(data.results, data.duration);
});

// ---------------------------------------------------------------------------
// Multiplayer race flow
// ---------------------------------------------------------------------------
function startMultiplayerRace(startAt, endAt, settings, seed) {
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
  game.onEnd = (finalScore) => socket.emit('race:finish', { score: finalScore, events: game.events });

  runCountdown(startAt, () => {
    hide($('countdown'));
    socket.emit('race:began');
    startGameEngine(settings, endAt, seed);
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

function showMultiplayerResults(results, duration) {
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
  renderPlayerCharts(results.map((r) => ({
    name: r.name, score: r.score, place: r.place, events: r.events,
  })), duration);
}

// If the socket reconnects while we thought we were in a room, the server will
// have dropped us; send the user back home gracefully.
socket.on('disconnect', () => {
  if (room && screens.game.classList.contains('hidden')) {
    // stay put; lobby will refresh on reconnect if room still exists
  }
});
