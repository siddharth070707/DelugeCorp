/**
 * Open-Meteo Weather & Global Flood (GloFAS) browser client for Phase 3.
 * - Weather API: 15-minute model step (interval=900s), past 14 days + 7-day forecast.
 * - Flood API (GloFAS v4): daily hydrological grid estimates (m³/s), past 14 days + 7-day forecast.
 * Includes bounded LRU caching, request cancellation, retry backoff, and strict validation.
 */

export const WEATHER_API_BASE = "https://api.open-meteo.com/v1/forecast";
export const ARCHIVE_API_BASE = "https://archive-api.open-meteo.com/v1/archive";
export const FLOOD_API_BASE = "https://flood-api.open-meteo.com/v1/flood";

export const WEATHER_REFRESH_MS = 15 * 60 * 1000; // Matches Open-Meteo current.interval = 900s
export const FLOOD_CACHE_MS = 60 * 60 * 1000;     // GloFAS updates once daily; refresh hourly or on manual trigger
const MAX_CACHE_ENTRIES = 40;

const envCache = new Map();

export function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function compassDirection(deg) {
  if (!Number.isFinite(deg)) return "—";
  const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  return dirs[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

function finiteOrNull(val) {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function cacheKey(lat, lon) {
  return `${lat.toFixed(2)},${lon.toFixed(2)}`;
}

function setBoundedCache(key, value) {
  if (envCache.has(key)) envCache.delete(key);
  envCache.set(key, value);
  while (envCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = envCache.keys().next().value;
    envCache.delete(oldestKey);
  }
}

async function fetchJsonWithRetry(url, { signal, retries = 2 } = {}) {
  let attempt = 0;
  while (true) {
    try {
      const res = await fetch(url, { signal, mode: "cors" });
      if (res.status === 429) {
        const retryAfter = Number(res.headers.get("retry-after") || "60");
        const err = new Error(`Rate limited by Open-Meteo (HTTP 429). Retry after ~${retryAfter}s.`);
        err.code = "RATE_LIMIT";
        err.retryAfterSec = Number.isFinite(retryAfter) ? retryAfter : 60;
        throw err;
      }
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        err.status = res.status;
        if (res.status >= 500 && attempt < retries) {
          attempt += 1;
          await new Promise((r) => setTimeout(r, 700 * Math.pow(2, attempt - 1)));
          continue;
        }
        throw err;
      }
      return await res.json();
    } catch (err) {
      if (err.name === "AbortError" || err.code === "RATE_LIMIT") throw err;
      if (attempt < retries && !err.status) {
        attempt += 1;
        await new Promise((r) => setTimeout(r, 700 * Math.pow(2, attempt - 1)));
        continue;
      }
      throw err;
    }
  }
}

export function validateWeatherPayload(raw, reqLat, reqLon) {
  if (!raw || typeof raw !== "object" || !raw.current || !raw.daily) {
    throw new Error("Malformed Open-Meteo weather response.");
  }
  const gridLat = finiteOrNull(raw.latitude);
  const gridLon = finiteOrNull(raw.longitude);
  if (gridLat === null || gridLon === null) {
    throw new Error("Weather response missing valid grid coordinates.");
  }

  const c = raw.current;
  const cu = raw.current_units || {};
  const d = raw.daily;
  const du = raw.daily_units || {};

  const times = Array.isArray(d.time) ? d.time : [];
  const precipArr = Array.isArray(d.precipitation_sum) ? d.precipitation_sum : [];
  const rainArr = Array.isArray(d.rain_sum) ? d.rain_sum : [];
  const tmaxArr = Array.isArray(d.temperature_2m_max) ? d.temperature_2m_max : [];
  const tminArr = Array.isArray(d.temperature_2m_min) ? d.temperature_2m_min : [];

  const todayUtc = new Date().toISOString().slice(0, 10);
  const history = [];
  const forecast = [];

  for (let i = 0; i < times.length; i++) {
    const dt = String(times[i] || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dt)) continue;
    const row = {
      date: dt,
      label: dt.slice(5),
      precipitation: finiteOrNull(precipArr[i]),
      rain: finiteOrNull(rainArr[i]),
      tempMax: finiteOrNull(tmaxArr[i]),
      tempMin: finiteOrNull(tminArr[i]),
    };
    if (dt < todayUtc) {
      history.push(row);
    } else {
      forecast.push(row);
    }
  }

  return {
    source: "Open-Meteo Weather Forecast API",
    gridLat,
    gridLon,
    gridDistanceKm: haversineKm(reqLat, reqLon, gridLat, gridLon),
    intervalSec: finiteOrNull(c.interval) || 900,
    observationTime: typeof c.time === "string" ? `${c.time.replace("T", " ")} UTC` : null,
    current: {
      temperature: finiteOrNull(c.temperature_2m),
      humidity: finiteOrNull(c.relative_humidity_2m),
      precipitation: finiteOrNull(c.precipitation),
      rain: finiteOrNull(c.rain),
      pressure: finiteOrNull(c.pressure_msl),
      windSpeed: finiteOrNull(c.wind_speed_10m),
      windDirection: finiteOrNull(c.wind_direction_10m),
      cloudCover: finiteOrNull(c.cloud_cover),
    },
    units: {
      temperature: cu.temperature_2m || "°C",
      humidity: cu.relative_humidity_2m || "%",
      precipitation: cu.precipitation || "mm",
      rain: cu.rain || "mm",
      pressure: cu.pressure_msl || "hPa",
      windSpeed: cu.wind_speed_10m || "km/h",
      windDirection: cu.wind_direction_10m || "°",
      cloudCover: cu.cloud_cover || "%",
      dailyPrecip: du.precipitation_sum || "mm",
    },
    history: history.slice(-14),
    forecast: forecast.slice(0, 7),
  };
}

export function validateFloodPayload(raw, reqLat, reqLon) {
  if (!raw || typeof raw !== "object" || !raw.daily) {
    throw new Error("Malformed Open-Meteo Global Flood response.");
  }
  const gridLat = finiteOrNull(raw.latitude);
  const gridLon = finiteOrNull(raw.longitude);
  if (gridLat === null || gridLon === null) {
    throw new Error("Flood response missing valid grid coordinates.");
  }

  const d = raw.daily;
  const du = raw.daily_units || {};
  const times = Array.isArray(d.time) ? d.time : [];
  const disArr = Array.isArray(d.river_discharge) ? d.river_discharge : [];
  const meanArr = Array.isArray(d.river_discharge_mean) ? d.river_discharge_mean : [];
  const maxArr = Array.isArray(d.river_discharge_max) ? d.river_discharge_max : [];

  const todayUtc = new Date().toISOString().slice(0, 10);
  const series = [];
  let nonNullCount = 0;
  let maxVal = -Infinity;
  let currentDischarge = null;
  let forecastPeak = null;

  for (let i = 0; i < times.length; i++) {
    const dt = String(times[i] || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dt)) continue;
    const q = finiteOrNull(disArr[i]);
    const qMean = finiteOrNull(meanArr[i]);
    const qMax = finiteOrNull(maxArr[i]);
    if (q !== null) {
      nonNullCount += 1;
      if (q > maxVal) maxVal = q;
    }
    const isForecast = dt >= todayUtc;
    if (dt === todayUtc && q !== null) {
      currentDischarge = q;
    }
    if (isForecast && q !== null && (forecastPeak === null || q > forecastPeak)) {
      forecastPeak = q;
    }
    series.push({
      date: dt,
      label: dt.slice(5),
      historical: !isForecast ? q : null,
      forecast: isForecast ? q : null,
      forecastMean: isForecast ? qMean : null,
      forecastMax: isForecast ? qMax : null,
      discharge: q,
      isForecast,
    });
  }

  // Connect the last historical point to the first forecast point cleanly on the chart
  const firstFcIdx = series.findIndex((r) => r.isForecast);
  if (firstFcIdx > 0 && series[firstFcIdx - 1].historical !== null && series[firstFcIdx].forecast !== null) {
    series[firstFcIdx - 1].forecast = series[firstFcIdx - 1].historical;
  }

  if (currentDischarge === null) {
    const pastPoints = series.filter((r) => !r.isForecast && r.historical !== null);
    if (pastPoints.length > 0) {
      currentDischarge = pastPoints[pastPoints.length - 1].historical;
    }
  }

  let coverage = "active";
  let coverageNote = "GloFAS v4 hydrological model grid estimate (~5 km resolution). Not a physical river gauge.";
  if (nonNullCount === 0) {
    coverage = "unsupported";
    coverageNote = "No GloFAS river network coverage at this coordinate (ocean, ice sheet, or unsupported grid cell).";
  } else if (maxVal <= 0.001) {
    coverage = "dry";
    coverageNote = "GloFAS estimates 0.00 m³/s channel flow across the 21-day window (arid / ephemeral / non-river terrain).";
  }

  return {
    source: "Open-Meteo Global Flood API (GloFAS v4)",
    gridLat,
    gridLon,
    gridDistanceKm: haversineKm(reqLat, reqLon, gridLat, gridLon),
    unit: du.river_discharge || "m³/s",
    todayUtc,
    coverage,
    coverageNote,
    currentDischarge,
    forecastPeak,
    series,
  };
}

