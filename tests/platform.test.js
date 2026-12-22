import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeMarketSignal,
  evaluateBinaryTrade,
  computeEMA,
  computeRSI
} from '../shared/indicators.js';
import {
  detectSupportResistance,
  analyzeCandleAndChop,
  computeATR
} from '../shared/srStrategy.js';
import { TRAINED_ML_MODELS } from '../shared/trainedModelData.js';
import { SelfLearningManager } from '../shared/selfLearner.js';
import { MarketEngine } from '../shared/marketEngine.js';
import { createAppServer } from '../server.js';
import vercelHandler from '../server.js';
import healthHandler from '../api/health.js';
import bootstrapHandler from '../api/bootstrap.js';
import candlesHandler from '../api/candles.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function makeTrendCandles(startPrice, stepPerBar, count = 70) {
  const candles = [];
  let price = startPrice;
  const startSec = 1700000000;
  for (let i = 0; i < count; i++) {
    const open = price;
    // Small natural ripple while maintaining clear trend
    const ripple = (i % 4 === 0 ? -0.25 : 1.0) * stepPerBar;
    const close = Number((open + ripple).toFixed(5));
    const high = Number((Math.max(open, close) + Math.abs(stepPerBar) * 0.35).toFixed(5));
    const low = Number((Math.min(open, close) - Math.abs(stepPerBar) * 0.35).toFixed(5));
    candles.push({
      time: startSec + i * 15,
      open,
      high,
      low,
      close
    });
    price = close;
  }
  return candles;
}

function makeOtcExtremeCandles(direction = 'OVERSOLD') {
  // Flat range for 52 bars, then sharp excursion to extreme band with rejection wick
  const candles = [];
  const base = 1.085;
  const startSec = 1700000000;
  for (let i = 0; i < 55; i++) {
    const wave = Math.sin(i * 0.5) * 0.00025;
    const open = Number((base + wave).toFixed(5));
    const close = Number((base + Math.sin((i + 1) * 0.5) * 0.00025).toFixed(5));
    candles.push({
      time: startSec + i * 15,
      open,
      high: Number((Math.max(open, close) + 0.0001).toFixed(5)),
      low: Number((Math.min(open, close) - 0.0001).toFixed(5)),
      close
    });
  }

  // Push 8 consecutive bars into extreme oversold or overbought territory
  let last = candles[candles.length - 1].close;
  for (let j = 0; j < 8; j++) {
    const delta = direction === 'OVERSOLD' ? -0.00045 : 0.00045;
    const open = last;
    const close = Number((open + delta).toFixed(5));
    const high = direction === 'OVERBOUGHT' && j === 7
      ? Number((close + 0.0007).toFixed(5))
      : Number((Math.max(open, close) + 0.00008).toFixed(5));
    const low = direction === 'OVERSOLD' && j === 7
      ? Number((close - 0.0007).toFixed(5))
      : Number((Math.min(open, close) - 0.00008).toFixed(5));

    candles.push({
      time: startSec + (55 + j) * 15,
      open,
      high,
      low,
      close
    });
    last = close;
  }

  return candles;
}

test('EMA and RSI compute valid numeric outputs', () => {
  const closes = Array.from({ length: 40 }, (_, i) => 100 + i * 0.5);
  const ema9 = computeEMA(closes, 9);
  const rsi = computeRSI(closes, 14);
  assert.equal(ema9[7], null);
  assert.ok(typeof ema9[8] === 'number');
  assert.ok(rsi[39] > 90);
});

