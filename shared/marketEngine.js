import { analyzeMarketSignal, evaluateBinaryTrade } from './indicators.js';

export const ASSETS = [
  // LIVE MARKETS
  {
    id: 'BTCUSD-LIVE',
    symbol: 'BTC/USD',
    name: 'Bitcoin Live',
    marketType: 'LIVE',
    category: 'Crypto',
    payout: 0.88,
    digits: 2,
    basePrice: 96450.0,
    volatility: 0.00055,
    alwaysOpen: true
  },
  {
    id: 'ETHUSD-LIVE',
    symbol: 'ETH/USD',
    name: 'Ethereum Live',
    marketType: 'LIVE',
    category: 'Crypto',
    payout: 0.86,
    digits: 2,
    basePrice: 3680.0,
    volatility: 0.00065,
    alwaysOpen: true
  },
  {
    id: 'EURUSD-LIVE',
    symbol: 'EUR/USD',
    name: 'Euro / US Dollar',
    marketType: 'LIVE',
    category: 'Forex',
    payout: 0.85,
    digits: 5,
    basePrice: 1.0842,
    volatility: 0.00018,
    alwaysOpen: false
  },
  {
    id: 'GBPUSD-LIVE',
    symbol: 'GBP/USD',
    name: 'British Pound / USD',
    marketType: 'LIVE',
    category: 'Forex',
    payout: 0.84,
    digits: 5,
    basePrice: 1.2735,
    volatility: 0.00021,
    alwaysOpen: false
  },
  {
    id: 'USDJPY-LIVE',
    symbol: 'USD/JPY',
    name: 'US Dollar / Yen',
    marketType: 'LIVE',
    category: 'Forex',
    payout: 0.83,
    digits: 3,
    basePrice: 150.42,
    volatility: 0.00022,
    alwaysOpen: false
  },
  {
    id: 'XAUUSD-LIVE',
    symbol: 'XAU/USD',
    name: 'Gold Spot Live',
    marketType: 'LIVE',
    category: 'Commodities',
    payout: 0.85,
    digits: 2,
    basePrice: 2648.5,
    volatility: 0.00032,
    alwaysOpen: false
  },

  // OTC MARKETS (24/7)
  {
    id: 'EURUSD-OTC',
    symbol: 'EUR/USD OTC',
    name: 'Euro / US Dollar OTC',
    marketType: 'OTC',
    category: 'Forex OTC',
    payout: 0.92,
    digits: 5,
    basePrice: 1.0851,
    volatility: 0.00024,
    alwaysOpen: true
  },
  {
    id: 'GBPUSD-OTC',
    symbol: 'GBP/USD OTC',
    name: 'British Pound / USD OTC',
    marketType: 'OTC',
    category: 'Forex OTC',
    payout: 0.91,
    digits: 5,
    basePrice: 1.2748,
    volatility: 0.00026,
    alwaysOpen: true
  },
  {
    id: 'USDJPY-OTC',
    symbol: 'USD/JPY OTC',
    name: 'US Dollar / Yen OTC',
    marketType: 'OTC',
    category: 'Forex OTC',
    payout: 0.9,
    digits: 3,
    basePrice: 150.65,
    volatility: 0.00027,
    alwaysOpen: true
  },
  {
    id: 'AUDCAD-OTC',
    symbol: 'AUD/CAD OTC',
    name: 'Australian / Canadian OTC',
    marketType: 'OTC',
    category: 'Forex OTC',
    payout: 0.91,
    digits: 5,
    basePrice: 0.9012,
    volatility: 0.00025,
    alwaysOpen: true
  },
  {
    id: 'BTCUSD-OTC',
    symbol: 'BTC/USD OTC',
    name: 'Bitcoin OTC',
    marketType: 'OTC',
    category: 'Crypto OTC',
    payout: 0.92,
    digits: 2,
    basePrice: 96510.0,
    volatility: 0.00062,
    alwaysOpen: true
  },
  {
    id: 'XAUUSD-OTC',
    symbol: 'XAU/USD OTC',
    name: 'Gold OTC',
    marketType: 'OTC',
    category: 'Commodities OTC',
    payout: 0.9,
    digits: 2,
    basePrice: 2651.2,
    volatility: 0.00038,
    alwaysOpen: true
  }
];