export async function fetchEnvironmentalData(lat, lon, { force = false, signal } = {}) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    throw new Error("Invalid geographic coordinates.");
  }

  const key = cacheKey(lat, lon);
  const now = Date.now();
  const cached = envCache.get(key);

  if (!force && cached && now - cached.fetchedAtMs < WEATHER_REFRESH_MS) {
    return { ...cached, fromCache: true, isStale: false };
  }

  const weatherUrl =
    `${WEATHER_API_BASE}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
    `&current=temperature_2m,relative_humidity_2m,precipitation,rain,pressure_msl,wind_speed_10m,wind_direction_10m,cloud_cover` +
    `&daily=precipitation_sum,rain_sum,temperature_2m_max,temperature_2m_min` +
    `&past_days=14&forecast_days=7&timezone=UTC`;

  const floodUrl =
    `${FLOOD_API_BASE}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
    `&daily=river_discharge,river_discharge_mean,river_discharge_max` +
    `&past_days=14&forecast_days=7`;

  // Reuse recent GloFAS payload (< 1h) during 15-min weather auto-refreshes unless forced
  const reuseFlood =
    !force && cached?.flood && now - (cached.floodFetchedAtMs || 0) < FLOOD_CACHE_MS;

  try {
    const [weatherRes, floodRes] = await Promise.allSettled([
      fetchJsonWithRetry(weatherUrl, { signal }),
      reuseFlood ? Promise.resolve(null) : fetchJsonWithRetry(floodUrl, { signal }),
    ]);

    if (
      (weatherRes.status === "rejected" && weatherRes.reason?.name === "AbortError") ||
      (floodRes.status === "rejected" && floodRes.reason?.name === "AbortError")
    ) {
      throw new DOMException("Aborted", "AbortError");
    }

    const weather =
      weatherRes.status === "fulfilled"
        ? validateWeatherPayload(weatherRes.value, lat, lon)
        : cached?.weather || null;

    const weatherError =
      weatherRes.status === "rejected" ? weatherRes.reason?.message || "Weather API unavailable." : "";

    let flood = cached?.flood || null;
    let floodFetchedAtMs = cached?.floodFetchedAtMs || 0;
    let floodError = "";

    if (reuseFlood) {
      flood = cached.flood;
      floodFetchedAtMs = cached.floodFetchedAtMs;
    } else if (floodRes.status === "fulfilled" && floodRes.value) {
      flood = validateFloodPayload(floodRes.value, lat, lon);
      floodFetchedAtMs = now;
    } else if (floodRes.status === "rejected") {
      floodError = floodRes.reason?.message || "Global Flood API unavailable.";
    }

    if (!weather && !flood) {
      throw new Error(weatherError || floodError || "Environmental data unavailable.");
    }

    const fetchedIso = new Date(now).toISOString();

    // Phase 4 Data-Quality Check: when GloFAS snaps to a very low-flow grid cell (e.g. urban center
    // offset from a river channel such as Delhi, Guwahati, Rajahmundry, or Vijayawada), probe
    // neighboring 0.05°/0.10° cells so we transparently flag uncertain river-grid matches without
    // silently substituting another cell's value.
    if (flood && flood.coverage !== "unsupported") {
      const peakVal = Math.max(
        0,
        ...flood.series.map((r) => (Number.isFinite(r.discharge) ? r.discharge : 0))
      );
      if (peakVal < 50) {
        try {
          const probe = await probeNearbyRiverMainstem(lat, lon, peakVal, { signal });
          if (probe) {
            flood = {
              ...flood,
              gridQuality: "uncertain_offset",
              uncertaintyReason:
                `Coordinate snapped to a low-flow 0.05° cell (max ${peakVal.toFixed(2)} m³/s). ` +
                `Nearby mainstem cell (${probe.offsetLabel}, ${probe.distanceKm.toFixed(1)} km away) ` +
                `shows ${probe.peakDischarge.toFixed(1)} m³/s peak discharge.`,
              nearbyMainstem: probe,
            };
          } else {
            flood = { ...flood, gridQuality: "verified_low_flow" };
          }
        } catch (probeErr) {
          if (probeErr.name === "AbortError") throw probeErr;
        }
      } else {
        flood = { ...flood, gridQuality: "matched" };
      }
    }

    const record = {
      key,
      requestedLat: lat,
      requestedLon: lon,
      weather,
      flood,
      weatherError,
      floodError,
      weatherStale: weatherRes.status === "rejected" && Boolean(cached?.weather),
      floodStale: !reuseFlood && floodRes.status === "rejected" && Boolean(cached?.flood),
      fetchedAt: fetchedIso,
      fetchedAtMs: now,
      floodFetchedAtMs,
      nextRefreshAtMs: now + WEATHER_REFRESH_MS,
      fromCache: false,
      isStale: weatherRes.status === "rejected" || (!reuseFlood && floodRes.status === "rejected"),
    };

    setBoundedCache(key, record);
    return record;
  } catch (err) {
    if (err.name === "AbortError") throw err;
    if (cached) {
      return {
        ...cached,
        fromCache: true,
        isStale: true,
        weatherStale: true,
        floodStale: true,
        weatherError: err.message,
        floodError: err.message,
      };
    }
    throw err;
  }
}

