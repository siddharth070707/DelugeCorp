import * as THREE from "three";
import { mesh } from "topojson-client";

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

/**
 * Convert geographic coordinates (degrees) to a 3D point matching Three.js SphereGeometry UV mapping.
 */
export function latLonToVector3(lat, lon, radius = 1) {
  const phi = (lon + 180) * DEG2RAD;
  const theta = (90 - lat) * DEG2RAD;
  const sinTheta = Math.sin(theta);
  return new THREE.Vector3(
    -radius * Math.cos(phi) * sinTheta,
    radius * Math.cos(theta),
    radius * Math.sin(phi) * sinTheta
  );
}

/**
 * Convert a 3D point on or near the Earth sphere back to { lat, lon } in degrees.
 */
export function vector3ToLatLon(vec) {
  const norm = vec.clone().normalize();
  const lat = Math.asin(Math.max(-1, Math.min(1, norm.y))) * RAD2DEG;
  let phi = Math.atan2(norm.z, -norm.x);
  if (phi < 0) phi += Math.PI * 2;
  const lon = (phi / (Math.PI * 2)) * 360 - 180;
  return { lat, lon };
}

export function formatCoord(lat, lon) {
  const latDir = lat >= 0 ? "N" : "S";
  const lonDir = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(2)}° ${latDir}, ${Math.abs(lon).toFixed(2)}° ${lonDir}`;
}

function ringBounds(ring) {
  let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
  for (const [lon, lat] of ring) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return { minLon, maxLon, minLat, maxLat, span: (maxLon - minLon) * (maxLat - minLat) };
}

function pointInRing(lon, lat, ring, normalizeAntimeridian = false) {
  let inside = false;
  const testX = normalizeAntimeridian ? 0 : lon;
  const normX = (x) => (normalizeAntimeridian ? ((x - lon + 540) % 360) - 180 : x);
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = normX(ring[i][0]);
    const yi = ring[i][1];
    const xj = normX(ring[j][0]);
    const yj = ring[j][1];
    if (Math.abs(xi - xj) > 180) continue;
    const intersect = yi > lat !== yj > lat && testX < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInPolygon(lon, lat, rings, normalizeAntimeridian = false) {
  if (!rings.length || !pointInRing(lon, lat, rings[0], normalizeAntimeridian)) return false;
  for (let i = 1; i < rings.length; i++) {
    if (pointInRing(lon, lat, rings[i], normalizeAntimeridian)) return false;
  }
  return true;
}

export function buildCountryIndex(countriesGeoJson) {
  const entries = [];
  for (const feat of countriesGeoJson.features) {
    const name = feat.properties?.name;
    const geom = feat.geometry;
    if (!name || !geom) continue;

    const polygons = geom.type === "Polygon" ? [geom.coordinates] : geom.type === "MultiPolygon" ? geom.coordinates : [];
    let bestRing = null;
    let bestArea = -1;
    const bboxes = [];

    for (const poly of polygons) {
      if (!poly.length) continue;
      const b = ringBounds(poly[0]);
      bboxes.push({ poly, b });
      // Prefer rings that do not span across the antimeridian for centroid stability
      const effectiveArea = b.maxLon - b.minLon > 180 ? b.span * 0.05 : b.span;
      if (effectiveArea > bestArea) {
        bestArea = effectiveArea;
        bestRing = poly[0];
      }
    }

    if (!bestRing || !bestRing.length) continue;
    let sumLon = 0;
    let sumLat = 0;
    for (const [lon, lat] of bestRing) {
      sumLon += lon;
      sumLat += lat;
    }

    entries.push({
      id: `country-${feat.id || name}`,
      kind: "Country",
      name,
      country: name,
      lat: sumLat / bestRing.length,
      lon: sumLon / bestRing.length,
      bboxes,
    });
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

export function findCountryAt(lat, lon, countryEntries) {
  for (const entry of countryEntries) {
    for (const { poly, b } of entry.bboxes) {
      if (lat < b.minLat || lat > b.maxLat) continue;
      const wraps = b.maxLon - b.minLon > 180;
      if (!wraps && (lon < b.minLon || lon > b.maxLon)) continue;
      if (pointInPolygon(lon, lat, poly, wraps && b.minLat > -60)) return entry.name;
    }
  }
  return "Ocean / International Waters";
}

function drawGeoPolygons(ctx, countriesGeoJson, width, height, onPolygon) {
  const toX = (lon) => ((lon + 180) / 360) * width;
  const toY = (lat) => ((90 - lat) / 180) * height;

  for (const feat of countriesGeoJson.features) {
    const geom = feat.geometry;
    if (!geom) continue;
    const polygons = geom.type === "Polygon" ? [geom.coordinates] : geom.type === "MultiPolygon" ? geom.coordinates : [];
    for (const poly of polygons) {
      ctx.beginPath();
      for (const ring of poly) {
        for (let i = 0; i < ring.length; i++) {
          const [lon, lat] = ring[i];
          const x = toX(lon);
          const y = toY(lat);
          if (i === 0 || Math.abs(lon - ring[i - 1][0]) > 180) {
            ctx.moveTo(x, y);
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.closePath();
      }
      onPolygon(ctx);
    }
  }
}

export function buildEarthTextures(countriesGeoJson) {
  const width = 2048;
  const height = 1024;
  const colorCanvas = document.createElement("canvas");
  colorCanvas.width = width;
  colorCanvas.height = height;
  const ctx = colorCanvas.getContext("2d");

  const oceanGrad = ctx.createLinearGradient(0, 0, 0, height);
  oceanGrad.addColorStop(0, "#0b1a2d");
  oceanGrad.addColorStop(0.5, "#081524");
  oceanGrad.addColorStop(1, "#0b1a2d");
  ctx.fillStyle = oceanGrad;
  ctx.fillRect(0, 0, width, height);

  // Subtle bathymetric bands
  ctx.fillStyle = "rgba(88, 166, 255, 0.035)";
  for (let lat = -75; lat <= 75; lat += 15) {
    const y = ((90 - lat) / 180) * height;
    ctx.fillRect(0, y, width, 1);
  }

  // Landmass shading (GitHub Dark emerald/slate palette)
  const landGrad = ctx.createLinearGradient(0, 0, 0, height);
  landGrad.addColorStop(0, "#243b48");
  landGrad.addColorStop(0.25, "#1a332d");
  landGrad.addColorStop(0.5, "#1f3d33");
  landGrad.addColorStop(0.75, "#1a332d");
  landGrad.addColorStop(1, "#263845");

  drawGeoPolygons(ctx, countriesGeoJson, width, height, (c) => {
    c.fillStyle = landGrad;
    c.fill("evenodd");
    c.lineWidth = 1.25;
    c.strokeStyle = "rgba(63, 185, 80, 0.32)";
    c.stroke();
  });

  const specCanvas = document.createElement("canvas");
  specCanvas.width = 1024;
  specCanvas.height = 512;
  const sCtx = specCanvas.getContext("2d");
  sCtx.fillStyle = "#2d4c6b"; // Ocean specular reflection
  sCtx.fillRect(0, 0, 1024, 512);
  drawGeoPolygons(sCtx, countriesGeoJson, 1024, 512, (c) => {
    c.fillStyle = "#080808"; // Matte landmasses
    c.fill("evenodd");
  });

  const colorTexture = new THREE.CanvasTexture(colorCanvas);
  colorTexture.colorSpace = THREE.SRGBColorSpace;
  colorTexture.anisotropy = 4;

  const specularTexture = new THREE.CanvasTexture(specCanvas);

  return { colorTexture, specularTexture };
}

export function buildCountryBorderPositions(topoJson, radius = 1.003) {
  const borders = mesh(topoJson, topoJson.objects.countries);
  const positions = [];

  for (const line of borders.coordinates) {
    for (let i = 0; i < line.length - 1; i++) {
      const [lon1, lat1] = line[i];
      const [lon2, lat2] = line[i + 1];
      if (Math.abs(lon1 - lon2) > 180) continue;
      const p1 = latLonToVector3(lat1, lon1, radius);
      const p2 = latLonToVector3(lat2, lon2, radius);
      positions.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z);
    }
  }
  return new Float32Array(positions);
}

export function buildGraticulePositions(radius = 1.002, stepDeg = 15) {
  const positions = [];
  const segStep = 4;

  for (let lat = -75; lat <= 75; lat += stepDeg) {
    for (let lon = -180; lon < 180; lon += segStep) {
      const p1 = latLonToVector3(lat, lon, radius);
      const p2 = latLonToVector3(lat, lon + segStep, radius);
      positions.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z);
    }
  }
  for (let lon = -180; lon < 180; lon += stepDeg) {
    for (let lat = -88; lat < 88; lat += segStep) {
      const p1 = latLonToVector3(lat, lon, radius);
      const p2 = latLonToVector3(Math.min(88, lat + segStep), lon, radius);
      positions.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z);
    }
  }
  return new Float32Array(positions);
}
