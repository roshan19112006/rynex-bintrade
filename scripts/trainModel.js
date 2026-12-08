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

function buildAssetCandles(asset, totalSeconds = 18000, tfSeconds = 15) {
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
  engine.seedHistory(state, endSec, totalSeconds);
  return engine.rebuildCandles(state, tfSeconds);
}

function collectSamplesForMarketType(marketType, horizonBars, episodes = 3) {
  const targetAssets = ASSETS.filter((a) => a.marketType === marketType);
  const trainSamples = [];
  const testSamples = [];

  for (let ep = 0; ep < episodes; ep++) {
    for (const asset of targetAssets) {
      // Build full 1000-candle history per episode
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

      // Aggregate all 15s candles (1000 candles per episode)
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
      const fullCandles = Array.from(map.values());
      if (fullCandles.length < 120) continue;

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

        const slicePre = {
          closes: closes.slice(0, i + 1),
          ema9: precomputed.ema9.slice(0, i + 1),
          ema21: precomputed.ema21.slice(0, i + 1),
          rsiArr: precomputed.rsiArr.slice(0, i + 1),
          macd: {
            histogram: precomputed.macd.histogram.slice(0, i + 1)
          },
          bb: {
            percentB: precomputed.bb.percentB.slice(0, i + 1)
          },
          atrArr: precomputed.atrArr.slice(0, i + 1)
        };

        const snap = extractFeatureSnapshot(fullCandles.slice(0, i + 1), slicePre);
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
  }

  return { trainSamples, testSamples };
}

function trainAndEvaluate(marketType, horizonBars, seed) {
  console.log(`\nCollecting ${marketType} Support/Resistance/Range dataset (horizon=${horizonBars * 15}s)...`);
  const { trainSamples, testSamples } = collectSamplesForMarketType(marketType, horizonBars, 3);
  console.log(`${marketType} samples -> Train: ${trainSamples.length}, Out-of-Sample Test: ${testSamples.length}`);

  const model = trainMLP(trainSamples, testSamples, {
    hiddenSize: 24,
    epochs: 75,
    batchSize: 64,
    lr: 0.008,
    l2: 0.001,
    seed
  });

  const trainEval = evaluateSamples(model, trainSamples, 0.6);
  const testEvalAll = evaluateSamples(model, testSamples, 0.6);
  const nonChoppyTest = testSamples.filter((s) => !s.isChoppy);
  const testEvalFiltered = evaluateSamples(model, nonChoppyTest, 0.6);

  console.log(`${marketType} Train Accuracy: ${trainEval.accuracy}% | High-Conf WinRate: ${trainEval.highConfWinRate}%`);
  console.log(`${marketType} OOS Test Accuracy (All): ${testEvalAll.accuracy}% | High-Conf WinRate: ${testEvalAll.highConfWinRate}% (${testEvalAll.highConfCount} signals)`);
  console.log(`${marketType} OOS Test (Chop-Filtered High-Conf WinRate): ${testEvalFiltered.highConfWinRate}% (${testEvalFiltered.highConfCount} signals)`);

  return {
    model,
    metrics: {
      horizonSeconds: horizonBars * 15,
      trainSamples: trainSamples.length,
      testSamples: testSamples.length,
      trainAccuracy: trainEval.accuracy,
      testAccuracy: testEvalAll.accuracy,
      highConfWinRate: testEvalFiltered.highConfWinRate,
      highConfSignals: testEvalFiltered.highConfCount
    }
  };
}

function main() {
  const otc = trainAndEvaluate('OTC', 2, 101); // 30s horizon
  const live = trainAndEvaluate('LIVE', 4, 202); // 60s horizon

  const bundle = {
    version: '1.0.0',
    strategy: 'Support, Resistance, Range Bounces, Breakouts & Chop Filter (MLP Neural Net)',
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
