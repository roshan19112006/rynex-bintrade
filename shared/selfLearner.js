/**
 * Rynex BinTrade — Continuous Online Self-Learning Engine
 * Collects live OTC & LIVE candle features, evaluates matured expiry outcomes,
 * updates the neural networks via experience-replay Adam mini-batches,
 * and persists learned weights across restarts.
 */

import { TRAINED_ML_MODELS } from './trainedModelData.js';
import { extractFeatureSnapshot } from './srStrategy.js';
import { createAdamState, applyAdamBatch, forwardMLP } from './mlModel.js';

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

export class SelfLearningManager {
  constructor({
    storage = null,
    sampleIntervalMs = 15000,
    batchTrigger = 6,
    replayCapacity = 2000
  } = {}) {
    this.storage = storage;
    this.sampleIntervalMs = sampleIntervalMs;
    this.batchTrigger = batchTrigger;
    this.replayCapacity = replayCapacity;

    this.lastSampleMsByAsset = new Map();
    this.pendingEvaluations = [];

    this.models = {
      otc: clone(TRAINED_ML_MODELS.otc),
      live: clone(TRAINED_ML_MODELS.live)
    };

    this.runtime = {
      otc: this.createBranchState(this.models.otc, 30000),
      live: this.createBranchState(this.models.live, 60000)
    };

    if (this.storage?.load) {
      this.loadState();
    }
  }

  createBranchState(bundle, horizonMs) {
    return {
      horizonMs,
      adam: createAdamState(bundle.model),
      checkpoint: clone(bundle.model),
      replayBuffer: [],
      pendingBatch: [],
      recentOutcomes: [], // boolean[] (last 200 pre-update predictions)
      onlineUpdates: 0,
      samplesLearned: 0,
      rollbacks: 0,
      lastLearnedAt: null
    };
  }