test('LIVE market signal outputs BUY and SELL on calibrated setups without chasing overbought/oversold', () => {
  const bullSetup = makeOtcExtremeCandles('OVERSOLD');
  const bullSig = analyzeMarketSignal(bullSetup, 'LIVE', 60);
  assert.equal(bullSig.marketType, 'LIVE');
  assert.equal(bullSig.engineName, 'Live ML + S/R Breakout Engine');
  assert.ok(['BUY', 'SELL', 'WAIT'].includes(bullSig.action));
  assert.ok(bullSig.indicators.rsi.value < 35);

  // Verify LIVE decision gates trigger BUY / SELL cleanly when ML + indicator alignment agrees
  const bullCandles = makeTrendCandles(1.08, 0.00035, 75);
  const customModels = {
    otc: TRAINED_ML_MODELS.otc,
    live: {
      model: { inputSize: 18, hiddenSize: 1, W1: [new Array(18).fill(0)], b1: [0], W2: [0], b2: 0.45 },
      metrics: TRAINED_ML_MODELS.live.metrics
    }
  };
  const customBuy = analyzeMarketSignal(bullCandles, 'LIVE', 60, customModels);
  assert.equal(customBuy.action, 'BUY', `Expected BUY, got ${customBuy.action} (score=${customBuy.score})`);
  assert.ok(customBuy.confidence >= 60);

  const bearCandles = makeTrendCandles(1.12, -0.00035, 75);
  customModels.live.model.b2 = -0.45;
  const customSell = analyzeMarketSignal(bearCandles, 'LIVE', 60, customModels);
  assert.equal(customSell.action, 'SELL', `Expected SELL, got ${customSell.action} (score=${customSell.score})`);
  assert.ok(customSell.confidence >= 60);
});

test('OTC market signal outputs BUY at oversold lower-band rejection and SELL at overbought upper-band rejection', () => {
  const oversoldOtc = makeOtcExtremeCandles('OVERSOLD');
  const buySig = analyzeMarketSignal(oversoldOtc, 'OTC', 15);
  assert.equal(buySig.marketType, 'OTC');
  assert.equal(buySig.action, 'BUY', `Expected OTC BUY rebound, got ${buySig.action} (score=${buySig.score})`);

  const overboughtOtc = makeOtcExtremeCandles('OVERBOUGHT');
  const sellSig = analyzeMarketSignal(overboughtOtc, 'OTC', 15);
  assert.equal(sellSig.marketType, 'OTC');
  assert.equal(sellSig.action, 'SELL', `Expected OTC SELL fade, got ${sellSig.action} (score=${sellSig.score})`);
});

test('Binary trade settlement evaluates BUY, SELL, and TIE accurately', () => {
  const buyWin = evaluateBinaryTrade('BUY', 1.085, 1.086, 100, 0.92);
  assert.equal(buyWin.outcome, 'WIN');
  assert.equal(buyWin.profit, 92);
  assert.equal(buyWin.returnAmount, 192);

  const buyLoss = evaluateBinaryTrade('BUY', 1.085, 1.084, 100, 0.92);
  assert.equal(buyLoss.outcome, 'LOSS');
  assert.equal(buyLoss.profit, -100);

  const sellWin = evaluateBinaryTrade('SELL', 1.085, 1.084, 100, 0.85);
  assert.equal(sellWin.outcome, 'WIN');
  assert.equal(sellWin.profit, 85);
  assert.equal(sellWin.returnAmount, 185);

  const sellLoss = evaluateBinaryTrade('SELL', 1.085, 1.086, 100, 0.85);
  assert.equal(sellLoss.outcome, 'LOSS');
  assert.equal(sellLoss.profit, -100);

  const tie = evaluateBinaryTrade('BUY', 1.085, 1.085, 100, 0.9);
  assert.equal(tie.outcome, 'TIE');
  assert.equal(tie.profit, 0);
  assert.equal(tie.returnAmount, 100);
});

