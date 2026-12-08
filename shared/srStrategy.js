/**
 * Rynex BinTrade — Support, Resistance, Range Bounce, Breakout & Chop Filter
 * Extracts horizontal S/R zones, candle quality, choppiness, and 18 ML features.
 */

import {
  computeEMA,
  computeRSI,
  computeMACD,
  computeBollingerBands
} from './indicators.js';

export function computeATR(candles, period = 14) {
  const len = candles.length;
  const atr = new Array(len).fill(null);
  if (len < period + 1) return atr;

  const tr = new Array(len).fill(0);
  tr[0] = candles[0].high - candles[0].low;
  for (let i = 1; i < len; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    const pc = candles[i - 1].close;
    tr[i] = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
  }

  let sum = 0;
  for (let i = 1; i <= period; i++) sum += tr[i];
  let cur = sum / period;
  atr[period] = cur;

  for (let i = period + 1; i < len; i++) {
    cur = (cur * (period - 1) + tr[i]) / period;
    atr[i] = cur;
  }
  return atr;
}

/**
 * Detects the strongest horizontal Support (floor) and Resistance (ceiling)
 * over the recent lookback window by clustering swing highs and swing lows.
 */
export function detectSupportResistance(candles, lookback = 55, currentAtr = null) {
  const len = candles.length;
  if (len < 15) {
    const close = candles[len - 1]?.close ?? 1;
    return {
      support: close * 0.999,
      resistance: close * 1.001,
      supportTouches: 1,
      resistanceTouches: 1,
      rangeWidth: close * 0.002,
      rangePos: 0.5
    };
  }

  const start = Math.max(0, len - lookback);
  const window = candles.slice(start);
  const wLen = window.length;

  let avgRange = 0;
  for (const c of window) avgRange += Math.max(c.high - c.low, 1e-9);
  avgRange /= wLen;
  const atr = currentAtr && currentAtr > 0 ? currentAtr : Math.max(avgRange, 1e-8);
  const clusterTol = atr * 0.45;

  const swingHighs = [];
  const swingLows = [];

  // Use confirmed pivots up to wLen - 2
  for (let i = 2; i < wLen - 1; i++) {
    const c = window[i];
    if (c.high >= window[i - 1].high && c.high >= window[i - 2].high && c.high >= window[i + 1].high) {
      swingHighs.push(c.high);
    }
    if (c.low <= window[i - 1].low && c.low <= window[i - 2].low && c.low <= window[i + 1].low) {
      swingLows.push(c.low);
    }
  }

  // Fallback to window quartiles/extremes if few pivots formed
  if (swingHighs.length === 0) {
    swingHighs.push(Math.max(...window.slice(0, -1).map((c) => c.high)));
  }
  if (swingLows.length === 0) {
    swingLows.push(Math.min(...window.slice(0, -1).map((c) => c.low)));
  }

  const pickBestCluster = (levels, preferLatestRef) => {
    const clusters = [];
    for (const lvl of levels) {
      let matched = null;
      for (const cl of clusters) {
        if (Math.abs(cl.avg - lvl) <= clusterTol) {
          matched = cl;
          break;
        }
      }
      if (matched) {
        matched.values.push(lvl);
        matched.avg = matched.values.reduce((a, b) => a + b, 0) / matched.values.length;
      } else {
        clusters.push({ avg: lvl, values: [lvl] });
      }
    }

    // Score clusters by touch count & proximity to recent price action
    clusters.sort((a, b) => {
      const scoreA = a.values.length * 2 - Math.abs(a.avg - preferLatestRef) / (atr * 8);
      const scoreB = b.values.length * 2 - Math.abs(b.avg - preferLatestRef) / (atr * 8);
      return scoreB - scoreA;
    });

    return { level: clusters[0].avg, touches: clusters[0].values.length };
  };

  const lastClose = window[wLen - 1].close;
  const resCluster = pickBestCluster(swingHighs, lastClose);
  const supCluster = pickBestCluster(swingLows, lastClose);

  let support = supCluster.level;
  let resistance = resCluster.level;
  if (resistance <= support + atr * 0.4) {
    const hi = Math.max(...window.map((c) => c.high));
    const lo = Math.min(...window.map((c) => c.low));
    support = lo;
    resistance = Math.max(hi, lo + atr);
  }

  const rangeWidth = Math.max(resistance - support, atr * 0.5);
  const rangePos = (lastClose - support) / rangeWidth;

  return {
    support,
    resistance,
    supportTouches: supCluster.touches,
    resistanceTouches: resCluster.touches,
    rangeWidth,
    rangePos
  };
}

/**
 * Evaluates candle body quality, range bounces, breakouts, and choppy/indecisive bars.
 */
