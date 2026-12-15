import { createBrowserPredictor, HIGH_AT, MEDIUM_AT, MODEL_VERSION, WINDOW } from "../mlEngine";
import { COVERAGE_STATUS } from "./globalRivers";

const BASE = import.meta.env.BASE_URL || "/";
let predictorPromise = null;

function getBrowserPredictor() {
  if (!predictorPromise) {
    predictorPromise = Promise.all([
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
  return predictorPromise;
}

/**
 * Align live Open-Meteo 14-day rainfall & GloFAS river discharge strictly by ISO UTC date,
 * validate training-distribution compatibility, and gate browser-side V2 inference cleanly.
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
        `V2 AI inference blocked for ${river.name}: original CSV dataset was collected at off-channel urban ` +
        `coordinates (${river.legacyLat}°, ${river.legacyLon}°; train 95th-pct ${river.trainThreshold} m³/s), ` +
        `creating severe scaling mismatch against live river-channel GloFAS discharge.`,
    };
  }

  if (river.coverage !== COVERAGE_STATUS.VALIDATED_V2) {
    return {
      eligible: false,
      status: "monitoring_only",
      reason:
        `Environmental Monitoring Only: ${river.name} (${river.continent}) lies outside the V2 6-station ` +
        `Indian calibration domain. Generating V2 forecasts here would produce scientifically unvalidated numbers.`,
    };
  }

  if (!envRecord?.weather || !envRecord?.flood) {
    return {
      eligible: false,
      status: "missing_inputs",
      reason: "Both Open-Meteo Weather and GloFAS discharge payloads are required before running live inference.",
    };
  }

  if (envRecord.isStale) {
    return {
      eligible: false,
      status: "stale_inputs",
      reason: "Environmental inputs are marked stale from a failed refresh; live inference paused until fresh API inputs arrive.",
    };
  }

  // Build strict date-indexed map across Open-Meteo past 14-day rainfall and past GloFAS discharge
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

  // Require exact 14 aligned consecutive dates common to both sources
  const commonDates = Array.from(rainByDate.keys())
    .filter((d) => flowByDate.has(d))
    .sort();

  if (commonDates.length < WINDOW) {
    return {
      eligible: false,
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
        eligible: false,
        status: "date_gap",
        reason: `Discontinuous input time series (${gapDays}-day gap between ${windowDates[i - 1]} and ${windowDates[i]}).`,
      };
    }
  }

  const rain14 = windowDates.map((d) => rainByDate.get(d));
  const discharge14 = windowDates.map((d) => flowByDate.get(d));

  // Verify coordinate snap consistency for GloFAS
  if (envRecord.flood.coverage === "unsupported") {
    return {
      eligible: false,
      status: "no_river_grid",
      reason: "GloFAS reported no river grid coverage at selected coordinate.",
    };
  }

  const threshold = river.trainThreshold;
  const maxRain14 = Math.max(...rain14);
  const maxQ14 = Math.max(...discharge14);
  const latestQ = discharge14[discharge14.length - 1];
  const latestRain = rain14[rain14.length - 1];
  const oodWarnings = [];

  if (maxQ14 > threshold * 5.0) {
    oodWarnings.push(
      `Observed GloFAS flow (${maxQ14.toFixed(0)} m³/s) exceeds the 5x V2 normalization cap (${(threshold * 5).toFixed(0)} m³/s) and is clipped in LSTM input.`
    );
  }
  if (maxRain14 > 250) {
    oodWarnings.push(`Extreme 24h precipitation (${maxRain14.toFixed(1)} mm) exceeds typical training extremes.`);
  }
  if (envRecord.flood.gridQuality === "uncertain_offset") {
    oodWarnings.push("Selected coordinate snapped to a low-flow grid cell rather than the nearby river mainstem.");
  }

  const predictor = await getBrowserPredictor();
  // Match train.py V2 persistence-rain contract (repeat day[-1] rainfall across 3-day horizon)
  const persistenceRain3 = [latestRain, latestRain, latestRain];
  const pred = predictor.predict(rain14, discharge14, threshold, persistenceRain3);

  const glofasDay3 = fcFlowByDate.length >= 3 ? fcFlowByDate[2] : fcFlowByDate[fcFlowByDate.length - 1] || null;
  const persistenceDischarge = latestQ;
  const persistenceRatio = persistenceDischarge / threshold;
  const persistenceRisk =
    persistenceRatio >= HIGH_AT ? "HIGH" : persistenceRatio >= MEDIUM_AT ? "MEDIUM" : "LOW";

  return {
    eligible: true,
    status: "ok",
    modelVersion: `${MODEL_VERSION} (Experimental Live Inputs)`,
    windowStart: windowDates[0],
    windowEnd: windowDates[windowDates.length - 1],
    fetchedAt: envRecord.fetchedAt,
    thresholdReference: threshold,
    latestObservedDischarge: latestQ,
    latestObservedRain: latestRain,
    rain14,
    discharge14,
    windowDates,
    aiForecast72h: {
      predictedDischarge: pred.predictedDischarge,
      riskLevel: pred.riskLevel,
      highRiskProbability: pred.probability,
      ratioToTrainP95: pred.predictedDischarge / threshold,
    },
    persistence72h: {
      predictedDischarge: persistenceDischarge,
      riskLevel: persistenceRisk,
      ratioToTrainP95: persistenceRatio,
    },
    glofasForecast72h: glofasDay3
      ? {
          date: glofasDay3.date,
          predictedDischarge: glofasDay3.discharge,
          ratioToTrainP95: glofasDay3.discharge / threshold,
        }
      : null,
    oodWarnings,
  };
}
