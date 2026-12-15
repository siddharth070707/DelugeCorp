import {
  createBrowserPredictor,
  createV4BrowserPredictor,
  HIGH_AT,
  MEDIUM_AT,
  MODEL_VERSION,
  WINDOW,
} from "../mlEngine";
import { COVERAGE_STATUS } from "./globalRivers";

const BASE = import.meta.env.BASE_URL || "/";
let v2PredictorPromise = null;
let v4PredictorPromise = null;

function getV2BrowserPredictor() {
  if (!v2PredictorPromise) {
    v2PredictorPromise = Promise.all([
      fetch(`${BASE}model-data/lstm-weights.json`).then((r) => {
        if (!r.ok) throw new Error("Failed to load V2 LSTM browser weights.");
        return r.json();
      }),
      fetch(`${BASE}model-data/rf-trees.bin`).then((r) => {
        if (!r.ok) throw new Error("Failed to load V2 Random Forest binary trees.");
        return r.arrayBuffer();
      }),
    ]).then(([weights, rfBuf]) => createBrowserPredictor(weights, rfBuf));
  }
  return v2PredictorPromise;
}

function getV4BrowserPredictor() {
  if (!v4PredictorPromise) {
    v4PredictorPromise = Promise.all([
      fetch(`${BASE}model-data/v4-lstm-weights.json`).then((r) => {
        if (!r.ok) throw new Error("Failed to load V4 LSTM weights.");
        return r.json();
      }),
      fetch(`${BASE}model-data/v4-rf-trees.bin`).then((r) => {
        if (!r.ok) throw new Error("Failed to load V4 Random Forest binary trees.");
        return r.arrayBuffer();
      }),
    ]).then(([weights, rfBuf]) => createV4BrowserPredictor(weights, rfBuf));
  }
  return v4PredictorPromise;
}

