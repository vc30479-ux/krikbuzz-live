import express from 'express';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { BUCKETS, points, nextSlot, bowl } from './logic.js';
import * as ai from './ai.js';

const { DATABASE_URL, JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD, PORT = 3000 } = process.env;
if (!DATABASE_URL || !JWT_SECRET) throw new Error('Set DATABASE_URL and JWT_SECRET');
const db = new pg.Pool({ connectionString: DATABASE_URL });
const q = async (sql, args) => (await db.query(sql, args)).rows;
await q(`
create table if not exists users(id serial primary key, email text unique not null, hash text not null, name text not null, role text not null default 'fan');
create table if not exists balls(seq int primary key, game int not null, data jsonb not null);
create table if not exists predictions(user_id int references users, game int, innings int, over int, bucket text, points int, primary key(user_id,game,innings,over));
create table if not exists chat(id serial primary key, user_id int references users, name text, text text, at timestamptz default now());`);
if (ADMIN_EMAIL && ADMIN_PASSWORD)
  await q(`insert into users(email,hash,name,role) values($1,$2,'Admin','admin') on conflict do nothing`,
    [ADMIN_EMAIL.toLowerCase(), await bcrypt.hash(ADMIN_PASSWORD, 10)]);

let last = (await q('select data from balls order by seq desc limit 1'))[0]?.data ?? null;
const app = express();
app.use(express.json({ limit: '4kb' }), express.static('public'));
const server = createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
const send = (ws, m) => {
  if (ws.queue) ws.queue.push(m);
  else if (ws.readyState === 1) ws.send(JSON.stringify(m));
};
const broadcast = m => wss.clients.forEach(ws => send(ws, m));

wss.on('connection', async (ws, req) => {
  const p = new URL(req.url, 'http://x').searchParams;
  if (p.get('matchId') !== 'demo') return ws.close(1008, 'unknown match');
  ws.queue = []; // hold live messages until the replay has been sent
  let sent = Math.max(0, parseInt(p.get('since')) || 0);
  try {
    const rows = await q('select data from balls where seq>$1 order by seq', [sent]);
    const queued = ws.queue; ws.queue = null;
    for (const { data } of rows) { send(ws, data); sent = data.seq; }
    queued.filter(m => m.type !== 'ball' || m.seq > sent).forEach(m => send(ws, m));
  } catch { ws.close(1011); }
});

let chain = Promise.resolve();
const deliver = () => (chain = chain.catch(() => {}).then(async () => {
  const prev = last;
  const ball = { ...bowl(prev), type: 'ball', seq: (prev?.seq ?? 0) + 1 };
  delete ball.commentary;
  last = ball; // locks predictions before any await
  try { await q('insert into balls values($1,$2,$3)', [ball.seq, ball.game, ball]); }
  catch (e) { last = prev; throw e; }
  broadcast(ball);
  comment(ball).catch(console.error);
  if (ball.overEnd) await score(ball);
  if (prev && prev.game !== ball.game) await q('delete from balls where game < $1', [ball.game - 20]);
  return ball;
}));
async function comment(b) {
  const text = wss.clients.size ? await ai.commentary(b) : `${b.bowler} to ${b.batter}.`;
  await q(`update balls set data = data || jsonb_build_object('commentary',$2::text) where seq=$1`, [b.seq, text]);
  broadcast({ type: 'commentary', seq: b.seq, text });
}
async function score(b) {
  const [{ runs }] = await q(`select coalesce(sum((data->>'ballRuns')::int),0)::int runs from balls
    where game=$1 and (data->>'innings')::int=$2 and (data->>'over')::int=$3`, [b.game, b.innings, b.over]);
  for (const bucket of BUCKETS)
    await q('update predictions set points=$1 where game=$2 and innings=$3 and over=$4 and bucket=$5',
      [points(bucket, runs), b.game, b.innings, b.over, bucket]);
  broadcast({ type: 'leaderboard' });
}

const token = u => ({ token: jwt.sign({ id: u.id, name: u.name, role: u.role }, JWT_SECRET, { expiresIn: '7d' }),
  user: { id: u.id, email: u.email, name: u.name, role: u.role } });
const fail = (res, code, error) => res.status(code).json({ error });
const auth = (req, res, next) => {
  try { req.user = jwt.verify(req.get('authorization')?.slice(7), JWT_SECRET); next(); }
  catch { fail(res, 401, 'Log in to continue'); }
};
app.get('/api/health', (req, res) => res.json({ status: 'ok' }));
app.post('/api/auth/signup', async (req, res) => {
  const { email, password, name } = req.body ?? {};
  if (!/^\S+@\S+\.\S+$/.test(email) || typeof password !== 'string' || password.length < 6 || !String(name ?? '').trim())
    return fail(res, 400, 'Enter a name, a valid email and a password of 6+ characters');
  const [u] = await q('insert into users(email,hash,name) values($1,$2,$3) on conflict do nothing returning *',
    [email.toLowerCase(), await bcrypt.hash(password, 10), String(name).trim().slice(0, 30)]);
  u ? res.status(201).json(token(u)) : fail(res, 409, 'That email is already registered');
});
app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body ?? {};
  const [u] = await q('select * from users where email=$1', [String(email).toLowerCase()]);
  u && await bcrypt.compare(String(password), u.hash) ? res.json(token(u)) : fail(res, 401, 'Wrong email or password');
});
app.get('/api/matches', (req, res) => res.json({ matches: [{ id: 'demo', teams: ['Mumbai', 'Chennai'], status: 'live', seq: last?.seq ?? 0, next: nextSlot(last) }] }));
app.param('id', (req, res, next, id) => (id === 'demo' ? next() : fail(res, 404, 'No such match')));
app.get('/api/matches/:id/balls', async (req, res) =>
  res.json({ balls: (await q('select data from balls where seq>$1 order by seq', [parseInt(req.query.since) || 0])).map(r => r.data) }));
