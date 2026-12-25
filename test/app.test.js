import { test } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { points, bowl, nextSlot } from '../logic.js';
const URL_ = process.env.BASE_URL;

test('scoring', () => { assert.equal(points('0-5', 4), 10); assert.equal(points('6-10', 4), 3); assert.equal(points('11+', 4), 0); });
test('wides do not count as legal balls', () => { const b = bowl(null, () => 0.01); assert.equal(b.legal, 0); assert.equal(b.runs, 1); assert.equal(nextSlot(b).over, 2); });
test('health contract', { skip: !URL_ }, async () => assert.deepEqual(await (await fetch(URL_ + '/api/health')).json(), { status: 'ok' }));
test('50 clients get replay and live balls in order', { skip: !URL_, timeout: 20000 }, async () => {
  const { matches } = await (await fetch(URL_ + '/api/matches')).json();
  const since = Math.max(0, matches[0].seq - 5);
  await Promise.all(Array.from({ length: 50 }, () => new Promise((done, fail) => {
    const ws = new WebSocket(`${URL_.replace('http', 'ws')}/ws?matchId=demo&since=${since}`);
    let expected = since + 1;
    ws.on('error', fail);
    ws.on('message', raw => {
      const m = JSON.parse(raw);
      if (m.type !== 'ball') return;
      try { assert.equal(m.seq, expected++); } catch (e) { return fail(e); }
      if (expected > since + 9) { ws.close(); done(); }
    });
  })));
});
