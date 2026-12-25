export const BUCKETS = ['0-5', '6-10', '11+'];
export const bucketOf = r => (r <= 5 ? '0-5' : r <= 10 ? '6-10' : '11+');
export const points = (pick, runs) => {
  const d = Math.abs(BUCKETS.indexOf(pick) - BUCKETS.indexOf(bucketOf(runs)));
  return d === 0 ? 10 : d === 1 ? 3 : 0;
};
const fresh = (game, innings) => ({ game, innings, legal: 0, runs: 0, wickets: 0, striker: 1, other: 2, done: false });
const over = s => s.legal >= 120 || s.wickets >= 10;
// The only over open for predictions: the next one that has not started.
export function nextSlot(s) {
  if (!s) return { game: 1, innings: 1, over: 1 };
  if (s.done) return s.innings === 1 ? { game: s.game, innings: 2, over: 1 } : { game: s.game + 1, innings: 1, over: 1 };
  const n = s.over + 1;
  if (n <= 20) return { game: s.game, innings: s.innings, over: n };
  return nextSlot({ ...s, done: true });
}
export function bowl(prev, rand = Math.random) {
  const p = !prev ? fresh(1, 1) : !prev.done ? prev : prev.innings === 1 ? fresh(prev.game, 2) : fresh(prev.game + 1, 1);
  const s = { ...p };
  const team = s.innings === 1 ? 'Mumbai' : 'Chennai', opp = s.innings === 1 ? 'Chennai' : 'Mumbai';
  s.over = Math.floor(s.legal / 6) + 1;
  s.ballInOver = (s.legal % 6) + 1;
  s.batter = `${team} batter ${s.striker}`;
  s.bowler = `${opp} bowler ${((s.over - 1) % 5) + 1}`;
  const r = rand();
  s.extra = r < 0.05 ? (r < 0.025 ? 'wide' : 'no-ball') : null;
  s.wicket = !s.extra && r > 0.95;
  s.batRuns = s.extra || s.wicket ? 0 : [0, 0, 0, 1, 1, 1, 1, 2, 4, 6][Math.floor(rand() * 10)];
  s.ballRuns = s.batRuns + (s.extra ? 1 : 0);
  s.runs += s.ballRuns;
  if (!s.extra) s.legal++;
  if (s.wicket) { s.wickets++; s.striker = Math.max(s.striker, s.other) + 1; }
  if (s.batRuns % 2) [s.striker, s.other] = [s.other, s.striker];
  const overEnd = !s.extra && s.legal % 6 === 0;
  if (overEnd) [s.striker, s.other] = [s.other, s.striker];
  s.done = over(s);
  s.overEnd = overEnd || s.done;
  s.overs = `${Math.floor(s.legal / 6)}.${s.legal % 6}`;
  s.runRate = s.legal ? +(s.runs * 6 / s.legal).toFixed(2) : 0;
  return s;
}
