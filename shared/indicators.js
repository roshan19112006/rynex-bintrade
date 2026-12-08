/**
 * Rynex BinTrade — Technical Indicators, ML + Support/Resistance Engine & Binary Settlement
 * Shared between server/tests and browser client.
 */

import { computeATR, extractFeatureSnapshot } from './srStrategy.js';
import { forwardMLP } from './mlModel.js';
import { TRAINED_ML_MODELS } from './trainedModelData.js';

export function computeEMA(values, period) {
  const result = new Array(values.length).fill(null);
  if (!Array.isArray(values) || values.length < period || period <= 0) {
    return result;
  }

  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += values[i];
  }
  let ema = sum / period;
  result[period - 1] = ema;

  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    result[i] = ema;
  }
  return result;
}

export function computeRSI(closes, period = 14) {
  const result = new Array(closes.length).fill(null);
  if (!Array.isArray(closes) || closes.length <= period) {
    return result;
  }

  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }

  let avgGain = gains / period;
  let avgLoss = losses / period;
  result[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;

    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;

    if (avgLoss === 0 && avgGain === 0) {
      result[i] = 50;
    } else if (avgLoss === 0) {
      result[i] = 100;
    } else {
      const rs = avgGain / avgLoss;
      result[i] = 100 - 100 / (1 + rs);
    }
  }
  return result;
}

export function computeMACD(closes, fast = 12, slow = 26, signalPeriod = 9) {
  const len = closes.length;
  const macdLine = new Array(len).fill(null);
  const signalLine = new Array(len).fill(null);
  const histogram = new Array(len).fill(null);

  const fastEMA = computeEMA(closes, fast);
  const slowEMA = computeEMA(closes, slow);

  const validMacdValues = [];
  const validIndices = [];
  for (let i = 0; i < len; i++) {
    if (fastEMA[i] !== null && slowEMA[i] !== null) {
      macdLine[i] = fastEMA[i] - slowEMA[i];
      validMacdValues.push(macdLine[i]);
      validIndices.push(i);
    }
  }

  const rawSignal = computeEMA(validMacdValues, signalPeriod);
  for (let j = 0; j < validIndices.length; j++) {
    const idx = validIndices[j];
    if (rawSignal[j] !== null) {
      signalLine[idx] = rawSignal[j];
      histogram[idx] = macdLine[idx] - rawSignal[j];
    }
  }

  return { macdLine, signalLine, histogram };
}

export function computeBollingerBands(closes, period = 20, stdMult = 2) {
  const len = closes.length;
  const upper = new Array(len).fill(null);
  const middle = new Array(len).fill(null);
  const lower = new Array(len).fill(null);
  const percentB = new Array(len).fill(null);

  if (len < period) {
    return { upper, middle, lower, percentB };
  }

  for (let i = period - 1; i < len; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      sum += closes[j];
    }
    const mean = sum / period;

    let sqDiffSum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const d = closes[j] - mean;
      sqDiffSum += d * d;
    }
    const std = Math.sqrt(sqDiffSum / period);

    middle[i] = mean;
    upper[i] = mean + stdMult * std;
    lower[i] = mean - stdMult * std;

    const bandWidth = upper[i] - lower[i];
    percentB[i] = bandWidth === 0 ? 0.5 : (closes[i] - lower[i]) / bandWidth;
  }

  return { upper, middle, lower, percentB };
}

export function computeStochastic(candles, kPeriod = 14, dPeriod = 3) {
  const len = candles.length;
  const kLine = new Array(len).fill(null);
  const dLine = new Array(len).fill(null);

  if (len < kPeriod) {
    return { kLine, dLine };
  }

  for (let i = kPeriod - 1; i < len; i++) {
    let highestHigh = -Infinity;
    let lowestLow = Infinity;
    for (let j = i - kPeriod + 1; j <= i; j++) {
      if (candles[j].high > highestHigh) highestHigh = candles[j].high;
      if (candles[j].low < lowestLow) lowestLow = candles[j].low;
    }
    const range = highestHigh - lowestLow;
    kLine[i] = range === 0 ? 50 : ((candles[i].close - lowestLow) / range) * 100;
  }

  for (let i = kPeriod - 1 + dPeriod - 1; i < len; i++) {
    let sum = 0;
    let valid = true;
    for (let j = i - dPeriod + 1; j <= i; j++) {
      if (kLine[j] === null) {
        valid = false;
        break;
      }
      sum += kLine[j];
    }
    if (valid) {
      dLine[i] = sum / dPeriod;
    }
  }

  return { kLine, dLine };
}