  loadState() {
    try {
      if (!this.storage?.load) return false;
      const text = this.storage.load();
      if (!text) return false;
      const raw = typeof text === 'string' ? JSON.parse(text) : text;
      for (const key of ['otc', 'live']) {
        if (raw[key]?.model?.W1?.length === this.models[key].model.W1.length) {
          this.models[key].model = raw[key].model;
          this.runtime[key].adam = createAdamState(this.models[key].model);
          this.runtime[key].checkpoint = clone(this.models[key].model);
          this.runtime[key].onlineUpdates = raw[key].onlineUpdates || 0;
          this.runtime[key].samplesLearned = raw[key].samplesLearned || 0;
          this.runtime[key].rollbacks = raw[key].rollbacks || 0;
          this.runtime[key].lastLearnedAt = raw[key].lastLearnedAt || null;
          if (Array.isArray(raw[key].recentOutcomes)) {
            this.runtime[key].recentOutcomes = raw[key].recentOutcomes.slice(-200);
          }
          if (Array.isArray(raw[key].replayBuffer)) {
            this.runtime[key].replayBuffer = raw[key].replayBuffer.slice(-this.replayCapacity);
          }
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  saveState() {
    if (!this.storage?.save) return;
    try {
      const payload = {
        savedAt: new Date().toISOString(),
        otc: {
          model: this.models.otc.model,
          onlineUpdates: this.runtime.otc.onlineUpdates,
          samplesLearned: this.runtime.otc.samplesLearned,
          rollbacks: this.runtime.otc.rollbacks,
          lastLearnedAt: this.runtime.otc.lastLearnedAt,
          recentOutcomes: this.runtime.otc.recentOutcomes.slice(-200),
          replayBuffer: this.runtime.otc.replayBuffer.slice(-600)
        },
        live: {
          model: this.models.live.model,
          onlineUpdates: this.runtime.live.onlineUpdates,
          samplesLearned: this.runtime.live.samplesLearned,
          rollbacks: this.runtime.live.rollbacks,
          lastLearnedAt: this.runtime.live.lastLearnedAt,
          recentOutcomes: this.runtime.live.recentOutcomes.slice(-200),
          replayBuffer: this.runtime.live.replayBuffer.slice(-600)
        }
      };
      this.storage.save(JSON.stringify(payload));
    } catch {
      // Non-fatal persistence error
    }
  }

  /**
   * Called each engine tick: samples fresh features & learns from matured predictions.
   */
  observeAndLearn(engine, nowMs = Date.now()) {
    // 1. Capture new predictions periodically per asset
    for (const state of engine.states.values()) {
      const assetId = state.asset.id;
      const lastMs = this.lastSampleMsByAsset.get(assetId) ?? 0;
      if (nowMs - lastMs < this.sampleIntervalMs) continue;

      const tf = state.asset.marketType === 'OTC' ? 15 : 60;
      const candles = engine.getCandles(assetId, tf);
      const snap = extractFeatureSnapshot(candles);
      if (!snap) continue;

      this.lastSampleMsByAsset.set(assetId, nowMs);
      const key = state.asset.marketType === 'OTC' ? 'otc' : 'live';
      const { probUp } = forwardMLP(this.models[key].model, snap.features);

      this.pendingEvaluations.push({
        assetId,
        key,
        features: snap.features,
        entryPrice: state.price,
        dueMs: nowMs + this.runtime[key].horizonMs,
        probUp,
        isChoppy: snap.candleMeta.isChoppy
      });
    }

    // 2. Evaluate matured predictions against actual market outcome
    const remaining = [];
    let updatedAny = false;

    for (const item of this.pendingEvaluations) {
      if (nowMs < item.dueMs) {
        remaining.push(item);
        continue;
      }

      const assetState = engine.states.get(item.assetId);
      if (!assetState) continue;
      const exitPrice = assetState.price;
      if (exitPrice === item.entryPrice) continue; // skip exact ties

      const label = exitPrice > item.entryPrice ? 1 : 0;
      const branch = this.runtime[item.key];
      const bundle = this.models[item.key];

      // Track pre-update live prediction accuracy (skip ultra-choppy indecisive bars)
      const evalMargin = item.key === 'live' ? 0.035 : 0.08;
      if (!item.isChoppy && Math.abs(item.probUp - 0.5) >= evalMargin) {
        const pred = item.probUp >= 0.5 ? 1 : 0;
        branch.recentOutcomes.push(pred === label);
        if (branch.recentOutcomes.length > 200) branch.recentOutcomes.shift();
      }

      const sample = { features: item.features, label };
      branch.replayBuffer.push(sample);
      if (branch.replayBuffer.length > this.replayCapacity) {
        branch.replayBuffer.shift();
      }
      branch.pendingBatch.push(sample);

      if (branch.pendingBatch.length >= this.batchTrigger) {
        this.runOnlineUpdate(item.key, bundle, branch, nowMs);
        updatedAny = true;
      }
    }

    this.pendingEvaluations = remaining;

    if (
      updatedAny &&
      (this.runtime.otc.onlineUpdates + this.runtime.live.onlineUpdates) % 4 === 0
    ) {
      this.saveState();
    }

    return updatedAny;
  }

  runOnlineUpdate(key, bundle, branch, nowMs) {
    // Build experience-replay batch (all newest samples + up to 18 historical samples)
    const batch = [...branch.pendingBatch];
    const replayCount = Math.min(18, branch.replayBuffer.length);
    for (let i = 0; i < replayCount; i++) {
      const idx = Math.floor(Math.random() * branch.replayBuffer.length);
      batch.push(branch.replayBuffer[idx]);
    }

    applyAdamBatch(bundle.model, branch.adam, batch, {
      lr: 0.0012,
      l2: 0.0012,
      gradClip: 1.5
    });

    branch.onlineUpdates++;
    branch.samplesLearned += branch.pendingBatch.length;
    branch.pendingBatch = [];
    branch.lastLearnedAt = nowMs;

    // Anti-collapse safety guard
    if (branch.recentOutcomes.length >= 35) {
      const wins = branch.recentOutcomes.filter(Boolean).length;
      const acc = (wins / branch.recentOutcomes.length) * 100;
      const promoAcc = key === 'live' ? 58 : 70;
      if (acc >= promoAcc) {
        branch.checkpoint = clone(bundle.model);
      } else if (acc < 52) {
        bundle.model = clone(branch.checkpoint);
        branch.adam = createAdamState(bundle.model);
        branch.rollbacks++;
      }
    }
  }

  resetToBaseline() {
    this.models = {
      otc: clone(TRAINED_ML_MODELS.otc),
      live: clone(TRAINED_ML_MODELS.live)
    };
    this.runtime = {
      otc: this.createBranchState(this.models.otc, 30000),
      live: this.createBranchState(this.models.live, 60000)
    };
    this.pendingEvaluations = [];
    this.saveState();
  }

  getStats() {
    const summarize = (key) => {
      const b = this.runtime[key];
      const baseAcc = this.models[key].metrics?.testAccuracy ?? null;
      const wins = b.recentOutcomes.filter(Boolean).length;
      const liveAcc =
        b.recentOutcomes.length >= 5
          ? Number(((wins / b.recentOutcomes.length) * 100).toFixed(1))
          : null;

      return {
        onlineUpdates: b.onlineUpdates,
        samplesLearned: b.samplesLearned,
        replaySize: b.replayBuffer.length,
        pendingEval: this.pendingEvaluations.filter((p) => p.key === key).length,
        rollingWinRate: liveAcc,
        rollingCount: b.recentOutcomes.length,
        baselineOosAcc: baseAcc,
        rollbacks: b.rollbacks,
        lastLearnedAt: b.lastLearnedAt
      };
    };

    return {
      enabled: true,
      otc: summarize('otc'),
      live: summarize('live')
    };
  }
}
