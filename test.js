// Teste da lógica de salas com um "socket.io falso" (não precisa de internet).
const assert = require('assert'); const { attach } = require('./rooms');
class Sock { constructor(io) { this.io = io; this.data = {}; this.h = {}; this.rx = []; this.rooms = new Set(); this.id = Math.random(); }
  on(e, f) { this.h[e] = f; } emit(e, d) { this.rx.push([e, d]); }
  join(r) { this.rooms.add(r); } leave(r) { this.rooms.delete(r); }
  to(r) { return { volatile: this.vol(r), emit: (e, d) => this.io.deliver(r, e, d, this) }; } vol(r) { return { emit: (e, d) => this.io.deliver(r, e, d, this) }; }
  call(e, d) { let out; this.h[e](d, x => out = x); return out; } fire(e, d) { this.h[e] && this.h[e](d); }
  got(e) { return this.rx.filter(x => x[0] === e).map(x => x[1]); } }
class IO { constructor() { this.socks = []; } on(_, f) { this.conn = f; }
  connect() { const s = new Sock(this); this.socks.push(s); this.conn(s); return s; }
  deliver(r, e, d, except) { for (const s of this.socks) if (s !== except && s.rooms.has(r)) s.emit(e, d); }
  to(r) { return { emit: (e, d) => this.deliver(r, e, d, null) }; } }
(async () => {
  const io = new IO(), { rooms } = attach(io, { graceMs: 50 });
  const A = io.connect(), B = io.connect(), C = io.connect();
  const a = A.call('room:create', { name: 'Ana' }); assert(a.ok && a.role === 'host' && a.code.length === 5);
  assert.strictEqual(A.got('room:joined')[0].resumeToken.length, 32);
  const b = B.call('room:join', { code: a.code.toLowerCase(), name: 'Bia' }); assert(b.ok && b.role === 'guest' && b.players.length === 2);
  assert(A.got('room:players').pop().players.length === 2);
  // mensagens: vão para os outros, com u = id de quem mandou; nunca voltam ao remetente
  A.fire('game:message', { t: 'p', x: 1 }); assert.strictEqual(B.got('game:message')[0].u, a.playerId); assert.strictEqual(A.got('game:message').length, 0);
  // start guarda dados p/ quem entrar depois
  A.fire('game:message', { t: 'go', d: 'normal', code: '1234', found: [1] });
  const c = C.call('room:join', { code: a.code, name: 'Cid' }); assert(c.ok); assert.deepStrictEqual(C.got('room:joined')[0].startData, { d: 'normal', code: '1234', found: [1] });
  // chat
  B.fire('chat:send', { message: 'oi' }); assert.deepStrictEqual(A.got('chat:message')[0], { name: 'Bia', message: 'oi' }); assert.strictEqual(B.got('chat:message').length, 0);
  // bloqueio e sala cheia
  assert(!B.call('room:lock', { locked: true }).ok); assert(A.call('room:lock', { locked: true }).locked);
  const D = io.connect(); assert(/bloqueada/.test(D.call('room:join', { code: a.code }).error)); A.call('room:lock', { locked: false });
  assert(D.call('room:join', { code: a.code }).ok); const E = io.connect(); assert(/cheia/.test(E.call('room:join', { code: a.code }).error));
  assert(/não encontrada/.test(E.call('room:join', { code: 'ZZZZZ' }).error));
  // expulsar
  assert(D.call('room:kick', { playerId: a.playerId }).ok === false); assert(A.call('room:kick', { playerId: D.data.pid }).ok); assert(D.got('room:kicked').length === 1);
  // queda + retomada dentro da carência
  const tokB = B.got('room:joined')[0]; B.fire('disconnect'); const B2 = io.connect();
  const rs = B2.call('room:resume', { code: a.code, playerId: tokB.playerId, resumeToken: tokB.resumeToken }); assert(rs.ok && rs.role === 'guest');
  await new Promise(r => setTimeout(r, 120)); assert(rooms.get(a.code).players.has(tokB.playerId), 'retomou, não deve ser removido');
  assert(!B2.call('room:resume', { code: a.code, playerId: tokB.playerId, resumeToken: 'x' }).ok);
  // anfitrião cai e não volta -> migração para o mais antigo (Bia)
  A.fire('disconnect'); await new Promise(r => setTimeout(r, 120));
  assert.strictEqual(rooms.get(a.code).hostId, tokB.playerId); assert.strictEqual(B2.got('room:role').pop().role, 'host');
  assert(C.got('room:left').some(x => x.playerId === a.playerId));
  // fechar sala
  assert(B2.call('room:lock', { locked: false }).ok); B2.fire('room:close'); assert(C.got('room:closed').length === 1); assert(!rooms.has(a.code));
  // mensagem gigante / sem sala é ignorada
  const F = io.connect(); F.fire('game:message', { t: 'p' });
  console.log('OK: todos os testes passaram');
})().catch(e => { console.error('FALHOU', e); process.exit(1); });
