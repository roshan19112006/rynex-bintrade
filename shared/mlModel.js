/**
 * Rynex BinTrade — Neural Network Binary Outcome Classifier (Pure JS)
 * Architecture: Input(18) -> Dense(24, tanh) -> Dense(1, sigmoid)
 * Trained with Adam optimizer + L2 weight decay + binary cross-entropy loss.
 */

function sigmoid(z) {
  const clamped = Math.max(-25, Math.min(25, z));
  return 1 / (1 + Math.exp(-clamped));
}

function createRNG(seed = 42) {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function normalizeFeatures(features, mean, std) {
  return features.map((v, i) => (v - (mean?.[i] ?? 0)) / (std?.[i] || 1));
}

export function initMLP(inputSize = 18, hiddenSize = 24, seed = 42) {
  const rand = createRNG(seed);
  const scale1 = Math.sqrt(2 / (inputSize + hiddenSize));
  const scale2 = Math.sqrt(2 / (hiddenSize + 1));

  const W1 = Array.from({ length: hiddenSize }, () =>
    Array.from({ length: inputSize }, () => (rand() * 2 - 1) * scale1)
  );
  const b1 = new Array(hiddenSize).fill(0);
  const W2 = Array.from({ length: hiddenSize }, () => (rand() * 2 - 1) * scale2);
  const b2 = 0;

  return { inputSize, hiddenSize, W1, b1, W2, b2 };
}

export function forwardMLP(model, rawFeatures) {
  const x = model.normMean
    ? normalizeFeatures(rawFeatures, model.normMean, model.normStd)
    : rawFeatures;

  const hidden = new Array(model.hiddenSize);
  for (let h = 0; h < model.hiddenSize; h++) {
    let sum = model.b1[h];
    const row = model.W1[h];
    for (let i = 0; i < model.inputSize; i++) {
      sum += row[i] * x[i];
    }
    hidden[h] = Math.tanh(sum);
  }

  let outLogit = model.b2;
  for (let h = 0; h < model.hiddenSize; h++) {
    outLogit += model.W2[h] * hidden[h];
  }
  const probUp = sigmoid(outLogit);
  return { x, hidden, probUp };
}

function computeDatasetStats(samples, inputSize) {
  const mean = new Array(inputSize).fill(0);
  const std = new Array(inputSize).fill(0);
  const n = Math.max(1, samples.length);

  for (const s of samples) {
    for (let i = 0; i < inputSize; i++) mean[i] += s.features[i];
  }
  for (let i = 0; i < inputSize; i++) mean[i] /= n;

  for (const s of samples) {
    for (let i = 0; i < inputSize; i++) {
      const d = s.features[i] - mean[i];
      std[i] += d * d;
    }
  }
  for (let i = 0; i < inputSize; i++) {
    std[i] = Math.max(0.05, Math.sqrt(std[i] / n));
  }
  return { mean, std };
}

export function evaluateSamples(model, samples, confidenceThreshold = 0.6) {
  let lossSum = 0;
  let correctAll = 0;
  let highConfTotal = 0;
  let highConfWins = 0;

  for (const s of samples) {
    const { probUp } = forwardMLP(model, s.features);
    const p = Math.max(1e-7, Math.min(1 - 1e-7, probUp));
    lossSum += -(s.label * Math.log(p) + (1 - s.label) * Math.log(1 - p));

    const pred = probUp >= 0.5 ? 1 : 0;
    if (pred === s.label) correctAll++;

    if (probUp >= confidenceThreshold) {
      highConfTotal++;
      if (s.label === 1) highConfWins++;
    } else if (probUp <= 1 - confidenceThreshold) {
      highConfTotal++;
      if (s.label === 0) highConfWins++;
    }
  }

  const n = Math.max(1, samples.length);
  return {
    count: samples.length,
    loss: Number((lossSum / n).toFixed(4)),
    accuracy: Number(((correctAll / n) * 100).toFixed(1)),
    highConfCount: highConfTotal,
    highConfWinRate: highConfTotal > 0 ? Number(((highConfWins / highConfTotal) * 100).toFixed(1)) : 0
  };
}

export function createAdamState(model) {
  const { inputSize, hiddenSize } = model;
  return {
    mW1: Array.from({ length: hiddenSize }, () => new Array(inputSize).fill(0)),
    vW1: Array.from({ length: hiddenSize }, () => new Array(inputSize).fill(0)),
    mb1: new Array(hiddenSize).fill(0),
    vb1: new Array(hiddenSize).fill(0),
    mW2: new Array(hiddenSize).fill(0),
    vW2: new Array(hiddenSize).fill(0),
    mb2: 0,
    vb2: 0,
    step: 0
  };
}

function clipGrad(g, limit = 1.5) {
  return Math.max(-limit, Math.min(limit, g));
}

export function applyAdamBatch(model, adam, batch, { lr = 0.002, l2 = 0.001, gradClip = 1.5 } = {}) {
  if (!batch || batch.length === 0) return;

  const { inputSize, hiddenSize } = model;
  const bLen = batch.length;
  const gW1 = Array.from({ length: hiddenSize }, () => new Array(inputSize).fill(0));
  const gb1 = new Array(hiddenSize).fill(0);
  const gW2 = new Array(hiddenSize).fill(0);
  let gb2 = 0;

  for (const sample of batch) {
    const { x, hidden, probUp } = forwardMLP(model, sample.features);
    const dz2 = probUp - sample.label;
    gb2 += dz2;
    for (let h = 0; h < hiddenSize; h++) {
      gW2[h] += dz2 * hidden[h];
      const dz1 = dz2 * model.W2[h] * (1 - hidden[h] * hidden[h]);
      gb1[h] += dz1;
      for (let i = 0; i < inputSize; i++) {
        gW1[h][i] += dz1 * x[i];
      }
    }
  }

  const beta1 = 0.9;
  const beta2 = 0.999;
  const eps = 1e-8;
  adam.step++;
  const bc1 = 1 - Math.pow(beta1, adam.step);
  const bc2 = 1 - Math.pow(beta2, adam.step);

  const gradB2 = clipGrad(gb2 / bLen, gradClip);
  adam.mb2 = beta1 * adam.mb2 + (1 - beta1) * gradB2;
  adam.vb2 = beta2 * adam.vb2 + (1 - beta2) * gradB2 * gradB2;
  model.b2 -= lr * (adam.mb2 / bc1) / (Math.sqrt(adam.vb2 / bc2) + eps);

  for (let h = 0; h < hiddenSize; h++) {
    const gradW2 = clipGrad(gW2[h] / bLen + l2 * model.W2[h], gradClip);
    adam.mW2[h] = beta1 * adam.mW2[h] + (1 - beta1) * gradW2;
    adam.vW2[h] = beta2 * adam.vW2[h] + (1 - beta2) * gradW2 * gradW2;
    model.W2[h] -= lr * (adam.mW2[h] / bc1) / (Math.sqrt(adam.vW2[h] / bc2) + eps);

    const gradB1 = clipGrad(gb1[h] / bLen, gradClip);
    adam.mb1[h] = beta1 * adam.mb1[h] + (1 - beta1) * gradB1;
    adam.vb1[h] = beta2 * adam.vb1[h] + (1 - beta2) * gradB1 * gradB1;
    model.b1[h] -= lr * (adam.mb1[h] / bc1) / (Math.sqrt(adam.vb1[h] / bc2) + eps);

    for (let i = 0; i < inputSize; i++) {
      const gradW1 = clipGrad(gW1[h][i] / bLen + l2 * model.W1[h][i], gradClip);
      adam.mW1[h][i] = beta1 * adam.mW1[h][i] + (1 - beta1) * gradW1;
      adam.vW1[h][i] = beta2 * adam.vW1[h][i] + (1 - beta2) * gradW1 * gradW1;
      model.W1[h][i] -= lr * (adam.mW1[h][i] / bc1) / (Math.sqrt(adam.vW1[h][i] / bc2) + eps);
    }
  }
}

/**
 * Trains the 2-layer MLP with Adam optimizer + L2 regularization.
 * Keeps the best validation-loss weights to prevent overfitting.
 */
export function trainMLP(
  trainSamples,
  valSamples,
  {
    hiddenSize = 24,
    epochs = 65,
    batchSize = 64,
    lr = 0.008,
    l2 = 0.0008,
    seed = 42
  } = {}
) {
  const inputSize = trainSamples[0].features.length;
  const { mean, std } = computeDatasetStats(trainSamples, inputSize);
  const model = initMLP(inputSize, hiddenSize, seed);
  model.normMean = mean;
  model.normStd = std;

  const adam = createAdamState(model);
  const rand = createRNG(seed + 7);
  let bestValLoss = Infinity;
  let bestModel = JSON.parse(JSON.stringify(model));
  const indices = trainSamples.map((_, i) => i);

  for (let epoch = 1; epoch <= epochs; epoch++) {
    for (let i = indices.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [indices[i], indices[j]] = [indices[j], indices[i]];
    }

    for (let start = 0; start < indices.length; start += batchSize) {
      const end = Math.min(indices.length, start + batchSize);
      const batch = [];
      for (let k = start; k < end; k++) {
        batch.push(trainSamples[indices[k]]);
      }
      applyAdamBatch(model, adam, batch, { lr, l2, gradClip: 5.0 });
    }

    const valEval = evaluateSamples(model, valSamples);
    if (valEval.loss < bestValLoss) {
      bestValLoss = valEval.loss;
      bestModel = JSON.parse(JSON.stringify(model));
    }
  }

  return bestModel;
}