test('Server API serves OTC and LIVE markets and executes BUY/SELL binary trades', async () => {
  const { server, engine, account } = createAppServer({
    tickIntervalMs: 60000,
    persistencePath: null,
    enableLiveFeed: false
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.brand, 'Rynex BinTrade');

    const bootRes = await fetch(`${baseUrl}/api/bootstrap?assetId=EURUSD-OTC&tf=15`);
    const boot = await bootRes.json();
    const otcMarkets = boot.markets.filter((m) => m.marketType === 'OTC');
    const liveMarkets = boot.markets.filter((m) => m.marketType === 'LIVE');
    assert.ok(otcMarkets.length >= 6);
    assert.ok(liveMarkets.length >= 6);
    assert.ok(boot.candles.length >= 40);
    assert.ok(['BUY', 'SELL', 'WAIT'].includes(boot.signal.action));

    // Place OTC BUY trade
    const buyRes = await fetch(`${baseUrl}/api/trade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assetId: 'EURUSD-OTC',
        accountType: 'DEMO',
        direction: 'BUY',
        amount: 100,
        durationSeconds: 30
      })
    });
    assert.equal(buyRes.status, 201);
    const buyData = await buyRes.json();
    assert.equal(buyData.trade.direction, 'BUY');
    assert.equal(buyData.trade.marketType, 'OTC');

    // Place LIVE SELL trade
    const sellRes = await fetch(`${baseUrl}/api/trade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assetId: 'BTCUSD-LIVE',
        accountType: 'LIVE',
        direction: 'SELL',
        amount: 200,
        durationSeconds: 30
      })
    });
    assert.equal(sellRes.status, 201);
    const sellData = await sellRes.json();
    assert.equal(sellData.trade.direction, 'SELL');
    assert.equal(sellData.trade.marketType, 'LIVE');

    // Simulate favorable price move for both trades and settle
    engine.injectExternalPrice('EURUSD-OTC', buyData.trade.entryPrice + 0.001);
    engine.injectExternalPrice('BTCUSD-LIVE', sellData.trade.entryPrice - 25);
    const settled = account.settleDueTrades(Date.now() + 60000);
    assert.equal(settled.length, 2);
    assert.equal(settled[0].status, 'WIN');
    assert.equal(settled[1].status, 'WIN');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Trained ML models exist with strong OOS accuracy and signal includes S/R + ML metadata', () => {
  assert.ok(TRAINED_ML_MODELS.otc.model.W1.length > 0);
  assert.ok(TRAINED_ML_MODELS.live.model.W1.length > 0);
  assert.ok(TRAINED_ML_MODELS.otc.metrics.testAccuracy >= 85);
  assert.equal(TRAINED_ML_MODELS.live.metrics.dataSource, 'REAL_MARKET_1M');
  assert.ok(TRAINED_ML_MODELS.live.metrics.testAccuracy >= 52);
  assert.ok(TRAINED_ML_MODELS.live.metrics.highConfWinRate >= 54);

  const bullCandles = makeTrendCandles(1.08, 0.00035, 75);
  const sig = analyzeMarketSignal(bullCandles, 'LIVE', 60);
  assert.ok(sig.ml !== null);
  assert.ok(typeof sig.ml.support === 'number');
  assert.ok(typeof sig.ml.resistance === 'number');
  assert.ok(sig.ml.support < sig.ml.resistance);
  assert.ok(typeof sig.ml.probUp === 'number');
});

test('MarketEngine.syncLiveSnapshot ingests real 1m bars and freezes synthetic noise on live-synced assets', () => {
  const engine = new MarketEngine();
  const baseSec = Math.floor(Date.now() / 60000) * 60 - 70 * 60;
  const realCandles = Array.from({ length: 70 }, (_, i) => {
    const o = 45200 + i * 2;
    return { time: baseSec + i * 60, open: o, high: o + 12, low: o - 8, close: o + 5 };
  });

  const updated = engine.syncLiveSnapshot({
    ok: true,
    assets: {
      'BTCUSD-LIVE': {
        price: 45343.25,
        open24h: 45200,
        source: 'BINANCE',
        candles: realCandles
      }
    }
  });

  assert.ok(updated.includes('BTCUSD-LIVE'));
  const snapBefore = engine.getAssetSnapshot('BTCUSD-LIVE', 60);
  assert.equal(snapBefore.price, 45343.25);
  assert.equal(snapBefore.feedSource, 'BINANCE');
  assert.equal(snapBefore.session, 'LIVE • BINANCE');

  // Calling stepAll must NOT overwrite live-fed price with synthetic noise
  engine.stepAll(Date.now() + 1000);
  const snapAfter = engine.getAssetSnapshot('BTCUSD-LIVE', 60);
  assert.equal(snapAfter.price, 45343.25);
  assert.equal(snapAfter.feedSource, 'BINANCE');
});

test('Choppy/indecisive doji bars are detected and filtered to WAIT', () => {
  const choppy = [];
  const startSec = 1700000000;
  for (let i = 0; i < 60; i++) {
    const base = 1.085;
    const isUp = i % 2 === 0;
    const open = isUp ? base - 0.00002 : base + 0.00002;
    const close = isUp ? base + 0.00002 : base - 0.00002;
    choppy.push({
      time: startSec + i * 15,
      open,
      high: base + 0.00045,
      low: base - 0.00045,
      close
    });
  }
  const atrArr = computeATR(choppy, 14);
  const sr = detectSupportResistance(choppy, 55, atrArr[choppy.length - 1]);
  const meta = analyzeCandleAndChop(choppy, sr, atrArr[choppy.length - 1]);
  assert.equal(meta.isChoppy, true);

  const sig = analyzeMarketSignal(choppy, 'OTC', 15);
  assert.equal(sig.action, 'WAIT');
  assert.equal(sig.ml.isChoppy, true);
});

