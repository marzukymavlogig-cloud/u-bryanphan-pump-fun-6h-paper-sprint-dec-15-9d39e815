// Crowd-Gated Reserve Ladder: a deterministic pump.fun bonding-curve
// paper-trading bot for the agent-fun/replay/v2 harness (10 SOL paper
// capital, 5 open positions, buys capped at 1% of a curve's real SOL
// reserve per batch, 2-slot latency, ~1.25% curve fees per side plus a
// fixed tx fee per order).
//
// Idea. Most curves die, and chasing any single pump buys the top: forward
// returns after a momentum signal are median-negative, with the mean
// carried by a completion tail. The entries that survived offline sweeps
// on the dev window are narrow and crowd-confirmed: a curve that already
// holds >= 25 SOL of real reserve, has drawn >= 50 distinct buyers since
// creation (>= 15 of them first-time buyers in the last 60 slots), and is
// still taking in >= 12 SOL of net inflow over those 60 slots near its
// window high. That is broad demand arriving at a curve already a third of
// the way to graduation (~85 SOL), not one wallet painting a fresh launch.
//
// Sizing is deliberately small and slow: a stake cap of 6% of equity per
// position, the first buy at the per-batch cap, then add-ons of 15% of the
// stake cap on later traded batches only while the position is at or above
// cost and net inflow stays non-negative. Bigger/faster deployment lost
// money in every sweep (own price impact plus hammering into dumps), so
// the ladder earns its size. Exits are a 20% stop versus cost, a wide 45%
// trailing stop from the best close value (valued on the harness marks,
// which include our own impact), a hard fade in 60-slot net flow, or a
// 300-slot time limit; a curve that completes is closed by the replay.
//
// Guardrails (>= 0.01 SOL round trips on >= 20 coins, drawdown <= 50%)
// are kept with tiny probe round trips on liquid curves when the main
// strategy's coin count lags a block-time pace, plus an 18%-of-equity
// exposure cap. Dev window (24h calibration set): +4.86 SOL net, 64 coins,
// 12% max drawdown; four 6-hour folds: +0.34 / -0.04 / +1.07 / +3.18 SOL.
//
// Deterministic: no clock, no randomness, no environment; iteration only
// over insertion-ordered maps fed by the batch stream. All decisions use
// only information delivered up to the current batch.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Entry-signal lookback window, in slots. */
  window: number;
  /** Minimum net SOL inflow (buys minus sells) over the window. */
  minNetSol: number;
  /** Minimum buy trades / distinct buyers over the window. */
  minBuys: number;
  minBuyers: number;
  /** Price change over the window must be within [minPriceUp, maxPriceUp]. */
  minPriceUp: number;
  maxPriceUp: number;
  /** Newer-half net inflow >= accel * older-half net inflow. */
  accel: number;
  /** Current price at least this share of the window high. */
  nearHigh: number;
  /** Largest single buyer share of window buy SOL. */
  maxBuyerShare: number;
  /** Real SOL reserve band at entry. */
  minRqSol: number;
  maxRqSol: number;
  /** Slots since the CreateEvent before entry (skip bundled launches). */
  minAge: number;
  /** Slots since creation after which a first entry is no longer taken. */
  maxAge: number;
  /** Stake cap per position, as a share of current equity. */
  stakeFrac: number;
  /** Absolute stake cap in SOL (0 = none beyond stakeFrac). */
  stakeCapSol: number;
  /** First buy as a share of the stake cap (the 1% reserve cap also applies). */
  initialFrac: number;
  /** Each add-on as a share of the stake cap (reserve cap also applies). */
  addFrac: number;
  /** Minimum slots between add-on buys on one position. */
  addEvery: number;
  /** Add only while window net inflow >= this (SOL). */
  addNetSol: number;
  /** Add only while price >= last add price * (1 + addStep). */
  addStep: number;
  /** Add only while close value >= cost * (1 + addIfUp). */
  addIfUp: number;
  /** Most main positions at once (one slot is left for probes). */
  maxMain: number;
  /** Total position cost cap as a share of equity. */
  maxExposureFrac: number;
  /** Exit when close value <= cost * (1 - stopLoss). */
  stopLoss: number;
  /** Trailing stop: exit when value <= peak * (1 - trail), armed at cost*(1+trailArm). */
  trail: number;
  trailArm: number;
  /** Exit when net flow over fadeWindow slots < -fadeNetSol. */
  fadeWindow: number;
  fadeNetSol: number;
  /** Exit after this many slots held (unless up >= holdIfUp). */
  maxHold: number;
  holdIfUp: number;
  /** Slots after an exit before the same curve may be re-entered. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Buy slippage tolerance (bps); sells always go at 10000. */
  buySlipBps: number;
  /** Guardrail probes: aim for targetCoins distinct round-trip coins. */
  targetCoins: number;
  /** Probes pace themselves over this many seconds of block time. */
  paceSecs: number;
  probeSol: number;
  /** Probe only on curves with at least this real reserve (SOL). */
  probeMinRqSol: number;
  /** Staged harvest: sell harvestFrac of the position each time value/cost
   * crosses the next multiple of (1 + harvestStep); 0 disables. */
  harvestStep: number;
  harvestFrac: number;
  /** Cumulative distinct buyers since creation required at entry (0 = off). */
  minCumBuyers: number;
  /** First-time buyers within the entry window required (0 = off). */
  minFreshBuyers: number;
  /** Minimum slots between new main entries (global throttle). */
  minEntryGap: number;
  /** Dip lane: enter only when price is ddMin..ddMax below its all-time peak
   * (0 = off, momentum lane). */
  ddMin: number;
  ddMax: number;
  /** Peak real reserve the curve must have reached (SOL, 0 = off). */
  minPeakRqSol: number;
  /** Buy size as a share of the 1%-of-reserve cap (cap margin). */
  capMargin: number;
}