app.post('/api/matches/:id/predictions', auth, async (req, res) => {
  const { innings, over, bucket } = req.body ?? {};
  const n = nextSlot(last);
  if (!BUCKETS.includes(bucket)) return fail(res, 400, 'Bucket must be 0-5, 6-10 or 11+');
  if (innings !== n.innings || over !== n.over) return fail(res, 409, `Locked. Open now: innings ${n.innings}, over ${n.over}`);
  const rows = await q('insert into predictions values($1,$2,$3,$4,$5) on conflict do nothing returning *', [req.user.id, n.game, innings, over, bucket]);
  rows.length ? res.status(201).json({ prediction: rows[0] }) : fail(res, 409, 'You already predicted this over');
});
app.get('/api/matches/:id/leaderboard', async (req, res) => res.json({ leaderboard: await q(
  `select u.name, sum(p.points)::int points from predictions p join users u on u.id=p.user_id where p.points is not null group by u.id order by points desc, u.name limit 20`) }));
app.get('/api/matches/:id/chat', async (req, res) => res.json({ messages: (await q('select name,text from chat order by id desc limit 50')).reverse() }));
const hits = new Map();
const limited = (key, max) => {
  const now = Date.now(), recent = (hits.get(key) || []).filter(t => now - t < 10000);
  if (recent.length >= max) return true;
  hits.set(key, [...recent, now]); return false;
};
app.post('/api/matches/:id/chat', auth, async (req, res) => {
  const text = String(req.body?.text ?? '').trim();
  if (!text || text.length > 200) return fail(res, 400, 'Write 1 to 200 characters');
  if (limited('chat' + req.user.id, 5)) return fail(res, 429, 'Slow down: 5 messages per 10 seconds');
  if (await ai.abusive(text)) return fail(res, 422, 'Message blocked as abusive');
  await q('insert into chat(user_id,name,text) values($1,$2,$3)', [req.user.id, req.user.name, text]);
  broadcast({ type: 'chat', name: req.user.name, text });
  res.status(201).json({ ok: true });
});
const top = async (field, where, game) => {
  const rows = await q(`select data->>'${field}' name, sum(${where})::int n from balls where game=$1 group by 1 order by n desc`, [game]);
  return rows[0]?.n ? { names: rows.filter(r => r.n === rows[0].n).map(r => r.name).join(', '), n: rows[0].n } : null;
};
app.post('/api/matches/:id/ask', auth, async (req, res) => {
  const question = String(req.body?.question ?? '').slice(0, 200);
  if (limited('ask' + req.user.id, 3)) return fail(res, 429, 'Wait a few seconds before asking again');
  const kind = await ai.intent(question), b = last;
  let answer = "I can't answer that from the match data. Ask about the score, top scorer, top wicket taker, fours or sixes.";
  if (b && kind === 'score') answer = `Innings ${b.innings}: ${b.runs}/${b.wickets} in ${b.overs} overs, run rate ${b.runRate}.`;
  if (b && kind === 'top_scorer') { const t = await top('batter', `(data->>'batRuns')::int`, b.game); answer = t ? `Top scorer this match: ${t.names} with ${t.n} runs.` : 'No runs off the bat yet.'; }
  if (b && kind === 'top_wicket_taker') { const t = await top('bowler', `((data->>'wicket')::boolean)::int`, b.game); answer = t ? `Most wickets this match: ${t.names} with ${t.n}.` : 'No wickets yet.'; }
  if (b && (kind === 'fours' || kind === 'sixes')) {
    const [{ n }] = await q(`select count(*)::int n from balls where game=$1 and data->>'batRuns'=$2`, [b.game, kind === 'fours' ? '4' : '6']);
    answer = `${n} ${kind} so far this match.`;
  }
  res.json({ answer });
});
app.post('/api/matches/:id/simulate', auth, async (req, res) =>
  req.user.role === 'admin' ? res.json({ ball: await deliver() }) : fail(res, 403, 'Admins only'));
app.use((err, req, res, next) => { console.error(err); fail(res, err.status || 500, 'Request failed'); });
server.listen(PORT, () => console.log('listening on ' + PORT));
setInterval(() => deliver().catch(console.error), 2500);
