import { TradingViewChartManager } from './tvChart.js';
import { evaluateBinaryTrade, analyzeMarketSignal } from './shared/indicators.js';
import { MarketEngine, TradeAccountManager } from './shared/marketEngine.js';
import { SelfLearningManager } from './shared/selfLearner.js';

const STORAGE_ML_KEY = 'rynex_bintrade_ml_state_v2';
const STORAGE_ACCT_KEY = 'rynex_bintrade_acct_v1';

let localRuntime = null;

const state = {
  runtimeMode: 'node', // 'node' | 'vercel'
  markets: [],
  selectedAssetId: 'BTCUSD-LIVE',
  tfSeconds: 60,
  filterType: 'ALL',
  searchQuery: '',
  accountType: 'DEMO',
  balances: { DEMO: 10000, LIVE: 2500 },
  activeTrades: [],
  history: [],
  candles: [],
  currentSignal: null,
  mlStats: null,
  expirySeconds: 60,
  stake: 100,
  voiceEnabled: false,
  lastSpokenKey: '',
  signalLog: [],
  lastLoggedSignalKey: ''
};

const chart = new TradingViewChartManager({
  lwcContainer: document.getElementById('tvChartHost'),
  widgetContainer: document.getElementById('tvWidgetHost'),
  ohlcLegendEl: document.getElementById('tvOhlcLegend')
});

// DOM Elements
const els = {
  headerMarketBadge: document.getElementById('headerMarketBadge'),
  headerSymbol: document.getElementById('headerSymbol'),
  headerPrice: document.getElementById('headerPrice'),
  headerPayout: document.getElementById('headerPayout'),
  headerSession: document.getElementById('headerSession'),
  feedStatusText: document.getElementById('feedStatusText'),
  btnDemoAcct: document.getElementById('btnDemoAcct'),
  btnLiveAcct: document.getElementById('btnLiveAcct'),
  demoBalanceVal: document.getElementById('demoBalanceVal'),
  liveBalanceVal: document.getElementById('liveBalanceVal'),
  btnTopUp: document.getElementById('btnTopUp'),
  assetSearch: document.getElementById('assetSearch'),
  assetList: document.getElementById('assetList'),
  activeTradesOverlay: document.getElementById('activeTradesOverlay'),
  activeCountBadge: document.getElementById('activeCountBadge'),
  historyCountBadge: document.getElementById('historyCountBadge'),
  signalAccBadge: document.getElementById('signalAccBadge'),
  winRateVal: document.getElementById('winRateVal'),
  activeTradesBody: document.getElementById('activeTradesBody'),
  activeEmpty: document.getElementById('activeEmpty'),
  historyTradesBody: document.getElementById('historyTradesBody'),
  historyEmpty: document.getElementById('historyEmpty'),
  signalLogBody: document.getElementById('signalLogBody'),
  signalEmpty: document.getElementById('signalEmpty'),
  signalEngineMode: document.getElementById('signalEngineMode'),
  signalConfBadge: document.getElementById('signalConfBadge'),
  signalSetupBadge: document.getElementById('signalSetupBadge'),
  signalOosBadge: document.getElementById('signalOosBadge'),
  signalMlProbVal: document.getElementById('signalMlProbVal'),
  selfLearnStatus: document.getElementById('selfLearnStatus'),
  selfLearnAcc: document.getElementById('selfLearnAcc'),
  signalVerdictBox: document.getElementById('signalVerdictBox'),
  signalActionLabel: document.getElementById('signalActionLabel'),
  signalStrengthLabel: document.getElementById('signalStrengthLabel'),
  signalScoreVal: document.getElementById('signalScoreVal'),
  signalExpVal: document.getElementById('signalExpVal'),
  signalConfFill: document.getElementById('signalConfFill'),
  indEmaVal: document.getElementById('indEmaVal'),
  indRsiVal: document.getElementById('indRsiVal'),
  indMacdVal: document.getElementById('indMacdVal'),
  indBbVal: document.getElementById('indBbVal'),
  indStochVal: document.getElementById('indStochVal'),
  indSrVal: document.getElementById('indSrVal'),
  indChopVal: document.getElementById('indChopVal'),
  signalReasons: document.getElementById('signalReasons'),
  btnFollowSignal: document.getElementById('btnFollowSignal'),
  ticketAcctTag: document.getElementById('ticketAcctTag'),
  stakeInput: document.getElementById('stakeInput'),
  ticketPayoutPct: document.getElementById('ticketPayoutPct'),
  ticketProfitVal: document.getElementById('ticketProfitVal'),
  ticketReturnVal: document.getElementById('ticketReturnVal'),
  btnBuy: document.getElementById('btnBuy'),
  btnSell: document.getElementById('btnSell'),
  orderFeedback: document.getElementById('orderFeedback'),
  tvPredictionHud: document.getElementById('tvPredictionHud'),
  hudPredBadge: document.getElementById('hudPredBadge'),
  hudPredMeta: document.getElementById('hudPredMeta'),
  hudPredReason: document.getElementById('hudPredReason'),
  btnVoiceToggle: document.getElementById('btnVoiceToggle')
};

