'use strict';

const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { saveRun, storeStatus } = require('./store');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '256kb' }));
app.get('/healthz', (_req, res) => res.json({ ok: true, store: storeStatus() }));

const PORT = process.env.PORT || 3000;

// ---------------------------------------------------------------------------
// Room state
// ---------------------------------------------------------------------------
// rooms[code] = {
//   code, hostClient, settings, state, startAt, endAt,
//   players: { [clientId]: { clientId, name, socketId, connected,
//                            liveScore, finished, finalScore } },
//   standings: { [clientId]: { name, points, wins, races, best } },
//   closeTimer
// }
const rooms = Object.create(null);

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no ambiguous chars
const COUNTDOWN_MS = 3500;

function makeRoomCode() {
  let code;
  do {
    code = '';
    for (let i = 0; i < 4; i++) {
      code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    }
  } while (rooms[code]);
  return code;
}

// Default settings mirror the classic zetamac default game.
function defaultSettings() {
  return {
    mode: 'arithmetic',
    duration: 120,
    addition: { on: true, aMin: 2, aMax: 100, bMin: 2, bMax: 100 },
    subtraction: { on: true }, // reverse of addition
    multiplication: { on: true, aMin: 2, aMax: 12, bMin: 2, bMax: 100 },
    division: { on: true }, // reverse of multiplication
  };
}

// A quant firm key: a short lowercase alphanumeric token (e.g. "sig", "5rings",
// "all", "other"). No strict whitelist — just restrict the charset and cap the
// length so it is always safe to store and query.
function sanitizeCompany(raw) {
  const s = String(raw == null ? '' : raw).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16);
  return s || 'all';
}

function sanitizeSettings(raw) {
  const d = defaultSettings();
  if (!raw || typeof raw !== 'object') return d;

  // Probability mode: pre-loaded competition problems, fixed 5-minute round.
  if (raw.mode === 'probability') {
    const difficulty = ['easy', 'medium', 'hard'].includes(raw.difficulty) ? raw.difficulty : 'easy';
    return { mode: 'probability', difficulty, duration: 300 };
  }

  // Quant mode: firm-tagged interview questions, fixed 5-minute round.
  if (raw.mode === 'quant') {
    return { mode: 'quant', company: sanitizeCompany(raw.company), duration: 300 };
  }

  const clampInt = (v, lo, hi, fallback) => {
    const n = Math.round(Number(v));
    if (!Number.isFinite(n)) return fallback;
    return Math.min(hi, Math.max(lo, n));
  };
  const allowedDurations = [30, 60, 120, 300, 600];
  d.duration = allowedDurations.includes(Number(raw.duration)) ? Number(raw.duration) : 120;

  if (raw.addition) {
    d.addition.on = !!raw.addition.on;
    d.addition.aMin = clampInt(raw.addition.aMin, 0, 1000, 2);
    d.addition.aMax = clampInt(raw.addition.aMax, 0, 1000, 100);
    d.addition.bMin = clampInt(raw.addition.bMin, 0, 1000, 2);
    d.addition.bMax = clampInt(raw.addition.bMax, 0, 1000, 100);
    if (d.addition.aMax < d.addition.aMin) d.addition.aMax = d.addition.aMin;
    if (d.addition.bMax < d.addition.bMin) d.addition.bMax = d.addition.bMin;
  }
  d.subtraction.on = raw.subtraction ? !!raw.subtraction.on : false;

  if (raw.multiplication) {
    d.multiplication.on = !!raw.multiplication.on;
    d.multiplication.aMin = clampInt(raw.multiplication.aMin, 0, 1000, 2);
    d.multiplication.aMax = clampInt(raw.multiplication.aMax, 0, 1000, 12);
    d.multiplication.bMin = clampInt(raw.multiplication.bMin, 0, 1000, 2);
    d.multiplication.bMax = clampInt(raw.multiplication.bMax, 0, 1000, 100);
    if (d.multiplication.aMax < d.multiplication.aMin) d.multiplication.aMax = d.multiplication.aMin;
    if (d.multiplication.bMax < d.multiplication.bMin) d.multiplication.bMax = d.multiplication.bMin;
  }
  d.division.on = raw.division ? !!raw.division.on : false;
  return d;
}

function cleanName(name) {
  const s = String(name == null ? '' : name).trim().slice(0, 16);
  return s || 'Player';
}

// Per-answer timeline for the results chart: [{ t: seconds, p: problemText }].
function sanitizeEvents(events) {
  if (!Array.isArray(events)) return [];
  const out = [];
  for (const e of events) {
    if (!e || typeof e !== 'object') continue;
    const t = Number(e.t);
    if (!Number.isFinite(t) || t < 0) continue;
    out.push({ t, p: String(e.p == null ? '' : e.p).slice(0, 60) });
    if (out.length >= 4000) break;
  }
  return out;
}