export function roundPrice(value, digits) {
  const factor = Math.pow(10, digits);
  return Math.round(value * factor) / factor;
}

export function defaultTfForMarket(asset) {
  return asset?.marketType === 'OTC' ? 15 : 60;
}

export function getSessionLabel(asset, nowMs = Date.now(), state = null) {
  if (asset.marketType === 'OTC') return 'OTC 24/7';
  if (state?.feedSource && state.feedSource !== 'SIM') {
    return `LIVE • ${state.feedSource}`;
  }
  if (asset.alwaysOpen) return 'LIVE 24/7';

  const d = new Date(nowMs);
  const day = d.getUTCDay();
  const hour = d.getUTCHours();

  // Forex market: Sun 22:00 UTC to Fri 22:00 UTC
  const isWeekendClosed =
    day === 6 || (day === 5 && hour >= 22) || (day === 0 && hour < 22);
  if (isWeekendClosed) return 'LIVE (SIM FEED)';

  if (hour >= 13 && hour < 17) return 'LONDON / NY';
  if (hour >= 8 && hour < 16) return 'LONDON';
  if (hour >= 13 && hour < 22) return 'NEW YORK';
  return 'ASIA / SYDNEY';
}

// Deterministic pseudo-random helper when needed or Math.random wrapper
function gaussianRandom() {
  let u = 0;
  let v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

export class MarketEngine {
  constructor({ mlModels = null } = {}) {
    this.mlModels = mlModels;
    this.states = new Map();
    this.initAllMarkets();
  }

  initAllMarkets() {
    const nowSec = Math.floor(Date.now() / 1000);
    for (const asset of ASSETS) {
      const defaultTf = defaultTfForMarket(asset);
      const state = {
        asset,
        price: asset.basePrice,
        open24h: asset.basePrice,
        feedSource: 'SIM',
        lastLiveSyncMs: 0,
        baseCandles1m: [],
        trendBias: (Math.random() < 0.5 ? 1 : -1) * asset.volatility * 0.22,
        lastDelta: 0,
        regimePhase: Math.random() * Math.PI * 2,
        ticks: [], // store 1s ticks for multi-timeframe candle aggregation (last 2400s = 40m)
        candlesByTf: new Map(), // timeframeSeconds -> array of candles
        signal: null,
        signalHistory: []
      };
      this.seedHistory(state, nowSec, 2400);
      state.open24h = state.ticks[0]?.price ?? asset.basePrice;
      this.rebuildCandles(state, defaultTf);
      state.signal = analyzeMarketSignal(
        state.candlesByTf.get(defaultTf),
        asset.marketType,
        defaultTf,
        this.mlModels
      );
      this.states.set(asset.id, state);
    }
  }

  seedHistory(state, endSec, totalSeconds) {
    let price = state.asset.basePrice;
    const startSec = endSec - totalSeconds;
    const vol = state.asset.volatility * 0.48; // per-second step scale

    for (let t = startSec; t <= endSec; t++) {
      price = this.nextPriceStep(state, price, vol, t);
      state.ticks.push({ time: t, price });
    }
    state.price = price;
  }

  nextPriceStep(state, currentPrice, stepVol, timeSec) {
    const { asset } = state;

    if (asset.marketType === 'OTC') {
      // OTC: Clean cyclical channel with elastic mean-reversion + occasional liquidity sweep
      const cycle = Math.sin(timeSec / 75 + state.regimePhase) * asset.basePrice * 0.0028;
      const anchor = asset.basePrice + cycle;
      const reversion = (anchor - currentPrice) * 0.075;
      const noise = gaussianRandom() * stepVol * 0.36 * currentPrice;
      const spike = Math.random() < 0.006 ? gaussianRandom() * stepVol * currentPrice * 1.8 : 0;
      const delta = reversion + state.lastDelta * 0.28 + noise + spike;
      state.lastDelta = delta;
      const next = Math.max(asset.basePrice * 0.5, currentPrice + delta);
      return roundPrice(next, asset.digits);
    }

    // LIVE: Session trend persistence with realistic pullbacks and natural RSI range
    if (Math.random() < 0.0035) {
      const dir = Math.random() < 0.5 ? 1 : -1;
      state.trendBias = dir * stepVol * (0.24 + Math.random() * 0.22);
    }
    const wave = Math.cos(timeSec / 180 + state.regimePhase) * stepVol * currentPrice * 0.14;
    const drift = currentPrice * state.trendBias;
    const noise = gaussianRandom() * stepVol * 0.52 * currentPrice;
    const delta = drift + wave + state.lastDelta * 0.16 + noise;
    state.lastDelta = delta;
    const next = Math.max(asset.basePrice * 0.5, currentPrice + delta);
    return roundPrice(next, asset.digits);
  }

  stepAll(nowMs = Date.now()) {
    const nowSec = Math.floor(nowMs / 1000);
    const updates = [];

    for (const state of this.states.values()) {
      const defaultTf = defaultTfForMarket(state.asset);
      const isLiveSynced =
        state.feedSource !== 'SIM' && nowMs - state.lastLiveSyncMs < 90000;

      let nextPrice = state.price;
      if (!isLiveSynced) {
        if (state.feedSource !== 'SIM') {
          state.feedSource = 'SIM';
        }
        const stepVol = state.asset.volatility * 0.45;
        nextPrice = this.nextPriceStep(state, state.price, stepVol, nowSec);
        state.price = nextPrice;

        const lastTick = state.ticks[state.ticks.length - 1];
        if (lastTick && lastTick.time === nowSec) {
          lastTick.price = nextPrice;
        } else {
          state.ticks.push({ time: nowSec, price: nextPrice });
          if (state.ticks.length > 3600) state.ticks.shift();
        }
      }

      // Advance active timeframe buckets cleanly (real price stays intact for live feeds)
      this.updateCandlesWithTick(state, defaultTf, { time: nowSec, price: nextPrice });
      const candles = state.candlesByTf.get(defaultTf);
      state.signal = analyzeMarketSignal(candles, state.asset.marketType, defaultTf, this.mlModels);

      updates.push(this.getAssetSnapshot(state.asset.id, defaultTf, nowMs));
    }

    return updates;
  }

  syncLiveSnapshot(snapshot, nowMs = Date.now()) {
    if (!snapshot || !snapshot.assets) return [];
    const nowSec = Math.floor(nowMs / 1000);
    const updatedIds = [];

    for (const [assetId, info] of Object.entries(snapshot.assets)) {
      const state = this.states.get(assetId);
      if (!state || !info || !Number.isFinite(info.price) || info.price <= 0) continue;

      const digits = state.asset.digits;
      const roundedPrice = roundPrice(info.price, digits);
      state.price = roundedPrice;
      if (Number.isFinite(info.open24h) && info.open24h > 0) {
        state.open24h = roundPrice(info.open24h, digits);
      }
      state.feedSource = info.source || 'LIVE FEED';
      state.lastLiveSyncMs = nowMs;

      if (Array.isArray(info.candles) && info.candles.length >= 20) {
        const cleaned = info.candles.slice(-240).map((c) => ({
          time: Math.floor(Number(c.time) / 60) * 60,
          open: roundPrice(c.open, digits),
          high: roundPrice(c.high, digits),
          low: roundPrice(c.low, digits),
          close: roundPrice(c.close, digits)
        }));
        state.baseCandles1m = cleaned;

        // Convert historical 1m OHLC bars into ordered intra-minute ticks for sub-1m charts
        const ticks = [];
        for (const bar of cleaned) {
          const t0 = bar.time;
          const bull = bar.close >= bar.open;
          ticks.push({ time: t0, price: bar.open });
          ticks.push({ time: t0 + 15, price: bull ? bar.low : bar.high });
          ticks.push({ time: t0 + 30, price: bull ? bar.high : bar.low });
          ticks.push({ time: t0 + 45, price: bar.close });
        }
        if (ticks.length === 0 || ticks[ticks.length - 1].time < nowSec) {
          ticks.push({ time: nowSec, price: roundedPrice });
        } else {
          ticks[ticks.length - 1].price = roundedPrice;
        }
        state.ticks = ticks.slice(-3600);
        state.candlesByTf.clear();
        this.rebuildCandles(state, 60);
      } else {
        const lastTick = state.ticks[state.ticks.length - 1];
        if (lastTick && lastTick.time === nowSec) {
          lastTick.price = roundedPrice;
        } else {
          state.ticks.push({ time: nowSec, price: roundedPrice });
          if (state.ticks.length > 3600) state.ticks.shift();
        }

        // Keep baseCandles1m current with real-time ticks
        if (state.baseCandles1m.length > 0) {
          const bucket1m = Math.floor(nowSec / 60) * 60;
          const lastBar = state.baseCandles1m[state.baseCandles1m.length - 1];
          if (lastBar.time === bucket1m) {
            if (roundedPrice > lastBar.high) lastBar.high = roundedPrice;
            if (roundedPrice < lastBar.low) lastBar.low = roundedPrice;
            lastBar.close = roundedPrice;
          } else if (bucket1m > lastBar.time) {
            const open = lastBar.close;
            state.baseCandles1m.push({
              time: bucket1m,
              open,
              high: Math.max(open, roundedPrice),
              low: Math.min(open, roundedPrice),
              close: roundedPrice
            });
            if (state.baseCandles1m.length > 260) state.baseCandles1m.shift();
          }
        }

        for (const tf of state.candlesByTf.keys()) {
          this.updateCandlesWithTick(state, tf, { time: nowSec, price: roundedPrice });
        }
      }

      const defaultTf = defaultTfForMarket(state.asset);
      const candles = this.getCandles(assetId, defaultTf);
      state.signal = analyzeMarketSignal(candles, state.asset.marketType, defaultTf, this.mlModels);
      updatedIds.push(assetId);
    }

    return updatedIds;
  }

  injectExternalPrice(assetId, rawPrice, nowMs = Date.now(), sourceLabel = null) {
    const state = this.states.get(assetId);
    if (!state || !Number.isFinite(rawPrice) || rawPrice <= 0) return null;

    const nowSec = Math.floor(nowMs / 1000);
    const rounded = roundPrice(rawPrice, state.asset.digits);
    state.price = rounded;
    if (sourceLabel) {
      state.feedSource = sourceLabel;
      state.lastLiveSyncMs = nowMs;
    }
    const lastTick = state.ticks[state.ticks.length - 1];
    if (lastTick && lastTick.time === nowSec) {
      lastTick.price = rounded;
    } else {
      state.ticks.push({ time: nowSec, price: rounded });
      if (state.ticks.length > 3600) state.ticks.shift();
    }

    if (state.baseCandles1m.length > 0) {
      const bucket1m = Math.floor(nowSec / 60) * 60;
      const lastBar = state.baseCandles1m[state.baseCandles1m.length - 1];
      if (lastBar.time === bucket1m) {
        if (rounded > lastBar.high) lastBar.high = rounded;
        if (rounded < lastBar.low) lastBar.low = rounded;
        lastBar.close = rounded;
      } else if (bucket1m > lastBar.time) {
        const open = lastBar.close;
        state.baseCandles1m.push({
          time: bucket1m,
          open,
          high: Math.max(open, rounded),
          low: Math.min(open, rounded),
          close: rounded
        });
        if (state.baseCandles1m.length > 260) state.baseCandles1m.shift();
      }
    }

    for (const tf of state.candlesByTf.keys()) {
      this.updateCandlesWithTick(state, tf, { time: nowSec, price: rounded });
    }
    const defaultTf = defaultTfForMarket(state.asset);
    const candles = state.candlesByTf.get(defaultTf) || this.getCandles(assetId, defaultTf);
    state.signal = analyzeMarketSignal(candles, state.asset.marketType, defaultTf, this.mlModels);
    return this.getAssetSnapshot(assetId, defaultTf, nowMs);
  }

  rebuildCandles(state, tfSeconds) {
    const map = new Map();

    // Preserve exact real 1m OHLC history when timeframe >= 60s
    if (state.baseCandles1m.length > 0 && tfSeconds >= 60) {
      for (const bar of state.baseCandles1m) {
        const bucket = Math.floor(bar.time / tfSeconds) * tfSeconds;
        const existing = map.get(bucket);
        if (!existing) {
          map.set(bucket, {
            time: bucket,
            open: bar.open,
            high: bar.high,
            low: bar.low,
            close: bar.close
          });
        } else {
          if (bar.high > existing.high) existing.high = bar.high;
          if (bar.low < existing.low) existing.low = bar.low;
          existing.close = bar.close;
        }
      }
    } else {
      for (const tick of state.ticks) {
        const bucket = Math.floor(tick.time / tfSeconds) * tfSeconds;
        const existing = map.get(bucket);
        if (!existing) {
          map.set(bucket, {
            time: bucket,
            open: tick.price,
            high: tick.price,
            low: tick.price,
            close: tick.price
          });
        } else {
          if (tick.price > existing.high) existing.high = tick.price;
          if (tick.price < existing.low) existing.low = tick.price;
          existing.close = tick.price;
        }
      }
    }

    const candles = Array.from(map.values()).slice(-180);
    state.candlesByTf.set(tfSeconds, candles);
    return candles;
  }

  updateCandlesWithTick(state, tfSeconds, tick) {
    let candles = state.candlesByTf.get(tfSeconds);
    if (!candles) {
      candles = this.rebuildCandles(state, tfSeconds);
    }
    const bucket = Math.floor(tick.time / tfSeconds) * tfSeconds;
    const last = candles[candles.length - 1];
    if (last && last.time === bucket) {
      if (tick.price > last.high) last.high = tick.price;
      if (tick.price < last.low) last.low = tick.price;
      last.close = tick.price;
    } else {
      const open = last ? last.close : tick.price;
      candles.push({
        time: bucket,
        open,
        high: Math.max(open, tick.price),
        low: Math.min(open, tick.price),
        close: tick.price
      });
      if (candles.length > 180) candles.shift();
    }
    return candles;
  }

  getCandles(assetId, tfSeconds = 15) {
    const state = this.states.get(assetId);
    if (!state) return [];
    if (!state.candlesByTf.has(tfSeconds)) {
      return this.rebuildCandles(state, tfSeconds);
    }
    return state.candlesByTf.get(tfSeconds);
  }

  getSignal(assetId, tfSeconds = 15) {
    const state = this.states.get(assetId);
    if (!state) return null;
    const candles = this.getCandles(assetId, tfSeconds);
    return analyzeMarketSignal(candles, state.asset.marketType, tfSeconds, this.mlModels);
  }

  getAssetSnapshot(assetId, tfSeconds = null, nowMs = Date.now()) {
    const state = this.states.get(assetId);
    if (!state) return null;
    const { asset, price, open24h } = state;
    const effectiveTf = tfSeconds || defaultTfForMarket(asset);
    const changePct = open24h ? ((price - open24h) / open24h) * 100 : 0;
    const signal =
      effectiveTf === defaultTfForMarket(asset) && state.signal
        ? state.signal
        : this.getSignal(assetId, effectiveTf);

    return {
      id: asset.id,
      symbol: asset.symbol,
      name: asset.name,
      marketType: asset.marketType,
      category: asset.category,
      payout: asset.payout,
      digits: asset.digits,
      price,
      changePct: Number(changePct.toFixed(3)),
      feedSource: state.feedSource,
      session: getSessionLabel(asset, nowMs, state),
      signal
    };
  }

  getAllSnapshots(tfSeconds = null, nowMs = Date.now()) {
    return ASSETS.map((a) => this.getAssetSnapshot(a.id, tfSeconds, nowMs));
  }
}

export class TradeAccountManager {
  constructor(marketEngine) {
    this.engine = marketEngine;
    this.balances = {
      DEMO: 10000.0,
      LIVE: 2500.0
    };
    this.activeTrades = [];
    this.history = [];
    this.tradeCounter = 1;
  }

  placeTrade({ assetId, accountType = 'DEMO', direction, amount, durationSeconds = 60 }) {
    const acct = accountType === 'LIVE' ? 'LIVE' : 'DEMO';
    const state = this.engine.states.get(assetId);
    if (!state) {
      throw new Error(`Unknown asset: ${assetId}`);
    }

    const stake = Number(amount);
    if (!Number.isFinite(stake) || stake < 1) {
      throw new Error('Minimum trade amount is $1.00');
    }
    if (stake > this.balances[acct]) {
      throw new Error(`Insufficient ${acct} balance`);
    }

    const dur = Math.max(5, Math.min(3600, Math.round(Number(durationSeconds) || 60)));
    const dir = String(direction || '').toUpperCase();
    if (dir !== 'BUY' && dir !== 'SELL') {
      throw new Error('Direction must be BUY or SELL');
    }

    this.balances[acct] = Number((this.balances[acct] - stake).toFixed(2));
    const now = Date.now();
    const trade = {
      id: `RYX-${String(this.tradeCounter++).padStart(5, '0')}`,
      assetId: state.asset.id,
      symbol: state.asset.symbol,
      marketType: state.asset.marketType,
      digits: state.asset.digits,
      accountType: acct,
      direction: dir,
      amount: Number(stake.toFixed(2)),
      payoutRate: state.asset.payout,
      entryPrice: state.price,
      openedAt: now,
      expiresAt: now + dur * 1000,
      durationSeconds: dur,
      status: 'OPEN'
    };

    this.activeTrades.push(trade);
    return trade;
  }

  settleDueTrades(nowMs = Date.now()) {
    const settled = [];
    const remaining = [];

    for (const trade of this.activeTrades) {
      if (nowMs >= trade.expiresAt) {
        const state = this.engine.states.get(trade.assetId);
        const exitPrice = state ? state.price : trade.entryPrice;
        const evalRes = evaluateBinaryTrade(
          trade.direction,
          trade.entryPrice,
          exitPrice,
          trade.amount,
          trade.payoutRate
        );

        this.balances[trade.accountType] = Number(
          (this.balances[trade.accountType] + evalRes.returnAmount).toFixed(2)
        );

        const finished = {
          ...trade,
          exitPrice,
          settledAt: nowMs,
          status: evalRes.outcome,
          profit: evalRes.profit,
          returnAmount: evalRes.returnAmount
        };
        this.history.unshift(finished);
        if (this.history.length > 100) this.history.pop();
        settled.push(finished);
      } else {
        remaining.push(trade);
      }
    }

    this.activeTrades = remaining;
    return settled;
  }

  topUpDemo(amount = 10000) {
    this.balances.DEMO = Number((this.balances.DEMO + amount).toFixed(2));
    return this.balances.DEMO;
  }

  getState() {
    return {
      balances: { ...this.balances },
      activeTrades: this.activeTrades,
      history: this.history
    };
  }
}