export function analyzeCandleAndChop(candles, sr, atr) {
  const len = candles.length;
  const last = candles[len - 1];
  const prev = candles[len - 2] ?? last;
  const safeAtr = Math.max(atr || 0, 1e-8);

  const range = Math.max(last.high - last.low, 1e-9);
  const body = Math.abs(last.close - last.open);
  const bodyRatio = body / range;
  const upperWick = last.high - Math.max(last.open, last.close);
  const lowerWick = Math.min(last.open, last.close) - last.low;
  const upperWickRatio = upperWick / range;
  const lowerWickRatio = lowerWick / range;

  const isBull = last.close > last.open;
  const isBear = last.close < last.open;
  const strongBullBody = isBull && bodyRatio >= 0.55 && range >= safeAtr * 0.55;
  const strongBearBody = isBear && bodyRatio >= 0.55 && range >= safeAtr * 0.55;

  // Chop / Indecision metrics over last 5 bars
  const look = candles.slice(Math.max(0, len - 5));
  let sumBodyRatio = 0;
  let sumRange = 0;
  let flips = 0;
  let prevDir = 0;

  for (const c of look) {
    const r = Math.max(c.high - c.low, 1e-9);
    sumBodyRatio += Math.abs(c.close - c.open) / r;
    sumRange += r;
    const dir = c.close >= c.open ? 1 : -1;
    if (prevDir !== 0 && dir !== prevDir) flips++;
    prevDir = dir;
  }

  const avgBodyRatio = sumBodyRatio / look.length;
  const netMove = Math.abs(look[look.length - 1].close - look[0].open);
  const efficiencyRatio = sumRange > 0 ? Math.min(1, netMove / sumRange) : 0;
  const flipRatio = look.length > 1 ? flips / (look.length - 1) : 0;

  // High chop when small bodies + alternating bars + low directional displacement
  const currentDojiPenalty = bodyRatio < 0.28 ? 0.22 : 0;
  const chopScore = Math.min(
    1,
    Math.max(
      0,
      (1 - avgBodyRatio) * 0.42 +
        (1 - efficiencyRatio) * 0.35 +
        flipRatio * 0.23 +
        currentDojiPenalty
    )
  );
  const isChoppy = chopScore >= 0.68 || (bodyRatio < 0.24 && efficiencyRatio < 0.22);

  // Range Bounce & Clean Breakout classification
  const nearSupport = last.low <= sr.support + safeAtr * 0.35 && sr.rangePos <= 0.28;
  const nearResistance = last.high >= sr.resistance - safeAtr * 0.35 && sr.rangePos >= 0.72;

  const bounceUp =
    nearSupport &&
    (isBull || lowerWickRatio >= 0.38) &&
    last.close > sr.support &&
    last.close >= prev.close - safeAtr * 0.1;

  const bounceDown =
    nearResistance &&
    (isBear || upperWickRatio >= 0.38) &&
    last.close < sr.resistance &&
    last.close <= prev.close + safeAtr * 0.1;

  const breakoutUp = last.close > sr.resistance && strongBullBody && upperWickRatio < 0.32;
  const breakoutDown = last.close < sr.support && strongBearBody && lowerWickRatio < 0.32;

  let setup = 'MID-RANGE';
  if (isChoppy) setup = 'CHOPPY / INDECISIVE';
  else if (breakoutUp) setup = 'CLEAN BREAKOUT UP';
  else if (breakoutDown) setup = 'CLEAN BREAKDOWN';
  else if (bounceUp) setup = 'SUPPORT RANGE BOUNCE';
  else if (bounceDown) setup = 'RESISTANCE RANGE BOUNCE';
  else if (sr.rangePos > 0.55) setup = 'UPPER CHANNEL';
  else if (sr.rangePos < 0.45) setup = 'LOWER CHANNEL';

  return {
    bodyRatio,
    bodyRatioSigned: isBull ? bodyRatio : isBear ? -bodyRatio : 0,
    upperWickRatio,
    lowerWickRatio,
    strongBullBody,
    strongBearBody,
    chopScore,
    efficiencyRatio,
    isChoppy,
    bounceUp,
    bounceDown,
    breakoutUp,
    breakoutDown,
    setup
  };
}

/**
 * Extracts 18 normalized features for the ML model at the last bar of `candles`.
 */
export function extractFeatureSnapshot(candles, precomputed = null) {
  if (!Array.isArray(candles) || candles.length < 40) return null;

  const lastIdx = candles.length - 1;
  const closes = precomputed?.closes ?? candles.map((c) => c.close);
  const ema9 = precomputed?.ema9 ?? computeEMA(closes, 9);
  const ema21 = precomputed?.ema21 ?? computeEMA(closes, 21);
  const rsiArr = precomputed?.rsiArr ?? computeRSI(closes, 14);
  const macd = precomputed?.macd ?? computeMACD(closes, 12, 26, 9);
  const bb = precomputed?.bb ?? computeBollingerBands(closes, 20, 2);
  const atrArr = precomputed?.atrArr ?? computeATR(candles, 14);

  const close = closes[lastIdx];
  const atr = Math.max(atrArr[lastIdx] ?? close * 0.001, 1e-8);
  const sr = detectSupportResistance(candles, 55, atr);
  const candleMeta = analyzeCandleAndChop(candles, sr, atr);

  const e9 = ema9[lastIdx] ?? close;
  const e21 = ema21[lastIdx] ?? close;
  const rsi = rsiArr[lastIdx] ?? 50;
  const hist = macd.histogram[lastIdx] ?? 0;
  const percentB = bb.percentB[lastIdx] ?? 0.5;

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  const features = [
    clamp(sr.rangePos, -0.5, 1.5),
    clamp((close - sr.support) / atr, -3, 6) / 3,
    clamp((sr.resistance - close) / atr, -3, 6) / 3,
    Math.min(sr.supportTouches, 5) / 5,
    Math.min(sr.resistanceTouches, 5) / 5,
    candleMeta.bodyRatioSigned,
    candleMeta.upperWickRatio,
    candleMeta.lowerWickRatio,
    candleMeta.breakoutUp ? 1 : 0,
    candleMeta.breakoutDown ? 1 : 0,
    candleMeta.bounceUp ? 1 : 0,
    candleMeta.bounceDown ? 1 : 0,
    candleMeta.chopScore,
    candleMeta.efficiencyRatio,
    clamp((e9 - e21) / atr, -3, 3) / 3,
    (rsi - 50) / 50,
    clamp(hist / atr, -2, 2) / 2,
    clamp(percentB - 0.5, -1, 1)
  ];

  return {
    features,
    sr,
    candleMeta,
    atr
  };
}
