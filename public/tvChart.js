import {
  computeEMA,
  computeBollingerBands,
  analyzeMarketSignal
} from './shared/indicators.js';
import { detectSupportResistance, computeATR } from './shared/srStrategy.js';

export const TV_WIDGET_SYMBOLS = {
  'BTCUSD-LIVE': 'BINANCE:BTCUSDT',
  'ETHUSD-LIVE': 'BINANCE:ETHUSDT',
  'EURUSD-LIVE': 'FX:EURUSD',
  'GBPUSD-LIVE': 'FX:GBPUSD',
  'USDJPY-LIVE': 'FX:USDJPY',
  'XAUUSD-LIVE': 'OANDA:XAUUSD'
};

function sanitizeCandles(candles) {
  if (!Array.isArray(candles) || candles.length === 0) return [];
  const byTime = new Map();
  for (const c of candles) {
    const t = Math.floor(Number(c.time));
    if (
      Number.isFinite(t) &&
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close)
    ) {
      byTime.set(t, {
        time: t,
        open: Number(c.open),
        high: Number(c.high),
        low: Number(c.low),
        close: Number(c.close)
      });
    }
  }
  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

let tvScriptPromise = null;
function loadTradingViewScript() {
  if (window.TradingView?.widget) return Promise.resolve();
  if (tvScriptPromise) return tvScriptPromise;

  tvScriptPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://s3.tradingview.com/tv.js';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Failed to load TradingView widget script'));
    document.head.appendChild(s);
  });
  return tvScriptPromise;
}

export class TradingViewChartManager {
  constructor({ lwcContainer, widgetContainer, ohlcLegendEl, fallbackChart = null }) {
    this.lwcContainer = lwcContainer;
    this.widgetContainer = widgetContainer;
    this.ohlcLegendEl = ohlcLegendEl;
    this.fallbackChart = fallbackChart;

    this.engineMode = 'lwc'; // 'lwc' (TradingView Lightweight Charts) | 'tvwidget' (TradingView.com Embed)
    this.chartType = 'candles';
    this.showEMA = true;
    this.showBB = true;
    this.showSR = true;
    this.showSignals = true;

    this.assetId = 'BTCUSD-LIVE';
    this.symbol = 'BTC/USD';
    this.digits = 2;
    this.marketType = 'LIVE';
    this.tfSeconds = 60;
    this.candles = [];
    this.activeTrades = [];
    this.currentSignal = null;
    this.customModels = null;

    this.chart = null;
    this.candleSeries = null;
    this.areaSeries = null;
    this.ema9Series = null;
    this.ema21Series = null;
    this.bbUpperSeries = null;
    this.bbLowerSeries = null;

    this.srPriceLines = [];
    this.tradePriceLines = [];
    this.markerCacheKey = '';
    this.cachedMarkers = [];
    this.lastViewportKey = '';
    this.widgetRenderedKey = '';

    this.initLightweightChart();
  }