function shiftIsoDate(isoDate, deltaDays) {
  const dt = new Date(`${isoDate}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

export function extractAligned14DayInputs(envRecord) {
  if (!envRecord?.weather || !envRecord?.flood) {
    return {
      ok: false,
      status: "missing_inputs",
      reason: "Both Open-Meteo Weather and GloFAS discharge payloads are required before running live inference.",
    };
  }
  if (envRecord.isStale) {
    return {
      ok: false,
      status: "stale_inputs",
      reason: "Environmental inputs are marked stale from a failed refresh; live inference paused until fresh API inputs arrive.",
    };
  }
  if (envRecord.flood.coverage === "unsupported") {
    return {
      ok: false,
      status: "no_river_grid",
      reason: "GloFAS reported no river grid coverage at selected coordinate.",
    };
  }

  const rainByDate = new Map();
  for (const row of envRecord.weather.history || []) {
    if (Number.isFinite(row.precipitation) && row.precipitation >= 0) {
      rainByDate.set(row.date, row.precipitation);
    }
  }

  const flowByDate = new Map();
  const fcFlowByDate = [];
  for (const row of envRecord.flood.series || []) {
    if (!row.isForecast && Number.isFinite(row.historical) && row.historical >= 0) {
      flowByDate.set(row.date, row.historical);
    } else if (row.isForecast && Number.isFinite(row.discharge) && row.discharge >= 0) {
      fcFlowByDate.push({ date: row.date, discharge: row.discharge });
    }
  }

  const commonDates = Array.from(rainByDate.keys())
    .filter((d) => flowByDate.has(d))
    .sort();

  if (commonDates.length < WINDOW) {
    return {
      ok: false,
      status: "incomplete_window",
      reason: `Expected ${WINDOW} overlapping daily observations from ERA5/Open-Meteo and GloFAS; found ${commonDates.length}.`,
    };
  }

  const windowDates = commonDates.slice(-WINDOW);
  for (let i = 1; i < windowDates.length; i++) {
    const gapDays = Math.round(
      (Date.parse(`${windowDates[i]}T00:00:00Z`) - Date.parse(`${windowDates[i - 1]}T00:00:00Z`)) / 86400000
    );
    if (gapDays !== 1) {
      return {
        ok: false,
        status: "date_gap",
        reason: `Discontinuous input time series (${gapDays}-day gap between ${windowDates[i - 1]} and ${windowDates[i]}).`,
      };
    }
  }

  return {
    ok: true,
    windowDates,
    rain14: windowDates.map((d) => rainByDate.get(d)),
    discharge14: windowDates.map((d) => flowByDate.get(d)),
    fcFlowByDate,
  };
}

/**
 * Legacy V2 inference gating (strictly Varanasi & Cuttack mainstems only).
 */
export async function evaluateLiveStationInference(river, envRecord) {
  if (!river) {
    return { eligible: false, status: "no_station", reason: "No river location selected." };
  }
  if (river.coverage === COVERAGE_STATUS.AUDIT_BLOCKED_V2) {
    return {
      eligible: false,
      status: "audit_blocked_v2",
      reason:
        `V2 AI inference blocked for ${river.name}: legacy V2 dataset used off-channel urban ` +
        `coordinates (${river.legacyLat}°, ${river.legacyLon}°; train p95 ${river.trainThreshold} m³/s). See V4 Mainstem Model instead.`,
    };
  }
  if (river.coverage !== COVERAGE_STATUS.VALIDATED_V2) {
    return {
      eligible: false,
      status: "monitoring_only",
      reason: `V2 Indian model is not trained on ${river.name} (${river.continent}).`,
    };
  }

  const aligned = extractAligned14DayInputs(envRecord);
  if (!aligned.ok) return { eligible: false, status: aligned.status, reason: aligned.reason };

  const { windowDates, rain14, discharge14, fcFlowByDate } = aligned;
  const threshold = river.trainThreshold;
  const latestQ = discharge14[WINDOW - 1];
  const maxQ14 = Math.max(...discharge14);
  const maxRain14 = Math.max(...rain14);

  // Refuse severe out-of-distribution inputs instead of returning clipped/saturated V2 predictions
  if (maxQ14 > threshold * 5.0 || maxRain14 > 500) {
    return {
      eligible: false,
      status: "severe_ood",
      reason:
        `Severely out-of-distribution input blocked for ${river.name}: observed flow (${maxQ14.toFixed(0)} m³/s) ` +
        `or 24h precipitation (${maxRain14.toFixed(1)} mm) exceeds the V2 training normalization cap (${(threshold * 5).toFixed(0)} m³/s / 500 mm).`,
    };
  }

  const latestRain = rain14[WINDOW - 1];
  const predictor = await getV2BrowserPredictor();
  const pred = predictor.predict(rain14, discharge14, threshold, [latestRain, latestRain, latestRain]);
  const glofasDay3 = fcFlowByDate.length >= 3 ? fcFlowByDate[2] : fcFlowByDate[fcFlowByDate.length - 1] || null;
  const persistenceRatio = latestQ / threshold;

  return {
    eligible: true,
    status: "ok",
    modelVersion: `${MODEL_VERSION} (Experimental Live Inputs)`,
    windowStart: windowDates[0],
    windowEnd: windowDates[WINDOW - 1],
    fetchedAt: envRecord.fetchedAt,
    thresholdReference: threshold,
    latestObservedDischarge: latestQ,
    aiForecast72h: {
      predictedDischarge: pred.predictedDischarge,
      riskLevel: pred.riskLevel,
      highRiskProbability: pred.probability,
    },
    persistence72h: {
      predictedDischarge: latestQ,
      riskLevel: persistenceRatio >= HIGH_AT ? "HIGH" : persistenceRatio >= MEDIUM_AT ? "MEDIUM" : "LOW",
    },
    glofasForecast72h: glofasDay3 ? { date: glofasDay3.date, predictedDischarge: glofasDay3.discharge } : null,
    oodWarnings: [],
  };
}

/**
 * Phase 5B V4 Global Normalized Residual LSTM + RF inference gating.
 * Executes strictly on basins that passed the held-out V4 persistence + R² promotion gate.
 */
export async function evaluateLiveV4Inference(river, envRecord, v4Meta) {
  if (!river || !v4Meta) {
    return { eligible: false, status: "no_metadata", reason: "V4 station validation metadata unavailable." };
  }
  if (!v4Meta.promoted_experimental) {
    return {
      eligible: false,
      status: "v4_held_back_by_gate",
      reason:
        `Held at Environmental Monitoring Only: On held-out test years (2021–2025), 72h persistence ` +
        `(nMAE ${v4Meta.persistence_nmae.toFixed(4)}) outperformed V4 (nMAE ${v4Meta.v4_nmae.toFixed(4)}, ` +
        `skill ${v4Meta.v4_skill_pct.toFixed(1)}%) on ${v4Meta.name}. Per the promotion gate, V4 predictions are disabled here.`,
    };
  }

  const aligned = extractAligned14DayInputs(envRecord);
  if (!aligned.ok) return { eligible: false, status: aligned.status, reason: aligned.reason };

  const { windowDates, rain14, discharge14, fcFlowByDate } = aligned;
  const targetDate = shiftIsoDate(windowDates[WINDOW - 1], 3);
  const latestQ = discharge14[WINDOW - 1];
  const maxQ14 = Math.max(...discharge14);
  const maxRain14 = Math.max(...rain14);
  const threshold = v4Meta.threshold_p95;

  const oodWarnings = [];
  const zMaxObserved = (Math.log1p(maxQ14) - v4Meta.mu_log) / v4Meta.sigma_log;
  const zMinObserved = (Math.log1p(Math.min(...discharge14)) - v4Meta.mu_log) / v4Meta.sigma_log;

  // Hard-refuse severely out-of-distribution inputs that exceed the training domain
  if (zMaxObserved > 6.0 || zMinObserved < -6.0 || maxQ14 > threshold * 8.0 || maxRain14 > 500) {
    return {
      eligible: false,
      status: "severe_ood",
      reason:
        `Severely out-of-distribution input blocked for ${v4Meta.name}: input flow (${maxQ14.toFixed(0)} m³/s, ` +
        `z=${zMaxObserved.toFixed(1)}) or rainfall (${maxRain14.toFixed(1)} mm/d) lies outside safe model extrapolation bounds.`,
    };
  }

  if (zMaxObserved > 4.2 || maxQ14 > threshold * 3.0) {
    oodWarnings.push(
      `Observed GloFAS flow (${maxQ14.toFixed(0)} m³/s) sits in upper hydrological tail (>3x training p95 scaling reference).`
    );
  }
  if (maxRain14 > 250) {
    oodWarnings.push(`Extreme 24h precipitation (${maxRain14.toFixed(1)} mm) exceeds typical training extremes.`);
  }
  if (envRecord.flood.gridQuality === "uncertain_offset") {
    oodWarnings.push("Selected coordinate snapped away from river mainstem on GloFAS grid.");
  }

  const v4 = await getV4BrowserPredictor();
  const pred = v4.predict({
    rain14,
    discharge14,
    windowDates,
    targetDate,
    muLog: v4Meta.mu_log,
    sigmaLog: v4Meta.sigma_log,
    thresholdP95: threshold,
  });

  const glofasDay3 =
    fcFlowByDate.find((x) => x.date === targetDate) ||
    (fcFlowByDate.length >= 3 ? fcFlowByDate[2] : fcFlowByDate[fcFlowByDate.length - 1] || null);
  const persistenceRatio = latestQ / threshold;

  return {
    eligible: true,
    status: "ok",
    modelVersion: "v4-global-normalized (Experimental)",
    windowStart: windowDates[0],
    windowEnd: windowDates[WINDOW - 1],
    targetDate,
    fetchedAt: envRecord.fetchedAt,
    thresholdReference: threshold,
    latestObservedDischarge: latestQ,
    aiForecast72h: {
      predictedDischarge: pred.predictedDischarge,
      riskLevel: pred.riskLevel,
      highRiskProbability: pred.probability,
      deltaZ: pred.deltaZ,
      ratioToTrainP95: pred.predictedDischarge / threshold,
    },
    persistence72h: {
      predictedDischarge: latestQ,
      riskLevel: persistenceRatio >= HIGH_AT ? "HIGH" : persistenceRatio >= MEDIUM_AT ? "MEDIUM" : "LOW",
    },
    glofasForecast72h: glofasDay3 ? { date: glofasDay3.date, predictedDischarge: glofasDay3.discharge } : null,
    oodWarnings,
  };
}