const NEARBY_OFFSETS = [
  [0, -0.05],
  [0, 0.05],
  [-0.05, 0],
  [0.05, 0],
  [0, -0.10],
  [0, 0.10],
  [-0.10, 0],
  [0.10, 0],
  [-0.10, -0.05],
  [-0.05, -0.10],
  [0.10, 0.05],
  [-0.10, 0.05],
];

async function probeNearbyRiverMainstem(lat, lon, centerPeak, { startDate, endDate, signal } = {}) {
  const candidates = NEARBY_OFFSETS.map(([dLat, dLon]) => ({
    lat: Math.max(-89.9, Math.min(89.9, lat + dLat)),
    lon: Math.max(-179.9, Math.min(179.9, lon + dLon)),
    dLat,
    dLon,
  }));
  const lats = candidates.map((c) => c.lat.toFixed(4)).join(",");
  const lons = candidates.map((c) => c.lon.toFixed(4)).join(",");
  const dateParams =
    startDate && endDate
      ? `&start_date=${startDate}&end_date=${endDate}`
      : "&past_days=14&forecast_days=1";
  const url = `${FLOOD_API_BASE}?latitude=${lats}&longitude=${lons}&daily=river_discharge${dateParams}`;
  const raw = await fetchJsonWithRetry(url, { signal, retries: 1 });
  const arr = Array.isArray(raw) ? raw : [raw];
  let best = null;
  for (let i = 0; i < arr.length; i++) {
    const item = arr[i];
    const dis = item?.daily?.river_discharge;
    if (!Array.isArray(dis)) continue;
    const vals = dis.map(finiteOrNull).filter((v) => v !== null);
    if (!vals.length) continue;
    const peak = Math.max(...vals);
    const latest = vals[vals.length - 1];
    if (peak >= Math.max(100, centerPeak * 5)) {
      if (!best || peak > best.peakDischarge) {
        const gLat = finiteOrNull(item.latitude) ?? candidates[i].lat;
        const gLon = finiteOrNull(item.longitude) ?? candidates[i].lon;
        const { dLat, dLon } = candidates[i];
        best = {
          gridLat: gLat,
          gridLon: gLon,
          distanceKm: haversineKm(lat, lon, gLat, gLon),
          offsetLabel: `${dLat >= 0 ? "+" : ""}${dLat.toFixed(2)}° lat, ${dLon >= 0 ? "+" : ""}${dLon.toFixed(2)}° lon`,
          latestDischarge: latest,
          peakDischarge: peak,
        };
      }
    }
  }
  return best;
}