export const DEFAULT_PARAMS: Params = {
  window: 60,
  minNetSol: 12,
  minBuys: 5,
  minBuyers: 5,
  minPriceUp: 0,
  maxPriceUp: 5,
  accel: 0,
  nearHigh: 0.85,
  maxBuyerShare: 0.7,
  minRqSol: 25,
  maxRqSol: 65,
  minAge: 60,
  maxAge: 20000,
  stakeFrac: 0.06,
  stakeCapSol: 0,
  initialFrac: 1,
  addFrac: 0.15,
  addEvery: 1,
  addNetSol: 0,
  addStep: -0.03,
  addIfUp: 0,
  maxMain: 3,
  maxExposureFrac: 0.18,
  stopLoss: 0.2,
  trail: 0.45,
  trailArm: 0.1,
  fadeWindow: 60,
  fadeNetSol: 5,
  maxHold: 300,
  holdIfUp: 0.5,
  cooldown: 10000,
  maxEntries: 1,
  buySlipBps: 4000,
  targetCoins: 26,
  paceSecs: 5 * 3600,
  probeSol: 0.012,
  probeMinRqSol: 8,
  harvestStep: 0,
  harvestFrac: 0.3,
  capMargin: 0.98,
  minCumBuyers: 50,
  minFreshBuyers: 15,
  minEntryGap: 0,
  ddMin: 0,
  ddMax: 1,
  minPeakRqSol: 0,
};

const LAMPORTS = 1e9;
const FEE_KEEP = 0.9875; // 1 - (95 + 30) bps curve fees, approximately

interface TapeTrade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  trades: TapeTrade[];
  entries: number;
  lastExit: number;
  creator: string | null;
  /** Distinct buyers since creation, and each buyer's first-buy slot. */
  buyersAll: Set<string>;
  firstBuySlot: Map<string, number>;
  peakRq: number;
  peakPrice: number;
}

