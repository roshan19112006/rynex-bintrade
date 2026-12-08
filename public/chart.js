import {
  computeEMA,
  computeBollingerBands,
  analyzeMarketSignal
} from './shared/indicators.js';
import { detectSupportResistance, computeATR } from './shared/srStrategy.js';

export class TradingChart {
  constructor(canvas, tooltipEl) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.tooltipEl = tooltipEl;

    this.candles = [];
    this.digits = 5;
    this.marketType = 'OTC';
    this.tfSeconds = 15;
    this.expirySeconds = 60;
    this.probUp = 0.5;
    this.chartType = 'candles';
    this.showEMA = true;
    this.showBB = true;
    this.showSR = true;
    this.showSignals = true;
    this.activeTrades = [];

    this.visibleCount = 62;
    this.panOffset = 0; // 0 = pinned to live right edge
    this.mousePos = null;
    this.isDragging = false;
    this.dragStartX = 0;
    this.dragStartPan = 0;

    // Smooth Quotex-style price animation state
    this.animatedClose = null;
    this.markerCacheKey = '';
    this.cachedMarkers = [];

    this.resizeObserver = new ResizeObserver(() => this.draw());
    this.resizeObserver.observe(this.canvas.parentElement);

    this.canvas.addEventListener('mousedown', (e) => {
      this.isDragging = true;
      this.dragStartX = e.clientX;
      this.dragStartPan = this.panOffset;
      this.canvas.style.cursor = 'grabbing';
    });

    window.addEventListener('mouseup', () => {
      if (this.isDragging) {
        this.isDragging = false;
        this.canvas.style.cursor = 'crosshair';
      }
    });

