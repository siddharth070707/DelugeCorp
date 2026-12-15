import * as THREE from "three";
import { latLonToVector3 } from "./geoUtils";

const GIBS_BASE = "https://gibs.earthdata.nasa.gov/wmts/epsg4326/best";
const MAX_CACHED_TILES = 72;

export function tileSpanDeg(z) {
  return 288 / Math.pow(2, z);
}

export function matrixWidth(z) {
  return Math.ceil(360 / tileSpanDeg(z));
}

export function matrixHeight(z) {
  return Math.ceil(180 / tileSpanDeg(z));
}

export function getTileBounds(z, row, col) {
  const span = tileSpanDeg(z);
  const west = -180 + col * span;
  const east = Math.min(180, west + span);
  const north = 90 - row * span;
  const south = Math.max(-90, north - span);
  return {
    west,
    east,
    north,
    south,
    span,
    uFrac: (east - west) / span,
    vFrac: (north - south) / span,
  };
}

export function latLonToTile(lat, lon, z) {
  const span = tileSpanDeg(z);
  const mw = matrixWidth(z);
  const mh = matrixHeight(z);
  const col = Math.max(0, Math.min(mw - 1, Math.floor((lon + 180) / span)));
  const row = Math.max(0, Math.min(mh - 1, Math.floor((90 - lat) / span)));
  return { z, row, col, ...getTileBounds(z, row, col) };
}

export function chooseZoomForDistance(distance, maxZoom = 4) {
  let z = 1;
  if (distance < 1.52) z = 4;
  else if (distance < 2.05) z = 3;
  else if (distance < 2.75) z = 2;
  return Math.max(1, Math.min(z, maxZoom));
}

export function getVisibleGibsTiles(cameraPos, maxZoom = 4, limit = 12) {
  const d = cameraPos.length();
  const z = chooseZoomForDistance(d, maxZoom);
  const camDir = cameraPos.clone().normalize();
  const cosCutoff = Math.max(-0.25, 1.0 / Math.max(1.05, d) - 0.14);

  const mw = matrixWidth(z);
  const mh = matrixHeight(z);
  const visible = [];

  for (let row = 0; row < mh; row++) {
    for (let col = 0; col < mw; col++) {
      const b = getTileBounds(z, row, col);
      const midLat = (b.north + b.south) * 0.5;
      const midLon = (b.west + b.east) * 0.5;
      const centerDot = latLonToVector3(midLat, midLon, 1).dot(camDir);
      let maxDot = centerDot;
      if (maxDot < cosCutoff) {
        const samples = [
          [b.north, b.west],
          [b.north, b.east],
          [b.south, b.west],
          [b.south, b.east],
        ];
        for (const [sLat, sLon] of samples) {
          const dot = latLonToVector3(sLat, sLon, 1).dot(camDir);
          if (dot > maxDot) maxDot = dot;
        }
      }
      if (maxDot >= cosCutoff) {
        visible.push({ z, row, col, ...b, score: centerDot });
      }
    }
  }

  visible.sort((a, b) => b.score - a.score);
  return visible.slice(0, limit);
}

export function buildTileUrl(layer, dateStr, z, row, col, useFallback = false) {
  const layerId = useFallback && layer.fallbackGibsId ? layer.fallbackGibsId : layer.gibsId;
  return `${GIBS_BASE}/${layerId}/default/${dateStr}/${layer.tileMatrixSet}/${z}/${row}/${col}.${layer.format}`;
}

