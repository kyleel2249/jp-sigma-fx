// Seeded synthetic daily series for tests. Not market data.
export function gaussian(seed) {
  let s = seed >>> 0;
  const u = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  return () => Math.sqrt(-2 * Math.log(u() + 1e-12)) * Math.cos(2 * Math.PI * u());
}
/** Weekday-only rows from a return generator gen(previousReturn, index). */
export function synth(n, gen, { start = Date.UTC(1990, 0, 1), p0 = 1.5 } = {}) {
  const rows = []; let p = p0; let prev = 0; let d = start;
  while (rows.length < n) {
    const day = new Date(d).getUTCDay();
    if (day !== 0 && day !== 6) { prev = gen(prev, rows.length); p *= Math.exp(prev); rows.push({ date: new Date(d).toISOString().slice(0, 10), close: Number(p.toFixed(6)) }); }
    d += 86_400_000;
  }
  return rows;
}