    this.canvas.addEventListener('mousemove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      this.mousePos = { x: e.clientX - rect.left, y: e.clientY - rect.top };

      if (this.isDragging && this.candles.length > 10) {
        const dx = e.clientX - this.dragStartX;
        const stepApprox = Math.max(4, (rect.width - 100) / (this.visibleCount + 14));
        const shiftBars = Math.round(dx / stepApprox);
        const maxPan = Math.max(0, this.candles.length - 20);
        this.panOffset = Math.max(0, Math.min(maxPan, this.dragStartPan + shiftBars));
      }
      this.draw();
    });

    this.canvas.addEventListener('dblclick', () => {
      this.panOffset = 0;
      this.draw();
    });

    this.canvas.addEventListener('mouseleave', () => {
      this.mousePos = null;
      if (this.tooltipEl) this.tooltipEl.classList.add('hidden');
      this.draw();
    });

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const delta = e.deltaY > 0 ? 5 : -5;
        this.visibleCount = Math.max(22, Math.min(140, this.visibleCount + delta));
        this.draw();
      },
      { passive: false }
    );

    // 1-second timer pulse so Quotex candle countdown & live dot update smoothly
    this._animTimer = setInterval(() => {
      if (this.candles.length > 2) this.draw();
    }, 250);
  }

  setData({ candles, digits, marketType, tfSeconds, expirySeconds, probUp, activeTrades }) {
    this.candles = candles || [];
    if (typeof digits === 'number') this.digits = digits;
    if (marketType) this.marketType = marketType;
    if (tfSeconds) this.tfSeconds = tfSeconds;
    if (typeof expirySeconds === 'number') this.expirySeconds = expirySeconds;
    if (typeof probUp === 'number') this.probUp = probUp;
    if (Array.isArray(activeTrades)) this.activeTrades = activeTrades;

    const latest = this.candles[this.candles.length - 1];
    if (latest) {
      if (this.animatedClose === null) {
        this.animatedClose = latest.close;
      } else {
        this.animateToward(latest.close);
      }
    }
    this.draw();
  }

  animateToward(targetPrice) {
    const startPrice = this.animatedClose ?? targetPrice;
    const diff = targetPrice - startPrice;
    if (Math.abs(diff) === 0) return;

    cancelAnimationFrame(this._rafId);
    const startMs = performance.now();
    const duration = 220;

    const tick = (now) => {
      const t = Math.min(1, (now - startMs) / duration);
      // Ease out cubic
      const eased = 1 - Math.pow(1 - t, 3);
      this.animatedClose = startPrice + diff * eased;
      this.draw();
      if (t < 1) {
        this._rafId = requestAnimationFrame(tick);
      } else {
        this.animatedClose = targetPrice;
      }
    };
    this._rafId = requestAnimationFrame(tick);
  }

  formatPrice(val) {
    return Number(val).toFixed(this.digits);
  }

  formatTime(unixSec) {
    const d = new Date(unixSec * 1000);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  }

  formatCountdown(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  getMarkersForHistory() {
    const len = this.candles.length;
    if (len < 45) return [];
    const lastTime = this.candles[len - 1].time;
    const key = `${len}:${lastTime}:${this.marketType}:${this.tfSeconds}`;
    if (this.markerCacheKey === key) return this.cachedMarkers;

    const markers = new Map();
    let lastAction = 'WAIT';
    let lastIdx = -10;
    const minScan = Math.max(42, len - 150);

    for (let idx = minScan; idx < len - 1; idx++) {
      const sig = analyzeMarketSignal(
        this.candles.slice(0, idx + 1),
        this.marketType,
        this.tfSeconds
      );
      if (sig.action !== 'WAIT' && sig.action !== lastAction && idx - lastIdx >= 3) {
        markers.set(idx, sig.action);
        lastAction = sig.action;
        lastIdx = idx;
      } else if (sig.action === 'WAIT') {
        lastAction = 'WAIT';
      }
    }

    this.markerCacheKey = key;
    this.cachedMarkers = markers;
    return markers;
  }

  draw() {
    const parent = this.canvas.parentElement;
    if (!parent) return;

    const width = parent.clientWidth;
    const height = parent.clientHeight;
    if (width <= 0 || height <= 0) return;

    const dpr = window.devicePixelRatio || 1;
    if (this.canvas.width !== Math.floor(width * dpr) || this.canvas.height !== Math.floor(height * dpr)) {
      this.canvas.width = Math.floor(width * dpr);
      this.canvas.height = Math.floor(height * dpr);
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    // Quotex-style deep dark navy canvas background
    ctx.fillStyle = '#0f141f';
    ctx.fillRect(0, 0, width, height);

    if (this.candles.length < 2) {
      ctx.fillStyle = '#64748b';
      ctx.font = '13px sans-serif';
      ctx.fillText('Loading market data...', 24, 36);
      ctx.restore();
      return;
    }

    const padTop = 20;
    const padBottom = 26;
    const padLeft = 18;
    const padRight = 82;
    const plotW = Math.max(60, width - padLeft - padRight);
    const plotH = Math.max(40, height - padTop - padBottom);

    const endIdx = Math.max(10, this.candles.length - this.panOffset);
    const startIdx = Math.max(0, endIdx - this.visibleCount);
    const visible = this.candles.slice(startIdx, endIdx).map((c) => ({ ...c }));

    // Apply smooth animated close to the live forming candle
    const isLiveView = this.panOffset === 0;
    if (isLiveView && visible.length > 0 && this.animatedClose !== null) {
      const liveC = visible[visible.length - 1];
      liveC.close = this.animatedClose;
      if (this.animatedClose > liveC.high) liveC.high = this.animatedClose;
      if (this.animatedClose < liveC.low) liveC.low = this.animatedClose;
    }

    // Reserve future space on the right like Quotex
    const futureSlots = isLiveView ? Math.max(10, Math.round(this.visibleCount * 0.24)) : 2;
    const totalSlots = visible.length + futureSlots;
    const stepX = plotW / totalSlots;
    const idxToX = (i) => padLeft + (i + 0.5) * stepX;

    // Indicators over full array
    const allCloses = this.candles.map((c) => c.close);
    const ema9All = computeEMA(allCloses, 9);
    const ema21All = computeEMA(allCloses, 21);
    const bbAll = computeBollingerBands(allCloses, 20, 2);

    let minP = Infinity;
    let maxP = -Infinity;

    for (let i = 0; i < visible.length; i++) {
      const c = visible[i];
      if (c.low < minP) minP = c.low;
      if (c.high > maxP) maxP = c.high;

      const globalIdx = startIdx + i;
      if (this.showBB && bbAll.lower[globalIdx] !== null) {
        if (bbAll.lower[globalIdx] < minP) minP = bbAll.lower[globalIdx];
        if (bbAll.upper[globalIdx] > maxP) maxP = bbAll.upper[globalIdx];
      }
    }

    for (const tr of this.activeTrades) {
      if (tr.entryPrice < minP) minP = tr.entryPrice;
      if (tr.entryPrice > maxP) maxP = tr.entryPrice;
    }

    const span = Math.max(maxP - minP, Math.pow(10, -this.digits) * 4);
    minP -= span * 0.12;
    maxP += span * 0.12;
    const finalSpan = maxP - minP;

    const priceToY = (p) => padTop + ((maxP - p) / finalSpan) * plotH;

    // 0. Quotex Left-Edge Buyers vs Sellers Sentiment Bar
    const buyPct = Math.max(0.1, Math.min(0.9, this.probUp));
    const barX = 4;
    const barW = 4;
    const greenH = plotH * buyPct;
    ctx.fillStyle = '#0faf59';
    ctx.fillRect(barX, padTop, barW, greenH);
    ctx.fillStyle = '#ff444f';
    ctx.fillRect(barX, padTop + greenH, barW, plotH - greenH);

    // 1. Subtle Quotex-style Grid Lines & Right Price Axis
    const gridRows = 6;
    ctx.lineWidth = 1;
    ctx.font = '11px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    for (let r = 0; r <= gridRows; r++) {
      const y = Math.round(padTop + (r / gridRows) * plotH) + 0.5;
      const pVal = maxP - (r / gridRows) * finalSpan;

      ctx.strokeStyle = 'rgba(148, 163, 184, 0.06)';
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(padLeft + plotW, y);
      ctx.stroke();

      ctx.fillStyle = '#64748b';
      ctx.fillText(this.formatPrice(pVal), padLeft + plotW + 8, y);
    }

    // Time axis grid + labels
    const labelEvery = Math.max(6, Math.floor(visible.length / 6));
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i < visible.length; i += labelEvery) {
      const x = Math.round(idxToX(i)) + 0.5;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.05)';
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, padTop + plotH);
      ctx.stroke();

      ctx.fillStyle = '#64748b';
      ctx.fillText(this.formatTime(visible[i].time), x, padTop + plotH + 7);
    }

    // Quotex Expiration Vertical Flag Line (in future zone)
    if (isLiveView) {
      const expBars = Math.max(2, Math.min(futureSlots - 2, Math.round(this.expirySeconds / this.tfSeconds)));
      const expX = Math.round(idxToX(visible.length - 1 + expBars)) + 0.5;

      ctx.save();
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.45)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(expX, padTop);
      ctx.lineTo(expX, padTop + plotH);
      ctx.stroke();

      // Flag badge at top
      const flagText = `EXP ${this.formatCountdown(this.expirySeconds)}`;
      ctx.fillStyle = 'rgba(245, 158, 11, 0.18)';
      ctx.fillRect(expX - 30, padTop, 60, 16);
      ctx.fillStyle = '#fbbf24';
      ctx.font = 'bold 9.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(flagText, expX, padTop + 8);
      ctx.restore();
    }

    // 2. Bollinger Bands
    if (this.showBB) {
      const drawBandLine = (arr, color, dash = []) => {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.setLineDash(dash);
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < visible.length; i++) {
          const val = arr[startIdx + i];
          if (val === null) continue;
          const x = idxToX(i);
          const y = priceToY(val);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
        ctx.restore();
      };

      drawBandLine(bbAll.upper, 'rgba(56, 189, 248, 0.34)');
      drawBandLine(bbAll.middle, 'rgba(148, 163, 184, 0.22)', [3, 3]);
      drawBandLine(bbAll.lower, 'rgba(56, 189, 248, 0.34)');
    }

    // 3. Quotex Candlesticks or Area
    if (this.chartType === 'area') {
      ctx.save();
      const grad = ctx.createLinearGradient(0, padTop, 0, padTop + plotH);
      grad.addColorStop(0, 'rgba(56, 189, 248, 0.28)');
      grad.addColorStop(1, 'rgba(56, 189, 248, 0.0)');

      ctx.beginPath();
      visible.forEach((c, i) => {
        const x = idxToX(i);
        const y = priceToY(c.close);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.lineTo(idxToX(visible.length - 1), padTop + plotH);
      ctx.lineTo(idxToX(0), padTop + plotH);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.restore();
    } else {
      const candleW = Math.max(3, Math.min(15, Math.floor(stepX * 0.7)));
      for (let i = 0; i < visible.length; i++) {
        const c = visible[i];
        const cx = idxToX(i);
        const wickX = Math.round(cx) + 0.5;
        const isBull = c.close >= c.open;
        const isActive = isLiveView && i === visible.length - 1;

        const baseColor = isBull ? '#0faf59' : '#ff444f';
        const brightColor = isBull ? '#17d972' : '#ff6b74';

        const yHigh = priceToY(c.high);
        const yLow = priceToY(c.low);
        const yOpen = priceToY(c.open);
        const yClose = priceToY(c.close);

        // Crisp 1px Quotex wick
        ctx.strokeStyle = isActive ? brightColor : baseColor;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(wickX, yHigh);
        ctx.lineTo(wickX, yLow);
        ctx.stroke();

        // Crisp rectangular Quotex candle body
        const bodyTop = Math.min(yOpen, yClose);
        const bodyH = Math.max(2, Math.abs(yClose - yOpen));
        const bodyX = Math.round(cx - candleW / 2);

        ctx.fillStyle = baseColor;
        ctx.fillRect(bodyX, bodyTop, candleW, bodyH);

        if (isActive) {
          ctx.strokeStyle = brightColor;
          ctx.lineWidth = 1;
          ctx.strokeRect(bodyX + 0.5, bodyTop + 0.5, Math.max(1, candleW - 1), Math.max(1, bodyH - 1));
        }
      }
    }

    // 4. EMA 9 & EMA 21
    if (this.showEMA) {
      const drawLine = (arr, color) => {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < visible.length; i++) {
          const val = arr[startIdx + i];
          if (val === null) continue;
          const x = idxToX(i);
          const y = priceToY(val);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
        ctx.restore();
      };
      drawLine(ema9All, '#38bdf8');
      drawLine(ema21All, '#f59e0b');
    }

    // 4.5 Horizontal Support & Resistance Floors / Ceilings
    if (this.showSR && this.candles.length >= 20) {
      const atrArr = computeATR(this.candles, 14);
      const curAtr = atrArr[this.candles.length - 1];
      const sr = detectSupportResistance(this.candles, 55, curAtr);

      const drawSRLine = (price, label, color) => {
        const y = Math.round(priceToY(price)) + 0.5;
        if (y < padTop || y > padTop + plotH) return;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(padLeft, y);
        ctx.lineTo(padLeft + plotW, y);
        ctx.stroke();

        ctx.fillStyle = color;
        ctx.font = 'bold 10px "JetBrains Mono", monospace';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'bottom';
        ctx.fillText(`${label} ${this.formatPrice(price)}`, padLeft + plotW - 8, y - 3);
        ctx.restore();
      };

      drawSRLine(sr.resistance, `RES (${sr.resistanceTouches}x)`, 'rgba(255, 68, 79, 0.72)');
      drawSRLine(sr.support, `SUP (${sr.supportTouches}x)`, 'rgba(15, 175, 89, 0.78)');
    }

    // 5. Cached Historical BUY / SELL Signal Markers
    if (this.showSignals && this.candles.length >= 45) {
      const markers = this.getMarkersForHistory();
      ctx.font = 'bold 10px sans-serif';
      ctx.textAlign = 'center';

      for (let i = 0; i < visible.length; i++) {
        const globalIdx = startIdx + i;
        const action = markers.get(globalIdx);
        if (!action) continue;
        const c = visible[i];
        const x = idxToX(i);
        if (action === 'BUY') {
          const y = Math.min(padTop + plotH - 8, priceToY(c.low) + 12);
          ctx.fillStyle = '#17d972';
          ctx.fillText('▲ BUY', x, y);
        } else {
          const y = Math.max(padTop + 10, priceToY(c.high) - 10);
          ctx.fillStyle = '#ff6b74';
          ctx.fillText('▼ SELL', x, y);
        }
      }
    }

    // 6. Active Trade Strike Price Lines
    for (const tr of this.activeTrades) {
      const y = Math.round(priceToY(tr.entryPrice)) + 0.5;
      if (y < padTop || y > padTop + plotH) continue;
      const isBuy = tr.direction === 'BUY';
      const color = isBuy ? '#17d972' : '#ff6b74';

      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(padLeft + plotW, y);
      ctx.stroke();

      ctx.fillStyle = color;
      ctx.font = 'bold 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`${tr.direction} $${tr.amount} @ ${this.formatPrice(tr.entryPrice)}`, padLeft + 8, y - 3);
      ctx.restore();
    }

    // 7. Quotex Live Price Line + Glowing Dot + Y-Axis Price Pill + Candle Countdown Timer
    const latest = visible[visible.length - 1];
    const curY = priceToY(latest.close);
    const liveX = idxToX(visible.length - 1);
    const isUp = latest.close >= latest.open;
    const priceColor = isUp ? '#0faf59' : '#ff444f';

    ctx.save();
    ctx.strokeStyle = isUp ? 'rgba(15, 175, 89, 0.85)' : 'rgba(255, 68, 79, 0.85)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(padLeft, Math.round(curY) + 0.5);
    ctx.lineTo(padLeft + plotW, Math.round(curY) + 0.5);
    ctx.stroke();

    // Glowing pulse dot on live candle close
    if (isLiveView) {
      const pulse = 0.5 + 0.5 * Math.sin(Date.now() / 220);
      ctx.fillStyle = isUp ? `rgba(23, 217, 114, ${0.22 + pulse * 0.2})` : `rgba(255, 107, 116, ${0.22 + pulse * 0.2})`;
      ctx.beginPath();
      ctx.arc(liveX, curY, 6 + pulse * 2.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = isUp ? '#17d972' : '#ff6b74';
      ctx.beginPath();
      ctx.arc(liveX, curY, 3, 0, Math.PI * 2);
      ctx.fill();
    }

    // Y-Axis Price Badge
    const pillX = padLeft + plotW + 3;
    const pillW = padRight - 6;
    ctx.fillStyle = priceColor;
    ctx.beginPath();
    ctx.roundRect(pillX, curY - 10, pillW, 20, 4);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 11px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(this.formatPrice(latest.close), pillX + 5, curY);

    // Quotex Candle Countdown Timer directly below the Y-Axis Price Pill
    if (isLiveView) {
      const nowSec = Date.now() / 1000;
      const candleEnd = latest.time + this.tfSeconds;
      const remSec = Math.max(0, candleEnd - nowSec);

      ctx.fillStyle = '#1e293b';
      ctx.beginPath();
      ctx.roundRect(pillX, curY + 12, pillW, 17, 4);
      ctx.fill();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = '#e2e8f0';
      ctx.font = 'bold 10px "JetBrains Mono", monospace';
      ctx.fillText(this.formatCountdown(remSec), pillX + 10, curY + 20.5);
    }
    ctx.restore();

    // 8. Crosshair & OHLC Tooltip
    if (
      this.mousePos &&
      this.mousePos.x >= padLeft &&
      this.mousePos.x <= padLeft + plotW &&
      this.mousePos.y >= padTop &&
      this.mousePos.y <= padTop + plotH
    ) {
      const rawIdx = Math.floor((this.mousePos.x - padLeft) / stepX);
      if (rawIdx >= 0 && rawIdx < visible.length) {
        const hovered = visible[rawIdx];
        const cx = Math.round(idxToX(rawIdx)) + 0.5;
        const cy = Math.round(this.mousePos.y) + 0.5;

        ctx.save();
        ctx.strokeStyle = 'rgba(226, 232, 240, 0.28)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(cx, padTop);
        ctx.lineTo(cx, padTop + plotH);
        ctx.moveTo(padLeft, cy);
        ctx.lineTo(padLeft + plotW, cy);
        ctx.stroke();
        ctx.restore();

        if (this.tooltipEl && hovered) {
          this.tooltipEl.classList.remove('hidden');
          this.tooltipEl.innerHTML = `
            <span class="mono"><strong>${this.formatTime(hovered.time)}</strong></span>
            <span class="mono">O: ${this.formatPrice(hovered.open)}</span>
            <span class="mono">H: ${this.formatPrice(hovered.high)}</span>
            <span class="mono">L: ${this.formatPrice(hovered.low)}</span>
            <span class="mono">C: ${this.formatPrice(hovered.close)}</span>
          `;
        }
      } else if (this.tooltipEl) {
        this.tooltipEl.classList.add('hidden');
      }
    }

    ctx.restore();
  }
}
