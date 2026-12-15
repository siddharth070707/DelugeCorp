import { createBrowserPredictor, HIGH_AT, HORIZON, MEDIUM_AT, MODEL_VERSION, WINDOW } from "./mlEngine";

const BASE = import.meta.env.BASE_URL || "/";
let predictorPromise = null;
let stationsMetaPromise = null;
const csvCache = new Map();
let catalogPromise = null;

function assetUrl(relPath) {
  return `${BASE}model-data/${relPath}`;
}

async function getPredictor() {
  if (!predictorPromise) {
    predictorPromise = Promise.all([
      fetch(assetUrl("lstm-weights.json")).then((r) => {
        if (!r.ok) throw new Error("Failed to load LSTM weights");
        return r.json();
      }),
      fetch(assetUrl("rf-trees.bin")).then((r) => {
        if (!r.ok) throw new Error("Failed to load Random Forest trees");
        return r.arrayBuffer();
      }),
    ]).then(([weights, rfBuf]) => createBrowserPredictor(weights, rfBuf));
  }
  return predictorPromise;
}

async function getStationsMeta() {
  if (!stationsMetaPromise) {
    stationsMetaPromise = fetch(assetUrl("stations.json")).then((r) => {
      if (!r.ok) throw new Error("Failed to load stations metadata");
      return r.json();
    });
  }
  return stationsMetaPromise;
}

function parseCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  const dates = [];
  const rain = [];
  const discharge = [];
  const index = new Map();

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const parts = line.split(",");
    if (parts.length < 3) continue;
    const d = parts[0].trim();
    const r = Number(parts[1]);
    const q = Number(parts[2]);
    if (!d || !Number.isFinite(r) || !Number.isFinite(q)) continue;
    index.set(d, dates.length);
    dates.push(d);
    rain.push(r);
    discharge.push(q);
  }
  return { dates, index, rain, discharge };
}

async function getSeries(slug) {
  if (!csvCache.has(slug)) {
    csvCache.set(
      slug,
      fetch(assetUrl(`data/${slug}.csv`))
        .then((r) => {
          if (!r.ok) throw new Error(`Failed to load ${slug}.csv`);
          return r.text();
        })
        .then(parseCsv)
    );
  }
  return csvCache.get(slug);
}

function addDaysIso(isoDate, days) {
  const dt = new Date(`${isoDate}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function daysBetweenIso(a, b) {
  const ms = Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`);
  return Math.round(ms / 86400000);
}

function riskLabel(ratio) {
  return ratio >= HIGH_AT ? "HIGH" : ratio >= MEDIUM_AT ? "MEDIUM" : "LOW";
}

async function getCatalog() {
  if (!catalogPromise) {
    catalogPromise = (async () => {
      const [meta, predictor] = await Promise.all([getStationsMeta(), getPredictor()]);
      const seriesList = await Promise.all(meta.map((st) => getSeries(st.slug)));

      const ordered = [];
      const byId = new Map();

      meta.forEach((st, idx) => {
        const s = seriesList[idx];
        const len = s.dates.length;
        const rTail = s.rain.slice(len - WINDOW);
        const qTail = s.discharge.slice(len - WINDOW);
        const fut = [rTail[rTail.length - 1], rTail[rTail.length - 1], rTail[rTail.length - 1]];
        const pred = predictor.predict(rTail, qTail, st.danger_level, fut);

        const tailStart = Math.max(0, len - 60);
        const readings = [];
        for (let k = tailStart; k < len; k++) {
          readings.push({
            id: k + 1,
            date: s.dates[k],
            rainfall: s.rain[k],
            discharge: s.discharge[k],
          });
        }

        const latestPred = {
          id: st.id,
          created_at: `${s.dates[len - 1]}T00:00:00Z`,
          forecast_time: addDaysIso(s.dates[len - 1], HORIZON),
          predicted_discharge: pred.predictedDischarge,
          risk_level: pred.riskLevel,
          probability: pred.probability,
          model_version: MODEL_VERSION,
          forecast_rain_mm: fut[0] + fut[1] + fut[2],
          station: st.id,
        };

        const stationObj = {
          id: st.id,
          name: st.name,
          river: st.river,
          lat: st.lat,
          lon: st.lon,
          danger_level: st.danger_level,
          latest: latestPred,
        };

        ordered.push(stationObj);
        byId.set(st.id, {
          meta: st,
          station: stationObj,
          readings,
          predictions: [latestPred],
        });
      });

      return { ordered, byId };
    })();
  }
  return catalogPromise;
}

function makeResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  };
}

function parseNonNegativeFloat(payload, key, defaultVal = undefined) {
  const raw = payload[key] !== undefined ? payload[key] : defaultVal;
  if (raw === undefined || raw === null || raw === "") {
    throw new Error(`Missing required field: ${key}`);
  }
  const val = Number(raw);
  if (!Number.isFinite(val) || val < 0) {
    throw new Error(`Field '${key}' must be a finite non-negative number.`);
  }
  return val;
}

export async function localRequest(path, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  const [pathname, query = ""] = path.split("?");

  if (method === "GET" && pathname === "/stations/") {
    const { ordered } = await getCatalog();
    return makeResponse(ordered);
  }

  if (method === "GET" && pathname === "/alerts/") {
    return makeResponse([]);
  }

  if (method === "GET" && pathname === "/health/") {
    const { ordered } = await getCatalog();
    return makeResponse({
      status: "ok",
      model_version: MODEL_VERSION,
      stations: ordered.length,
      storage: "browser-static",
      mode: "academic-historical-prototype",
    });
  }

  const forecastMatch = pathname.match(/^\/forecast\/(\d+)\/$/);
  if (method === "GET" && forecastMatch) {
    const id = Number(forecastMatch[1]);
    const { byId } = await getCatalog();
    const entry = byId.get(id);
    if (!entry) return makeResponse({ detail: "Not found." }, 404);
    return makeResponse({
      station: entry.station,
      readings: entry.readings,
      predictions: entry.predictions,
    });
  }

  const replayEventsMatch = pathname.match(/^\/replay\/events\/(\d+)\/$/);
  if (method === "GET" && replayEventsMatch) {
    const id = Number(replayEventsMatch[1]);
    const [{ byId }, predictor] = await Promise.all([getCatalog(), getPredictor()]);
    const entry = byId.get(id);
    if (!entry) return makeResponse({ detail: "Not found." }, 404);
    const s = await getSeries(entry.meta.slug);
    const thr = entry.station.danger_level;

    const ev = [];
    let lastDate = null;
    for (let idx = 0; idx < s.discharge.length; idx++) {
      if (s.discharge[idx] < thr) continue;
      const d = s.dates[idx];
      if (lastDate === null || daysBetweenIso(d, lastDate) > 30) {
        ev.push(idx);
      } else if (s.discharge[idx] > s.discharge[ev[ev.length - 1]]) {
        ev[ev.length - 1] = idx;
      }
      lastDate = d;
    }

    const cutDate = s.dates[Math.floor(s.dates.length * 0.85)];
    const byPeakDesc = (a, b) => s.discharge[b] - s.discharge[a];
    const unseen = ev.filter((i) => s.dates[i] >= cutDate).sort(byPeakDesc).slice(0, 8);
    const seen = ev.filter((i) => s.dates[i] < cutDate).sort(byPeakDesc).slice(0, 4);
    const pick = unseen.concat(seen);

    const events = [];
    for (const pkIdx of pick) {
      const i = pkIdx - HORIZON;
      if (i < WINDOW - 1) continue;
      const rWin = s.rain.slice(i - WINDOW + 1, i + 1);
      const qWin = s.discharge.slice(i - WINDOW + 1, i + 1);
      const fut = [rWin[rWin.length - 1], rWin[rWin.length - 1], rWin[rWin.length - 1]];
      const pred = predictor.predict(rWin, qWin, thr, fut);
      const actualQ = s.discharge[i + HORIZON];
      events.push({
        peak_date: s.dates[pkIdx],
        peak_discharge: Math.round(s.discharge[pkIdx]),
        issue_date: s.dates[i],
        predicted: pred.riskLevel,
        actual: riskLabel(actualQ / thr),
        unseen: s.dates[i] >= cutDate,
      });
    }
    events.sort((a, b) => b.issue_date.localeCompare(a.issue_date));
    return makeResponse({ events });
  }

  const replayMatch = pathname.match(/^\/replay\/(\d+)\/$/);
  if (method === "GET" && replayMatch) {
    const id = Number(replayMatch[1]);
    const [{ byId }, predictor] = await Promise.all([getCatalog(), getPredictor()]);
    const entry = byId.get(id);
    if (!entry) return makeResponse({ detail: "Not found." }, 404);
    const s = await getSeries(entry.meta.slug);
    const params = new URLSearchParams(query);
    const dateStr = (params.get("date") || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return makeResponse({ error: "Use a date like 2019-08-14." }, 400);
    }

    const i = s.index.get(dateStr);
    if (i === undefined || i < WINDOW - 1 || i + HORIZON >= s.dates.length) {
      return makeResponse({ error: "No data for that date. Valid range is 1984 to 2024." }, 400);
    }

    const rWin = s.rain.slice(i - WINDOW + 1, i + 1);
    const qWin = s.discharge.slice(i - WINDOW + 1, i + 1);
    const fut = [rWin[rWin.length - 1], rWin[rWin.length - 1], rWin[rWin.length - 1]];
    const thr = entry.station.danger_level;
    const pred = predictor.predict(rWin, qWin, thr, fut);

    const series = [];
    for (let k = i - WINDOW + 1; k <= i + HORIZON; k++) {
      series.push({ date: s.dates[k], discharge: s.discharge[k] });
    }
    const actualQ = s.discharge[i + HORIZON];

    return makeResponse({
      issue_date: s.dates[i],
      forecast_date: s.dates[i + HORIZON],
      series,
      threshold: thr,
      predicted_discharge: pred.predictedDischarge,
      predicted_risk: pred.riskLevel,
      probability: pred.probability,
      actual_discharge: actualQ,
      actual_risk: riskLabel(actualQ / thr),
    });
  }

  if (method === "POST" && pathname === "/predict/") {
    let payload;
    try {
      payload = typeof options.body === "string" ? JSON.parse(options.body) : options.body;
    } catch {
      return makeResponse({ error: "Invalid JSON payload." }, 400);
    }
    if (!payload || typeof payload !== "object") {
      return makeResponse({ error: "JSON object payload required." }, 400);
    }
    let q, rain, thr, nxt;
    try {
      q = parseNonNegativeFloat(payload, "discharge");
      rain = parseNonNegativeFloat(payload, "rain_3d");
      thr = parseNonNegativeFloat(payload, "danger");
      nxt = parseNonNegativeFloat(payload, "rain_next3", 0.0);
      if (thr <= 0) throw new Error("Field 'danger' must be greater than zero.");
    } catch (err) {
      return makeResponse({ error: err.message }, 400);
    }

    const predictor = await getPredictor();
    const past = Array(11).fill(0).concat([rain / 3, rain / 3, rain / 3]);
    const dis = Array(14).fill(q);
    const fut = [nxt / 3, nxt / 3, nxt / 3];
    const pred = predictor.predict(past, dis, thr, fut);

    return makeResponse({
      predicted_discharge: Math.round(pred.predictedDischarge),
      risk_level: pred.riskLevel,
      probability: Number(pred.probability.toFixed(3)),
    });
  }

  return makeResponse({ error: `Unsupported endpoint: ${method} ${pathname}` }, 404);
}
