'use strict';

const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const EVENTS = require('./data/events');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;
const rooms = new Map();
const socketIndex = new Map();

app.disable('x-powered-by');
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.get('/healthz', (_req, res) => res.json({ ok: true, rooms: rooms.size, events: EVENTS.length }));

const random = n => crypto.randomInt(n);
const codeChars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function roomCode() {
  let code;
  do {
    code = Array.from({ length: 5 }, () => codeChars[random(codeChars.length)]).join('');
  } while (rooms.has(code));
  return code;
}
function shuffle(items) {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
function publicEvent(event) {
  return { id: event.id, text: event.text, difficulty: event.difficulty, category: event.category };
}
function publicView(room, playerId) {
  const me = room.players.get(playerId);
  const rd = room.roundData;
  const view = {
    serverNow: Date.now(),
    code: room.code,
    phase: room.phase,
    round: room.round,
    settings: room.settings,
    hostId: room.hostId,
    you: me ? { id: me.id, name: me.name, isHost: room.hostId === me.id } : null,
    players: [...room.players.values()].map(p => ({
      id: p.id, name: p.name, connected: p.connected, isHost: room.hostId === p.id,
      roundStatus: rd && rd.entries.get(p.id) ? rd.entries.get(p.id).status : null
    })),
    leaderboard: [...room.players.values()].map(p => ({
      id: p.id, name: p.name, completed: p.completed, totalMs: p.totalMs, wins: p.wins
    })).sort((a, b) => b.completed - a.completed || a.totalMs - b.totalMs)
  };
  if (rd && (room.phase === 'intro' || room.phase === 'playing')) {
    view.roundInfo = { introEndsAt: rd.introEndsAt, startAt: rd.startAt, deadline: rd.deadline };
    const entry = rd.entries.get(playerId);
    if (entry && room.phase === 'playing') {
      view.mine = {
        status: entry.status,
        attempts: entry.attempts,
        timeMs: entry.timeMs,
        events: entry.order.map(id => publicEvent(EVENT_BY_ID.get(id))),
        lastOrder: entry.lastOrder
      };
      if (entry.status === 'completed') {
        view.mine.solution = entry.solution.map(id => ({ ...publicEvent(EVENT_BY_ID.get(id)), year: EVENT_BY_ID.get(id).year }));
      }
    }
  }
  if (room.phase === 'results' || room.phase === 'finished') view.results = room.history.at(-1) || null;
  if (room.phase === 'finished') view.winner = view.leaderboard[0]?.completed ? [view.leaderboard[0].name] : [];
  return view;
}
const EVENT_BY_ID = new Map(EVENTS.map(event => [event.id, event]));

function broadcast(room) {
  for (const player of room.players.values()) {
    if (player.connected) io.to(player.socketId).emit('state', publicView(room, player.id));
  }
}
function clearTimers(room) {
  room.timers.forEach(clearTimeout);
  room.timers.clear();
}
function endRound(room, reason) {
  if (!room.roundData || room.roundData.ended) return;
  room.roundData.ended = true;
  clearTimers(room);
  const rows = [];
  for (const [id, entry] of room.roundData.entries) {
    const player = room.players.get(id);
    if (entry.status !== 'completed') entry.status = 'timeout';
    rows.push({
      id, name: player.name, status: entry.status,
      timeMs: entry.status === 'completed' ? entry.timeMs : room.settings.timeLimit * 1000,
      attempts: entry.attempts,
      solution: entry.solution.map(eventId => ({ ...publicEvent(EVENT_BY_ID.get(eventId)), year: EVENT_BY_ID.get(eventId).year }))
    });
  }
  rows.sort((a, b) => (a.status === 'completed' ? 0 : 1) - (b.status === 'completed' ? 0 : 1) || (a.timeMs || 1e12) - (b.timeMs || 1e12));
  rows.forEach((row, i) => row.rank = row.status === 'completed' ? i + 1 : null);
  const winners = rows.filter(row => row.rank === 1);
  winners.forEach(row => room.players.get(row.id).wins++);
  room.history.push({ round: room.round, reason, rows, winners: winners.map(w => ({ id: w.id, name: w.name, timeMs: w.timeMs })) });
  room.phase = room.round >= room.settings.rounds ? 'finished' : 'results';
  broadcast(room);
}
function maybeEnd(room) {
  if (room.phase !== 'playing' || room.roundData.ended) return;
  const entries = [...room.roundData.entries.values()].filter(entry => entry.status !== 'left');
  if (entries.length && entries.every(entry => entry.status === 'completed')) endRound(room, 'all-complete');
}
function startRound(room) {
  clearTimers(room);
  room.round++;
  const now = Date.now();
  const introEndsAt = now + 3500;
  const rd = { round: room.round, introEndsAt, startAt: introEndsAt, deadline: introEndsAt + room.settings.timeLimit * 1000, entries: new Map(), ended: false };
  for (const player of room.players.values()) {
    const chosen = shuffle(EVENTS).slice(0, 4);
    const solution = chosen.slice().sort((a, b) => a.year - b.year).map(event => event.id);
    const display = shuffle(chosen).map(event => event.id);
    if (display.join() === solution.join()) display.reverse();
    rd.entries.set(player.id, { eventIds: chosen.map(event => event.id), order: display, solution, status: 'playing', attempts: 0, timeMs: null, lastOrder: null });
  }
  room.roundData = rd;
  room.phase = 'intro';
  broadcast(room);
  room.timers.add(setTimeout(() => { room.phase = 'playing'; broadcast(room); }, 3500));
  room.timers.add(setTimeout(() => endRound(room, 'deadline'), rd.deadline - now + 250));
}
function cleanName(name) {
  return String(name || '').replace(/[^\w .'-]/g, '').trim().slice(0, 16);
}

io.on('connection', socket => {
  socket.on('room:create', ({ name } = {}, cb = () => {}) => {
    name = cleanName(name);
    if (!name) return cb({ ok: false, message: 'Please enter a display name.' });
    const code = roomCode();
    const player = { id: crypto.randomBytes(8).toString('hex'), token: crypto.randomBytes(16).toString('hex'), name, socketId: socket.id, connected: true, completed: 0, totalMs: 0, wins: 0 };
    const room = { code, hostId: player.id, players: new Map([[player.id, player]]), phase: 'lobby', round: 0, roundData: null, history: [], timers: new Set(), settings: { maxPlayers: 4, difficulty: 'mixed', timeLimit: 60, rounds: 5 } };
    rooms.set(code, room);
    socketIndex.set(socket.id, { code, playerId: player.id });
    socket.join(code);
    cb({ ok: true, code, playerId: player.id, token: player.token });
    broadcast(room);
  });
  socket.on('room:join', ({ code, name } = {}, cb = () => {}) => {
    name = cleanName(name);
    code = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const room = rooms.get(code);
    if (!name) return cb({ ok: false, message: 'Please enter a display name.' });
    if (!room) return cb({ ok: false, message: `No game found with code ${code || '-'}.` });
    if (room.phase !== 'lobby') return cb({ ok: false, message: 'That game has already started.' });
    if (room.players.size >= room.settings.maxPlayers) return cb({ ok: false, message: 'That room is full.' });
    if ([...room.players.values()].some(p => p.name.toLowerCase() === name.toLowerCase())) return cb({ ok: false, message: 'That name is taken.' });
    const player = { id: crypto.randomBytes(8).toString('hex'), token: crypto.randomBytes(16).toString('hex'), name, socketId: socket.id, connected: true, completed: 0, totalMs: 0, wins: 0 };
    room.players.set(player.id, player);
    socketIndex.set(socket.id, { code, playerId: player.id });
    socket.join(code);
    cb({ ok: true, code, playerId: player.id, token: player.token });
    broadcast(room);
  });
  socket.on('room:settings', (settings = {}, cb = () => {}) => {
    const ref = socketIndex.get(socket.id);
    const room = ref && rooms.get(ref.code);
    if (!room || room.hostId !== ref.playerId) return cb({ ok: false, message: 'Only the host can change settings.' });
    const clamp = (value, min, max, fallback) => Number.isFinite(parseInt(value, 10)) ? Math.min(max, Math.max(min, parseInt(value, 10))) : fallback;
    room.settings = {
      maxPlayers: clamp(settings.maxPlayers, 2, 4, room.settings.maxPlayers),
      difficulty: ['easy','medium','hard','mixed'].includes(settings.difficulty) ? settings.difficulty : room.settings.difficulty,
      timeLimit: clamp(settings.timeLimit, 15, 180, room.settings.timeLimit),
      rounds: clamp(settings.rounds, 1, 15, room.settings.rounds)
    };
    cb({ ok: true });
    broadcast(room);
  });
  socket.on('game:start', (_ = {}, cb = () => {}) => {
    const ref = socketIndex.get(socket.id);
    const room = ref && rooms.get(ref.code);
    if (!room || room.hostId !== ref.playerId) return cb({ ok: false, message: 'Only the host can start.' });
    if (room.players.size < 2) return cb({ ok: false, message: 'You need at least 2 players.' });
    room.history = [];
    room.round = 0;
    [...room.players.values()].forEach(p => { p.completed = 0; p.totalMs = 0; p.wins = 0; });
    startRound(room);
    cb({ ok: true });
  });
  socket.on('round:submit', (payload = {}, cb = () => {}) => {
    const ref = socketIndex.get(socket.id);
    const room = ref && rooms.get(ref.code);
    if (!room || room.phase !== 'playing') return cb({ ok: false, message: 'Round is not accepting answers.' });
    const rd = room.roundData;
    const entry = rd.entries.get(ref.playerId);
    if (!entry || entry.status === 'completed') return cb({ ok: false, message: 'Already solved or not in this round.' });
    if (payload.round !== rd.round) return cb({ ok: false, message: 'That answer is for a previous round.' });
    const order = Array.isArray(payload.order) ? payload.order.map(String) : [];
    if (order.length !== entry.eventIds.length || new Set(order).size !== order.length || order.some(id => !entry.eventIds.includes(id))) return cb({ ok: false, message: 'Invalid answer.' });
    const now = Date.now();
    if (now > rd.deadline + 250) return cb({ ok: false, message: 'Time is up.' });
    entry.attempts++;
    entry.lastOrder = order;
    const correct = order.join() === entry.solution.join();
    if (correct) {
      entry.status = 'completed';
      entry.timeMs = now - rd.startAt;
      const player = room.players.get(ref.playerId);
      player.completed++;
      player.totalMs += entry.timeMs;
    } else {
      entry.order = order;
    }
    const inPlace = order.filter((id, i) => entry.solution[i] === id).length;
    broadcast(room);
    maybeEnd(room);
    cb({ ok: true, correct, attempts: entry.attempts, timeMs: entry.timeMs, inPlace });
  });
  socket.on('round:next', (_ = {}, cb = () => {}) => {
    const ref = socketIndex.get(socket.id);
    const room = ref && rooms.get(ref.code);
    if (!room || room.hostId !== ref.playerId || room.phase !== 'results') return cb({ ok: false });
    startRound(room);
    cb({ ok: true });
  });
  socket.on('game:again', (_ = {}, cb = () => {}) => {
    const ref = socketIndex.get(socket.id);
    const room = ref && rooms.get(ref.code);
    if (!room || room.hostId !== ref.playerId) return cb({ ok: false });
    clearTimers(room);
    room.phase = 'lobby';
    room.round = 0;
    room.roundData = null;
    room.history = [];
    [...room.players.values()].forEach(p => { p.completed = 0; p.totalMs = 0; p.wins = 0; });
    broadcast(room);
    cb({ ok: true });
  });
  socket.on('disconnect', () => {
    const ref = socketIndex.get(socket.id);
    socketIndex.delete(socket.id);
    if (!ref) return;
    const room = rooms.get(ref.code);
    const player = room && room.players.get(ref.playerId);
    if (player) { player.connected = false; maybeEnd(room); broadcast(room); }
  });
});

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => console.log(`HISTORY SCRAMBLE running on http://localhost:${PORT}`));
}
module.exports = { server, io, rooms, EVENTS };
