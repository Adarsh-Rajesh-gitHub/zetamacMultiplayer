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

// Both "one problem at a time" modes (probability and quant) share the queue,
// skip lock, and impression-tracking code.
function isProblemMode(mode) { return mode === 'probability' || mode === 'quant'; }

// ---------------------------------------------------------------------------
// Probability mode: pre-loaded competition problems (AMC / AIME / Green Book)
// ---------------------------------------------------------------------------
let PROBLEMS = null; // loaded once from data/probability.json
fetch('data/probability.json')
  .then((r) => r.json())
  .then((d) => { PROBLEMS = Array.isArray(d.problems) ? d.problems : []; })
  .catch(() => { PROBLEMS = []; });

function problemsForTier(difficulty) {
  return (PROBLEMS || []).filter((p) => p.tier === difficulty);
}

// ---------------------------------------------------------------------------
// Quant mode: firm-tagged interview / online-assessment questions
// ---------------------------------------------------------------------------
let QUANT = null; // loaded once from data/quant.json
fetch('data/quant.json')
  .then((r) => r.json())
  .then((d) => { QUANT = Array.isArray(d.problems) ? d.problems : []; populateCompanyDropdown(); })
  .catch(() => { QUANT = []; });

// Derive everything the dropdown needs from the loaded data: per-firm counts,
// display labels, the "big" firms (>=3 questions, each its own option, ordered
// by count desc) and the "other" small-bucket set. Computed rather than
// hardcoded so the dropdown self-heals when the question set changes.
function quantCompanyInfo() {
  const list = QUANT || [];
  const counts = new Map();
  const label = new Map();
  const firstIdx = new Map();
  list.forEach((p, i) => {
    counts.set(p.companyKey, (counts.get(p.companyKey) || 0) + 1);
    if (!label.has(p.companyKey)) { label.set(p.companyKey, p.company); firstIdx.set(p.companyKey, i); }
  });
  const big = [];
  const smallKeys = new Set();
  let smallCount = 0;
  counts.forEach((n, key) => {
    if (n >= 3) big.push(key);
    else { smallKeys.add(key); smallCount += n; }
  });
  // Count descending; ties fall back to first appearance in the data.
  big.sort((a, b) => (counts.get(b) - counts.get(a)) || (firstIdx.get(a) - firstIdx.get(b)));
  return { counts, label, big, smallKeys, smallCount, total: list.length };
}

// all => everything; other => the small-bucket firms; else a single firm key.
function problemsForCompany(key) {
  const list = QUANT || [];
  if (key === 'all') return list.slice();
  if (key === 'other') {
    const { smallKeys } = quantCompanyInfo();
    return list.filter((p) => smallKeys.has(p.companyKey));
  }
  return list.filter((p) => p.companyKey === key);
}

// Human-readable label for a company key, matching the dropdown option text.
function quantCompanyLabel(key) {
  const info = quantCompanyInfo();
  if (key === 'all') return `All firms (${info.total})`;
  if (key === 'other') return `Other firms (${info.smallCount})`;
  if (info.counts.has(key)) return `${info.label.get(key)} (${info.counts.get(key)})`;
  return key;
}

// Populate the #company <select> from the data: "All firms (N)", then each firm
// with >=3 questions (count desc), then one "Other firms (M)" bucket.
function populateCompanyDropdown() {
  const sel = $('company');
  if (!sel || !QUANT) return;
  const prev = sel.value;
  const info = quantCompanyInfo();
  const opts = [`<option value="all">All firms (${info.total})</option>`];
  info.big.forEach((key) => {
    opts.push(`<option value="${key}">${escapeHtml(info.label.get(key))} (${info.counts.get(key)})</option>`);
  });
  if (info.smallCount > 0) {
    opts.push(`<option value="other">Other firms (${info.smallCount})</option>`);
  }
  sel.innerHTML = opts.join('');
  // Keep the prior selection if it still exists, otherwise default to "all".
  sel.value = [...sel.options].some((o) => o.value === prev) ? prev : 'all';
}