const historicalCache = new Map();

/**
 * Fetch historical daily precipitation (Open-Meteo ERA5/Archive) & GloFAS river discharge
 * for a documented flood event window.
 */
export async function fetchHistoricalEventHydrology(lat, lon, startDate, endDate, { signal } = {}) {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}:${startDate}:${endDate}`;
  if (historicalCache.has(key)) {
    return { ...historicalCache.get(key), fromCache: true };
  }

  const weatherUrl =
    `${ARCHIVE_API_BASE}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
    `&start_date=${startDate}&end_date=${endDate}&daily=precipitation_sum,rain_sum&timezone=UTC`;
  const floodUrl =
    `${FLOOD_API_BASE}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
    `&start_date=${startDate}&end_date=${endDate}&daily=river_discharge,river_discharge_max`;

  const [wRes, fRes] = await Promise.allSettled([
    fetchJsonWithRetry(weatherUrl, { signal, retries: 1 }),
    fetchJsonWithRetry(floodUrl, { signal, retries: 1 }),
  ]);

  if (
    (wRes.status === "rejected" && wRes.reason?.name === "AbortError") ||
    (fRes.status === "rejected" && fRes.reason?.name === "AbortError")
  ) {
    throw new DOMException("Aborted", "AbortError");
  }

  const byDate = new Map();
  if (wRes.status === "fulfilled" && wRes.value?.daily?.time) {
    const t = wRes.value.daily.time;
    const p = wRes.value.daily.precipitation_sum || [];
    for (let i = 0; i < t.length; i++) {
      byDate.set(t[i], {
        date: t[i],
        label: t[i].slice(5),
        precipitation: finiteOrNull(p[i]),
        discharge: null,
      });
    }
  }

  let floodGridLat = null;
  let floodGridLon = null;
  let maxDischarge = 0;
  let validFloodPts = 0;

  if (fRes.status === "fulfilled" && fRes.value?.daily?.time) {
    floodGridLat = finiteOrNull(fRes.value.latitude);
    floodGridLon = finiteOrNull(fRes.value.longitude);
    const t = fRes.value.daily.time;
    const q = fRes.value.daily.river_discharge || [];
    for (let i = 0; i < t.length; i++) {
      const val = finiteOrNull(q[i]);
      if (val !== null) {
        validFloodPts += 1;
        if (val > maxDischarge) maxDischarge = val;
      }
      const existing = byDate.get(t[i]) || { date: t[i], label: t[i].slice(5), precipitation: null, discharge: null };
      existing.discharge = val;
      byDate.set(t[i], existing);
    }
  }

  let nearbyMainstem = null;
  if (validFloodPts > 0 && maxDischarge < 50) {
    try {
      nearbyMainstem = await probeNearbyRiverMainstem(lat, lon, maxDischarge, {
        startDate,
        endDate,
        signal,
      });
    } catch (probeErr) {
      if (probeErr.name === "AbortError") throw probeErr;
    }
  }

  const series = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
  const payload = {
    series,
    floodGridLat,
    floodGridLon,
    gridDistanceKm: floodGridLat !== null && floodGridLon !== null ? haversineKm(lat, lon, floodGridLat, floodGridLon) : null,
    maxDischarge: validFloodPts > 0 ? maxDischarge : null,
    maxPrecipitation: series.reduce((mx, r) => (r.precipitation !== null && r.precipitation > mx ? r.precipitation : mx), 0),
    nearbyMainstem,
    weatherError: wRes.status === "rejected" ? wRes.reason?.message || "Historical weather unavailable." : "",
    floodError: fRes.status === "rejected" ? fRes.reason?.message || "Historical GloFAS unavailable." : "",
    fromCache: false,
  };

  historicalCache.set(key, payload);
  return payload;
}