function getCandlePatternBias(candles) {
  if (candles.length < 3) return { bullishRejection: false, bearishRejection: false, momentum: 0 };
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];

  const body = Math.abs(last.close - last.open);
  const range = Math.max(last.high - last.low, 1e-9);
  const upperWick = last.high - Math.max(last.open, last.close);
  const lowerWick = Math.min(last.open, last.close) - last.low;

  const bullishRejection = lowerWick > Math.max(body * 1.35, range * 0.42);
  const bearishRejection = upperWick > Math.max(body * 1.35, range * 0.42);
  const momentum = last.close > prev.close ? 1 : last.close < prev.close ? -1 : 0;

  return { bullishRejection, bearishRejection, momentum };
}

/**
 * Generates an accurate BUY / SELL / WAIT signal calibrated for either OTC or LIVE markets.
 * @param {Array<{time:number, open:number, high:number, low:number, close:number}>} candles
 * @param {'OTC'|'LIVE'} marketType
 * @param {number} timeframeSeconds
 */
export function analyzeMarketSignal(candles, marketType = 'LIVE', timeframeSeconds = 15, customModels = null) {
  const normalizedMarket = marketType === 'OTC' ? 'OTC' : 'LIVE';

  if (!Array.isArray(candles) || candles.length < 40) {
    return {
      action: 'WAIT',
      strength: 'NEUTRAL',
      confidence: 50,
      score: 0,
      marketType: normalizedMarket,
      engineName: normalizedMarket === 'OTC' ? 'OTC ML + S/R Range Engine' : 'Live ML + S/R Breakout Engine',
      suggestedExpiry: Math.max(30, timeframeSeconds * 2),
      reasons: ['Gathering minimum 40 candles for indicator & ML convergence'],
      ml: null,
      indicators: {
        ema: { state: 'NEUTRAL', label: '--' },
        rsi: { value: null, state: 'NEUTRAL', label: '--' },
        macd: { state: 'NEUTRAL', label: '--' },
        bollinger: { percentB: null, state: 'NEUTRAL', label: '--' },
        stoch: { k: null, d: null, state: 'NEUTRAL', label: '--' }
      }
    };
  }

  const closes = candles.map((c) => c.close);
  const lastIdx = closes.length - 1;
  const prevIdx = lastIdx - 1;

  const ema9 = computeEMA(closes, 9);
  const ema21 = computeEMA(closes, 21);
  const ema50 = computeEMA(closes, 50);
  const rsiArr = computeRSI(closes, 14);
  const macd = computeMACD(closes, 12, 26, 9);
  const bb = computeBollingerBands(closes, 20, 2);
  const stoch = computeStochastic(candles, 14, 3);
  const pattern = getCandlePatternBias(candles);

  const e9 = ema9[lastIdx];
  const e21 = ema21[lastIdx];
  const e50 = ema50[lastIdx] ?? e21;
  const prevE9 = ema9[prevIdx];
  const prevE21 = ema21[prevIdx];

  const rsi = rsiArr[lastIdx] ?? 50;
  const prevRsi = rsiArr[prevIdx] ?? rsi;

  const macdLine = macd.macdLine[lastIdx] ?? 0;
  const macdSig = macd.signalLine[lastIdx] ?? 0;
  const hist = macd.histogram[lastIdx] ?? 0;
  const prevHist = macd.histogram[prevIdx] ?? hist;

  const percentB = bb.percentB[lastIdx] ?? 0.5;
  const close = closes[lastIdx];
  const bbMid = bb.middle[lastIdx] ?? close;

  const k = stoch.kLine[lastIdx] ?? 50;
  const d = stoch.dLine[lastIdx] ?? 50;

  let score = 0;
  let bullVotes = 0;
  let bearVotes = 0;
  const reasons = [];

  // Indicator states for transparent UI display
  let emaState = 'NEUTRAL';
  let rsiState = 'NEUTRAL';
  let macdState = 'NEUTRAL';
  let bbState = 'NEUTRAL';
  let stochState = 'NEUTRAL';

  if (normalizedMarket === 'LIVE') {
    // 1. EMA Trend Stack (dominant in Live sessions)
    if (e9 > e21 && e21 > e50) {
      score += 2.4;
      bullVotes++;
      emaState = 'BUY';
      reasons.push('EMA 9 > 21 > 50 bullish trend alignment');
    } else if (e9 < e21 && e21 < e50) {
      score -= 2.4;
      bearVotes++;
      emaState = 'SELL';
      reasons.push('EMA 9 < 21 < 50 bearish trend alignment');
    } else if (e9 > e21) {
      score += 1.2;
      bullVotes++;
      emaState = 'BUY';
      reasons.push('EMA 9 crossed above EMA 21');
    } else if (e9 < e21) {
      score -= 1.2;
      bearVotes++;
      emaState = 'SELL';
      reasons.push('EMA 9 crossed below EMA 21');
    }

    if (prevE9 !== null && prevE21 !== null) {
      if (prevE9 <= prevE21 && e9 > e21) {
        score += 1.1;
        reasons.push('Fresh bullish EMA 9/21 crossover');
      } else if (prevE9 >= prevE21 && e9 < e21) {
        score -= 1.1;
        reasons.push('Fresh bearish EMA 9/21 crossover');
      }
    }

    // 2. MACD Momentum (consider both histogram slope and zero-line regime)
    const macdEps = Math.abs(macdLine) * 0.04;
    if ((hist > macdEps && (hist >= prevHist || macdLine > 0)) || (macdLine > 0 && hist >= -macdEps)) {
      score += hist > macdEps && hist >= prevHist ? 1.7 : 1.2;
      bullVotes++;
      macdState = 'BUY';
      reasons.push('MACD bullish momentum active');
    } else if ((hist < -macdEps && (hist <= prevHist || macdLine < 0)) || (macdLine < 0 && hist <= macdEps)) {
      score -= hist < -macdEps && hist <= prevHist ? 1.7 : 1.2;
      bearVotes++;
      macdState = 'SELL';
      reasons.push('MACD bearish momentum active');
    } else if (macdLine > macdSig) {
      score += 0.6;
      macdState = 'BUY';
    } else if (macdLine < macdSig) {
      score -= 0.6;
      macdState = 'SELL';
    }

    // 3. RSI Momentum & Exhaustion Guard
    if (rsi >= 52 && rsi <= 74 && rsi >= prevRsi - 0.5) {
      score += 1.4;
      bullVotes++;
      rsiState = 'BUY';
      reasons.push(`RSI(${rsi.toFixed(1)}) in bullish momentum zone`);
    } else if (rsi <= 48 && rsi >= 26 && rsi <= prevRsi + 0.5) {
      score -= 1.4;
      bearVotes++;
      rsiState = 'SELL';
      reasons.push(`RSI(${rsi.toFixed(1)}) in bearish momentum zone`);
    } else if (rsi > 76) {
      // Exhaustion zone: if meaningfully turning down, bearish; otherwise dampen chasing top
      if ((rsi < prevRsi - 1.0 && close < closes[prevIdx]) || pattern.bearishRejection) {
        score -= 1.5;
        bearVotes++;
        rsiState = 'SELL';
        reasons.push(`RSI(${rsi.toFixed(1)}) overbought exhaustion`);
      } else {
        score -= 0.3;
        rsiState = 'NEUTRAL';
        reasons.push(`RSI(${rsi.toFixed(1)}) overbought — caution chasing`);
      }
    } else if (rsi < 24) {
      // Exhaustion zone: if meaningfully turning up, bullish; otherwise dampen chasing bottom
      if ((rsi > prevRsi + 1.0 && close > closes[prevIdx]) || pattern.bullishRejection) {
        score += 1.5;
        bullVotes++;
        rsiState = 'BUY';
        reasons.push(`RSI(${rsi.toFixed(1)}) oversold rebound zone`);
      } else {
        score += 0.3;
        rsiState = 'NEUTRAL';
        reasons.push(`RSI(${rsi.toFixed(1)}) oversold — caution selling bottom`);
      }
    }

    // 4. Bollinger Position
    if (close > bbMid && percentB <= 0.96) {
      score += 0.9;
      bullVotes++;
      bbState = 'BUY';
    } else if (close < bbMid && percentB >= 0.04) {
      score -= 0.9;
      bearVotes++;
      bbState = 'SELL';
    } else if (percentB > 1.05 && hist < prevHist) {
      score -= 0.8;
      bbState = 'SELL';
      reasons.push('Price overextended above Upper Bollinger Band');
    } else if (percentB < -0.05 && hist > prevHist) {
      score += 0.8;
      bbState = 'BUY';
      reasons.push('Price overextended below Lower Bollinger Band');
    }

    // 5. Stochastic Confirmation (avoid entering into active mid-zone pullback)
    if (k > d + 1 && k < 84) {
      score += 0.9;
      bullVotes++;
      stochState = 'BUY';
    } else if (k < d - 1 && k > 16) {
      score -= 0.9;
      bearVotes++;
      stochState = 'SELL';
    } else if (k < d - 4 && k < 75 && e9 > e21) {
      score -= 1.1;
      stochState = 'SELL';
    } else if (k > d + 4 && k > 25 && e9 < e21) {
      score += 1.1;
      stochState = 'BUY';
    }
  } else {
    // OTC MARKET ENGINE: Confirmed Mean-Reversion + Clean Mid-Channel Momentum
    const lastCandle = candles[lastIdx];
    const isBullCandle = lastCandle.close >= lastCandle.open;
    const isBearCandle = lastCandle.close <= lastCandle.open;
    const rsiTurningUp = rsi > prevRsi + 0.5;
    const rsiTurningDown = rsi < prevRsi - 0.5;
    const histRising = hist > prevHist;
    const histFalling = hist < prevHist;

    // 1. Bollinger Band Extremes WITH Turn Confirmation (avoid falling knives)
    if (percentB <= 0.14 && (rsiTurningUp || k > d + 2 || pattern.bullishRejection) && (histRising || isBullCandle)) {
      score += 2.7;
      bullVotes++;
      bbState = 'BUY';
      reasons.push('OTC lower-band support with bullish reversal confirmation');
    } else if (percentB >= 0.86 && (rsiTurningDown || k < d - 2 || pattern.bearishRejection) && (histFalling || isBearCandle)) {
      score -= 2.7;
      bearVotes++;
      bbState = 'SELL';
      reasons.push('OTC upper-band resistance with bearish reversal confirmation');
    } else if (percentB <= 0.14 && !isBullCandle && rsi < prevRsi) {
      score -= 0.7;
      bbState = 'NEUTRAL';
      reasons.push('OTC price still accelerating down — awaiting turn');
    } else if (percentB >= 0.86 && !isBearCandle && rsi > prevRsi) {
      score += 0.7;
      bbState = 'NEUTRAL';
      reasons.push('OTC price still accelerating up — awaiting fade');
    } else if (percentB >= 0.45 && percentB <= 0.68 && e9 > e21 && hist > 0 && histRising) {
      score += 1.6;
      bullVotes++;
      bbState = 'BUY';
      reasons.push('OTC bullish mid-channel continuation');
    } else if (percentB >= 0.32 && percentB <= 0.55 && e9 < e21 && hist < 0 && histFalling) {
      score -= 1.6;
      bearVotes++;
      bbState = 'SELL';
      reasons.push('OTC bearish mid-channel continuation');
    }

    // 2. RSI Overbought / Oversold Hook & Channel Zone
    if (rsi <= 32 && (rsiTurningUp || pattern.bullishRejection || (isBullCandle && histRising))) {
      score += 2.1;
      bullVotes++;
      rsiState = 'BUY';
      reasons.push(`OTC RSI(${rsi.toFixed(1)}) oversold hook upward`);
    } else if (rsi >= 68 && (rsiTurningDown || pattern.bearishRejection || (isBearCandle && histFalling))) {
      score -= 2.1;
      bearVotes++;
      rsiState = 'SELL';
      reasons.push(`OTC RSI(${rsi.toFixed(1)}) overbought hook downward`);
    } else if (rsi >= 50 && rsi <= 61 && rsi >= prevRsi && e9 > e21) {
      score += 1.0;
      bullVotes++;
      rsiState = 'BUY';
    } else if (rsi >= 39 && rsi <= 50 && rsi <= prevRsi && e9 < e21) {
      score -= 1.0;
      bearVotes++;
      rsiState = 'SELL';
    }

    // 3. Stochastic Fast Trigger
    if (k < 32 && k > d + 2) {
      score += 1.7;
      bullVotes++;
      stochState = 'BUY';
      reasons.push(`Stochastic(${k.toFixed(0)}) bullish cross from oversold`);
    } else if (k > 68 && k < d - 2) {
      score -= 1.7;
      bearVotes++;
      stochState = 'SELL';
      reasons.push(`Stochastic(${k.toFixed(0)}) bearish cross from overbought`);
    } else if (k > d + 4 && k < 72) {
      score += 0.8;
      stochState = 'BUY';
    } else if (k < d - 4 && k > 28) {
      score -= 0.8;
      stochState = 'SELL';
    }

    // 4. Micro-EMA & MACD Histogram Slope
    if (e9 > e21) {
      score += 0.9;
      bullVotes++;
      emaState = 'BUY';
    } else if (e9 < e21) {
      score -= 0.9;
      bearVotes++;
      emaState = 'SELL';
    }

    if (histRising && hist > 0) {
      score += 1.1;
      bullVotes++;
      macdState = 'BUY';
    } else if (histFalling && hist < 0) {
      score -= 1.1;
      bearVotes++;
      macdState = 'SELL';
    } else if (histRising) {
      score += 0.5;
      macdState = 'BUY';
    } else if (histFalling) {
      score -= 0.5;
      macdState = 'SELL';
    }

    // 5. Candle Wick Rejection Confirmation
    if (pattern.bullishRejection && percentB < 0.35) {
      score += 1.2;
      reasons.push('Lower-wick rejection candle confirms buyer defense');
    } else if (pattern.bearishRejection && percentB > 0.65) {
      score -= 1.2;
      reasons.push('Upper-wick rejection candle confirms seller defense');
    }
  }

  // 6. Support, Resistance, Range Bounce, Breakout & Trained ML Neural Net Layer
  const atrArr = computeATR(candles, 14);
  const mlSnap = extractFeatureSnapshot(candles, {
    closes,
    ema9,
    ema21,
    rsiArr,
    macd,
    bb,
    atrArr
  });

  const activeModels = customModels || TRAINED_ML_MODELS;
  const mlBundle = normalizedMarket === 'OTC' ? activeModels.otc : activeModels.live;
  let probUp = 0.5;
  let mlState = 'NEUTRAL';
  let srMeta = null;

  if (mlSnap && mlBundle?.model) {
    const mlOut = forwardMLP(mlBundle.model, mlSnap.features);
    probUp = mlOut.probUp;
    const mlEdge = (probUp - 0.5) * 6.5;
    score += mlEdge;

    if (probUp >= 0.60) {
      bullVotes++;
      mlState = 'BUY';
    } else if (probUp <= 0.40) {
      bearVotes++;
      mlState = 'SELL';
    }

    const { sr, candleMeta } = mlSnap;

    if (candleMeta.bounceUp) {
      score += 1.5;
      bullVotes++;
      reasons.unshift('Support range bounce confirmed');
    } else if (candleMeta.bounceDown) {
      score -= 1.5;
      bearVotes++;
      reasons.unshift('Resistance range bounce confirmed');
    } else if (candleMeta.breakoutUp) {
      score += 1.6;
      bullVotes++;
      reasons.unshift('Clean bullish breakout above resistance');
    } else if (candleMeta.breakoutDown) {
      score -= 1.6;
      bearVotes++;
      reasons.unshift('Clean bearish breakdown below support');
    }

    srMeta = {
      probUp: Number(probUp.toFixed(3)),
      probDown: Number((1 - probUp).toFixed(3)),
      testAccuracy: mlBundle.metrics?.testAccuracy ?? null,
      highConfWinRate: mlBundle.metrics?.highConfWinRate ?? null,
      support: sr.support,
      resistance: sr.resistance,
      supportTouches: sr.supportTouches,
      resistanceTouches: sr.resistanceTouches,
      rangePos: Number(sr.rangePos.toFixed(2)),
      setup: candleMeta.setup,
      chopScore: Number(candleMeta.chopScore.toFixed(2)),
      isChoppy: candleMeta.isChoppy,
      bodyRatio: Number(candleMeta.bodyRatio.toFixed(2)),
      mlState
    };
  }

  let action = 'WAIT';
  let strength = 'NEUTRAL';

  if (srMeta?.isChoppy) {
    action = 'WAIT';
    strength = 'CHOPPY / WAIT';
    reasons.unshift('Choppy / indecisive bars detected — sitting out');
  } else if (score >= 4.2 && probUp >= 0.54) {
    action = 'BUY';
    strength = 'STRONG BUY';
  } else if (score >= 2.2 && probUp >= 0.52) {
    action = 'BUY';
    strength = 'BUY';
  } else if (score <= -4.2 && probUp <= 0.46) {
    action = 'SELL';
    strength = 'STRONG SELL';
  } else if (score <= -2.2 && probUp <= 0.48) {
    action = 'SELL';
    strength = 'SELL';
  }

  const totalVotes = Math.max(1, bullVotes + bearVotes);
  const dominantVotes = action === 'BUY' ? bullVotes : action === 'SELL' ? bearVotes : Math.max(bullVotes, bearVotes);
  const agreementRatio = dominantVotes / totalVotes;
  const absScore = Math.abs(score);
  const mlDirectionalProb = action === 'BUY' ? probUp : action === 'SELL' ? 1 - probUp : Math.max(probUp, 1 - probUp);

  const confidence =
    action === 'WAIT'
      ? Math.round(48 + Math.min(8, absScore * 3))
      : Math.min(97, Math.max(60, Math.round(mlDirectionalProb * 55 + absScore * 3.8 + agreementRatio * 12)));

  const suggestedExpiry =
    normalizedMarket === 'OTC'
      ? Math.min(120, Math.max(30, timeframeSeconds * 2))
      : Math.min(300, Math.max(60, timeframeSeconds * 4));

  if (reasons.length === 0) {
    reasons.push('Mixed indicator & ML signals — waiting for clearer edge');
  }

  return {
    action,
    strength,
    confidence,
    score: Number(score.toFixed(2)),
    marketType: normalizedMarket,
    engineName: normalizedMarket === 'OTC' ? 'OTC ML + S/R Range Engine' : 'Live ML + S/R Breakout Engine',
    suggestedExpiry,
    reasons: reasons.slice(0, 3),
    ml: srMeta,
    indicators: {
      ema: {
        state: emaState,
        label: e9 > e21 ? '9 > 21' : e9 < e21 ? '9 < 21' : 'FLAT'
      },
      rsi: {
        value: Number(rsi.toFixed(1)),
        state: rsiState,
        label: rsi.toFixed(1)
      },
      macd: {
        state: macdState,
        label: hist >= 0 ? `+${hist.toFixed(5)}` : hist.toFixed(5)
      },
      bollinger: {
        percentB: Number(percentB.toFixed(2)),
        state: bbState,
        label: `${Math.round(percentB * 100)}%B`
      },
      stoch: {
        k: Number(k.toFixed(1)),
        d: Number(d.toFixed(1)),
        state: stochState,
        label: `${Math.round(k)}/${Math.round(d)}`
      }
    }
  };
}

