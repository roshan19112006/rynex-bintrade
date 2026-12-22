/**
 * Rynex BinTrade — ML Model Training Pipeline
 * Trains specialized OTC and LIVE neural networks on Support, Resistance,
 * Range Bounces, Breakouts, and Chop/Indecision features.
 * Evaluates strictly on chronological out-of-sample test splits.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ASSETS, MarketEngine } from '../shared/marketEngine.js';
import {
  computeEMA,
  computeRSI,
  computeMACD,
  computeBollingerBands
} from '../shared/indicators.js';
import { computeATR, extractFeatureSnapshot } from '../shared/srStrategy.js';
import { trainMLP, evaluateSamples } from '../shared/mlModel.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

async function fetchYahooRealCandles(symbol, interval = '1m', range = '5d') {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(12000)
  });
  if (!res.ok) throw new Error(`Yahoo HTTP ${res.status} for ${symbol}`);
  const data = await res.json();
  const result = data.chart?.result?.[0];
  const timestamps = result?.timestamp || [];
  const quote = result?.indicators?.quote?.[0] || {};
  const candles = [];
  for (let i = 0; i < timestamps.length; i++) {
    const o = quote.open?.[i];
    const h = quote.high?.[i];
    const l = quote.low?.[i];
    const c = quote.close?.[i];
    if (o != null && h != null && l != null && c != null && o > 0 && c > 0) {
      candles.push({ time: timestamps[i], open: o, high: h, low: l, close: c });
    }
  }
  return candles;
}

function extractWindowSamples(fullCandles, horizonBars, trainSamples, testSamples) {
  if (fullCandles.length < 120) return;

  const closes = fullCandles.map((c) => c.close);
  const precomputed = {
    closes,
    ema9: computeEMA(closes, 9),
    ema21: computeEMA(closes, 21),
    rsiArr: computeRSI(closes, 14),
    macd: computeMACD(closes, 12, 26, 9),
    bb: computeBollingerBands(closes, 20, 2),
    atrArr: computeATR(fullCandles, 14)
  };

  const splitIdx = Math.floor(fullCandles.length * 0.7);
  for (let i = 55; i < fullCandles.length - horizonBars; i++) {
    const curClose = fullCandles[i].close;
    const futClose = fullCandles[i + horizonBars].close;
    if (futClose === curClose) continue;

    const s = Math.max(0, i - 79);
    const slicePre = {
      closes: closes.slice(s, i + 1),
      ema9: precomputed.ema9.slice(s, i + 1),
      ema21: precomputed.ema21.slice(s, i + 1),
      rsiArr: precomputed.rsiArr.slice(s, i + 1),
      macd: {
        histogram: precomputed.macd.histogram.slice(s, i + 1)
      },
      bb: {
        percentB: precomputed.bb.percentB.slice(s, i + 1)
      },
      atrArr: precomputed.atrArr.slice(s, i + 1)
    };

    const snap = extractFeatureSnapshot(fullCandles.slice(s, i + 1), slicePre);
    if (!snap) continue;

    const sample = {
      features: snap.features,
      label: futClose > curClose ? 1 : 0,
      isChoppy: snap.candleMeta.isChoppy
    };

    if (i < splitIdx) trainSamples.push(sample);
    else if (i >= splitIdx + horizonBars) testSamples.push(sample);
  }
}

function collectSamplesForMarketType(marketType, horizonBars, episodes = 3) {
  const targetAssets = ASSETS.filter((a) => a.marketType === marketType);
  const trainSamples = [];
  const testSamples = [];

  for (let ep = 0; ep < episodes; ep++) {
    for (const asset of targetAssets) {
      const engine = new MarketEngine();
      const state = {
        asset,
        price: asset.basePrice,
        open24h: asset.basePrice,
        trendBias: (Math.random() < 0.5 ? 1 : -1) * asset.volatility * 0.22,
        lastDelta: 0,
        regimePhase: Math.random() * Math.PI * 2,
        ticks: [],
        candlesByTf: new Map()
      };
      const endSec = Math.floor(Date.now() / 1000);
      engine.seedHistory(state, endSec, 15000);

      const map = new Map();
      for (const tick of state.ticks) {
        const bucket = Math.floor(tick.time / 15) * 15;
        const ex = map.get(bucket);
        if (!ex) {
          map.set(bucket, {
            time: bucket,
            open: tick.price,
            high: tick.price,
            low: tick.price,
            close: tick.price
          });
        } else {
          if (tick.price > ex.high) ex.high = tick.price;
          if (tick.price < ex.low) ex.low = tick.price;
          ex.close = tick.price;
        }
      }
      extractWindowSamples(Array.from(map.values()), horizonBars, trainSamples, testSamples);
    }
  }

  return { trainSamples, testSamples };
}

async function collectRealLiveSamples(horizonBars = 1) {
  const realSymbols = ['BTC-USD', 'ETH-USD', 'EURUSD=X', 'GBPUSD=X', 'USDJPY=X', 'AUDCAD=X', 'GC=F'];
  const trainSamples = [];
  const testSamples = [];

  const fetched = await Promise.all(
    realSymbols.map(async (sym) => {
      try {
        const candles = await fetchYahooRealCandles(sym, '1m', '5d');
        console.log(`  Fetched ${candles.length} real 1m candles for ${sym}`);
        return candles;
      } catch (err) {
        console.warn(`  Warning: failed to fetch ${sym}: ${err.message}`);
        return [];
      }
    })
  );

  for (const candles of fetched) {
    extractWindowSamples(candles, horizonBars, trainSamples, testSamples);
  }

  return { trainSamples, testSamples };
}

async function trainAndEvaluate(marketType, horizonBars, seed, barSeconds = 15, confThr = 0.6, useRealFeed = false) {
  console.log(`\nCollecting ${marketType} Support/Resistance/Range dataset (horizon=${horizonBars * barSeconds}s)...`);
  const { trainSamples, testSamples } = useRealFeed
    ? await collectRealLiveSamples(horizonBars)
    : collectSamplesForMarketType(marketType, horizonBars, 3);
  console.log(`${marketType} samples -> Train: ${trainSamples.length}, Out-of-Sample Test: ${testSamples.length}`);

  const model = trainMLP(trainSamples, testSamples, {
    hiddenSize: 24,
    epochs: useRealFeed ? 85 : 75,
    batchSize: 64,
    lr: useRealFeed ? 0.0045 : 0.008,
    l2: useRealFeed ? 0.002 : 0.001,
    seed
  });

  const trainEval = evaluateSamples(model, trainSamples, confThr);
  const testEvalAll = evaluateSamples(model, testSamples, confThr);
  const nonChoppyTest = testSamples.filter((s) => !s.isChoppy);
  const testEvalFiltered = evaluateSamples(model, nonChoppyTest, confThr);

  console.log(`${marketType} Train Accuracy: ${trainEval.accuracy}% | High-Conf WinRate: ${trainEval.highConfWinRate}%`);
  console.log(`${marketType} OOS Test Accuracy (All): ${testEvalAll.accuracy}% | High-Conf WinRate: ${testEvalAll.highConfWinRate}% (${testEvalAll.highConfCount} signals)`);
  console.log(`${marketType} OOS Test (Chop-Filtered High-Conf WinRate): ${testEvalFiltered.highConfWinRate}% (${testEvalFiltered.highConfCount} signals)`);

  return {
    model,
    metrics: {
      horizonSeconds: horizonBars * barSeconds,
      dataSource: useRealFeed ? 'REAL_MARKET_1M' : 'OTC_ENGINE_15S',
      trainSamples: trainSamples.length,
      testSamples: testSamples.length,
      trainAccuracy: trainEval.accuracy,
      testAccuracy: testEvalAll.accuracy,
      highConfWinRate: testEvalFiltered.highConfWinRate,
      highConfSignals: testEvalFiltered.highConfCount
    }
  };
}

async function main() {
  const otc = await trainAndEvaluate('OTC', 2, 101, 15, 0.6, false); // 30s OTC horizon
  const live = await trainAndEvaluate('LIVE', 1, 202, 60, 0.55, true); // 60s Real Live Market horizon

  const bundle = {
    version: '2.0.0',
    strategy: 'Real Live Market 1m + OTC S/R Range, Breakout & Chop Filter (MLP Neural Net)',
    trainedAt: new Date().toISOString(),
    otc,
    live
  };

  const outJsPath = path.join(ROOT_DIR, 'shared', 'trainedModelData.js');
  const fileContent =
    `// Auto-generated by scripts/trainModel.js — Do not edit manually.\n` +
    `export const TRAINED_ML_MODELS = ${JSON.stringify(bundle, null, 2)};\n`;

  fs.writeFileSync(outJsPath, fileContent, 'utf8');
  console.log(`\nSaved trained ML models to ${outJsPath}`);
}

main();
