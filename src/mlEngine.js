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