/**
 * Evaluates a binary option trade at expiration.
 * BUY (Call/Higher) wins when exitPrice > entryPrice.
 * SELL (Put/Lower) wins when exitPrice < entryPrice.
 * Equal entry & exit returns stake as TIE.
 */
export function evaluateBinaryTrade(direction, entryPrice, exitPrice, stake, payoutRate = 0.85) {
  const dir = String(direction || '').toUpperCase();
  const normalizedDir = dir === 'BUY' || dir === 'CALL' || dir === 'HIGHER' ? 'BUY' : 'SELL';

  let outcome = 'LOSS';
  if (exitPrice === entryPrice) {
    outcome = 'TIE';
  } else if (normalizedDir === 'BUY' && exitPrice > entryPrice) {
    outcome = 'WIN';
  } else if (normalizedDir === 'SELL' && exitPrice < entryPrice) {
    outcome = 'WIN';
  }

  if (outcome === 'WIN') {
    const profit = Number((stake * payoutRate).toFixed(2));
    return {
      direction: normalizedDir,
      outcome,
      profit,
      returnAmount: Number((stake + profit).toFixed(2))
    };
  }
  if (outcome === 'TIE') {
    return {
      direction: normalizedDir,
      outcome,
      profit: 0,
      returnAmount: Number(stake.toFixed(2))
    };
  }
  return {
    direction: normalizedDir,
    outcome,
    profit: Number((-stake).toFixed(2)),
    returnAmount: 0
  };
}