// Parse a free-response answer: integer, decimal, or simple fraction "a/b".
function parseNumeric(s) {
  if (s == null) return null;
  const t = String(s).trim().replace(/\s+/g, '');
  if (t === '' || t === '-' || t === '/') return null;
  const m = t.match(/^(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)$/);
  if (m) { const d = parseFloat(m[2]); return d === 0 ? null : parseFloat(m[1]) / d; }
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}
// Integer targets must match exactly; non-integers accept a 1% tolerance so a
// rounded decimal (e.g. 0.47 for 8/17) or an equivalent fraction is accepted.
function answerMatches(val, target) {
  if (val == null || !Number.isFinite(target)) return false;
  const tol = Number.isInteger(target) ? 1e-9 : Math.max(1e-9, 0.01 * Math.abs(target));
  return Math.abs(val - target) <= tol;
}

// Grade a quant answer by its type. Numeric reuses the probability path; the
// other three types compare a normalized string and only accept a *full* match,
// so a partial like "e" for "Eva" never auto-advances.
function quantMatches(input, p) {
  if (!p) return false;
  const s = String(input == null ? '' : input);
  switch (p.answerType) {
    case 'numeric': {
      const val = parseNumeric(s);
      return val !== null && answerMatches(val, p.answerValue);
    }
    case 'choice': {
      // Uppercase; strip surrounding parens/spaces and trailing punctuation.
      const norm = s.trim().toUpperCase().replace(/^[\s(]+/, '').replace(/[\s).,;:!?]+$/, '');
      return norm !== '' && norm === String(p.answer).trim().toUpperCase();
    }
    case 'yesno': {
      const norm = s.trim().toLowerCase();
      const ans = String(p.answer).trim().toLowerCase();
      if (ans === 'yes') return norm === 'y' || norm === 'yes';
      if (ans === 'no') return norm === 'n' || norm === 'no';
      return norm !== '' && norm === ans;
    }
    case 'text': {
      // Lowercase, trim, strip trailing period, collapse internal whitespace.
      const norm = (t) => String(t).toLowerCase().trim().replace(/\.+$/, '').replace(/\s+/g, ' ').trim();
      const n = norm(s);
      return n !== '' && n === norm(p.answer);
    }
    default:
      return false;
  }
}

// KaTeX auto-render delimiters, chosen per mode. Probability statements use
// single-$ inline LaTeX (AMC / AIME), so that mode keeps the full delimiter
// set. Quant statements instead contain literal dollar amounts like "$120", so
// quant drops the single-$ delimiter (keeping $$, \[, \() to render them
// verbatim rather than mis-parsing "$120 ... $5" as an inline math span.
function mathDelimiters(mode) {
  const delims = [
    { left: '$$', right: '$$', display: true },
    { left: '\\[', right: '\\]', display: true },
    { left: '$', right: '$', display: false },
    { left: '\\(', right: '\\)', display: false },
  ];
  return mode === 'quant' ? delims.filter((d) => d.left !== '$') : delims;
}

// Render a problem statement (with LaTeX) into an element using KaTeX if
// present. `mode` selects the delimiter set (see mathDelimiters).
function renderMath(el, text, mode) {
  el.textContent = text;
  if (window.renderMathInElement) {
    try {
      window.renderMathInElement(el, {
        delimiters: mathDelimiters(mode),
        throwOnError: false,
      });
    } catch (e) { /* leave raw text on failure */ }
  }
}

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
  const mode = $('mode').value;
  if (mode === 'probability') {
    return { mode, difficulty: $('difficulty').value, duration: 300 };
  }
  if (mode === 'quant') {
    return { mode, company: $('company').value, duration: 300 };
  }
  return {
    mode,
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
  mode: 'arithmetic',
  score: 0,
  ops: [],
  settings: null,
  current: null,
  endAt: 0,
  startMs: 0,
  duration: 120,
  events: [],      // [{ t: secondsSinceStart, p: problemText }] for the last game
  // probability mode:
  queue: [],       // seed-shuffled problem list
  qi: 0,           // index into queue
  problemStartMs: 0, // when the current problem was shown (for the 30s skip lock)
  skips: [],       // titles of problems skipped this game
  impressions: [], // one record per problem shown, with how it ended
  impression: null, // the open record for the problem currently on screen
  endMs: 0,
  tickTimer: null,
  onScore: null,   // callback(score)
  onEnd: null,     // callback(finalScore)
};

const SKIP_LOCK_SEC = 30;