  initLightweightChart() {
    const LWC = window.LightweightCharts;
    if (!LWC || !this.lwcContainer) return;

    this.chart = LWC.createChart(this.lwcContainer, {
      autoSize: true,
      layout: {
        background: { type: LWC.ColorType.Solid, color: '#0b111e' },
        textColor: '#94a3b8',
        fontFamily: 'Inter, system-ui, sans-serif',
        fontSize: 11
      },
      grid: {
        vertLines: { color: 'rgba(148, 163, 184, 0.07)' },
        horzLines: { color: 'rgba(148, 163, 184, 0.07)' }
      },
      crosshair: {
        mode: LWC.CrosshairMode.Normal,
        vertLine: {
          color: 'rgba(148, 163, 184, 0.35)',
          labelBackgroundColor: '#1e293b'
        },
        horzLine: {
          color: 'rgba(148, 163, 184, 0.35)',
          labelBackgroundColor: '#1e293b'
        }
      },
      rightPriceScale: {
        borderColor: 'rgba(148, 163, 184, 0.14)',
        scaleMargins: { top: 0.14, bottom: 0.12 }
      },
      timeScale: {
        borderColor: 'rgba(148, 163, 184, 0.14)',
        timeVisible: true,
        secondsVisible: true,
        rightOffset: 10
      },
      localization: {
        priceFormatter: (p) => Number(p).toFixed(this.digits)
      }
    });

    this.candleSeries = this.chart.addCandlestickSeries({
      upColor: '#0faf59',
      downColor: '#ff444f',
      borderVisible: true,
      borderUpColor: '#0faf59',
      borderDownColor: '#ff444f',
      wickUpColor: '#0faf59',
      wickDownColor: '#ff444f'
    });

    this.areaSeries = this.chart.addAreaSeries({
      lineColor: '#38bdf8',
      topColor: 'rgba(56, 189, 248, 0.28)',
      bottomColor: 'rgba(56, 189, 248, 0.01)',
      lineWidth: 2,
      visible: false
    });

    this.ema9Series = this.chart.addLineSeries({
      color: '#38bdf8',
      lineWidth: 1.5,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false
    });

    this.ema21Series = this.chart.addLineSeries({
      color: '#f59e0b',
      lineWidth: 1.5,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false
    });

    this.bbUpperSeries = this.chart.addLineSeries({
      color: 'rgba(148, 163, 184, 0.35)',
      lineWidth: 1,
      lineStyle: LWC.LineStyle.Dashed,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false
    });

    this.bbLowerSeries = this.chart.addLineSeries({
      color: 'rgba(148, 163, 184, 0.35)',
      lineWidth: 1,
      lineStyle: LWC.LineStyle.Dashed,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false
    });

    this.chart.subscribeCrosshairMove((param) => {
      if (!param || !param.time || !param.seriesData) {
        this.updateLegend(this.candles[this.candles.length - 1]);
        return;
      }
      const bar = param.seriesData.get(this.candleSeries);
      if (bar && typeof bar.open === 'number') {
        this.updateLegend(bar);
      }
    });
  }

  updateLegend(bar) {
    if (!this.ohlcLegendEl || !bar) return;
    const f = (n) => Number(n).toFixed(this.digits);
    const isUp = bar.close >= bar.open;
    const cls = isUp ? 'accent-green' : 'accent-red';
    this.ohlcLegendEl.innerHTML =
      `<span class="legend-sym">${this.symbol}</span>` +
      `<span>O <strong class="mono ${cls}">${f(bar.open)}</strong></span>` +
      `<span>H <strong class="mono ${cls}">${f(bar.high)}</strong></span>` +
      `<span>L <strong class="mono ${cls}">${f(bar.low)}</strong></span>` +
      `<span>C <strong class="mono ${cls}">${f(bar.close)}</strong></span>`;
  }

  getMarkersForHistory(cleanCandles) {
    const len = cleanCandles.length;
    if (len < 45) return [];

    const last = cleanCandles[len - 1];
    const key = `${this.assetId}:${len}:${last.time}:${this.marketType}:${this.tfSeconds}`;
    if (this.markerCacheKey !== key) {
      const markers = [];
      let lastAction = 'WAIT';
      let lastIdx = -10;
      const minScan = Math.max(42, len - 130);

      for (let idx = minScan; idx < len - 1; idx++) {
        const sig = analyzeMarketSignal(
          cleanCandles.slice(0, idx + 1),
          this.marketType,
          this.tfSeconds,
          this.customModels
        );
        if (sig.action !== 'WAIT' && sig.action !== lastAction && idx - lastIdx >= 3) {
          markers.push({
            time: cleanCandles[idx].time,
            position: sig.action === 'BUY' ? 'belowBar' : 'aboveBar',
            color: sig.action === 'BUY' ? '#0faf59' : '#ff444f',
            shape: sig.action === 'BUY' ? 'arrowUp' : 'arrowDown',
            text: sig.action
          });
          lastAction = sig.action;
          lastIdx = idx;
        } else if (sig.action === 'WAIT') {
          lastAction = 'WAIT';
        }
      }

      this.markerCacheKey = key;
      this.cachedMarkers = markers;
    }

    const result = [...this.cachedMarkers];
    if (
      this.currentSignal &&
      (this.currentSignal.action === 'BUY' || this.currentSignal.action === 'SELL') &&
      result[result.length - 1]?.time !== last.time
    ) {
      result.push({
        time: last.time,
        position: this.currentSignal.action === 'BUY' ? 'belowBar' : 'aboveBar',
        color: this.currentSignal.action === 'BUY' ? '#10b981' : '#ef4444',
        shape: this.currentSignal.action === 'BUY' ? 'arrowUp' : 'arrowDown',
        text: `${this.currentSignal.action} ${this.currentSignal.confidence}%`
      });
    }
    return result;
  }