// Titles of problems a player skipped this race (probability mode).
function sanitizeSkips(skips) {
  if (!Array.isArray(skips)) return [];
  const out = [];
  for (const s of skips) {
    out.push(String(s == null ? '' : s).slice(0, 80));
    if (out.length >= 500) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Run history
// ---------------------------------------------------------------------------
// Every finished run (solo or multiplayer) is POSTed here by the client.
// Arithmetic runs record only the score; probability runs additionally record
// every problem the player saw and how it ended. Answer checking happens in the
// browser, so this is self-reported — fine for a personal practice log.
const OUTCOMES = ['solved', 'skipped', 'timeout'];
const MAX_PROBLEMS_PER_RUN = 500;

function sanitizeImpressions(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const problemId = String(r.problemId == null ? '' : r.problemId).slice(0, 80);
    if (!problemId) continue;
    const outcome = OUTCOMES.includes(r.outcome) ? r.outcome : 'timeout';
    const int = (v, lo, hi) => {
      const n = Math.round(Number(v));
      return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : 0;
    };
    out.push({
      seq: out.length,
      problemId,
      title: String(r.title == null ? '' : r.title).slice(0, 120),
      source: String(r.source == null ? '' : r.source).slice(0, 40),
      tier: ['easy', 'medium', 'hard'].includes(r.tier) ? r.tier : null,
      difficulty: int(r.difficulty, 0, 10),
      outcome,
      timeMs: int(r.timeMs, 0, 60 * 60 * 1000),
      shownAtSec: int(r.shownAtSec, 0, 24 * 3600),
    });
    if (out.length >= MAX_PROBLEMS_PER_RUN) break;
  }
  return out;
}

function buildRunRecord(body) {
  const int = (v, lo, hi, fallback) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
  };
  const ALLOWED_MODES = ['arithmetic', 'probability', 'quant'];
  const mode = ALLOWED_MODES.includes(body.mode) ? body.mode : 'arithmetic';
  const when = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? new Date(n) : null;
  };

  const run = {
    clientId: String(body.clientId == null ? '' : body.clientId).slice(0, 64),
    name: cleanName(body.name),
    mode,
    score: int(body.score, 0, 100000, 0),
    durationSec: int(body.durationSec, 0, 3600, 0),
    roomCode: body.roomCode ? String(body.roomCode).slice(0, 8).toUpperCase() : null,
    solo: !body.roomCode,
    startedAt: when(body.startedAt),
    endedAt: when(body.endedAt),
    recordedAt: new Date(),
  };
  if (!run.clientId) return null;

  // Arithmetic stores only the score. Probability and quant additionally record
  // every problem the player saw and how it ended (granular per-problem log).
  if (mode === 'arithmetic') return run;

  const problems = sanitizeImpressions(body.problems);
  const ids = (o) => problems.filter((p) => p.outcome === o).map((p) => p.problemId);
  const solved = ids('solved');
  const failed = [...ids('skipped'), ...ids('timeout')];

  if (mode === 'quant') {
    run.company = sanitizeCompany(body.company);
  } else {
    run.difficulty = ['easy', 'medium', 'hard'].includes(body.difficulty) ? body.difficulty : null;
  }
  run.problems = problems;
  // Flat id arrays so Firestore array-contains can answer "which runs did I
  // miss problem X in?" without unpacking every `problems` entry.
  run.seenProblemIds = problems.map((p) => p.problemId);
  run.solvedProblemIds = solved;
  run.failedProblemIds = failed;
  run.seenCount = problems.length;
  run.solvedCount = solved.length;
  run.failedCount = failed.length;
  return run;
}

app.post('/api/runs', async (req, res) => {
  const run = buildRunRecord(req.body || {});
  if (!run) return res.status(400).json({ error: 'Missing client id.' });
  const id = await saveRun(run);
  res.json({ ok: true, id, stored: id !== null });
});

// ---------------------------------------------------------------------------
// Serialization for clients
// ---------------------------------------------------------------------------
function playerList(room) {
  return Object.values(room.players).map((p) => ({
    clientId: p.clientId,
    name: p.name,
    connected: p.connected,
    isHost: p.clientId === room.hostClient,
    liveScore: p.liveScore,
    finished: p.finished,
    finalScore: p.finalScore,
  }));
}

function standingsList(room) {
  return Object.entries(room.standings)
    .map(([clientId, s]) => ({
      clientId,
      name: s.name,
      points: s.points,
      wins: s.wins,
      races: s.races,
      best: s.best,
    }))
    .sort((a, b) => b.points - a.points || b.wins - a.wins || b.best - a.best);
}