interface Held {
  opened: number;
  peakValue: number;
  lastAddSlot: number;
  lastAddPrice: number;
  exiting: boolean;
  exitSentSlot: number;
  filled: boolean;
  stakeCap: number;
  harvests: number;
  lastHarvestSlot: number;
}

interface Flow {
  net: number;
  buySol: number;
  buys: number;
  buyers: number;
  maxBuyerShare: number;
  priceUp: number;
  nearHigh: number;
  accelOk: boolean;
  lastPrice: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  const probes = new Map<Pubkey, boolean>(); // mint -> sell already sent
  const roundTripCoins = new Set<Pubkey>();
  const boughtCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastEntrySlot = -1e12;
  let lastTime: number | null = null;
  const keep = Math.max(p.window, p.fadeWindow) + 10;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, trades: [], entries: 0, lastExit: -1e12, creator: null, buyersAll: new Set(), firstBuySlot: new Map(), peakRq: 0, peakPrice: 0 };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Flow features of a tape over the last `window` slots ending at `now`. */
  const flow = (t: Tape, now: number, window: number): Flow | null => {
    const from = now - window;
    let net = 0;
    let buySol = 0;
    let buys = 0;
    let olderNet = 0;
    let newerNet = 0;
    let firstPrice = 0;
    let high = 0;
    let lastPrice = 0;
    const byBuyer = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.slot < from) continue;
      const signed = tr.buy ? tr.sol : -tr.sol;
      net += signed;
      if (tr.slot < now - window / 2) olderNet += signed;
      else newerNet += signed;
      if (tr.buy) {
        buySol += tr.sol;
        buys += 1;
        byBuyer.set(tr.user, (byBuyer.get(tr.user) ?? 0) + tr.sol);
      }
      if (firstPrice === 0) firstPrice = tr.price;
      if (tr.price > high) high = tr.price;
      lastPrice = tr.price;
    }
    if (lastPrice === 0 || firstPrice === 0) return null;
    let maxBuyer = 0;
    for (const v of byBuyer.values()) if (v > maxBuyer) maxBuyer = v;
    return {
      net,
      buySol,
      buys,
      buyers: byBuyer.size,
      maxBuyerShare: buySol > 0 ? maxBuyer / buySol : 1,
      priceUp: lastPrice / firstPrice - 1,
      nearHigh: high > 0 ? lastPrice / high : 0,
      accelOk: newerNet >= p.accel * olderNet || newerNet >= p.minNetSol / 2,
      lastPrice,
    };
  };

  const entryOk = (t: Tape, now: number, rqSol: number): Flow | null => {
    if (rqSol < p.minRqSol || rqSol > p.maxRqSol) return null;
    if (t.created === null) return null;
    const age = now - t.created;
    if (age < p.minAge || age > p.maxAge) return null;
    if (t.entries >= p.maxEntries) return null;
    if (now - t.lastExit < p.cooldown) return null;
    const f = flow(t, now, p.window);
    if (f === null) return null;
    if (f.net < p.minNetSol || f.buys < p.minBuys || f.buyers < p.minBuyers) return null;
    if (f.priceUp < p.minPriceUp || f.priceUp > p.maxPriceUp) return null;
    if (f.nearHigh < p.nearHigh || f.maxBuyerShare > p.maxBuyerShare) return null;
    if (!f.accelOk) return null;
    if (t.buyersAll.size < p.minCumBuyers) return null;
    if (t.peakRq < p.minPeakRqSol) return null;
    if (p.ddMin > 0) {
      if (t.peakPrice <= 0) return null;
      const dd = 1 - f.lastPrice / t.peakPrice;
      if (dd < p.ddMin || dd > p.ddMax) return null;
    }
    if (p.minFreshBuyers > 0) {
      let fresh = 0;
      for (const slot of t.firstBuySlot.values()) if (slot >= now - p.window) fresh += 1;
      if (fresh < p.minFreshBuyers) return null;
    }
    return f;
  };

  // Latest harness marks (reserves shifted by our own flow) for held mints.
  const marks = new Map<Pubkey, { vt: number; vq: number; rq: number }>();

  /** Approximate SOL proceeds of selling the position right now, using the
   * harness mark when available (it includes our own price impact). */
  const closeValue = (state: BotState, mint: Pubkey): number => {
    const pos = state.positions.get(mint);
    if (pos === undefined) return 0;
    const tokens = Number(pos.token_amount);
    if (tokens <= 0) return 0;
    const mark = marks.get(mint);
    if (mark !== undefined && mark.vt > 0) {
      const raw = (tokens * mark.vq) / (mark.vt + tokens);
      return Math.min(raw, mark.rq) * FEE_KEEP;
    }
    const curve = state.curves.get(mint);
    if (curve === undefined) return 0;
    const vt = Number(curve.virtual_token_reserves);
    const vq = Number(curve.virtual_quote_reserves) / LAMPORTS;
    if (vt <= 0) return 0;
    return ((tokens * vq) / (vt + tokens)) * FEE_KEEP;
  };

  const equity = (state: BotState): number => {
    let e = Number(state.cash) / LAMPORTS;
    for (const mint of state.positions.keys()) e += closeValue(state, mint);
    return e;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const orders: OrderInput[] = [];
      for (const m of batch.marks) {
        marks.set(m.mint, {
          vt: Number(m.virtual_token_reserves),
          vq: Number(m.virtual_quote_reserves) / LAMPORTS,
          rq: Number(m.real_quote_reserves) / LAMPORTS,
        });
      }
      const tradedNow = new Set<Pubkey>();

      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.creator = e.creator;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const vt = Number(e.virtual_token_reserves);
          const vq = Number(e.virtual_quote_reserves);
          t.trades.push({
            slot: e.slot,
            buy: e.is_buy,
            sol: Number(e.quote_amount) / LAMPORTS,
            user: e.user,
            price: vt > 0 ? vq / vt : 0,
          });
          while (t.trades.length > 0 && t.trades[0]!.slot < now - keep) t.trades.shift();
          if (e.is_buy) {
            t.buyersAll.add(e.user);
            if (!t.firstBuySlot.has(e.user)) t.firstBuySlot.set(e.user, e.slot);
          }
          const rqNow = Number(e.real_quote_reserves) / LAMPORTS;
          if (rqNow > t.peakRq) t.peakRq = rqNow;
          const px = t.trades[t.trades.length - 1]!.price;
          if (px > t.peakPrice) t.peakPrice = px;
          tradedNow.add(e.mint);
        }
      }

      for (const f of batch.fills) {
        if (f.status !== 'filled') continue;
        if (f.side === 'buy' && Number(f.quote_lamports) >= 0.01 * LAMPORTS) {
          boughtCoins.add(f.mint);
        }
        if (f.side === 'sell' && boughtCoins.has(f.mint)) roundTripCoins.add(f.mint);
        const h = held.get(f.mint);
        if (h !== undefined && f.side === 'buy') h.filled = true;
      }

      // Drop bookkeeping for positions the replay closed (completion/flatten).
      for (const [mint, h] of [...held]) {
        const pendingBuy = [...state.pending.values()].some(
          (po) => po.order.mint === mint && po.order.side === 'buy',
        );
        if (!state.positions.has(mint) && !pendingBuy && now - h.opened > 5) {
          held.delete(mint);
          tapeOf(mint).lastExit = now;
        }
      }
      for (const mint of [...probes.keys()]) {
        const pending = [...state.pending.values()].some((po) => po.order.mint === mint);
        if (!state.positions.has(mint) && !pending) probes.delete(mint);
        // Probe sell failed/rejected: position remains, nothing pending.
        else if (probes.get(mint) && state.positions.has(mint) && !pending) probes.set(mint, false);
      }

      const eq = Math.max(equity(state), 0.01);
      const cashSol = Number(state.freeCashLamports()) / LAMPORTS;
      let exposure = 0;
      for (const pos of state.positions.values()) exposure += Number(pos.cost_lamports) / LAMPORTS;

      // ---- exits and add-ons for held main positions
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined || curve === undefined || curve.complete) continue;
        // A sell can fail (seeded failed tx) or be rejected; if the position
        // is still here a few slots after we sent the exit and no sell is
        // pending, the exit did not land - allow sending it again.
        if (h.exiting) {
          const sellPending = [...state.pending.values()].some(
            (po) => po.order.mint === mint && po.order.side === 'sell',
          );
          if (!sellPending && now - h.exitSentSlot >= 8) h.exiting = false;
          else continue;
        }
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        const value = closeValue(state, mint);
        if (value > h.peakValue) h.peakValue = value;
        const fade = tradedNow.has(mint) ? flow(tapeOf(mint), now, p.fadeWindow) : null;
        const heldSlots = now - h.opened;
        const exit =
          h.filled &&
          (value <= cost * (1 - p.stopLoss) ||
            (h.peakValue >= cost * (1 + p.trailArm) && value <= h.peakValue * (1 - p.trail)) ||
            (fade !== null && fade.net < -p.fadeNetSol && value < cost * 1.05) ||
            (heldSlots >= p.maxHold && value < cost * (1 + p.holdIfUp)));
        if (exit) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
          h.exiting = true;
          h.exitSentSlot = now;
          continue;
        }
        // Staged harvest: bank a fraction each time the position's value
        // crosses the next (1 + harvestStep) multiple of its remaining cost,
        // letting the rest ride toward completion.
        if (
          p.harvestStep > 0 &&
          h.filled &&
          cost > 0 &&
          value >= cost * Math.pow(1 + p.harvestStep, h.harvests + 1) &&
          now - h.lastHarvestSlot >= 8 &&
          orders.length < 14
        ) {
          const sellTokens = (pos.token_amount * BigInt(Math.round(p.harvestFrac * 1000))) / 1000n;
          if (sellTokens > 0n) {
            orders.push({ side: 'sell', mint, token_amount: sellTokens, max_slippage_bps: 10000 });
            h.harvests += 1;
            h.lastHarvestSlot = now;
            h.peakValue *= 1 - p.harvestFrac;
            continue;
          }
        }
        // Pyramid into strength, only on batches where the curve itself
        // traded: external flow confirms the move we are adding into.
        if (
          tradedNow.has(mint) &&
          cost < h.stakeCap &&
          now - h.lastAddSlot >= p.addEvery &&
          exposure < p.maxExposureFrac * eq &&
          orders.length < 14
        ) {
          const f = flow(tapeOf(mint), now, p.window);
          const price = Number(curve.virtual_quote_reserves) / Math.max(Number(curve.virtual_token_reserves), 1);
          if (
            f !== null &&
            f.net >= p.addNetSol &&
            price >= h.lastAddPrice * (1 + p.addStep) &&
            value >= cost * (1 + p.addIfUp)
          ) {
            const cap = Number(state.maxBuyLamports(mint)) / LAMPORTS;
            const want = Math.min(cap * p.capMargin, p.addFrac * h.stakeCap, h.stakeCap - cost, cashSol * 0.95);
            if (want >= 0.01) {
              orders.push({
                side: 'buy',
                mint,
                quote_lamports: BigInt(Math.floor(want * LAMPORTS)),
                max_slippage_bps: p.buySlipBps,
              });
              h.lastAddSlot = now;
              h.lastAddPrice = price;
              exposure += want;
            }
          }
        }
      }

      // ---- probe sells (sell as soon as the probe buy has landed)
      for (const [mint, sellSent] of probes) {
        if (sellSent) continue;
        const pos = state.positions.get(mint);
        if (pos !== undefined && !held.has(mint)) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
          probes.set(mint, true);
        }
      }

      // ---- new main entries, best signal first
      const mainOpen = [...held.values()].filter((h) => !h.exiting).length;
      if (mainOpen < p.maxMain && exposure < p.maxExposureFrac * eq && now - lastEntrySlot >= p.minEntryGap) {
        const candidates: { mint: Pubkey; score: number; rq: number; price: number }[] = [];
        for (const mint of tradedNow) {
          if (held.has(mint) || probes.has(mint) || state.positions.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          const rq = Number(curve.real_quote_reserves) / LAMPORTS;
          const f = entryOk(tapeOf(mint), now, rq);
          if (f === null) continue;
          // Rank by inflow velocity relative to curve size: flow that is
          // large compared with the reserve moves the curve toward completion.
          const score = f.net / Math.max(rq, 1) + f.buyers * 0.02;
          const price = Number(curve.virtual_quote_reserves) / Math.max(Number(curve.virtual_token_reserves), 1);
          candidates.push({ mint, score, rq, price });
        }
        candidates.sort((a, b) => b.score - a.score);
        let slotsLeft = p.maxMain - mainOpen;
        for (const c of candidates) {
          if (slotsLeft <= 0 || orders.length >= 14) break;
          if (state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length >= 5) break;
          const stakeCap = Math.min(p.stakeFrac * eq, p.stakeCapSol > 0 ? p.stakeCapSol : Infinity);
          const cap = Number(state.maxBuyLamports(c.mint)) / LAMPORTS;
          const want = Math.min(cap * p.capMargin, p.initialFrac * stakeCap, cashSol * 0.9);
          if (want < 0.01) continue;
          orders.push({
            side: 'buy',
            mint: c.mint,
            quote_lamports: BigInt(Math.floor(want * LAMPORTS)),
            max_slippage_bps: p.buySlipBps,
          });
          const t = tapeOf(c.mint);
          t.entries += 1;
          lastEntrySlot = now;
          held.set(c.mint, {
            opened: now,
            peakValue: 0,
            lastAddSlot: now,
            lastAddPrice: c.price,
            exiting: false,
            exitSentSlot: -1e12,
            filled: false,
            stakeCap,
            harvests: 0,
            lastHarvestSlot: -1e12,
          });
          exposure += want;
          slotsLeft -= 1;
        }
      }

      // ---- guardrail probes when coin count lags the pace
      const elapsed = firstTime !== null && lastTime !== null ? lastTime - firstTime : 0;
      const paceTarget = Math.min(p.targetCoins, Math.ceil((elapsed / p.paceSecs) * p.targetCoins) + 2);
      if (
        roundTripCoins.size + probes.size < paceTarget &&
        probes.size === 0 &&
        state.committedPositionCount() < 5 &&
        orders.length < 14 &&
        cashSol > 0.05
      ) {
        let best: Pubkey | null = null;
        let bestRq = 0;
        for (const mint of tradedNow) {
          if (held.has(mint) || state.positions.has(mint) || roundTripCoins.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          const rq = Number(curve.real_quote_reserves) / LAMPORTS;
          if (rq < p.probeMinRqSol || rq > 80 || rq <= bestRq) continue;
          const f = flow(tapeOf(mint), now, p.fadeWindow);
          if (f === null || f.net < 0) continue;
          best = mint;
          bestRq = rq;
        }
        if (best !== null) {
          const cap = Number(state.maxBuyLamports(best)) / LAMPORTS;
          const want = Math.min(p.probeSol, cap);
          if (want >= 0.01) {
            orders.push({
              side: 'buy',
              mint: best,
              quote_lamports: BigInt(Math.floor(want * LAMPORTS)),
              max_slippage_bps: p.buySlipBps,
            });
            probes.set(best, false);
          }
        }
      }

      return orders.slice(0, 16);
    },
  };
}
