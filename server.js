const http = require('http'), fs = require('fs'), path = require('path');
const { WebSocketServer } = require('ws');
const ROOT = __dirname;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.ttf': 'font/ttf', '.apk': 'application/vnd.android.package-archive', '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json' };
const HIDDEN = new Set(['server.js', 'package.json', 'package-lock.json']);
const server = http.createServer((req, res) => {
  let u = decodeURIComponent((req.url || '/').split('?')[0]);
  if (u === '/') u = '/index.html';
  const f = path.join(ROOT, path.normalize(u));
  if (!f.startsWith(ROOT) || HIDDEN.has(path.basename(f)) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('not found'); }
  const ext = path.extname(f).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': (ext === '.html' || u === '/sw.js') ? 'no-cache' : 'public, max-age=3600' });
  fs.createReadStream(f).pipe(res);
});
const wss = new WebSocketServer({ server });

// ---------- game rules ----------
const N = +process.env.BOARD_N || 39; // last square (the oasis)
const BOOST = new Set([4, 12, 21, 29]);   // +3
const TRAP = new Set([8, 16, 25, 33]);    // -3
const SEQ = [2, 4, 1, 5, 3];              // kept for reference only
const rndCard = () => 1 + R(5);            // random card 1..5 for every draw
const BOT_NAMES = ['سلمى', 'يوسف', 'نور', 'كريم', 'هنا', 'عمر', 'مريم', 'آدم', 'ليلى', 'زياد'];
const R = n => Math.floor(Math.random() * n);
const rooms = new Map();
const CODE_CH = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
function makeCode() { let c; do { c = Array.from({ length: 4 }, () => CODE_CH[R(CODE_CH.length)]).join(''); } while (rooms.has(c)); return c; }
const send = (ws, o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
const broadcast = (room, o) => { for (const p of room.players) send(p.ws, o); };
const pub = room => ({ mode: room.mode, players: room.players.map(p => ({ id: p.id, name: p.name, skin: p.skin, color: p.color, team: p.team, done: !!p.done, pos: p.pos, hand: p.hand, bot: p.bot, away: !!p.away, connected: p.bot || !!p.ws })), turn: room.turn });
const lobbyMsg = room => ({ t: 'lobby', code: room.code, host: room.host, size: room.size, mode: room.mode, players: room.players.map(p => ({ id: p.id, name: p.name, color: p.color, team: p.team, bot: p.bot, connected: p.bot || !!p.ws })) });
function colorsFor(size) { return size === 2 ? [0, 2] : size === 3 ? [0, 1, 2] : [0, 1, 2, 3]; }
function after(room, ms, fn) { const tok = room.tok; setTimeout(() => { if (room.tok === tok && rooms.get(room.code) === room) fn(); }, ms); }

const SKINS = ['⭐', '🌴', '🐪', '🚀', '👑', '🦅', '🔥'];
function newPlayer(name, ws, bot, skin) { return { skin: SKINS.includes(skin) ? skin : '', id: 'p' + Math.random().toString(36).slice(2, 10), name, ws, bot: !!bot, pos: 0, hand: [], nxt: 0, idle: 0, away: false, color: 0, team: 0, done: false }; }
function makeRoom(size, mode) {
  const team = mode === 'team';
  const room = { code: makeCode(), players: [], host: null, size: team ? 4 : size, mode: team ? 'team' : 'ffa', phase: 'lobby', turn: 0, tok: 0, stage: 'idle', timer: null };
  rooms.set(room.code, room); return room;
}
function resetPlayer(p) { p.pos = 0; p.nxt = 0; p.hand = [rndCard(), rndCard(), rndCard()]; p.idle = 0; p.away = false; }
function startGame(room) {
  const humans = room.players.filter(p => !p.bot);
  room.size = Math.max(room.size, Math.min(4, humans.length));
  const names = BOT_NAMES.slice().sort(() => Math.random() - .5);
  while (room.players.length < room.size) room.players.push(newPlayer(names.pop(), null, true));
  const cols = colorsFor(room.size);
  const teamMode = room.mode === 'team';
  room.players.forEach((p, i) => { p.team = teamMode ? (i % 2) : i; p.color = teamMode ? (p.team === 0 ? 0 : 2) : cols[i]; p.done = false; resetPlayer(p); });
  room.phase = 'play'; room.turn = 0; room.tok++;
  broadcast(room, { t: 'start', state: pub(room), code: room.code });
  after(room, 1500, () => beginTurn(room));
}
const cur = room => room.players[room.turn];
function beginTurn(room) {
  room.tok++; room.stage = 'play';
  const p = cur(room);
  broadcast(room, { t: 'turn', idx: room.turn, state: pub(room) });
  if (p.bot || p.away || !p.ws) after(room, 800 + R(600), () => botPlay(room, p));
  else after(room, 15000, () => { p.idle++; if (p.idle >= 3) p.away = true; play(room, p, 1); });
}
function landing(pos) { // effect of landing on a square
  if (BOOST.has(pos)) return { fx: 'boost', to2: Math.min(N, pos + 3) };
  if (TRAP.has(pos)) return { fx: 'trap', to2: Math.max(0, pos - 3) };
  return { fx: null, to2: pos };
}
function simulate(room, p, card) {
  const to = Math.min(N, p.pos + card);
  const e = landing(to);
  const fin = e.to2;
  const victim = fin < N && fin > 0 ? room.players.find(o => o !== p && o.pos === fin) : null;
  return { to, fx: e.fx, fin, victim };
}
function botPlay(room, p) {
  if (room.stage !== 'play' || cur(room) !== p) return;
  let best = 0, bs = -1e9;
  p.hand.forEach((c, k) => {
    const s = simulate(room, p, c);
    let sc = s.fin * 2;
    if (s.fx === 'boost') sc += 3; if (s.fx === 'trap') sc -= 6;
    if (s.victim) sc += 4 + s.victim.pos * 0.3;
    for (const o of room.players) if (o !== p && o.hand.some(h => Math.min(N, o.pos + h) === s.fin) && s.fin < N) sc -= 3;
    if (s.fin >= N) sc += 100;
    sc += Math.random() * 0.5;
    if (sc > bs) { bs = sc; best = k; }
  });
  play(room, p, best);
}
function play(room, p, k) {
  if (room.stage !== 'play' || cur(room) !== p || !(k >= 0 && k < 3)) return;
  room.stage = 'busy'; room.tok++;
  const card = p.hand[k];
  p.hand[k] = rndCard(); p.nxt++;
  const from = p.pos;
  const s = simulate(room, p, card);
  p.pos = s.to;
  broadcast(room, { t: 'moved', idx: room.turn, card, slot: k, from, to: s.to, state: pub(room) });
  let dur = Math.max(700, (s.to - from) * 200 + 400);
  if (s.to >= N) return after(room, dur, () => win(room, p));
  after(room, dur, () => {
    const eff = () => {
      if (p.pos >= N) return win(room, p);
      const victim = p.pos > 0 ? room.players.find(o => o !== p && o.pos === p.pos) : null;
      if (victim) {
        const vf = victim.pos; victim.pos = Math.max(0, victim.pos - 2);
        broadcast(room, { t: 'bump', idx: room.turn, victim: room.players.indexOf(victim), from: vf, to: victim.pos, state: pub(room) });
        return after(room, 1300, () => nextTurnFn(room));
      }
      nextTurnFn(room);
    };
    if (s.fx) {
      const ef = p.pos; p.pos = s.fin;
      broadcast(room, { t: 'effect', idx: room.turn, kind: s.fx, from: ef, to: s.fin, state: pub(room) });
      return after(room, 1100, eff);
    }
    eff();
  });
}
function nextTurnFn(room) {
  let n = room.turn;
  for (let k = 0; k < room.players.length; k++) {
    n = (n + 1) % room.players.length;
    if (!(room.mode === 'team' && room.players[n].done)) break;
  }
  room.turn = n; beginTurn(room);
}
function win(room, p) {
  if (room.mode === 'team') {
    p.done = true;
    const mate = room.players.find(o => o !== p && o.team === p.team);
    if (mate && !mate.done) {
      broadcast(room, { t: 'home', idx: room.players.indexOf(p), team: p.team, state: pub(room) });
      return nextTurnFn(room);
    }
    room.phase = 'end'; room.stage = 'idle'; room.tok++;
    const w = room.players.findIndex(o => o.team === p.team);
    broadcast(room, { t: 'end', winner: w, team: p.team, state: pub(room) });
    return;
  }
  room.phase = 'end'; room.stage = 'idle'; room.tok++;
  broadcast(room, { t: 'end', winner: room.players.indexOf(p), state: pub(room) });
}

// ---------- quick match queue ----------
const queue = [];
const QM_FILL_MS = 12000;
function qSend() { const now = Date.now(); for (const e of queue) send(e.ws, { t: 'queue', n: queue.length, waited: Math.floor((now - e.since) / 1000), fill: Math.round(QM_FILL_MS / 1000) }); }
setInterval(() => {
  if (!queue.length) return;
  const now = Date.now();
  if (queue.length >= 4 || now - queue[0].since >= QM_FILL_MS) {
    const grp = queue.splice(0, 4);
    const room = makeRoom(4); room.quick = true;
    for (const e of grp) { const p = joinRoom(e.ws, room, e.name, e.skin); }
    startGame(room);
  } else qSend();
}, 1000);
// ---------- connections ----------
function joinRoom(ws, room, name, skin) {
  const p = newPlayer(name, ws, false, skin);
  const taken = new Set(room.players.map(x => x.color));
  p.color = [0, 1, 2, 3].find(c => !taken.has(c));
  room.players.push(p);
  if (room.mode === 'team') { p.team = (room.players.length - 1) % 2; p.color = p.team === 0 ? 0 : 2; }
  if (!room.host) room.host = p.id;
  ws._room = room; ws._pid = p.id;
  send(ws, { t: 'joined', you: p.id, code: room.code, host: room.host, phase: room.phase, quick: !!room.quick, mode: room.mode });
  if (!room.quick) broadcast(room, lobbyMsg(room));
  return p;
}
function cleanName(n) { return String(n || 'لاعب').replace(/[<>&"]/g, '').trim().slice(0, 14) || 'لاعب'; }
wss.on('connection', ws => {
  ws.on('message', raw => {
    try {
      const m = JSON.parse(raw);
      const room = ws._room;
      if (m.t === 'create') {
        const mode = m.mode === 'team' ? 'team' : 'ffa';
        const size = mode === 'team' ? 4 : ([2, 3, 4].includes(+m.size) ? +m.size : 4);
        const r = makeRoom(size, mode); joinRoom(ws, r, cleanName(m.name), m.skin);
        if (m.solo) startGame(r);
      } else if (m.t === 'join') {
        const r = rooms.get(String(m.code || '').toUpperCase().trim());
        if (!r) return send(ws, { t: 'err', msg: 'الكود ده مش موجود' });
        if (r.phase !== 'lobby') return send(ws, { t: 'err', msg: 'الغرفة دي بدأت خلاص' });
        if (r.players.filter(p => !p.bot).length >= 4) return send(ws, { t: 'err', msg: 'الغرفة مليانة' });
        joinRoom(ws, r, cleanName(m.name), m.skin);
      } else if (m.t === 'quick') {
        if (!queue.some(e => e.ws === ws)) queue.push({ ws, name: cleanName(m.name), skin: m.skin, since: Date.now() });
        qSend();
      } else if (m.t === 'unqueue') {
        const qi = queue.findIndex(e => e.ws === ws); if (qi >= 0) queue.splice(qi, 1);
      } else if (m.t === 'rejoin') {
        const r = rooms.get(String(m.code || ''));
        const p = r && r.players.find(x => x.id === m.pid);
        if (!p) return send(ws, { t: 'gone' });
        p.ws = ws; p.away = false; p.idle = 0; ws._room = r; ws._pid = p.id;
        send(ws, { t: 'joined', you: p.id, code: r.code, host: r.host, phase: r.phase, mode: r.mode });
        if (r.phase === 'lobby') broadcast(r, lobbyMsg(r)); else send(ws, { t: r.phase === 'end' ? 'snap' : 'snap', state: pub(r), phase: r.phase });
      } else if (!room) return;
      else if (m.t === 'size') { if (ws._pid === room.host && room.phase === 'lobby') { room.size = Math.max(Math.min(4, room.players.length), [2, 3, 4].includes(+m.n) ? +m.n : room.size); broadcast(room, lobbyMsg(room)); } }
      else if (m.t === 'start') { if (ws._pid === room.host && room.phase === 'lobby') startGame(room); }
      else if (m.t === 'play') { const p = room.players.find(x => x.id === ws._pid); if (p) { p.idle = 0; play(room, p, +m.slot); } }
      else if (m.t === 'rematch') { if (room.phase === 'end') { startGame(room); } }
    } catch (e) { console.error(e); }
  });
  ws.on('close', () => {
    const qi = queue.findIndex(e => e.ws === ws); if (qi >= 0) queue.splice(qi, 1);
    const room = ws._room; if (!room) return;
    const p = room.players.find(x => x.id === ws._pid); if (!p || p.ws !== ws) return;
    p.ws = null;
    if (room.phase === 'lobby') {
      room.players = room.players.filter(x => x !== p);
      if (room.host === p.id) { const h = room.players.find(x => !x.bot); room.host = h ? h.id : null; }
      if (!room.players.length) rooms.delete(room.code); else broadcast(room, lobbyMsg(room));
    } else {
      p.away = true;
      if (room.players.every(x => x.bot || !x.ws)) setTimeout(() => { if (room.players.every(x => x.bot || !x.ws)) { room.tok++; rooms.delete(room.code); } }, 120000);
      else if (room.stage === 'play' && cur(room) === p) botPlay(room, p);
    }
  });
});
setInterval(() => { for (const ws of wss.clients) if (ws.readyState === 1) ws.ping(); }, 25000);
server.listen(process.env.PORT || 3000, () => console.log('up'));