function roomSnapshot(room) {
  return {
    code: room.code,
    hostClient: room.hostClient,
    settings: room.settings,
    state: room.state,
    startAt: room.startAt,
    endAt: room.endAt,
    players: playerList(room),
    standings: standingsList(room),
  };
}

function broadcastRoom(room) {
  io.to(room.code).emit('room:update', roomSnapshot(room));
}

function ensureHost(room) {
  // If current host is gone/disconnected, promote the first connected player.
  const host = room.players[room.hostClient];
  if (host && host.connected) return;
  const next = Object.values(room.players).find((p) => p.connected);
  room.hostClient = next ? next.clientId : null;
}

// ---------------------------------------------------------------------------
// Race lifecycle
// ---------------------------------------------------------------------------
function finalizeRace(room) {
  if (room.state !== 'racing' && room.state !== 'countdown') return;
  if (room.closeTimer) {
    clearTimeout(room.closeTimer);
    room.closeTimer = null;
  }
  room.state = 'results';

  // Only players who were part of this race (participated flag) count.
  const racers = Object.values(room.players).filter((p) => p.participated);
  racers.forEach((p) => {
    if (!p.finished) {
      p.finished = true;
      p.finalScore = p.liveScore;
    }
  });

  // Rank by final score (desc). Ties share the same place.
  const ranked = [...racers].sort((a, b) => b.finalScore - a.finalScore);
  let place = 0;
  let prevScore = null;
  let seen = 0;
  const results = ranked.map((p) => {
    seen += 1;
    if (prevScore === null || p.finalScore < prevScore) {
      place = seen;
      prevScore = p.finalScore;
    }
    return {
      clientId: p.clientId,
      name: p.name,
      score: p.finalScore,
      place,
      events: p.events || [],
      skips: p.skips || [],
    };
  });

  const n = results.length;
  results.forEach((r) => {
    let st = room.standings[r.clientId];
    if (!st) {
      st = room.standings[r.clientId] = { name: r.name, points: 0, wins: 0, races: 0, best: 0 };
    }
    st.name = r.name;
    st.races += 1;
    st.points += Math.max(0, n - r.place + 1); // 1st = n points, last = 1
    if (r.place === 1) st.wins += 1;
    if (r.score > st.best) st.best = r.score;
  });

  room.lastResults = results;
  io.to(room.code).emit('race:results', { results, duration: room.settings.duration });
  broadcastRoom(room);
}

function startRace(room) {
  if (!room) return;
  const now = Date.now();
  room.state = 'countdown';
  room.startAt = now + COUNTDOWN_MS;
  room.endAt = room.startAt + room.settings.duration * 1000;
  room.seed = (Math.floor(Math.random() * 0xffffffff) >>> 0) || 1; // shared per race
  Object.values(room.players).forEach((p) => {
    p.liveScore = 0;
    p.finished = false;
    p.finalScore = 0;
    p.events = [];
    p.skips = [];
    p.participated = p.connected; // everyone currently in the room is a racer
  });
  io.to(room.code).emit('race:start', {
    startAt: room.startAt,
    endAt: room.endAt,
    settings: room.settings,
    seed: room.seed,
  });
  broadcastRoom(room);

  if (room.closeTimer) clearTimeout(room.closeTimer);
  // Authoritative close a bit after the clients' clocks run out.
  const wait = room.endAt - Date.now() + 2500;
  room.closeTimer = setTimeout(() => finalizeRace(room), Math.max(1000, wait));
}

