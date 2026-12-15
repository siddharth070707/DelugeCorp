export const CLASSES = ["LOW", "MEDIUM", "HIGH"];
export const WINDOW = 14;
export const HORIZON = 3;
export const MEDIUM_AT = 0.75;
export const HIGH_AT = 1.0;
export const MODEL_VERSION = "v2-forecast-rain";

function sigmoid(x) {
  return x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x));
}

function softplus(x) {
  return Math.log1p(Math.exp(-Math.abs(x))) + Math.max(x, 0);
}

export function parseRfBinary(buffer) {
  const view = new DataView(buffer);
  const magic = String.fromCharCode(
    view.getUint8(0),
    view.getUint8(1),
    view.getUint8(2),
    view.getUint8(3)
  );
  if (magic !== "DTRF") {
    throw new Error(`Invalid Random Forest binary header: ${magic}`);
  }

  const nTrees = view.getUint32(4, true);
  const totalNodes = view.getUint32(8, true);
  const nClasses = view.getUint32(12, true);

  let offset = 16;
  const treeCounts = new Uint32Array(buffer, offset, nTrees);
  offset += nTrees * 4;

  const treeOffsets = new Uint32Array(nTrees);
  let acc = 0;
  for (let i = 0; i < nTrees; i++) {
    treeOffsets[i] = acc;
    acc += treeCounts[i];
  }

  const thresholds = new Float64Array(buffer, offset, totalNodes);
  offset += totalNodes * 8;

  const probs = new Float32Array(buffer, offset, totalNodes * nClasses);
  offset += totalNodes * nClasses * 4;

  const left = new Uint16Array(buffer, offset, totalNodes);
  offset += totalNodes * 2;

  const right = new Uint16Array(buffer, offset, totalNodes);
  offset += totalNodes * 2;

  const feature = new Int8Array(buffer, offset, totalNodes);

  return { nTrees, totalNodes, nClasses, treeOffsets, thresholds, probs, left, right, feature };
}

export function createBrowserPredictor(lstmWeights, rfBuffer) {
  const units = lstmWeights.units;
  const gateWidth = 4 * units;
  const lk = new Float32Array(lstmWeights.lstm_kernel);
  const lrk = new Float32Array(lstmWeights.lstm_rec_kernel);
  const lb = new Float32Array(lstmWeights.lstm_bias);
  const d1k = new Float32Array(lstmWeights.dense1_kernel);
  const d1b = new Float32Array(lstmWeights.dense1_bias);
  const d2k = new Float32Array(lstmWeights.dense2_kernel);
  const d2b = new Float32Array(lstmWeights.dense2_bias);
  const d1Out = d1b.length;
  const d1In = units + HORIZON;

  const rf = parseRfBinary(rfBuffer);
  const h = new Float32Array(units);
  const c = new Float32Array(units);
  const z = new Float32Array(gateWidth);
  const cat = new Float32Array(d1In);
  const d1 = new Float32Array(d1Out);
  const featVec = new Float32Array(7);
  const qNorm = new Float64Array(WINDOW);

  function lstmPredict(rain14, discharge14, threshold, fut3) {
    h.fill(0);
    c.fill(0);

    for (let t = 0; t < WINDOW; t++) {
      const x0 = Math.fround(rain14[t] / 50.0);
      const qVal = Math.min(5.0, Math.max(0.0, discharge14[t] / threshold));
      qNorm[t] = qVal;
      const x1 = Math.fround(qVal);

      for (let k = 0; k < gateWidth; k++) {
        let sum = lb[k] + x0 * lk[k] + x1 * lk[gateWidth + k];
        for (let u = 0; u < units; u++) {
          sum += h[u] * lrk[u * gateWidth + k];
        }
        z[k] = sum;
      }

      for (let u = 0; u < units; u++) {
        const iGate = sigmoid(z[u]);
        const fGate = sigmoid(z[units + u]);
        const cand = Math.tanh(z[2 * units + u]);
        const oGate = sigmoid(z[3 * units + u]);
        const cNew = fGate * c[u] + iGate * cand;
        const hNew = oGate * Math.tanh(cNew);
        c[u] = cNew;
        h[u] = hNew;
      }
    }

    for (let u = 0; u < units; u++) {
      cat[u] = h[u];
    }
    for (let j = 0; j < HORIZON; j++) {
      cat[units + j] = Math.fround(fut3[j] / 50.0);
    }

    for (let j = 0; j < d1Out; j++) {
      let sum = d1b[j];
      for (let m = 0; m < d1In; m++) {
        sum += cat[m] * d1k[m * d1Out + j];
      }
      d1[j] = sum > 0 ? sum : 0;
    }

    let out = d2b[0];
    for (let j = 0; j < d1Out; j++) {
      out += d1[j] * d2k[j];
    }
    return softplus(out) * 5.0;
  }

  function rfPredictProba(rain14, fut3, pred) {
    let sum3 = 0;
    let sum7 = 0;
    let sum14 = 0;
    for (let t = 0; t < WINDOW; t++) {
      const r = rain14[t];
      sum14 += r;
      if (t >= WINDOW - 7) sum7 += r;
      if (t >= WINDOW - 3) sum3 += r;
    }
    const futSum = fut3[0] + fut3[1] + fut3[2];

    featVec[0] = Math.fround(sum3);
    featVec[1] = Math.fround(sum7);
    featVec[2] = Math.fround(sum14);
    featVec[3] = Math.fround(futSum);
    featVec[4] = Math.fround(qNorm[WINDOW - 1]);
    featVec[5] = Math.fround(qNorm[WINDOW - 1] - qNorm[WINDOW - 4]);
    featVec[6] = Math.fround(pred);

    let p0 = 0;
    let p1 = 0;
    let p2 = 0;
    const { nTrees, nClasses, treeOffsets, thresholds, probs, left, right, feature } = rf;

    for (let t = 0; t < nTrees; t++) {
      const base = treeOffsets[t];
      let node = 0;
      while (true) {
        const fIdx = feature[base + node];
        if (fIdx < 0) break;
        node = featVec[fIdx] <= thresholds[base + node] ? left[base + node] : right[base + node];
      }
      const pBase = (base + node) * nClasses;
      p0 += probs[pBase];
      p1 += probs[pBase + 1];
      p2 += probs[pBase + 2];
    }

    return [p0 / nTrees, p1 / nTrees, p2 / nTrees];
  }

  function predict(rain14, discharge14, threshold, futureRain = null) {
    const fut = futureRain ?? [0, 0, 0];
    const pred = lstmPredict(rain14, discharge14, threshold, fut);
    const [p0, p1, p2] = rfPredictProba(rain14, fut, pred);

    let bestIdx = 0;
    let bestVal = p0;
    if (p1 > bestVal) {
      bestVal = p1;
      bestIdx = 1;
    }
    if (p2 > bestVal) {
      bestIdx = 2;
    }

    return {
      predictedDischarge: pred * threshold,
      riskLevel: CLASSES[bestIdx],
      probability: p2,
    };
  }

  return { predict };
}