  async setEngineMode(mode) {
    this.engineMode = mode === 'tvwidget' ? 'tvwidget' : 'lwc';
    const showWidget = this.engineMode === 'tvwidget';
    if (this.lwcContainer) this.lwcContainer.classList.toggle('hidden', showWidget);
    if (this.ohlcLegendEl) this.ohlcLegendEl.classList.toggle('hidden', showWidget);
    if (this.widgetContainer) this.widgetContainer.classList.toggle('hidden', !showWidget);

    if (showWidget) {
      await this.renderTradingViewWidget(true);
    } else {
      this.draw();
    }
  }

  async renderTradingViewWidget(force = false) {
    if (this.engineMode !== 'tvwidget' || !this.widgetContainer) return;

    const tvSym = TV_WIDGET_SYMBOLS[this.assetId];
    if (!tvSym) {
      this.widgetRenderedKey = '';
      this.widgetContainer.innerHTML =
        `<div class="tv-otc-notice">` +
        `<strong>${this.symbol} is a 24/7 OTC market.</strong>` +
        `<span>Switch to <b>TV Chart (AI)</b> to view live candlesticks &amp; BUY/SELL markers for OTC pairs, or select a LIVE pair for TradingView.com.</span>` +
        `</div>`;
      return;
    }

    const interval = this.tfSeconds >= 300 ? '5' : '1';
    const key = `${tvSym}:${interval}`;
    if (!force && this.widgetRenderedKey === key) return;
    this.widgetRenderedKey = key;

    this.widgetContainer.innerHTML = '<div id="tv_advanced_embed" style="width:100%;height:100%;"></div>';
    try {
      await loadTradingViewScript();
      if (this.engineMode !== 'tvwidget') return;
      new window.TradingView.widget({
        autosize: true,
        symbol: tvSym,
        interval,
        timezone: 'Etc/UTC',
        theme: 'dark',
        style: this.chartType === 'area' ? '3' : '1',
        locale: 'en',
        backgroundColor: '#0b111e',
        gridColor: 'rgba(148, 163, 184, 0.08)',
        hide_top_toolbar: false,
        hide_side_toolbar: false,
        allow_symbol_change: false,
        save_image: false,
        container_id: 'tv_advanced_embed'
      });
    } catch (err) {
      this.widgetContainer.innerHTML = `<div class="tv-otc-notice"><span>${err.message}</span></div>`;
    }
  }

  setData({
    assetId,
    symbol,
    candles,
    digits,
    marketType,
    tfSeconds,
    activeTrades,
    currentSignal,
    customModels
  }) {
    const assetOrTfChanged =
      (assetId && assetId !== this.assetId) ||
      (tfSeconds && tfSeconds !== this.tfSeconds);

    if (assetId) this.assetId = assetId;
    if (symbol) this.symbol = symbol;
    if (typeof digits === 'number') this.digits = digits;
    if (marketType) this.marketType = marketType;
    if (tfSeconds) this.tfSeconds = tfSeconds;
    if (Array.isArray(activeTrades)) this.activeTrades = activeTrades;
    if (currentSignal !== undefined) this.currentSignal = currentSignal;
    if (customModels !== undefined) this.customModels = customModels;

    this.candles = sanitizeCandles(candles);

    if (assetOrTfChanged && this.engineMode === 'tvwidget') {
      this.renderTradingViewWidget(true);
    }
    this.draw(assetOrTfChanged);
  }