// ---------------------------------------------------------------------------
// Socket handlers
// ---------------------------------------------------------------------------
io.on('connection', (socket) => {
  socket.data.clientId = null;
  socket.data.roomCode = null;

  function currentRoom() {
    const code = socket.data.roomCode;
    return code ? rooms[code] : null;
  }

  function joinRoomInternal(room, clientId, name) {
    socket.data.clientId = clientId;
    socket.data.roomCode = room.code;
    socket.join(room.code);

    let p = room.players[clientId];
    if (p) {
      p.connected = true;
      p.socketId = socket.id;
      if (name) p.name = name;
    } else {
      p = room.players[clientId] = {
        clientId,
        name: name || 'Player',
        socketId: socket.id,
        connected: true,
        liveScore: 0,
        finished: false,
        finalScore: 0,
        events: [],
        skips: [],
        participated: false,
      };
    }
    if (!room.hostClient) room.hostClient = clientId;
  }

  socket.on('room:create', ({ clientId, name, settings }, cb) => {
    clientId = String(clientId || '').slice(0, 64);
    if (!clientId) return cb && cb({ error: 'Missing client id.' });
    const code = makeRoomCode();
    const room = (rooms[code] = {
      code,
      hostClient: clientId,
      settings: sanitizeSettings(settings),
      state: 'lobby',
      startAt: null,
      endAt: null,
      players: Object.create(null),
      standings: Object.create(null),
      closeTimer: null,
      lastResults: null,
    });
    joinRoomInternal(room, clientId, cleanName(name));
    cb && cb({ ok: true, room: roomSnapshot(room) });
    broadcastRoom(room);
  });

  socket.on('room:join', ({ clientId, name, code }, cb) => {
    clientId = String(clientId || '').slice(0, 64);
    code = String(code || '').trim().toUpperCase();
    if (!clientId) return cb && cb({ error: 'Missing client id.' });
    const room = rooms[code];
    if (!room) return cb && cb({ error: 'Room not found.' });
    joinRoomInternal(room, clientId, cleanName(name));
    cb && cb({ ok: true, room: roomSnapshot(room) });
    broadcastRoom(room);
    if (room.state === 'countdown' || room.state === 'racing') {
      // Let a late joiner watch; they'll be a racer next round.
      socket.emit('race:start', {
        startAt: room.startAt,
        endAt: room.endAt,
        settings: room.settings,
        seed: room.seed,
        spectator: true,
      });
    }
  });

  socket.on('room:setName', ({ name }) => {
    const room = currentRoom();
    if (!room) return;
    const p = room.players[socket.data.clientId];
    if (!p) return;
    p.name = cleanName(name);
    broadcastRoom(room);
  });

  socket.on('room:setSettings', ({ settings }) => {
    const room = currentRoom();
    if (!room || socket.data.clientId !== room.hostClient) return;
    if (room.state === 'racing' || room.state === 'countdown') return;
    room.settings = sanitizeSettings(settings);
    broadcastRoom(room);
  });

  socket.on('race:start', () => {
    const room = currentRoom();
    if (!room || socket.data.clientId !== room.hostClient) return;
    if (room.state === 'racing' || room.state === 'countdown') return;
    startRace(room);
  });

  socket.on('race:score', ({ score }) => {
    const room = currentRoom();
    if (!room || room.state !== 'racing') return;
    const p = room.players[socket.data.clientId];
    if (!p || !p.participated) return;
    const n = Math.max(0, Math.round(Number(score) || 0));
    if (n >= p.liveScore) p.liveScore = n;
    broadcastRoom(room);
  });

  socket.on('race:finish', ({ score, events, skips }) => {
    const room = currentRoom();
    if (!room) return;
    const p = room.players[socket.data.clientId];
    if (!p || !p.participated) return;
    p.finished = true;
    p.finalScore = Math.max(p.liveScore, Math.max(0, Math.round(Number(score) || 0)));
    p.liveScore = p.finalScore;
    p.events = sanitizeEvents(events);
    p.skips = sanitizeSkips(skips);
    broadcastRoom(room);
    const racers = Object.values(room.players).filter((x) => x.participated);
    if (racers.length && racers.every((x) => x.finished)) {
      finalizeRace(room);
    }
  });

  // Server transitions countdown -> racing once the start time arrives; but
  // clients also self-start. We flip state on the first score or a timer.
  socket.on('race:began', () => {
    const room = currentRoom();
    if (room && room.state === 'countdown') {
      room.state = 'racing';
      broadcastRoom(room);
    }
  });

  socket.on('room:leave', () => {
    const room = currentRoom();
    if (!room) return;
    const clientId = socket.data.clientId;
    if (room.players[clientId]) delete room.players[clientId];
    socket.leave(room.code);
    socket.data.roomCode = null;
    if (Object.keys(room.players).length === 0) {
      if (room.closeTimer) clearTimeout(room.closeTimer);
      delete rooms[room.code];
    } else {
      ensureHost(room);
      broadcastRoom(room);
    }
  });

  socket.on('disconnect', () => {
    const room = currentRoom();
    if (!room) return;
    const p = room.players[socket.data.clientId];
    if (p) {
      p.connected = false;
      p.socketId = null;
    }
    // If everyone disconnected, keep the room briefly then drop it.
    const anyConnected = Object.values(room.players).some((x) => x.connected);
    if (!anyConnected) {
      if (room.closeTimer) clearTimeout(room.closeTimer);
      const code = room.code;
      setTimeout(() => {
        const r = rooms[code];
        if (r && !Object.values(r.players).some((x) => x.connected)) {
          delete rooms[code];
        }
      }, 60 * 1000);
    } else {
      ensureHost(room);
      // If a racer drops mid-race and everyone else is done, wrap up.
      if (room.state === 'racing') {
        const racers = Object.values(room.players).filter((x) => x.participated);
        if (racers.length && racers.every((x) => x.finished || !x.connected)) {
          finalizeRace(room);
        }
      }
      broadcastRoom(room);
    }
  });
});

server.listen(PORT, () => {
  console.log(`Zetamac Multiplayer listening on http://localhost:${PORT}`);
});