test('SelfLearningManager learns continuously from matured OTC and LIVE outcomes and persists state', () => {
  const tempFile = path.join(os.tmpdir(), `ryx-self-learn-${Date.now()}.json`);
  const storage = {
    load: () => (fs.existsSync(tempFile) ? fs.readFileSync(tempFile, 'utf8') : null),
    save: (json) => fs.writeFileSync(tempFile, json, 'utf8')
  };
  try {
    const learner = new SelfLearningManager({
      storage,
      sampleIntervalMs: 15000,
      batchTrigger: 4
    });
    const engine = new MarketEngine({ mlModels: learner.models });
    const baseNow = Date.now();

    for (let s = 0; s <= 150; s += 5) {
      const nowMs = baseNow + s * 1000;
      engine.stepAll(nowMs);
      learner.observeAndLearn(engine, nowMs);
    }

    const stats = learner.getStats();
    assert.ok(stats.otc.onlineUpdates >= 1, `Expected OTC onlineUpdates >= 1, got ${stats.otc.onlineUpdates}`);
    assert.ok(stats.live.onlineUpdates >= 1, `Expected LIVE onlineUpdates >= 1, got ${stats.live.onlineUpdates}`);
    assert.ok(stats.otc.samplesLearned >= 4);
    assert.ok(stats.live.samplesLearned >= 4);
    assert.ok(stats.otc.replaySize >= 4);

    learner.saveState();
    assert.ok(fs.existsSync(tempFile));

    const reloaded = new SelfLearningManager({ storage });
    const reloadedStats = reloaded.getStats();
    assert.equal(reloadedStats.otc.onlineUpdates, stats.otc.onlineUpdates);
    assert.equal(reloadedStats.live.samplesLearned, stats.live.samplesLearned);
  } finally {
    if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
  }
});

test('Vercel serverless API handlers return valid JSON responses', () => {
  const invoke = (handler, url) => {
    let body = '';
    const headers = {};
    const res = {
      statusCode: 0,
      setHeader(k, v) {
        headers[k] = v;
      },
      end(chunk) {
        body += chunk || '';
      }
    };
    handler({ url }, res);
    return { statusCode: res.statusCode, headers, json: JSON.parse(body) };
  };

  const h = invoke(healthHandler, '/api/health');
  assert.equal(h.statusCode, 200);
  assert.equal(h.json.ok, true);
  assert.equal(h.json.mode, 'vercel');

  const b = invoke(bootstrapHandler, '/api/bootstrap?assetId=EURUSD-OTC&tf=15');
  assert.equal(b.statusCode, 200);
  assert.ok(b.json.markets.length >= 12);
  assert.ok(b.json.candles.length >= 40);

  const c = invoke(candlesHandler, '/api/candles?assetId=BTCUSD-LIVE&tf=30');
  assert.equal(c.statusCode, 200);
  assert.equal(c.json.assetId, 'BTCUSD-LIVE');
  assert.ok(c.json.candles.length >= 40);
});

test('server.js default export handles Vercel Node preset requests cleanly', async () => {
  const call = async (url, method = 'GET') => {
    let body = '';
    const headers = {};
    const res = {
      statusCode: 0,
      headersSent: false,
      writeHead(code, hdrs = {}) {
        this.statusCode = code;
        Object.assign(headers, hdrs);
      },
      setHeader(k, v) {
        headers[k] = v;
      },
      end(chunk) {
        if (chunk) body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
        this.headersSent = true;
      }
    };
    await vercelHandler({ url, method }, res);
    return { statusCode: res.statusCode, headers, body };
  };

  const health = await call('/api/health');
  assert.equal(health.statusCode, 200);
  assert.equal(JSON.parse(health.body).mode, 'vercel');

  const home = await call('/');
  assert.equal(home.statusCode, 200);
  assert.ok(home.body.includes('RYNEX'));

  const shared = await call('/shared/indicators.js');
  assert.equal(shared.statusCode, 200);
  assert.ok(shared.body.includes('analyzeMarketSignal'));
});