  draw(resetViewport = false) {
    if (this.engineMode === 'tvwidget') return;
    if (!this.chart || !this.candleSeries) {
      if (this.fallbackChart) {
        this.fallbackChart.setData({
          candles: this.candles,
          digits: this.digits,
          marketType: this.marketType,
          tfSeconds: this.tfSeconds,
          probUp: this.currentSignal?.ml?.probUp ?? 0.5,
          activeTrades: this.activeTrades
        });
      }
      return;
    }

    const clean = this.candles;
    if (clean.length === 0) return;

    const LWC = window.LightweightCharts;
    const minMove = Number(Math.pow(10, -this.digits).toFixed(this.digits));
    const priceFormat = { type: 'price', precision: this.digits, minMove };
    this.candleSeries.applyOptions({ priceFormat });
    this.areaSeries.applyOptions({ priceFormat });

    const isCandles = this.chartType !== 'area';
    this.candleSeries.applyOptions({ visible: isCandles });
    this.areaSeries.applyOptions({ visible: !isCandles });

    this.candleSeries.setData(clean);
    this.areaSeries.setData(clean.map((c) => ({ time: c.time, value: c.close })));
    this.updateLegend(clean[clean.length - 1]);

    // Overlays: EMA 9/21 & Bollinger Bands
    const closes = clean.map((c) => c.close);
    const ema9 = computeEMA(closes, 9);
    const ema21 = computeEMA(closes, 21);
    const bb = computeBollingerBands(closes, 20, 2);

    this.ema9Series.applyOptions({ visible: this.showEMA });
    this.ema21Series.applyOptions({ visible: this.showEMA });
    if (this.showEMA) {
      this.ema9Series.setData(
        clean.map((c, i) => (ema9[i] !== null ? { time: c.time, value: ema9[i] } : null)).filter(Boolean)
      );
      this.ema21Series.setData(
        clean.map((c, i) => (ema21[i] !== null ? { time: c.time, value: ema21[i] } : null)).filter(Boolean)
      );
    }

    this.bbUpperSeries.applyOptions({ visible: this.showBB });
    this.bbLowerSeries.applyOptions({ visible: this.showBB });
    if (this.showBB) {
      this.bbUpperSeries.setData(
        clean.map((c, i) => (bb.upper[i] !== null ? { time: c.time, value: bb.upper[i] } : null)).filter(Boolean)
      );
      this.bbLowerSeries.setData(
        clean.map((c, i) => (bb.lower[i] !== null ? { time: c.time, value: bb.lower[i] } : null)).filter(Boolean)
      );
    }

    // Clear and re-apply S/R and Active Trade horizontal lines on visible primary series
    const primary = isCandles ? this.candleSeries : this.areaSeries;
    for (const line of this.srPriceLines) {
      try {
        this.candleSeries.removePriceLine(line);
        this.areaSeries.removePriceLine(line);
      } catch {
        // ignore if already detached
      }
    }
    this.srPriceLines = [];

    if (this.showSR && clean.length >= 20) {
      const atrArr = computeATR(clean, 14);
      const sr = detectSupportResistance(clean, 55, atrArr[clean.length - 1]);
      this.srPriceLines.push(
        primary.createPriceLine({
          price: sr.resistance,
          color: 'rgba(255, 68, 79, 0.78)',
          lineWidth: 1,
          lineStyle: LWC.LineStyle.Dashed,
          axisLabelVisible: true,
          title: `RES (${sr.resistanceTouches}x)`
        }),
        primary.createPriceLine({
          price: sr.support,
          color: 'rgba(15, 175, 89, 0.78)',
          lineWidth: 1,
          lineStyle: LWC.LineStyle.Dashed,
          axisLabelVisible: true,
          title: `SUP (${sr.supportTouches}x)`
        })
      );
    }

    for (const line of this.tradePriceLines) {
      try {
        this.candleSeries.removePriceLine(line);
        this.areaSeries.removePriceLine(line);
      } catch {
        // ignore
      }
    }
    this.tradePriceLines = [];
    for (const t of this.activeTrades) {
      this.tradePriceLines.push(
        primary.createPriceLine({
          price: t.entryPrice,
          color: t.direction === 'BUY' ? '#10b981' : '#ef4444',
          lineWidth: 2,
          lineStyle: LWC.LineStyle.Solid,
          axisLabelVisible: true,
          title: `${t.direction} $${t.amount}`
        })
      );
    }

    // Signal markers on candlesticks
    const markers = this.showSignals ? this.getMarkersForHistory(clean) : [];
    this.candleSeries.setMarkers(markers);
    this.areaSeries.setMarkers(markers);

    const vpKey = `${this.assetId}:${this.tfSeconds}`;
    if (resetViewport || this.lastViewportKey !== vpKey) {
      this.lastViewportKey = vpKey;
      this.chart.timeScale().fitContent();
    }
  }
}
