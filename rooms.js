// Lógica de salas do Pipi Reincarnation (independente do transporte, fácil de testar).
// Protocolo = o mesmo que o cliente do jogo (MPSERVER) já usa.
'use strict';
const crypto = require('crypto');

const MAX_PLAYERS = 4;
const GRACE_MS = 25000;            // tempo para o jogador voltar após queda de conexão
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function attach(io, opts = {}) {
  const graceMs = opts.graceMs ?? GRACE_MS;
  const rooms = new Map();

  const newCode = () => {
    for (let t = 0; t < 50; t++) {
      let c = ''; for (let i = 0; i < 5; i++) c += LETTERS[crypto.randomInt(LETTERS.length)];
      if (!rooms.has(c)) return c;
    }
    throw new Error('sem código livre');
  };
  const cleanName = n => String(n || 'Jogador').replace(/[^\p{L}\p{N}_ ]/gu, '').trim().slice(0, 16) || 'Jogador';
  const list = r => [...r.players.values()].map(p => ({ id: p.id, name: p.name }));
  const roleOf = (r, id) => (r.hostId === id ? 'host' : 'guest');
  const summary = (r, id) => ({ code: r.code, playerId: id, role: roleOf(r, id), hostId: r.hostId, players: list(r), locked: r.locked });
  const emitPlayers = r => io.to(r.code).emit('room:players', { players: list(r), hostId: r.hostId, locked: r.locked });

  function addPlayer(r, socket, name) {
    const id = crypto.randomBytes(6).toString('hex'), token = crypto.randomBytes(16).toString('hex');
    const p = { id, name: cleanName(name), socket, token, connected: true, timer: null };
    r.players.set(id, p); socket.data.pid = id; socket.data.code = r.code; socket.join(r.code);
    socket.emit('room:joined', { ...summary(r, id), resumeToken: token, startData: r.started && r.hostId !== id ? r.startData : null });
    return p;
  }

  function removePlayer(r, pid) {
    const p = r.players.get(pid); if (!p) return;
    clearTimeout(p.timer); r.players.delete(pid);
    try { p.socket.leave(r.code); } catch (e) { }
    if (p.socket.data && p.socket.data.pid === pid) { p.socket.data.pid = null; p.socket.data.code = null; }
    if (!r.players.size) { rooms.delete(r.code); return; }
    io.to(r.code).emit('room:left', { playerId: pid });
    if (r.hostId === pid) { // migração de anfitrião: o jogador mais antigo assume
      const next = [...r.players.values()].find(x => x.connected) || [...r.players.values()][0];
      r.hostId = next.id;
      for (const x of r.players.values()) x.socket.emit('room:role', { role: roleOf(r, x.id), hostId: r.hostId });
    }
    emitPlayers(r);
  }

  const ctx = socket => { const r = rooms.get(socket.data.code); const p = r && r.players.get(socket.data.pid); return r && p ? { r, p } : null; };
  const ok = (cb, o) => typeof cb === 'function' && cb({ ok: true, ...o });
  const fail = (cb, msg) => typeof cb === 'function' && cb({ ok: false, error: msg });

  io.on('connection', socket => {
    socket.data.pid = null; socket.data.code = null;
    let tokens = 120, last = Date.now();   // limite ~120 mensagens/s por jogador
    const allow = () => { const n = Date.now(); tokens = Math.min(120, tokens + (n - last) * 0.12); last = n; if (tokens < 1) return false; tokens--; return true; };

    const leaveCurrent = () => { const c = ctx(socket); if (c) removePlayer(c.r, c.p.id); };

    socket.on('room:create', (d, cb) => {
      try {
        leaveCurrent();
        const r = { code: newCode(), hostId: null, locked: false, started: false, startData: null, players: new Map() };
        rooms.set(r.code, r); const p = addPlayer(r, socket, d && d.name); r.hostId = p.id;
        socket.emit('room:joined', { ...summary(r, p.id), resumeToken: p.token, startData: null });
        ok(cb, summary(r, p.id));
      } catch (e) { fail(cb, 'Não foi possível criar a sala.'); }
    });

    socket.on('room:join', (d, cb) => {
      const code = String((d && d.code) || '').toUpperCase().trim(), r = rooms.get(code);
      if (!r) return fail(cb, 'Sala não encontrada.');
      if (r.locked) return fail(cb, 'A sala está bloqueada pelo anfitrião.');
      if (r.players.size >= MAX_PLAYERS) return fail(cb, 'Sala cheia.');
      leaveCurrent();
      const p = addPlayer(r, socket, d && d.name); emitPlayers(r); ok(cb, summary(r, p.id));
    });

    socket.on('room:resume', (d, cb) => {
      const r = d && rooms.get(String(d.code)); const p = r && r.players.get(String(d.playerId));
      if (!p || p.token !== d.resumeToken) return fail(cb, 'Sessão expirada.');
      clearTimeout(p.timer); p.connected = true; p.socket = socket; socket.data.pid = p.id; socket.data.code = r.code; socket.join(r.code);
      emitPlayers(r); ok(cb, summary(r, p.id));
    });

    socket.on('room:leave', () => leaveCurrent());

    socket.on('room:close', () => {
      const c = ctx(socket); if (!c || c.r.hostId !== c.p.id) return;
      socket.to(c.r.code).emit('room:closed', {});
      for (const p of c.r.players.values()) { try { p.socket.leave(c.r.code); } catch (e) { } p.socket.data.pid = null; p.socket.data.code = null; clearTimeout(p.timer); }
      rooms.delete(c.r.code);
    });

    socket.on('room:kick', (d, cb) => {
      const c = ctx(socket); if (!c || c.r.hostId !== c.p.id) return fail(cb, 'Somente o anfitrião pode expulsar.');
      const t = c.r.players.get(String(d && d.playerId)); if (!t || t.id === c.p.id) return fail(cb, 'Jogador não encontrado.');
      t.socket.emit('room:kicked', { message: 'Você foi removido da sala pelo anfitrião.' }); removePlayer(c.r, t.id); ok(cb, {});
    });

    socket.on('room:lock', (d, cb) => {
      const c = ctx(socket); if (!c || c.r.hostId !== c.p.id) return fail(cb, 'Somente o anfitrião pode bloquear.');
      c.r.locked = !!(d && d.locked); emitPlayers(c.r); ok(cb, { locked: c.r.locked });
    });

    socket.on('game:message', m => {
      const c = ctx(socket); if (!c || !m || typeof m !== 'object' || !allow()) return;
      let size = 0; try { size = JSON.stringify(m).length; } catch (e) { return; } if (size > 4000) return;
      if (m.t === 'go' && c.r.hostId === c.p.id) { c.r.started = true; c.r.startData = { d: m.d, code: m.code, found: Array.isArray(m.found) ? m.found : [] }; }
      const out = { ...m, u: c.p.id };
      // posição do jogador / Pipi são "voláteis": se a rede engasgar, descarta em vez de acumular atraso
      (m.t === 'p' || m.t === 'pi' ? socket.to(c.r.code).volatile : socket.to(c.r.code)).emit('game:message', out);
    });

    socket.on('chat:send', d => {
      const c = ctx(socket); if (!c || !allow()) return;
      const message = String((d && d.message) || '').slice(0, 120).trim(); if (!message) return;
      socket.to(c.r.code).emit('chat:message', { name: c.p.name, message });
    });

    socket.on('disconnect', () => {
      const c = ctx(socket); if (!c || c.p.socket !== socket) return;
      c.p.connected = false; clearTimeout(c.p.timer);
      c.p.timer = setTimeout(() => { const r = rooms.get(c.r.code); if (r && r.players.get(c.p.id) === c.p && !c.p.connected) removePlayer(r, c.p.id); }, graceMs);
    });
  });

  return { rooms };
}
module.exports = { attach, MAX_PLAYERS };