export function shiftIsoDate(isoDate, deltaDays) {
  const dt = new Date(`${isoDate}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

export function todayUtcIso() {
  return new Date().toISOString().slice(0, 10);
}

function parseDomainText(text) {
  const matches = Array.from(text.matchAll(/<Domain>([^<]+)<\/Domain>/g)).map((m) => m[1].trim());
  const intervals = [];
  for (const chunk of matches) {
    for (const part of chunk.split(",")) {
      const seg = part.trim();
      if (!seg) continue;
      const pieces = seg.split("/");
      if (pieces.length >= 2) {
        intervals.push({ start: pieces[0].slice(0, 10), end: pieces[1].slice(0, 10) });
      } else if (/^\d{4}-\d{2}-\d{2}/.test(seg)) {
        const day = seg.slice(0, 10);
        intervals.push({ start: day, end: day });
      }
    }
  }
  intervals.sort((a, b) => a.end.localeCompare(b.end));
  return intervals;
}

export function isDateInIntervals(dateStr, intervals) {
  if (!intervals || intervals.length === 0) return true;
  for (const iv of intervals) {
    if (dateStr >= iv.start && dateStr <= iv.end) return true;
  }
  return false;
}

const availabilityCache = new Map();

export async function fetchLayerAvailability(layer, { force = false, signal } = {}) {
  const cached = availabilityCache.get(layer.id);
  const now = Date.now();
  if (!force && cached && now - cached.fetchedAtMs < (layer.refreshIntervalMs || 15 * 60 * 1000)) {
    return cached;
  }

  const windowStart = shiftIsoDate(todayUtcIso(), -90);
  const url = `${GIBS_BASE}/1.0.0/${layer.gibsId}/default/${layer.tileMatrixSet}/all/${windowStart}.xml`;

  try {
    const res = await fetch(url, { signal, mode: "cors" });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const xml = await res.text();
    const intervals = parseDomainText(xml);
    const latestDate = intervals.length ? intervals[intervals.length - 1].end : null;
    const minDate = intervals.length ? intervals[0].start : null;
    const record = {
      layerId: layer.id,
      status: latestDate ? "ok" : "unavailable",
      latestDate,
      minDate,
      intervals,
      fetchedAt: new Date().toISOString(),
      fetchedAtMs: now,
      error: latestDate ? "" : "No observation dates reported in GIBS domain metadata.",
    };
    availabilityCache.set(layer.id, record);
    return record;
  } catch (err) {
    if (err.name === "AbortError") throw err;
    const record = {
      layerId: layer.id,
      status: "error",
      latestDate: cached?.latestDate || null,
      minDate: cached?.minDate || null,
      intervals: cached?.intervals || [],
      fetchedAt: new Date().toISOString(),
      fetchedAtMs: now,
      error: `Failed to reach NASA GIBS metadata (${err.message || "network error"}).`,
    };
    availabilityCache.set(layer.id, record);
    return record;
  }
}

async function decodeImageFromBlob(blob) {
  if (typeof createImageBitmap === "function") {
    return createImageBitmap(blob);
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (e) => {
      URL.revokeObjectURL(url);
      reject(e);
    };
    img.src = url;
  });
}

export class GibsTileCache {
  constructor(maxSize = MAX_CACHED_TILES) {
    this.maxSize = maxSize;
    this.textures = new Map();
    this.inFlight = new Map();
  }

  get(key) {
    const hit = this.textures.get(key);
    if (!hit) return null;
    this.textures.delete(key);
    this.textures.set(key, hit);
    return hit;
  }

  set(key, entry) {
    if (this.textures.has(key)) {
      this.textures.delete(key);
    }
    this.textures.set(key, entry);
    while (this.textures.size > this.maxSize) {
      const oldestKey = this.textures.keys().next().value;
      const oldest = this.textures.get(oldestKey);
      this.textures.delete(oldestKey);
      oldest?.texture?.dispose();
    }
  }

  abortInactive(activeKeys) {
    for (const [key, ctrl] of this.inFlight.entries()) {
      if (!activeKeys.has(key)) {
        ctrl.abort();
        this.inFlight.delete(key);
      }
    }
  }

  abortAll() {
    for (const ctrl of this.inFlight.values()) {
      ctrl.abort();
    }
    this.inFlight.clear();
  }

  async loadTile(key, url, { uFrac, vFrac }) {
    const existing = this.get(key);
    if (existing) return existing;

    const ctrl = new AbortController();
    this.inFlight.set(key, ctrl);

    try {
      const res = await fetch(url, { signal: ctrl.signal, mode: "cors" });
      if (!res.ok) {
        const err = new Error(`GIBS tile HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      const blob = await res.blob();
      if (ctrl.signal.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      const image = await decodeImageFromBlob(blob);
      if (ctrl.signal.aborted) {
        if (typeof image?.close === "function") image.close();
        throw new DOMException("Aborted", "AbortError");
      }

      const texture = new THREE.Texture(image);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.wrapS = THREE.ClampToEdgeWrapping;
      texture.wrapT = THREE.ClampToEdgeWrapping;
      texture.minFilter = THREE.LinearFilter;
      texture.magFilter = THREE.LinearFilter;
      texture.generateMipmaps = false;
      texture.repeat.set(uFrac, vFrac);
      texture.offset.set(0, 1 - vFrac);
      texture.needsUpdate = true;

      const entry = { texture, fetchedAt: new Date().toISOString() };
      this.set(key, entry);
      return entry;
    } finally {
      if (this.inFlight.get(key) === ctrl) {
        this.inFlight.delete(key);
      }
    }
  }

  dispose() {
    this.abortAll();
    for (const entry of this.textures.values()) {
      entry?.texture?.dispose();
    }
    this.textures.clear();
  }
}