function fmtMoney(n) {
  return `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function getSelectedAsset() {
  return state.markets.find((m) => m.id === state.selectedAssetId) || state.markets[0];
}

function showFeedback(text, isError = false) {
  els.orderFeedback.textContent = text;
  els.orderFeedback.className = `order-feedback ${isError ? 'err' : 'ok'}`;
  clearTimeout(showFeedback._timer);
  showFeedback._timer = setTimeout(() => {
    els.orderFeedback.textContent = '';
    els.orderFeedback.className = 'order-feedback';
  }, 4000);
}

async function fetchCandles(assetId, tfSeconds) {
  if (state.runtimeMode === 'vercel' && localRuntime) {
    state.candles = [...localRuntime.engine.getCandles(assetId, tfSeconds)];
    state.currentSignal = localRuntime.engine.getSignal(assetId, tfSeconds);
    renderAll();
    return;
  }

  const res = await fetch(`/api/candles?assetId=${encodeURIComponent(assetId)}&tf=${tfSeconds}`);
  if (!res.ok) return;
  const data = await res.json();
  if (data.assetId === state.selectedAssetId && data.tf === state.tfSeconds) {
    state.candles = data.candles || [];
    state.currentSignal = data.signal;
    renderAll();
  }
}

function recordSignalSample(asset, signal) {
  if (!asset || !signal || signal.action === 'WAIT' || signal.confidence < 64) return;
  const bucketKey = `${asset.id}-${signal.action}-${Math.floor(Date.now() / 30000)}`;
  if (state.lastLoggedSignalKey === bucketKey) return;
  state.lastLoggedSignalKey = bucketKey;

  state.signalLog.unshift({
    id: bucketKey,
    timeMs: Date.now(),
    assetId: asset.id,
    symbol: asset.symbol,
    marketType: asset.marketType,
    digits: asset.digits,
    action: signal.action,
    confidence: signal.confidence,
    entryPrice: asset.price,
    evalAtMs: Date.now() + (signal.suggestedExpiry || 60) * 1000,
    exitPrice: null,
    result: 'PENDING'
  });
  if (state.signalLog.length > 40) state.signalLog.pop();
}

function updatePendingSignalLog() {
  const now = Date.now();
  const priceMap = new Map(state.markets.map((m) => [m.id, m.price]));
  for (const item of state.signalLog) {
    if (item.result === 'PENDING' && now >= item.evalAtMs) {
      const currentPrice = priceMap.get(item.assetId);
      if (typeof currentPrice === 'number') {
        item.exitPrice = currentPrice;
        const evalRes = evaluateBinaryTrade(item.action, item.entryPrice, currentPrice, 100, 0.9);
        item.result = evalRes.outcome;
      }
    }
  }
}

function renderTopBar() {
  const asset = getSelectedAsset();
  if (!asset) return;

  els.headerMarketBadge.textContent = asset.marketType;
  els.headerMarketBadge.className = `market-badge ${asset.marketType.toLowerCase()}`;
  els.headerSymbol.textContent = asset.symbol;
  els.headerPrice.textContent = asset.price.toFixed(asset.digits);
  els.headerPayout.textContent = `${Math.round(asset.payout * 100)}% PAYOUT`;
  els.headerSession.textContent = asset.session;

  els.demoBalanceVal.textContent = fmtMoney(state.balances.DEMO);
  els.liveBalanceVal.textContent = fmtMoney(state.balances.LIVE);

  els.btnDemoAcct.classList.toggle('active', state.accountType === 'DEMO');
  els.btnLiveAcct.classList.toggle('active', state.accountType === 'LIVE');
  els.ticketAcctTag.textContent = `${state.accountType} ACCOUNT`;
  els.ticketAcctTag.className = `acct-tag ${state.accountType.toLowerCase()}`;
}

function renderAssetScanner() {
  const q = state.searchQuery.trim().toLowerCase();
  const filtered = state.markets.filter((m) => {
    if (state.filterType !== 'ALL' && m.marketType !== state.filterType) return false;
    if (q && !m.symbol.toLowerCase().includes(q) && !m.name.toLowerCase().includes(q)) return false;
    return true;
  });

  els.assetList.innerHTML = filtered
    .map((m) => {
      const sigAction = m.signal?.action || 'WAIT';
      const sigLabel = sigAction === 'WAIT' ? 'WAIT' : `${sigAction} ${m.signal.confidence}%`;
      const chgColor = m.changePct >= 0 ? 'accent-green' : 'accent-red';
      const chgSign = m.changePct >= 0 ? '+' : '';
      return `
        <button class="asset-row ${m.id === state.selectedAssetId ? 'active' : ''}" data-asset-id="${m.id}">
          <div class="asset-main">
            <div class="asset-title-line">
              <span class="asset-sym">${m.symbol}</span>
              <span class="mini-type ${m.marketType.toLowerCase()}">${m.marketType}</span>
            </div>
            <div class="asset-sub">
              <span>${Math.round(m.payout * 100)}% Payout</span>
              <span class="mono ${chgColor}">${chgSign}${m.changePct.toFixed(2)}%</span>
            </div>
          </div>
          <div class="asset-right">
            <span class="asset-price mono">${m.price.toFixed(m.digits)}</span>
            <span class="sig-pill ${sigAction}">${sigLabel}</span>
          </div>
        </button>
      `;
    })
    .join('');
}

function renderSignalPanel() {
  const asset = getSelectedAsset();
  const sig = state.currentSignal || asset?.signal;
  if (!sig) return;

  els.signalEngineMode.textContent = sig.engineName;
  els.signalConfBadge.textContent = `${sig.confidence}%`;
  els.signalActionLabel.textContent = sig.action;
  els.signalStrengthLabel.textContent = sig.strength;
  els.signalScoreVal.textContent = sig.score > 0 ? `+${sig.score}` : `${sig.score}`;
  els.signalExpVal.textContent = `${sig.suggestedExpiry}s`;
  els.signalConfFill.style.width = `${sig.confidence}%`;

  if (sig.ml) {
    const dirProb = sig.action === 'SELL' ? sig.ml.probDown : sig.action === 'BUY' ? sig.ml.probUp : Math.max(sig.ml.probUp, sig.ml.probDown);
    els.signalMlProbVal.textContent = `${Math.round(dirProb * 100)}%`;
    els.signalSetupBadge.textContent = sig.ml.setup;
    if (sig.ml.isChoppy) {
      els.signalSetupBadge.className = 'setup-pill choppy';
    } else if (sig.action === 'BUY') {
      els.signalSetupBadge.className = 'setup-pill bull';
    } else if (sig.action === 'SELL') {
      els.signalSetupBadge.className = 'setup-pill bear';
    } else {
      els.signalSetupBadge.className = 'setup-pill';
    }
    els.signalOosBadge.textContent = sig.ml.testAccuracy ? `OOS ${sig.ml.testAccuracy}%` : 'ML READY';
    els.indSrVal.textContent = `${Math.round(sig.ml.rangePos * 100)}%`;
    els.indSrVal.className = `ind-val mono ${sig.ml.rangePos <= 0.25 ? 'BUY' : sig.ml.rangePos >= 0.75 ? 'SELL' : 'NEUTRAL'}`;
    els.indChopVal.textContent = sig.ml.isChoppy ? 'CHOP' : `OK ${Math.round((1 - sig.ml.chopScore) * 100)}%`;
    els.indChopVal.className = `ind-val mono ${sig.ml.isChoppy ? 'SELL' : 'BUY'}`;
  } else {
    els.signalMlProbVal.textContent = '--%';
    els.signalSetupBadge.textContent = 'GATHERING DATA';
    els.signalSetupBadge.className = 'setup-pill';
    els.signalOosBadge.textContent = 'OOS --%';
    els.indSrVal.textContent = '--';
    els.indChopVal.textContent = '--';
  }

  const branchStats = asset?.marketType === 'OTC' ? state.mlStats?.otc : state.mlStats?.live;
  if (branchStats) {
    els.selfLearnStatus.textContent = `AUTO-LEARN: ${branchStats.onlineUpdates} updates • ${branchStats.samplesLearned} samples`;
    els.selfLearnAcc.textContent =
      branchStats.rollingWinRate !== null ? `${branchStats.rollingWinRate}% LIVE` : `${branchStats.pendingEval} QUEUED`;
  }

  const boxClass = sig.action === 'BUY' ? 'buy' : sig.action === 'SELL' ? 'sell' : 'wait';
  els.signalVerdictBox.className = `signal-verdict ${boxClass}`;

  const ind = sig.indicators;
  els.indEmaVal.textContent = ind.ema.label;
  els.indEmaVal.className = `ind-val mono ${ind.ema.state}`;

  els.indRsiVal.textContent = ind.rsi.label;
  els.indRsiVal.className = `ind-val mono ${ind.rsi.state}`;

  els.indMacdVal.textContent = ind.macd.state;
  els.indMacdVal.className = `ind-val mono ${ind.macd.state}`;

  els.indBbVal.textContent = ind.bollinger.label;
  els.indBbVal.className = `ind-val mono ${ind.bollinger.state}`;

  els.indStochVal.textContent = ind.stoch.label;
  els.indStochVal.className = `ind-val mono ${ind.stoch.state}`;

  els.signalReasons.innerHTML = (sig.reasons || []).map((r) => `<li>${r}</li>`).join('');

  if (sig.action === 'BUY' || sig.action === 'SELL') {
    els.btnFollowSignal.disabled = false;
    els.btnFollowSignal.textContent = `Execute ${sig.action} on ${asset.symbol} (${sig.suggestedExpiry}s)`;
    els.btnFollowSignal.className = `follow-signal-btn ${sig.action === 'BUY' ? 'ready-buy' : 'ready-sell'}`;
  } else {
    els.btnFollowSignal.disabled = true;
    els.btnFollowSignal.textContent = 'Waiting for High-Conviction Setup';
    els.btnFollowSignal.className = 'follow-signal-btn';
  }
}

function renderTicket() {
  const asset = getSelectedAsset();
  if (!asset) return;

  const payoutPct = Math.round(asset.payout * 100);
  const stake = Math.max(0, Number(state.stake) || 0);
  const profit = stake * asset.payout;
  const totalReturn = stake + profit;

  els.ticketPayoutPct.textContent = `${payoutPct}%`;
  els.ticketProfitVal.textContent = `+${fmtMoney(profit)}`;
  els.ticketReturnVal.textContent = fmtMoney(totalReturn);
}

function speakPrediction(asset, sig, force = false) {
  if (!asset || !sig || !('speechSynthesis' in window)) return;
  if (!force && (!state.voiceEnabled || sig.action === 'WAIT')) return;

  const key = `${asset.id}:${sig.action}:${Math.floor(Date.now() / 20000)}`;
  if (!force && state.lastSpokenKey === key) return;
  state.lastSpokenKey = key;

  const dirWord = sig.action === 'BUY' ? 'Buy higher' : sig.action === 'SELL' ? 'Sell lower' : 'Wait for setup';
  const text =
    sig.action === 'WAIT'
      ? `${asset.name}. Wait, no high conviction setup.`
      : `${dirWord} on ${asset.name}. ${sig.confidence} percent confidence, ${sig.suggestedExpiry} seconds expiry.`;

  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.rate = 1.05;
    window.speechSynthesis.speak(utter);
  } catch {
    // ignore speech permission errors
  }
}

function renderChart() {
  const asset = getSelectedAsset();
  if (!asset) return;
  const assetActiveTrades = state.activeTrades.filter((t) => t.assetId === asset.id);

  const sig = state.currentSignal || asset.signal;
  const customModels = localRuntime ? localRuntime.selfLearner.models : null;

  chart.setData({
    assetId: asset.id,
    symbol: asset.symbol,
    candles: state.candles,
    digits: asset.digits,
    marketType: asset.marketType,
    tfSeconds: state.tfSeconds,
    activeTrades: assetActiveTrades,
    currentSignal: sig,
    customModels
  });

  if (sig && els.tvPredictionHud) {
    const cls = sig.action === 'BUY' ? 'buy' : sig.action === 'SELL' ? 'sell' : 'wait';
    els.tvPredictionHud.className = `tv-prediction-hud ${cls}`;
    els.hudPredBadge.className = `hud-pred-badge ${cls}`;
    els.hudPredBadge.textContent = `PREDICTION: ${sig.strength || sig.action}`;

    const dirProb =
      sig.ml
        ? Math.round((sig.action === 'SELL' ? sig.ml.probDown : sig.action === 'BUY' ? sig.ml.probUp : Math.max(sig.ml.probUp, sig.ml.probDown)) * 100)
        : 50;
    const tfLabel = state.tfSeconds >= 60 ? `${state.tfSeconds / 60}m` : `${state.tfSeconds}s`;
    els.hudPredMeta.textContent = `${asset.symbol} (${tfLabel}) • ${sig.confidence}% Conf • ML ${dirProb}% • Exp ${sig.suggestedExpiry}s`;
    els.hudPredReason.textContent = sig.reasons?.[0] || sig.ml?.setup || '';

    speakPrediction(asset, sig, false);
  }

  // Floating ITM / OTM overlay pills for active trades on current asset
  const now = Date.now();
  els.activeTradesOverlay.innerHTML = assetActiveTrades
    .map((t) => {
      const remaining = Math.max(0, Math.ceil((t.expiresAt - now) / 1000));
      const evalRes = evaluateBinaryTrade(t.direction, t.entryPrice, asset.price, t.amount, t.payoutRate);
      const isItm = evalRes.outcome === 'WIN';
      const label = isItm ? `ITM +${fmtMoney(evalRes.profit)}` : evalRes.outcome === 'TIE' ? 'ATM' : 'OTM';
      return `
        <div class="floating-trade-pill ${isItm ? 'itm' : 'otm'} mono">
          <span>${t.direction} ${fmtMoney(t.amount)}</span>
          <span>${label}</span>
          <span>${remaining}s</span>
        </div>
      `;
    })
    .join('');
}

function renderLedger() {
  const priceMap = new Map(state.markets.map((m) => [m.id, m.price]));
  const now = Date.now();

  // Active trades
  els.activeCountBadge.textContent = String(state.activeTrades.length);
  els.activeEmpty.classList.toggle('hidden', state.activeTrades.length > 0);
  els.activeTradesBody.innerHTML = state.activeTrades
    .map((t) => {
      const cur = priceMap.get(t.assetId) ?? t.entryPrice;
      const evalRes = evaluateBinaryTrade(t.direction, t.entryPrice, cur, t.amount, t.payoutRate);
      const rem = Math.max(0, Math.ceil((t.expiresAt - now) / 1000));
      const statusClass = evalRes.outcome === 'WIN' ? 'accent-green' : evalRes.outcome === 'TIE' ? '' : 'accent-red';
      const statusText = evalRes.outcome === 'WIN' ? 'IN MONEY' : evalRes.outcome === 'TIE' ? 'AT ENTRY' : 'OUT MONEY';

      return `
        <tr>
          <td class="mono">${t.id}</td>
          <td><strong>${t.symbol}</strong></td>
          <td><span class="mini-type ${t.marketType.toLowerCase()}">${t.marketType}</span></td>
          <td><span class="sig-pill ${t.direction}">${t.direction}</span></td>
          <td class="mono">${fmtMoney(t.amount)}</td>
          <td class="mono">${t.entryPrice.toFixed(t.digits)}</td>
          <td class="mono">${cur.toFixed(t.digits)}</td>
          <td class="${statusClass}"><strong>${statusText}</strong></td>
          <td class="mono">${rem}s</td>
        </tr>
      `;
    })
    .join('');

  // History
  els.historyCountBadge.textContent = String(state.history.length);
  els.historyEmpty.classList.toggle('hidden', state.history.length > 0);
  els.historyTradesBody.innerHTML = state.history
    .map((h) => {
      const cls = h.status === 'WIN' ? 'accent-green' : h.status === 'LOSS' ? 'accent-red' : '';
      const pnl = h.profit >= 0 ? `+${fmtMoney(h.profit)}` : `-${fmtMoney(Math.abs(h.profit))}`;
      return `
        <tr>
          <td class="mono">${h.id}</td>
          <td><strong>${h.symbol}</strong></td>
          <td><span class="mini-type ${h.marketType.toLowerCase()}">${h.marketType}</span></td>
          <td><span class="sig-pill ${h.direction}">${h.direction}</span></td>
          <td class="mono">${fmtMoney(h.amount)}</td>
          <td class="mono">${h.entryPrice.toFixed(h.digits)}</td>
          <td class="mono">${h.exitPrice.toFixed(h.digits)}</td>
          <td class="${cls}"><strong>${h.status}</strong></td>
          <td class="mono ${cls}"><strong>${pnl}</strong></td>
        </tr>
      `;
    })
    .join('');

  const settledTrades = state.history.filter((h) => h.status === 'WIN' || h.status === 'LOSS');
  if (settledTrades.length > 0) {
    const wins = settledTrades.filter((h) => h.status === 'WIN').length;
    els.winRateVal.textContent = `${Math.round((wins / settledTrades.length) * 100)}% (${wins}/${settledTrades.length})`;
  } else {
    els.winRateVal.textContent = '--';
  }

  // Signal Accuracy Log
  const evaluatedSignals = state.signalLog.filter((s) => s.result === 'WIN' || s.result === 'LOSS');
  if (evaluatedSignals.length > 0) {
    const sigWins = evaluatedSignals.filter((s) => s.result === 'WIN').length;
    els.signalAccBadge.textContent = `${Math.round((sigWins / evaluatedSignals.length) * 100)}%`;
  } else {
    els.signalAccBadge.textContent = `${state.signalLog.length}`;
  }

  els.signalEmpty.classList.toggle('hidden', state.signalLog.length > 0);
  els.signalLogBody.innerHTML = state.signalLog
    .map((s) => {
      const t = new Date(s.timeMs).toLocaleTimeString([], { hour12: false });
      const resClass = s.result === 'WIN' ? 'accent-green' : s.result === 'LOSS' ? 'accent-red' : '';
      return `
        <tr>
          <td class="mono">${t}</td>
          <td><strong>${s.symbol}</strong></td>
          <td><span class="mini-type ${s.marketType.toLowerCase()}">${s.marketType}</span></td>
          <td><span class="sig-pill ${s.action}">${s.action}</span></td>
          <td class="mono">${s.confidence}%</td>
          <td class="mono">${s.entryPrice.toFixed(s.digits)}</td>
          <td class="mono">${s.exitPrice !== null ? s.exitPrice.toFixed(s.digits) : '...'}</td>
          <td class="${resClass}"><strong>${s.result}</strong></td>
        </tr>
      `;
    })
    .join('');
}

function renderAll() {
  renderTopBar();
  renderAssetScanner();
  renderSignalPanel();
  renderTicket();
  renderChart();
  renderLedger();
}

async function placeTrade(direction, customDuration = null) {
  const asset = getSelectedAsset();
  if (!asset) return;

  const durationSeconds = customDuration || state.expirySeconds;
  const amount = Number(els.stakeInput.value) || state.stake;

  try {
    if (state.runtimeMode === 'vercel' && localRuntime) {
      localRuntime.account.placeTrade({
        assetId: asset.id,
        accountType: state.accountType,
        direction,
        amount,
        durationSeconds
      });
      const acctState = localRuntime.account.getState();
      state.balances = acctState.balances;
      state.activeTrades = acctState.activeTrades;
      state.history = acctState.history;
      saveBrowserAccount(acctState);
      showFeedback(`${direction} ${fmtMoney(amount)} placed on ${asset.symbol} (${durationSeconds}s)`);
      renderAll();
      return;
    }

    const res = await fetch('/api/trade', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assetId: asset.id,
        accountType: state.accountType,
        direction,
        amount,
        durationSeconds
      })
    });
    const data = await res.json();
    if (!res.ok) {
      showFeedback(data.error || 'Trade rejected', true);
      return;
    }

    state.balances = data.account.balances;
    state.activeTrades = data.account.activeTrades;
    state.history = data.account.history;
    showFeedback(`${direction} ${fmtMoney(amount)} placed on ${asset.symbol} (${durationSeconds}s)`);
    renderAll();
  } catch (err) {
    showFeedback(`Order error: ${err.message}`, true);
  }
}

function wireEvents() {
  // Account switching
  els.btnDemoAcct.addEventListener('click', () => {
    state.accountType = 'DEMO';
    renderTopBar();
  });
  els.btnLiveAcct.addEventListener('click', () => {
    state.accountType = 'LIVE';
    renderTopBar();
  });

  els.btnTopUp.addEventListener('click', async () => {
    if (state.runtimeMode === 'vercel' && localRuntime) {
      localRuntime.account.topUpDemo(10000);
      const acctState = localRuntime.account.getState();
      state.balances = acctState.balances;
      saveBrowserAccount(acctState);
      showFeedback('Added $10,000.00 to DEMO balance');
      renderTopBar();
      return;
    }

    const res = await fetch('/api/demo/topup', { method: 'POST' });
    if (res.ok) {
      const data = await res.json();
      state.balances = data.account.balances;
      showFeedback('Added $10,000.00 to DEMO balance');
      renderTopBar();
    }
  });

  // Market filter tabs
  document.querySelectorAll('.filter-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.filter-tab').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.filterType = btn.dataset.filter;
      renderAssetScanner();
    });
  });

  els.assetSearch.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderAssetScanner();
  });

  els.assetList.addEventListener('click', (e) => {
    const row = e.target.closest('.asset-row');
    if (!row) return;
    state.selectedAssetId = row.dataset.assetId;
    fetchCandles(state.selectedAssetId, state.tfSeconds);
  });

  // Chart Engine Switcher (TradingView Lightweight Charts vs TradingView.com Live)
  document.getElementById('chartEngineGroup').addEventListener('click', (e) => {
    const btn = e.target.closest('.tool-btn');
    if (!btn) return;
    document.querySelectorAll('#chartEngineGroup .tool-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    chart.setEngineMode(btn.dataset.engine);
  });

  // Voice Prediction Callout Toggle
  els.btnVoiceToggle.addEventListener('click', () => {
    state.voiceEnabled = !state.voiceEnabled;
    els.btnVoiceToggle.classList.toggle('active', state.voiceEnabled);
    els.btnVoiceToggle.textContent = state.voiceEnabled ? 'Voice: ON' : 'Voice: OFF';
    if (state.voiceEnabled) {
      const asset = getSelectedAsset();
      const sig = state.currentSignal || asset?.signal;
      speakPrediction(asset, sig, true);
    } else if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  });

  // Timeframe buttons
  document.getElementById('tfGroup').addEventListener('click', (e) => {
    const btn = e.target.closest('.tool-btn');
    if (!btn) return;
    document.querySelectorAll('#tfGroup .tool-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.tfSeconds = Number(btn.dataset.tf);
    fetchCandles(state.selectedAssetId, state.tfSeconds);
  });

  // Chart Type
  document.getElementById('chartTypeGroup').addEventListener('click', (e) => {
    const btn = e.target.closest('.tool-btn');
    if (!btn) return;
    document.querySelectorAll('#chartTypeGroup .tool-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    chart.chartType = btn.dataset.chartType;
    chart.draw();
  });

  // Overlays
  document.getElementById('toggleEMA').addEventListener('click', (e) => {
    chart.showEMA = !chart.showEMA;
    e.currentTarget.classList.toggle('active', chart.showEMA);
    chart.draw();
  });
  document.getElementById('toggleBB').addEventListener('click', (e) => {
    chart.showBB = !chart.showBB;
    e.currentTarget.classList.toggle('active', chart.showBB);
    chart.draw();
  });
  document.getElementById('toggleSR').addEventListener('click', (e) => {
    chart.showSR = !chart.showSR;
    e.currentTarget.classList.toggle('active', chart.showSR);
    chart.draw();
  });
  document.getElementById('toggleSignals').addEventListener('click', (e) => {
    chart.showSignals = !chart.showSignals;
    e.currentTarget.classList.toggle('active', chart.showSignals);
    chart.draw();
  });

  // Ledger Tabs
  document.querySelectorAll('.ledger-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.ledger-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      const target = tab.dataset.tab;
      document.getElementById('tabActive').classList.toggle('active', target === 'active');
      document.getElementById('tabHistory').classList.toggle('active', target === 'history');
      document.getElementById('tabSignals').classList.toggle('active', target === 'signals');
    });
  });

  // Expiry Presets
  document.getElementById('expiryPresets').addEventListener('click', (e) => {
    const btn = e.target.closest('.preset-btn');
    if (!btn) return;
    document.querySelectorAll('#expiryPresets .preset-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.expirySeconds = Number(btn.dataset.exp);
    renderChart();
  });

  // Stake Presets & Input
  document.getElementById('stakePresets').addEventListener('click', (e) => {
    const btn = e.target.closest('.preset-btn');
    if (!btn) return;
    document.querySelectorAll('#stakePresets .preset-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.stake = Number(btn.dataset.stake);
    els.stakeInput.value = String(state.stake);
    renderTicket();
  });

  els.stakeInput.addEventListener('input', () => {
    state.stake = Math.max(1, Number(els.stakeInput.value) || 0);
    renderTicket();
  });

  document.getElementById('btnHalfStake').addEventListener('click', () => {
    state.stake = Math.max(1, Math.round((Number(els.stakeInput.value) || 10) / 2));
    els.stakeInput.value = String(state.stake);
    renderTicket();
  });

  document.getElementById('btnDoubleStake').addEventListener('click', () => {
    state.stake = Math.max(1, Math.round((Number(els.stakeInput.value) || 10) * 2));
    els.stakeInput.value = String(state.stake);
    renderTicket();
  });

  // BUY & SELL Execution
  els.btnBuy.addEventListener('click', () => placeTrade('BUY'));
  els.btnSell.addEventListener('click', () => placeTrade('SELL'));

  els.btnFollowSignal.addEventListener('click', () => {
    const sig = state.currentSignal || getSelectedAsset()?.signal;
    if (sig && (sig.action === 'BUY' || sig.action === 'SELL')) {
      placeTrade(sig.action, sig.suggestedExpiry);
    }
  });
}

function saveBrowserAccount(acctState) {
  try {
    localStorage.setItem(
      STORAGE_ACCT_KEY,
      JSON.stringify({
        balances: acctState.balances,
        history: (acctState.history || []).slice(0, 50)
      })
    );
  } catch {
    // ignore storage quota errors
  }
}

function handleTickPayload(payload) {
  state.markets = payload.markets || state.markets;
  state.balances = payload.account.balances;
  state.activeTrades = payload.account.activeTrades;
  state.history = payload.account.history;
  if (payload.mlStats) state.mlStats = payload.mlStats;

  if (Array.isArray(payload.settled) && payload.settled.length > 0) {
    const latest = payload.settled[0];
    const sign = latest.profit >= 0 ? '+' : '-';
    showFeedback(
      `${latest.symbol} ${latest.direction} settled: ${latest.status} (${sign}${fmtMoney(Math.abs(latest.profit))})`,
      latest.status === 'LOSS'
    );
    if (state.runtimeMode === 'vercel') {
      saveBrowserAccount(payload.account);
    }
  }

  const asset = getSelectedAsset();
  if (asset) {
    const nowSec = Math.floor(payload.timestamp / 1000);
    const bucket = Math.floor(nowSec / state.tfSeconds) * state.tfSeconds;
    const lastCandle = state.candles[state.candles.length - 1];

    if (lastCandle && lastCandle.time === bucket) {
      if (asset.price > lastCandle.high) lastCandle.high = asset.price;
      if (asset.price < lastCandle.low) lastCandle.low = asset.price;
      lastCandle.close = asset.price;
    } else if (state.candles.length > 0) {
      const open = lastCandle ? lastCandle.close : asset.price;
      state.candles.push({
        time: bucket,
        open,
        high: Math.max(open, asset.price),
        low: Math.min(open, asset.price),
        close: asset.price
      });
      if (state.candles.length > 180) state.candles.shift();
    }

    const customModels = localRuntime ? localRuntime.selfLearner.models : null;
    const defaultAssetTf = asset.marketType === 'OTC' ? 15 : 60;
    if (state.tfSeconds === defaultAssetTf && asset.signal) {
      state.currentSignal = asset.signal;
    } else if (state.candles.length >= 40) {
      state.currentSignal = analyzeMarketSignal(state.candles, asset.marketType, state.tfSeconds, customModels);
    } else {
      state.currentSignal = asset.signal;
    }

    recordSignalSample(asset, state.currentSignal || asset.signal);
  }

  updatePendingSignalLog();
  renderAll();
}

function connectStream() {
  const es = new EventSource('/api/stream');
  let historyResynced = false;

  es.addEventListener('connected', () => {
    els.feedStatusText.textContent = 'LIVE FEED CONNECTED';
  });

  es.addEventListener('tick', (evt) => {
    const payload = JSON.parse(evt.data);
    if (!historyResynced) {
      const selected = (payload.markets || []).find((m) => m.id === state.selectedAssetId);
      if (selected?.feedSource && selected.feedSource !== 'SIM') {
        historyResynced = true;
        fetchCandles(state.selectedAssetId, state.tfSeconds);
      }
    }
    handleTickPayload(payload);
  });

  es.onerror = () => {
    els.feedStatusText.textContent = 'RECONNECTING...';
  };
}

function startVercelClientRuntime() {
  state.runtimeMode = 'vercel';
  const mlStorage = {
    load: () => {
      try {
        return localStorage.getItem(STORAGE_ML_KEY);
      } catch {
        return null;
      }
    },
    save: (json) => {
      try {
        localStorage.setItem(STORAGE_ML_KEY, json);
      } catch {
        // ignore storage quota errors
      }
    }
  };

  const selfLearner = new SelfLearningManager({ storage: mlStorage });
  const engine = new MarketEngine({ mlModels: selfLearner.models });
  const account = new TradeAccountManager(engine);

  try {
    const savedAcct = JSON.parse(localStorage.getItem(STORAGE_ACCT_KEY) || 'null');
    if (savedAcct?.balances) account.balances = savedAcct.balances;
    if (Array.isArray(savedAcct?.history)) account.history = savedAcct.history;
  } catch {
    // ignore corrupt saved state
  }

  localRuntime = { selfLearner, engine, account };
  els.feedStatusText.textContent = 'SYNCING LIVE MARKET...';

  state.markets = engine.getAllSnapshots(null);
  state.candles = [...engine.getCandles(state.selectedAssetId, state.tfSeconds)];
  state.currentSignal = engine.getSignal(state.selectedAssetId, state.tfSeconds);
  const acctState = account.getState();
  state.balances = acctState.balances;
  state.activeTrades = acctState.activeTrades;
  state.history = acctState.history;
  state.mlStats = selfLearner.getStats();
  renderAll();

  let pollInFlight = false;
  let historySynced = false;

  const pullLiveMarket = async (withHistory) => {
    if (pollInFlight) return;
    pollInFlight = true;
    try {
      const res = await fetch(`/api/live-market${withHistory ? '?history=1' : ''}`);
      if (!res.ok) return;
      const snap = await res.json();
      if (snap?.ok) {
        engine.syncLiveSnapshot(snap);
        if (withHistory) {
          historySynced = true;
          state.candles = [...engine.getCandles(state.selectedAssetId, state.tfSeconds)];
          state.currentSignal = engine.getSignal(state.selectedAssetId, state.tfSeconds);
        }
        els.feedStatusText.textContent = 'LIVE MARKET FEED';
        state.markets = engine.getAllSnapshots(null);
        renderAll();
      }
    } catch {
      // keep existing candles on transient network failure
    } finally {
      pollInFlight = false;
    }
  };

  pullLiveMarket(true);
  setInterval(() => {
    pullLiveMarket(!historySynced);
  }, 2500);

  setInterval(() => {
    const now = Date.now();
    const markets = engine.stepAll(now);
    selfLearner.observeAndLearn(engine, now);
    const settled = account.settleDueTrades(now);
    handleTickPayload({
      timestamp: now,
      markets,
      settled,
      account: account.getState(),
      mlStats: selfLearner.getStats()
    });
  }, 1000);
}

async function init() {
  wireEvents();

  let healthMode = 'vercel';
  try {
    const healthRes = await fetch('/api/health');
    if (healthRes.ok) {
      const health = await healthRes.json();
      healthMode = health.mode || 'node';
    }
  } catch {
    healthMode = 'vercel';
  }

  if (healthMode === 'vercel') {
    startVercelClientRuntime();
    return;
  }

  const res = await fetch(`/api/bootstrap?assetId=${encodeURIComponent(state.selectedAssetId)}&tf=${state.tfSeconds}`);
  const data = await res.json();
  state.markets = data.markets || [];
  state.candles = data.candles || [];
  state.currentSignal = data.signal;
  state.balances = data.account.balances;
  state.activeTrades = data.account.activeTrades;
  state.history = data.account.history;
  state.mlStats = data.mlStats || null;

  renderAll();
  connectStream();
}

init();