// Build the seed-shuffled queue for the current mode/pool (Fisher–Yates via
// rng, so every player in a room gets the identical problem order).
function buildProblemQueue(settings) {
  const pool = settings.mode === 'quant'
    ? problemsForCompany(settings.company)
    : problemsForTier(settings.difficulty);
  const arr = pool.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function updateSkip() {
  const elapsed = (Date.now() - game.problemStartMs) / 1000;
  const left = Math.ceil(SKIP_LOCK_SEC - elapsed);
  const btn = $('btn-skip');
  const hint = $('skip-hint');
  if (left > 0) {
    btn.disabled = true;
    hint.textContent = `Skip in ${left}s`;
  } else {
    btn.disabled = false;
    hint.textContent = 'You can skip this problem.';
  }
}

// A problem the player is shown stays "open" until it is solved, skipped, or
// the clock runs out, so the run log accounts for every problem seen rather
// than only the ones that were answered.
function openImpression(p) {
  if (!p) { game.impression = null; return; }
  game.impression = {
    problemId: p.id,
    title: p.title,
    source: p.source,
    tier: p.tier,
    difficulty: p.difficulty,
    shownAtSec: Math.round((Date.now() - game.startMs) / 1000),
    timeMs: 0,
    outcome: null,
  };
  game.impressions.push(game.impression);
}

function closeImpression(outcome) {
  const im = game.impression;
  if (!im || im.outcome) return;
  im.outcome = outcome;
  im.timeMs = Date.now() - game.problemStartMs;
  game.impression = null;
}

function newProblem() {
  if (isProblemMode(game.mode)) {
    // Wrap around (reshuffle appended) if the pool is exhausted.
    if (game.qi >= game.queue.length) {
      game.queue = game.queue.concat(buildProblemQueue(game.settings));
    }
    const p = game.queue[game.qi++];
    game.current = p;
    $('prob-title').textContent = p ? p.title : '';
    renderMath($('problem'), p ? p.statement : '', game.mode);
    $('answer').value = '';
    game.problemStartMs = Date.now();
    openImpression(p);
    updateSkip();
    return;
  }
  game.current = makeProblem(game.settings, game.ops);
  $('problem').textContent = game.current.text + ' =';
  $('answer').value = '';
}

function registerSolve(label) {
  if (isProblemMode(game.mode)) closeImpression('solved');
  game.score += 1;
  game.events.push({ t: (Date.now() - game.startMs) / 1000, p: label });
  $('score').textContent = game.score;
  if (game.onScore) game.onScore(game.score);
  newProblem();
}

function onAnswerInput() {
  if (!game.active || !game.current) return;
  if (game.mode === 'probability') {
    const val = parseNumeric($('answer').value);
    if (val !== null && answerMatches(val, game.current.answerValue)) {
      registerSolve(game.current.title);
    }
    return;
  }
  if (game.mode === 'quant') {
    if (quantMatches($('answer').value, game.current)) {
      registerSolve(game.current.title);
    }
    return;
  }
  const raw = $('answer').value.trim();
  if (raw === '' || raw === '-') return;
  const val = Number(raw);
  if (!Number.isFinite(val)) return;
  if (val === game.current.answer) {
    registerSolve(game.current.text);
  }
}

function skipProblem() {
  if (!isProblemMode(game.mode) || !game.active || !game.current) return;
  if ((Date.now() - game.problemStartMs) / 1000 < SKIP_LOCK_SEC) return; // still locked
  closeImpression('skipped');
  game.skips.push(game.current.title);
  newProblem();
  $('answer').focus();
}

function gameTick() {
  const remaining = Math.max(0, Math.ceil((game.endAt - Date.now()) / 1000));
  $('time-left').textContent = remaining;
  if (isProblemMode(game.mode) && game.active) updateSkip();
  if (remaining <= 0) endGame();
}

function startGameEngine(settings, endAt, seed) {
  game.active = true;
  game.score = 0;
  game.settings = settings;
  game.mode = settings.mode || 'arithmetic';
  game.endAt = endAt;
  game.duration = settings.duration;
  game.startMs = Date.now();
  game.events = [];
  game.skips = [];
  game.impressions = [];
  game.impression = null;
  game.endMs = 0;
  // Same seed across a room => identical problem sequence for everyone.
  rng = (seed == null) ? Math.random : mulberry32(seed >>> 0);

  const box = $('game-box');
  const answer = $('answer');
  if (isProblemMode(game.mode)) {
    game.queue = buildProblemQueue(settings);
    game.qi = 0;
    box.classList.add('mode-probability');
    show($('skip-row'));
    show($('prob-title'));
    answer.setAttribute('inputmode', 'text');
    answer.placeholder = game.mode === 'quant'
      ? 'answer (number, letter, yes/no, or word)'
      : 'answer (e.g. 1/6, 0.5, 23)';
  } else {
    game.ops = buildOps(settings);
    box.classList.remove('mode-probability');
    hide($('skip-row'));
    hide($('prob-title'));
    answer.setAttribute('inputmode', 'numeric');
    answer.placeholder = '';
  }

  $('score').textContent = '0';
  $('time-left').textContent = Math.ceil((endAt - Date.now()) / 1000);
  newProblem();
  answer.focus();
  if (game.tickTimer) clearInterval(game.tickTimer);
  game.tickTimer = setInterval(gameTick, 100);
}

function endGame() {
  if (!game.active) return;
  game.active = false;
  game.endMs = Date.now();
  if (game.tickTimer) { clearInterval(game.tickTimer); game.tickTimer = null; }
  // Whatever was still on screen when time expired counts as unsolved.
  if (isProblemMode(game.mode)) closeImpression('timeout');
  $('answer').blur();
  const finalScore = game.score;
  if (game.onEnd) game.onEnd(finalScore);
}

// Persist the finished run. Fire-and-forget: a failed log must never get in the
// way of showing results.
function logRun(finalScore, roomCode) {
  const body = {
    clientId: clientId(),
    name: myName(),
    mode: game.mode,
    score: finalScore,
    durationSec: game.duration,
    roomCode: roomCode || null,
    startedAt: game.startMs,
    endedAt: game.endMs || Date.now(),
  };
  if (game.mode === 'probability') {
    body.difficulty = game.settings && game.settings.difficulty;
    body.problems = game.impressions;
  } else if (game.mode === 'quant') {
    body.company = game.settings && game.settings.company;
    body.problems = game.impressions;
  }
  fetch('/api/runs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => {});
}

$('answer').addEventListener('input', onAnswerInput);
$('btn-skip').addEventListener('click', skipProblem);

// Mode selector: toggle which settings block is visible.
function syncModeUI() {
  const mode = $('mode').value;
  $('arithmetic-settings').classList.toggle('hidden', mode !== 'arithmetic');
  $('probability-settings').classList.toggle('hidden', mode !== 'probability');
  $('quant-settings').classList.toggle('hidden', mode !== 'quant');
}
$('mode').addEventListener('change', syncModeUI);
syncModeUI(); // sync on load in case the browser restored a non-default selection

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

function renderPlayerCharts(players, duration, mode) {
  const host = $('player-charts');
  if (!players || !players.length) { host.innerHTML = ''; return; }
  // Keep the score-over-time graph for every mode. The per-operation
  // fastest/slowest breakdown only makes sense for the arithmetic mode.
  host.innerHTML = raceChartHTML(players, duration) +
    (isProblemMode(mode) ? '' : opBreakdownsHTML(players));
}

// Per-player list of problems skipped this game (probability mode).
function renderSkipped(players) {
  const host = $('skipped-problems');
  const anySkips = players.some((p) => (p.skips || []).length);
  const cards = players.map((p) => {
    const skips = p.skips || [];
    const items = skips.length
      ? skips.map((t) => `<li>${escapeHtml(t)}</li>`).join('')
      : '<li class="op-empty">None — solved or ran out of time.</li>';
    return `
      <div class="ops-card">
        <div class="ops-name">${escapeHtml(p.name || 'Player')} <span class="skip-count">${skips.length} skipped</span></div>
        <ul class="ops-list skip-list">${items}</ul>
      </div>`;
  }).join('');
  host.innerHTML = anySkips || players.length
    ? '<h2 class="charts-title">Skipped problems</h2>' + cards
    : '';
}

// ---------------------------------------------------------------------------
// SOLO mode
// ---------------------------------------------------------------------------
$('settings-form').addEventListener('submit', (e) => {
  e.preventDefault();
  startSolo();
});

function probabilityReady(difficulty) {
  if (PROBLEMS === null) { alert('Still loading problems — try again in a moment.'); return false; }
  if (!problemsForTier(difficulty).length) { alert('No problems available for that difficulty yet.'); return false; }
  return true;
}

function quantReady(company) {
  if (QUANT === null) { alert('Still loading questions — try again in a moment.'); return false; }
  if (!problemsForCompany(company).length) { alert('No questions available for that company yet.'); return false; }
  return true;
}

function startSolo() {
  const settings = readSettings();
  if (settings.mode === 'probability' && !probabilityReady(settings.difficulty)) return;
  if (settings.mode === 'quant' && !quantReady(settings.company)) return;
  hide($('mp-scoreboard'));
  hide($('countdown'));
  goto('game');
  game.onScore = null;
  game.onEnd = (finalScore) => {
    logRun(finalScore, null);
    showSoloResults(finalScore);
  };
  startGameEngine(settings, Date.now() + settings.duration * 1000, null);
}

function showSoloResults(finalScore) {
  goto('results');
  $('results-body').innerHTML = `<tr><td>1</td><td class="rn"></td><td>${finalScore}</td></tr>`;
  $('results-body').querySelector('.rn').textContent = myName();
  hide($('btn-back-lobby'));
  hide($('btn-play-again'));
  show($('solo-again'));
  const me = { name: myName(), score: finalScore, events: game.events, skips: game.skips };
  renderPlayerCharts([me], game.duration, game.mode);
  if (isProblemMode(game.mode)) renderSkipped([me]); else $('skipped-problems').innerHTML = '';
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

function hostStartRace() {
  const settings = readSettings();
  if (settings.mode === 'probability' && !probabilityReady(settings.difficulty)) return;
  if (settings.mode === 'quant' && !quantReady(settings.company)) return;
  // Host may have tweaked the settings form; push them first.
  socket.emit('room:setSettings', { settings });
  socket.emit('race:start');
}
$('btn-start-race').addEventListener('click', hostStartRace);

$('btn-back-lobby').addEventListener('click', () => {
  goto('lobby');
  renderRoom();
});
$('btn-play-again').addEventListener('click', hostStartRace);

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
  if (s.mode === 'probability') {
    const cap = s.difficulty ? s.difficulty[0].toUpperCase() + s.difficulty.slice(1) : 'Easy';
    const grades = { easy: '1–3', medium: '4–6', hard: '7–10' }[s.difficulty] || '';
    parts.push(`Mode: Probability (AMC / AIME / Green Book)`);
    parts.push(`Difficulty: ${cap} (grades ${grades})`);
    parts.push('Round: 5:00 · stay 30s on a problem to unlock Skip · most solved wins');
    $('lobby-settings-view').innerHTML = parts.map((p) => `<div>${p}</div>`).join('');
    return;
  }
  if (s.mode === 'quant') {
    parts.push('Mode: Quant (firm interview questions)');
    parts.push(`Company: ${quantCompanyLabel(s.company)}`);
    parts.push('Round: 5:00 · stay 30s on a problem to unlock Skip · most solved wins');
    $('lobby-settings-view').innerHTML = parts.map((p) => `<div>${p}</div>`).join('');
    return;
  }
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
    hide($('skip-row'));
    hide($('prob-title'));
    answer.disabled = true;
    return;
  }

  // Countdown then start engine exactly at startAt.
  game.onScore = (sc) => socket.emit('race:score', { score: sc });
  game.onEnd = (finalScore) => {
    logRun(finalScore, room && room.code);
    socket.emit('race:finish', {
      score: finalScore, events: game.events, skips: game.skips,
    });
  };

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
  const mode = (room && room.settings && room.settings.mode) || 'arithmetic';
  const players = results.map((r) => ({
    name: r.name, score: r.score, place: r.place, events: r.events, skips: r.skips || [],
  }));
  renderPlayerCharts(players, duration, mode);
  if (isProblemMode(mode)) renderSkipped(players); else $('skipped-problems').innerHTML = '';
}

// If the socket reconnects while we thought we were in a room, the server will
// have dropped us; send the user back home gracefully.
socket.on('disconnect', () => {
  if (room && screens.game.classList.contains('hidden')) {
    // stay put; lobby will refresh on reconnect if room still exists
  }
});
