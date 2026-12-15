// Offline backtest / parameter sweep of strategy.ts on a kit's dev window,
// using tools/sim.ts (a local port of the kit's replay market model; the
// grader's own engine is what scores).
//
//   node tools/backtest.ts <kit dir> ['{"stakeFrac":0.5}'] [--trips]
//   node tools/backtest.ts <kit dir> --sweep '<base json>' '<grid json>' [top]
//
// Sweep ranks by mean net PnL over several failed-tx draws and also prints
// the net without the best one/two round trips, so a setting that only wins
// through one lucky coin stands out.

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate, type Dataset } from './sim.ts';

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/backtest.ts <kit dir> [params json] [--trips]');
  console.error("       node tools/backtest.ts <kit dir> --sweep '<base json>' '<grid json>' [top]");
  process.exit(2);
}
const ds: Dataset = loadDataset(kit);
const hello = makeHello(phaseSeed('u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815', 'dev', ds.sha256));
const sol = (x: bigint) => (Number(x) / 1e9).toFixed(6);

if (process.argv[3] === '--sweep') {
  const base = { ...DEFAULT_PARAMS, ...(JSON.parse(process.argv[4] ?? '{}') as Partial<Params>) };
  const grid = JSON.parse(process.argv[5] ?? '{}') as Record<string, unknown[]>;
  const top = Number(process.argv[6] ?? 25);
  const keys = Object.keys(grid);
  let combos: Record<string, unknown>[] = [{}];
  for (const k of keys) {
    const next: Record<string, unknown>[] = [];
    for (const c of combos) for (const v of grid[k]!) next.push({ ...c, [k]: v });
    combos = next;
  }
  const FAIL_KEYS = [11n, 22n];
  const rows = [];
  for (const c of combos) {
    let sum = 0;
    let worst = Infinity;
    let exBest = 0;
    let ex2 = 0;
    let fills = Infinity;
    let coins = Infinity;
    let dd = 0;
    let trips = 0;
    let wins = 0;
    for (const failKey of FAIL_KEYS) {
      const r = simulate(ds, hello, createStrategy({ ...base, ...c } as Params), { failKey });
      const pnl = r.trips.map((t) => Number(t.pnl) / 1e9).sort((a, b) => b - a);
      const net = Number(r.netPnl) / 1e9;
      sum += net;
      worst = Math.min(worst, net);
      exBest += (net - (pnl[0] ?? 0)) / FAIL_KEYS.length;
      ex2 += (net - (pnl[0] ?? 0) - (pnl[1] ?? 0)) / FAIL_KEYS.length;
      fills = Math.min(fills, r.fills);
      coins = Math.min(coins, r.mints);
      dd = Math.max(dd, r.maxDrawdown);
      trips = r.trips.length;
      wins = r.trips.filter((t) => t.pnl > 0n).length;
    }
    rows.push({ c, net: sum / FAIL_KEYS.length, worst, exBest, ex2, fills, coins, dd, trips, wins });
  }
  rows.sort((a, b) => b.net - a.net);
  for (const r of rows.slice(0, top)) {
    console.log(
      `mean ${r.net.toFixed(3)} worst ${r.worst.toFixed(3)} exBest ${r.exBest.toFixed(3)} ex2 ${r.ex2.toFixed(3)} ` +
        `fills ${r.fills} coins ${r.coins} trips ${r.trips} wins ${r.wins} dd ${r.dd.toFixed(3)} ${JSON.stringify(r.c)}`,
    );
  }
} else {
  const overrides =
    process.argv[3] !== undefined && process.argv[3].startsWith('{')
      ? (JSON.parse(process.argv[3]) as Partial<Params>)
      : {};
  const params = { ...DEFAULT_PARAMS, ...overrides };
  const r = simulate(ds, hello, createStrategy(params));
  console.log(
    `net ${sol(r.netPnl)} SOL  fills ${r.fills}  coins ${r.mints}  trips ${r.trips.length}  ` +
      `wins ${r.trips.filter((t) => t.pnl > 0n).length}  dd ${r.maxDrawdown.toFixed(4)}  ` +
      `rejected ${r.rejected} ${JSON.stringify(r.rejectReasons)}  failed ${r.failed}`,
  );
  const noFail = simulate(ds, hello, createStrategy(params), { failKey: null });
  const twoX = simulate(ds, hello, createStrategy(params), { feeMultiplier: 2n });
  console.log(`without failed txs ${sol(noFail.netPnl)}  at 2x fees ${sol(twoX.netPnl)}`);
  if (process.argv.includes('--trips')) {
    for (const t of r.trips) console.log(t.mint, t.open, t.close - t.open, sol(t.pnl));
  }
}