function dayOfYearUtc(isoDate) {
  const [y, m, d] = isoDate.split("-").map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 1)) / 86400000) + 1;
}

/**
 * Browser-side runtime for the Phase 5B Global Normalized Residual LSTM + Random Forest (V4).
 * Matches backend/train_v4.py math (float32 log1p z-score normalization + seasonal sin/cos DOY).
 */
export function createV4BrowserPredictor(v4Weights, rfBuffer) {
  const units = v4Weights.units;
  const inDim = v4Weights.in_dim || 4;
  const ctxDim = v4Weights.ctx_dim || 3;
  const denseUnits = v4Weights.dense_units || 32;
  const gateWidth = 4 * units;

  const lk = new Float32Array(v4Weights.lk);
  const lrk = new Float32Array(v4Weights.lrk);
  const lb = new Float32Array(v4Weights.lb);
  const d1k = new Float32Array(v4Weights.d1k);
  const d1b = new Float32Array(v4Weights.d1b);
  const d2k = new Float32Array(v4Weights.d2k);
  const d2b = new Float32Array(v4Weights.d2b);

  const rf = parseRfBinary(rfBuffer);
  const h = new Float32Array(units);
  const c = new Float32Array(units);
  const gates = new Float32Array(gateWidth);
  const xStep = new Float32Array(inDim);
  const cat = new Float32Array(units + ctxDim);
  const d1 = new Float32Array(denseUnits);
  const featVec = new Float32Array(10);

  function predict({ rain14, discharge14, windowDates, targetDate, muLog, sigmaLog, thresholdP95 }) {
    h.fill(0);
    c.fill(0);

    let zLast = 0;
    for (let t = 0; t < WINDOW; t++) {
      const doyT = dayOfYearUtc(windowDates[t]);
      const angle = (2.0 * Math.PI * doyT) / 365.25;
      const r = Math.max(0, rain14[t]);
      const q = Math.max(0, discharge14[t]);
      const zVal = Math.max(-6.0, Math.min(6.0, (Math.log1p(q) - muLog) / sigmaLog));
      zLast = Math.fround(zVal);

      xStep[0] = Math.fround(Math.log1p(r) / 4.0);
      xStep[1] = zLast;
      xStep[2] = Math.fround(Math.sin(angle));
      xStep[3] = Math.fround(Math.cos(angle));

      for (let k = 0; k < gateWidth; k++) {
        let sum = lb[k];
        for (let f = 0; f < inDim; f++) {
          sum += xStep[f] * lk[f * gateWidth + k];
        }
        for (let u = 0; u < units; u++) {
          sum += h[u] * lrk[u * gateWidth + k];
        }
        gates[k] = sum;
      }

      for (let u = 0; u < units; u++) {
        const ig = sigmoid(gates[u]);
        const fg = sigmoid(gates[units + u]);
        const cg = Math.tanh(gates[2 * units + u]);
        const og = sigmoid(gates[3 * units + u]);
        const cNew = fg * c[u] + ig * cg;
        c[u] = cNew;
        h[u] = og * Math.tanh(cNew);
      }
    }

    const doyTarget = dayOfYearUtc(targetDate);
    const tAngle = (2.0 * Math.PI * doyTarget) / 365.25;
    const meanR3 = (Math.max(0, rain14[11]) + Math.max(0, rain14[12]) + Math.max(0, rain14[13])) / 3.0;
    const sinT = Math.fround(Math.sin(tAngle));
    const cosT = Math.fround(Math.cos(tAngle));

    for (let u = 0; u < units; u++) cat[u] = h[u];
    cat[units] = Math.fround(Math.log1p(meanR3) / 4.0);
    cat[units + 1] = sinT;
    cat[units + 2] = cosT;

    const d1In = units + ctxDim;
    for (let j = 0; j < denseUnits; j++) {
      let sum = d1b[j];
      for (let m = 0; m < d1In; m++) {
        sum += cat[m] * d1k[m * denseUnits + j];
      }
      d1[j] = sum > 0 ? sum : 0;
    }

    let deltaZ = d2b[0];
    for (let j = 0; j < denseUnits; j++) {
      deltaZ += d1[j] * d2k[j];
    }

    const zHat = Math.max(-6.5, Math.min(6.5, zLast + deltaZ));
    const predDischarge = Math.max(0.0, Math.expm1(zHat * sigmaLog + muLog));

    let r3 = 0, r7 = 0, r14s = 0;
    for (let t = 0; t < WINDOW; t++) {
      const rv = Math.max(0, rain14[t]);
      r14s += rv;
      if (t >= WINDOW - 7) r7 += rv;
      if (t >= WINDOW - 3) r3 += rv;
    }
    const qLast = Math.max(0, discharge14[WINDOW - 1]);
    const qMinus4 = Math.max(0, discharge14[WINDOW - 4]);
    const zPred = (Math.log1p(predDischarge) - muLog) / sigmaLog;

    featVec[0] = Math.fround(Math.log1p(r3));
    featVec[1] = Math.fround(Math.log1p(r7));
    featVec[2] = Math.fround(Math.log1p(r14s));
    featVec[3] = Math.fround(Math.min(8.0, qLast / thresholdP95));
    featVec[4] = Math.fround(Math.max(-5.0, Math.min(5.0, (qLast - qMinus4) / thresholdP95)));
    featVec[5] = Math.fround(Math.min(8.0, predDischarge / thresholdP95));
    featVec[6] = zLast;
    featVec[7] = Math.fround(zPred - zLast);
    featVec[8] = sinT;
    featVec[9] = cosT;

    let p0 = 0, p1 = 0, p2 = 0;
    const { nTrees, nClasses, treeOffsets, thresholds, probs, left, right, feature } = rf;
    for (let t = 0; t < nTrees; t++) {
      const base = treeOffsets[t];
      let node = 0;
      while (true) {
        const fIdx = feature[base + node];
        if (fIdx < 0) break;
        node = featVec[fIdx] <= thresholds[base + node] ? left[base + node] : right[base + node];
      }
      const pBase = (base + node) * nClasses;
      p0 += probs[pBase];
      p1 += probs[pBase + 1];
      p2 += probs[pBase + 2];
    }

    const probsOut = [p0 / nTrees, p1 / nTrees, p2 / nTrees];
    let bestIdx = 0;
    if (probsOut[1] > probsOut[bestIdx]) bestIdx = 1;
    if (probsOut[2] > probsOut[bestIdx]) bestIdx = 2;

    return {
      predictedDischarge: predDischarge,
      deltaZ,
      riskLevel: CLASSES[bestIdx],
      riskIndex: bestIdx,
      probability: probsOut[2],
      classProbabilities: probsOut,
    };
  }

  return { predict };
}
