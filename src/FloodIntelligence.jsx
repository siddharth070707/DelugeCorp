import L from "leaflet";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CircleMarker, GeoJSON, MapContainer, Rectangle, TileLayer, useMap, useMapEvents } from "react-leaflet";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { feature } from "topojson-client";
import countriesTopo from "world-atlas/countries-110m.json";
import {
  fetchEnvironmentalData,
  fetchHistoricalEventHydrology,
} from "./globe/environmentalClient";
import { analyzeFloodClassificationAtCoord, HISTORICAL_FLOOD_EVENTS } from "./globe/floodAnalysis";
import { formatCoord } from "./globe/geoUtils";
import {
  buildTileUrl,
  fetchLayerAvailability,
  shiftIsoDate,
  todayUtcIso,
} from "./globe/gibsClient";
import { FLOOD_COMPARISON_LAYERS, GLOBE_LAYERS } from "./globe/layerRegistry";

// Exact NASA GIBS EPSG:4326 TileMatrixSet CRS (512px tiles, scale_0 = 288 deg/tile)
const GIBS_EPSG4326_CRS = L.extend({}, L.CRS.EPSG4326, {
  transformation: new L.Transformation(1, 180, -1, 90),
  scale: (zoom) => (512 * Math.pow(2, zoom)) / 288,
  zoom: (scale) => Math.log2((scale * 288) / 512),
});

const WORLD_BOUNDS = [
  [-90, -180],
  [90, 180],
];

const GIBS_NATIVE_MAX_ZOOM = {
  "250m": 8,
  "31.25m": 9,
  "2km": 5,
};

function fmtKm2(val) {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  if (val < 1 && val > 0) return `${val.toFixed(2)} km²`;
  return `${Math.round(val).toLocaleString()} km²`;
}

function enumerateDatesInclusive(startIso, endIso) {
  const out = [];
  let cur = startIso;
  let guard = 0;
  while (cur <= endIso && guard < 45) {
    out.push(cur);
    cur = shiftIsoDate(cur, 1);
    guard += 1;
  }
  return out;
}

function GibsMapController({ center, zoom, mapRef, onSyncView, onClickCoord, interactive = true }) {
  const map = useMap();

  useEffect(() => {
    if (mapRef) mapRef.current = map;
  }, [map, mapRef]);

  useEffect(() => {
    const c = map.getCenter();
    const z = map.getZoom();
    if (Math.abs(c.lat - center[0]) > 1e-4 || Math.abs(c.lng - center[1]) > 1e-4 || z !== zoom) {
      map.setView(center, zoom, { animate: false });
    }
  }, [center, zoom, map]);

  useEffect(() => {
    map.invalidateSize();
    const t = setTimeout(() => map.invalidateSize(), 150);
    return () => clearTimeout(t);
  }, [map]);

  useMapEvents({
    move: () => {
      if (!interactive || !onSyncView) return;
      const c = map.getCenter();
      onSyncView([c.lat, c.lng], map.getZoom(), map);
    },
    zoomend: () => {
      if (!interactive || !onSyncView) return;
      const c = map.getCenter();
      onSyncView([c.lat, c.lng], map.getZoom(), map);
    },
    click: (e) => {
      if (!interactive || !onClickCoord) return;
      const lat = Math.max(-89, Math.min(89, e.latlng.lat));
      const lon = ((((e.latlng.lng + 180) % 360) + 360) % 360) - 180;
      onClickCoord(lat, lon);
    },
  });

  return null;
}

function dateStatusBadge(layer, dateStr, avail) {
  if (!layer || !dateStr) return { label: "No date", cls: "planned" };
  if (layer.minDate && dateStr < layer.minDate) {
    return { label: `Starts ${layer.minDate}`, cls: "stale" };
  }
  if (avail?.latestDate && dateStr > avail.latestDate) {
    return { label: `After latest (${avail.latestDate})`, cls: "stale" };
  }
  return { label: `Available (${dateStr})`, cls: "active" };
}

function buildGibsLeafletTemplate(layer, dateStr, useFallback = false) {
  const id = useFallback && layer.fallbackGibsId ? layer.fallbackGibsId : layer.gibsId;
  return `https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/${id}/default/${dateStr}/${layer.tileMatrixSet}/{z}/{y}/{x}.${layer.format}`;
}

export default function FloodIntelligence({ stations = [] }) {
  const countriesGeo = useMemo(() => feature(countriesTopo, countriesTopo.objects.countries), []);
  const trueColorLayer = useMemo(
    () => GLOBE_LAYERS.find((l) => l.id === "nasa_gibs_imagery"),
    []
  );

  const [selectedEventId, setSelectedEventId] = useState(HISTORICAL_FLOOD_EVENTS[0].id);
  const currentEvent = useMemo(
    () => HISTORICAL_FLOOD_EVENTS.find((e) => e.id === selectedEventId) || null,
    [selectedEventId]
  );

  const [focusLabel, setFocusLabel] = useState(HISTORICAL_FLOOD_EVENTS[0].name);
  const [focusCoord, setFocusCoord] = useState({
    lat: HISTORICAL_FLOOD_EVENTS[0].lat,
    lon: HISTORICAL_FLOOD_EVENTS[0].lon,
  });
  const [mapCenter, setMapCenter] = useState([
    HISTORICAL_FLOOD_EVENTS[0].lat,
    HISTORICAL_FLOOD_EVENTS[0].lon,
  ]);
  const [mapZoom, setMapZoom] = useState(6);

  const [activeLayerId, setActiveLayerId] = useState(HISTORICAL_FLOOD_EVENTS[0].recommendedLayerId);
  const [showTrueColorBase, setShowTrueColorBase] = useState(true);
  const [overlayOpacity, setOverlayOpacity] = useState(0.86);

  const [beforeDate, setBeforeDate] = useState(HISTORICAL_FLOOD_EVENTS[0].beforeDate);
  const [afterDate, setAfterDate] = useState(HISTORICAL_FLOOD_EVENTS[0].peakDate);
  const [sliderPct, setSliderPct] = useState(50);
  const [draggingSlider, setDraggingSlider] = useState(false);

  const [windowStart, setWindowStart] = useState(HISTORICAL_FLOOD_EVENTS[0].windowStart);
  const [windowEnd, setWindowEnd] = useState(HISTORICAL_FLOOD_EVENTS[0].windowEnd);
  const [playing, setPlaying] = useState(false);

  const [layerAvailability, setLayerAvailability] = useState({});
  const [beforeTileError, setBeforeTileError] = useState(false);
  const [afterTileError, setAfterTileError] = useState(false);
  const [beforeTileLoaded, setBeforeTileLoaded] = useState(0);
  const [afterTileLoaded, setAfterTileLoaded] = useState(0);

  const [analysis, setAnalysis] = useState(null);
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [analysisError, setAnalysisError] = useState("");

  const [hydroData, setHydroData] = useState(null);
  const [hydroLoading, setHydroLoading] = useState(false);
  const [hydroError, setHydroError] = useState("");

  const [recentEnvData, setRecentEnvData] = useState(null);
  const [customLatInput, setCustomLatInput] = useState(String(HISTORICAL_FLOOD_EVENTS[0].lat));
  const [customLonInput, setCustomLonInput] = useState(String(HISTORICAL_FLOOD_EVENTS[0].lon));

  const stageRef = useRef(null);
  const [stageSize, setStageSize] = useState({ width: 760, height: 430 });
  const beforeMapRef = useRef(null);
  const afterMapRef = useRef(null);

  const activeLayer = useMemo(
    () => FLOOD_COMPARISON_LAYERS.find((l) => l.id === activeLayerId) || FLOOD_COMPARISON_LAYERS[0],
    [activeLayerId]
  );

  const timelineDates = useMemo(
    () => enumerateDatesInclusive(windowStart, windowEnd),
    [windowStart, windowEnd]
  );

  // Keep clipped Before Map sized to full stage width/height so split slider reveals without stretching
  useEffect(() => {
    const updateSize = () => {
      if (stageRef.current) {
        setStageSize({
          width: stageRef.current.clientWidth || 760,
          height: stageRef.current.clientHeight || 430,
        });
      }
    };
    updateSize();
    let ro = null;
    if (typeof ResizeObserver !== "undefined" && stageRef.current) {
      ro = new ResizeObserver(updateSize);
      ro.observe(stageRef.current);
    }
    window.addEventListener("resize", updateSize);
    return () => {
      window.removeEventListener("resize", updateSize);
      ro?.disconnect();
    };
  }, []);

  // Load NASA GIBS availability metadata for flood comparison layers
  useEffect(() => {
    const ctrl = new AbortController();
    let mounted = true;
    FLOOD_COMPARISON_LAYERS.forEach((layer) => {
      fetchLayerAvailability(layer, { signal: ctrl.signal })
        .then((avail) => {
          if (!mounted) return;
          setLayerAvailability((prev) => ({ ...prev, [layer.id]: avail }));
        })
        .catch(() => {});
    });
    return () => {
      mounted = false;
      ctrl.abort();
    };
  }, []);

  // Select verified historical flood event
  const handleSelectEvent = useCallback((ev) => {
    setPlaying(false);
    setSelectedEventId(ev.id);
    setFocusLabel(ev.name);
    setFocusCoord({ lat: ev.lat, lon: ev.lon });
    setCustomLatInput(String(ev.lat));
    setCustomLonInput(String(ev.lon));
    setMapCenter([ev.lat, ev.lon]);
    setMapZoom(6);
    setActiveLayerId(ev.recommendedLayerId);
    setBeforeDate(ev.beforeDate);
    setAfterDate(ev.peakDate);
    setWindowStart(ev.windowStart);
    setWindowEnd(ev.windowEnd);
    setBeforeTileError(false);
    setAfterTileError(false);
  }, []);

  // Select one of the 6 Indian regional monitoring stations (shows Phase 3 GloFAS data quality inspection too!)
  const handleSelectStation = useCallback((station) => {
    setPlaying(false);
    setSelectedEventId(null);
    setFocusLabel(`${station.name} (${station.river})`);
    setFocusCoord({ lat: station.lat, lon: station.lon });
    setCustomLatInput(station.lat.toFixed(4));
    setCustomLonInput(station.lon.toFixed(4));
    setMapCenter([station.lat, station.lon]);
    setMapZoom(6);
    const today = todayUtcIso();
    const recentAfter = shiftIsoDate(today, -2);
    const recentBefore = shiftIsoDate(today, -16);
    setBeforeDate(recentBefore);
    setAfterDate(recentAfter);
    setWindowStart(recentBefore);
    setWindowEnd(recentAfter);
    setBeforeTileError(false);
    setAfterTileError(false);
  }, []);

  const handleApplyCustomCoord = (e) => {
    e.preventDefault();
    const lat = Number(customLatInput);
    const lon = Number(customLonInput);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -85 || lat > 85 || lon < -180 || lon > 180) {
      return;
    }
    setPlaying(false);
    setSelectedEventId(null);
    setFocusLabel(`Custom Region (${lat.toFixed(2)}°, ${lon.toFixed(2)}°)`);
    setFocusCoord({ lat, lon });
    setMapCenter([lat, lon]);
  };

  // Timeline play loop
  useEffect(() => {
    if (!playing || timelineDates.length <= 1) return;
    const timer = setInterval(() => {
      setAfterDate((prev) => {
        const idx = timelineDates.indexOf(prev);
        if (idx === -1 || idx >= timelineDates.length - 1) {
          return timelineDates[0];
        }
        return timelineDates[idx + 1];
      });
    }, 1300);
    return () => clearInterval(timer);
  }, [playing, timelineDates]);

  // Synchronize Before map immediately during After map pan/zoom
  const handleSyncView = useCallback((nextCenter, nextZoom) => {
    if (beforeMapRef.current) {
      beforeMapRef.current.setView(nextCenter, nextZoom, { animate: false });
    }
  }, []);

  // Draggable split slider handlers (mouse + touch)
  useEffect(() => {
    if (!draggingSlider) return;
    const updateFromClientX = (clientX) => {
      if (!stageRef.current) return;
      const rect = stageRef.current.getBoundingClientRect();
      const pct = Math.max(2, Math.min(98, ((clientX - rect.left) / Math.max(1, rect.width)) * 100));
      setSliderPct(pct);
    };
    const onMouseMove = (e) => updateFromClientX(e.clientX);
    const onTouchMove = (e) => {
      if (e.touches?.[0]) updateFromClientX(e.touches[0].clientX);
    };
    const onStop = () => setDraggingSlider(false);
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onStop);
    window.addEventListener("touchmove", onTouchMove, { passive: true });
    window.addEventListener("touchend", onStop);
    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onStop);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onStop);
    };
  }, [draggingSlider]);

  // Reset tile counters when layer/date changes
  useEffect(() => {
    setBeforeTileError(false);
    setBeforeTileLoaded(0);
  }, [activeLayerId, beforeDate]);

  useEffect(() => {
    setAfterTileError(false);
    setAfterTileLoaded(0);
  }, [activeLayerId, afterDate]);

  // Run geospatial classification pixel analysis for the selected region on afterDate
  useEffect(() => {
    const ctrl = new AbortController();
    setAnalysisLoading(true);
    setAnalysisError("");
    analyzeFloodClassificationAtCoord({
      layer: activeLayer,
      dateStr: afterDate,
      lat: focusCoord.lat,
      lon: focusCoord.lon,
      boxHalfDeg: 1.0,
      signal: ctrl.signal,
    })
      .then((res) => {
        setAnalysis(res);
        setAnalysisLoading(false);
      })
      .catch((err) => {
        if (err.name === "AbortError") return;
        setAnalysis(null);
        setAnalysisError(err.message || "Classification tile analysis failed.");
        setAnalysisLoading(false);
      });
    return () => ctrl.abort();
  }, [activeLayer, afterDate, focusCoord]);

  // Fetch historical rainfall + GloFAS discharge for the selected event/window
  useEffect(() => {
    const ctrl = new AbortController();
    setHydroLoading(true);
    setHydroError("");
    setRecentEnvData(null);

    const today = todayUtcIso();
    const safeEnd = windowEnd >= today ? shiftIsoDate(today, -1) : windowEnd;
    const safeStart = windowStart <= safeEnd ? windowStart : shiftIsoDate(safeEnd, -14);

    Promise.allSettled([
      fetchHistoricalEventHydrology(focusCoord.lat, focusCoord.lon, safeStart, safeEnd, {
        signal: ctrl.signal,
      }),
      fetchEnvironmentalData(focusCoord.lat, focusCoord.lon, { signal: ctrl.signal }),
    ]).then(([histRes, recentRes]) => {
      if (ctrl.signal.aborted) return;
      if (histRes.status === "fulfilled") {
        setHydroData(histRes.value);
      } else if (histRes.reason?.name !== "AbortError") {
        setHydroData(null);
        setHydroError(histRes.reason?.message || "Historical hydrology unavailable.");
      }
      if (recentRes.status === "fulfilled") {
        setRecentEnvData(recentRes.value);
      }
      setHydroLoading(false);
    });

    return () => ctrl.abort();
  }, [focusCoord, windowStart, windowEnd]);

  const activeMaxNativeZoom = GIBS_NATIVE_MAX_ZOOM[activeLayer.tileMatrixSet] || 7;
  const trueColorMaxNativeZoom = GIBS_NATIVE_MAX_ZOOM[trueColorLayer?.tileMatrixSet || "250m"] || 8;
  const beforeAvail = dateStatusBadge(activeLayer, beforeDate, layerAvailability[activeLayer.id]);
  const afterAvail = dateStatusBadge(activeLayer, afterDate, layerAvailability[activeLayer.id]);

  const analysisBounds = [
    [Math.max(-89, focusCoord.lat - 1), Math.max(-180, focusCoord.lon - 1)],
    [Math.min(89, focusCoord.lat + 1), Math.min(180, focusCoord.lon + 1)],
  ];

  const matchedRegionalStation = useMemo(() => {
    return stations.find(
      (s) => Math.abs(s.lat - focusCoord.lat) < 0.15 && Math.abs(s.lon - focusCoord.lon) < 0.15
    );
  }, [stations, focusCoord]);

  const borderStyle = { color: "#58a6ff", weight: 0.9, opacity: 0.48, fillOpacity: 0 };

  const currentTimelineIdx = Math.max(0, timelineDates.indexOf(afterDate));

  return (
    <div className="global-intel-shell flood-intel-shell">
      {/* Verified Flood Events & Controls Header */}
      <section className="flood-header-card">
        <div className="flood-title-row">
          <div>
            <div className="eyebrow">PHASE 4 · SATELLITE FLOOD INTELLIGENCE</div>
            <h2>Global Satellite Flood Monitoring &amp; Historical Comparison</h2>
            <p className="small" style={{ marginBottom: 0 }}>
              Verified NASA GIBS MODIS Flood (1/2/3-Day), VIIRS Flood (1/3-Day), and OPERA Sentinel-1 SAR Water products with synchronized before/after comparison, historical timelines, and GloFAS grid quality auditing.
            </p>
          </div>
          <div className="flood-disclaimer-pill">
            Academic prototype · Not an operational warning system
          </div>
        </div>

        <div className="flood-events-strip">
          {HISTORICAL_FLOOD_EVENTS.map((ev) => (
            <button
              key={ev.id}
              type="button"
              className={`flood-event-pill ${selectedEventId === ev.id ? "selected" : ""}`}
              onClick={() => handleSelectEvent(ev)}
            >
              <strong>{ev.name}</strong>
              <small>
                {ev.continent} · {ev.beforeDate} → {ev.peakDate}
              </small>
            </button>
          ))}
        </div>

        <div className="flood-station-jump-bar">
          <span className="eyebrow" style={{ margin: 0 }}>GLOFAS GRID CHECK STATIONS:</span>
          {stations.map((st) => (
            <button
              key={st.id}
              type="button"
              className={`layer-pill-btn ${matchedRegionalStation?.id === st.id ? "active" : ""}`}
              onClick={() => handleSelectStation(st)}
            >
              {st.name}
            </button>
          ))}
          <form className="flood-coord-form" onSubmit={handleApplyCustomCoord}>
            <input
              type="number"
              step="0.01"
              min="-85"
              max="85"
              value={customLatInput}
              onChange={(e) => setCustomLatInput(e.target.value)}
              aria-label="Custom latitude"
              placeholder="Lat"
            />
            <input
              type="number"
              step="0.01"
              min="-180"
              max="180"
              value={customLonInput}
              onChange={(e) => setCustomLonInput(e.target.value)}
              aria-label="Custom longitude"
              placeholder="Lon"
            />
            <button type="submit">Go to Coord</button>
          </form>
        </div>
      </section>

      <div className="flood-workspace-grid">
        {/* Left column: Synchronized Before/After Map + Historical Timeline */}
        <div className="flood-main-col">
          <section className="flood-compare-card">
            <div className="flood-compare-toolbar">
              <div className="flood-control-group">
                <label>
                  <span>SATELLITE PRODUCT</span>
                  <select
                    value={activeLayerId}
                    onChange={(e) => setActiveLayerId(e.target.value)}
                    aria-label="Satellite comparison product"
                  >
                    {FLOOD_COMPARISON_LAYERS.map((layer) => (
                      <option key={layer.id} value={layer.id}>
                        {layer.name} ({layer.minDate}+)
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>BEFORE DATE (BASELINE)</span>
                  <input
                    type="date"
                    value={beforeDate}
                    max={todayUtcIso()}
                    onChange={(e) => {
                      setBeforeDate(e.target.value);
                      setBeforeTileError(false);
                    }}
                  />
                </label>
                <label>
                  <span>AFTER / ACTIVE DATE</span>
                  <input
                    type="date"
                    value={afterDate}
                    max={todayUtcIso()}
                    onChange={(e) => {
                      setPlaying(false);
                      setAfterDate(e.target.value);
                      setAfterTileError(false);
                    }}
                  />
                </label>
              </div>

              <div className="flood-overlay-toggles">
                <label className="inline-check">
                  <input
                    type="checkbox"
                    checked={showTrueColorBase}
                    onChange={(e) => setShowTrueColorBase(e.target.checked)}
                    disabled={activeLayer.id === "nasa_gibs_imagery"}
                  />
                  <span>True-Color Underlay</span>
                </label>
                <label className="opacity-slider-wrap">
                  <span>Opacity {Math.round(overlayOpacity * 100)}%</span>
                  <input
                    type="range"
                    min="0.2"
                    max="1"
                    step="0.05"
                    value={overlayOpacity}
                    onChange={(e) => setOverlayOpacity(Number(e.target.value))}
                  />
                </label>
              </div>
            </div>

            <div className="flood-date-status-row">
              <span className={`layer-pill ${beforeAvail.cls}`}>
                Before: {beforeAvail.label} {beforeTileError ? "· Tile missing" : beforeTileLoaded > 0 ? "· Loaded" : ""}
              </span>
              <span className={`layer-pill ${afterAvail.cls}`}>
                After: {afterAvail.label} {afterTileError ? "· Tile missing" : afterTileLoaded > 0 ? "· Loaded" : ""}
              </span>
              <span className="small">
                Center: {formatCoord(focusCoord.lat, focusCoord.lon)} · Drag divider or click map to inspect 2°×2° cell
              </span>
            </div>

            {(beforeAvail.cls === "stale" || afterAvail.cls === "stale" || beforeTileError || afterTileError) && (
              <div className="gibs-alert gibs-alert-warn" style={{ marginBottom: 10 }}>
                <span>
                  {beforeAvail.cls === "stale" || afterAvail.cls === "stale"
                    ? `Selected date lies outside ${activeLayer.name} temporal archive (${activeLayer.minDate} to ${layerAvailability[activeLayer.id]?.latestDate || "present"}).`
                    : "One or more GIBS tiles failed or are unavailable for this date/swath."}
                </span>
              </div>
            )}

            {/* Synchronized Before / After Split Map Stage */}
            <div className="compare-stage" ref={stageRef}>
              {/* Bottom interactive After Date Map */}
              <div className="compare-pane-full">
                <MapContainer
                  center={mapCenter}
                  zoom={mapZoom}
                  minZoom={2}
                  maxZoom={9}
                  crs={GIBS_EPSG4326_CRS}
                  maxBounds={WORLD_BOUNDS}
                  className="compare-leaflet-map"
                >
                  <GibsMapController
                    center={mapCenter}
                    zoom={mapZoom}
                    mapRef={afterMapRef}
                    onSyncView={handleSyncView}
                    onClickCoord={(lat, lon) => {
                      setFocusCoord({ lat, lon });
                      setCustomLatInput(lat.toFixed(4));
                      setCustomLonInput(lon.toFixed(4));
                    }}
                    interactive={true}
                  />
                  {showTrueColorBase && activeLayer.id !== "nasa_gibs_imagery" && trueColorLayer && (
                    <TileLayer
                      key={`after-tc-${afterDate}`}
                      url={buildGibsLeafletTemplate(trueColorLayer, afterDate)}
                      tileSize={512}
                      maxNativeZoom={trueColorMaxNativeZoom}
                      bounds={WORLD_BOUNDS}
                      noWrap={true}
                      opacity={0.78}
                      crossOrigin="anonymous"
                    />
                  )}
                  <TileLayer
                    key={`after-${activeLayer.id}-${afterDate}`}
                    url={buildGibsLeafletTemplate(activeLayer, afterDate)}
                    tileSize={512}
                    maxNativeZoom={activeMaxNativeZoom}
                    bounds={WORLD_BOUNDS}
                    noWrap={true}
                    opacity={activeLayer.id === "nasa_gibs_imagery" ? 1 : overlayOpacity}
                    crossOrigin="anonymous"
                    eventHandlers={{
                      tileload: () => setAfterTileLoaded((n) => n + 1),
                      tileerror: () => setAfterTileError(true),
                    }}
                  />
                  <GeoJSON data={countriesGeo} style={borderStyle} interactive={false} />
                  <Rectangle
                    bounds={analysisBounds}
                    pathOptions={{ color: "#3fb950", weight: 1.5, dashArray: "5 4", fillOpacity: 0.04 }}
                  />
                  <CircleMarker
                    center={[focusCoord.lat, focusCoord.lon]}
                    radius={6}
                    pathOptions={{ color: "#3fb950", weight: 2, fillColor: "#58a6ff", fillOpacity: 0.85 }}
                    interactive={false}
                  />
                </MapContainer>
              </div>

              {/* Clipped synchronized Before Date Map overlay */}
              <div
                className="compare-before-clip"
                style={{ width: `${sliderPct}%` }}
                aria-hidden="true"
              >
                <div className="compare-before-inner" style={{ width: stageSize.width, height: stageSize.height }}>
                  <MapContainer
                    center={mapCenter}
                    zoom={mapZoom}
                    minZoom={2}
                    maxZoom={9}
                    crs={GIBS_EPSG4326_CRS}
                    maxBounds={WORLD_BOUNDS}
                    zoomControl={false}
                    attributionControl={false}
                    dragging={false}
                    scrollWheelZoom={false}
                    doubleClickZoom={false}
                    className="compare-leaflet-map"
                  >
                    <GibsMapController
                      center={mapCenter}
                      zoom={mapZoom}
                      mapRef={beforeMapRef}
                      interactive={false}
                    />
                    {showTrueColorBase && activeLayer.id !== "nasa_gibs_imagery" && trueColorLayer && (
                      <TileLayer
                        key={`before-tc-${beforeDate}`}
                        url={buildGibsLeafletTemplate(trueColorLayer, beforeDate)}
                        tileSize={512}
                        maxNativeZoom={trueColorMaxNativeZoom}
                        bounds={WORLD_BOUNDS}
                        noWrap={true}
                        opacity={0.78}
                        crossOrigin="anonymous"
                      />
                    )}
                    <TileLayer
                      key={`before-${activeLayer.id}-${beforeDate}`}
                      url={buildGibsLeafletTemplate(activeLayer, beforeDate)}
                      tileSize={512}
                      maxNativeZoom={activeMaxNativeZoom}
                      bounds={WORLD_BOUNDS}
                      noWrap={true}
                      opacity={activeLayer.id === "nasa_gibs_imagery" ? 1 : overlayOpacity}
                      crossOrigin="anonymous"
                      eventHandlers={{
                        tileload: () => setBeforeTileLoaded((n) => n + 1),
                        tileerror: () => setBeforeTileError(true),
                      }}
                    />
                    <GeoJSON data={countriesGeo} style={borderStyle} interactive={false} />
                    <Rectangle
                      bounds={analysisBounds}
                      pathOptions={{ color: "#3fb950", weight: 1.5, dashArray: "5 4", fillOpacity: 0.04 }}
                    />
                  </MapContainer>
                </div>
              </div>

              <div className="compare-badge compare-badge-before">BEFORE · {beforeDate}</div>
              <div className="compare-badge compare-badge-after">AFTER · {afterDate}</div>

              {/* Draggable Divider Handle */}
              <div
                className="compare-divider"
                style={{ left: `${sliderPct}%` }}
                onMouseDown={(e) => {
                  e.preventDefault();
                  setDraggingSlider(true);
                }}
                onTouchStart={() => setDraggingSlider(true)}
                role="separator"
                aria-orientation="vertical"
                aria-valuenow={Math.round(sliderPct)}
                aria-label="Before and after comparison divider"
              >
                <div className="compare-divider-knob">↔</div>
              </div>
            </div>

            <div className="compare-slider-bar">
              <span className="small">Split Slider ({Math.round(sliderPct)}% Before / {Math.round(100 - sliderPct)}% After)</span>
              <input
                type="range"
                min="2"
                max="98"
                value={sliderPct}
                onChange={(e) => setSliderPct(Number(e.target.value))}
                aria-label="Comparison split position"
              />
            </div>

            {/* Official Legend */}
            {activeLayer.legend && (
              <div className="legend-card" style={{ marginTop: 12 }}>
                <div className="legend-header">
                  <strong>{activeLayer.legend.title}</strong>
                  <span>{activeLayer.source}</span>
                </div>
                <div className="legend-categories">
                  {activeLayer.legend.items.map((item) => (
                    <div key={item.label} className="legend-cat-item">
                      <span className="legend-swatch" style={{ background: item.color }} />
                      <span>{item.label}</span>
                    </div>
                  ))}
                </div>
                <p className="small" style={{ marginTop: 6, marginBottom: 0 }}>
                  {activeLayer.description} ({activeLayer.cadence} · {activeLayer.latencyLabel})
                </p>
              </div>
            )}
          </section>

          {/* Historical Flood Explorer Timeline & Hydro-Meteorological Alignment */}
          <section className="flood-timeline-card">
            <div className="env-panel-head">
              <div>
                <div className="eyebrow">HISTORICAL FLOOD EXPLORER</div>
                <h3>Event Timeline Playback &amp; Rainfall / Discharge Alignment</h3>
              </div>
              <small>
                Window: {windowStart} → {windowEnd} · Active Date: <strong>{afterDate}</strong>
              </small>
            </div>

            {currentEvent && (
              <p className="small" style={{ marginTop: 0 }}>
                {currentEvent.summary} <span style={{ color: "#8b949e" }}>({currentEvent.sourceNote})</span>
              </p>
            )}

            <div className="timeline-controls-row">
              <div className="timeline-btn-group">
                <button
                  type="button"
                  className={playing ? "timeline-play-active" : ""}
                  onClick={() => setPlaying((p) => !p)}
                >
                  {playing ? "Pause Timeline" : "Play Timeline"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPlaying(false);
                    const nextIdx = Math.max(0, currentTimelineIdx - 1);
                    if (timelineDates[nextIdx]) setAfterDate(timelineDates[nextIdx]);
                  }}
                >
                  Prev Day
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPlaying(false);
                    const nextIdx = Math.min(timelineDates.length - 1, currentTimelineIdx + 1);
                    if (timelineDates[nextIdx]) setAfterDate(timelineDates[nextIdx]);
                  }}
                >
                  Next Day
                </button>
                {currentEvent && (
                  <button
                    type="button"
                    onClick={() => {
                      setPlaying(false);
                      setAfterDate(currentEvent.peakDate);
                    }}
                  >
                    Jump to Peak ({currentEvent.peakDate})
                  </button>
                )}
              </div>

              <div className="timeline-scrubber-wrap">
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, timelineDates.length - 1)}
                  value={currentTimelineIdx}
                  onChange={(e) => {
                    setPlaying(false);
                    const dt = timelineDates[Number(e.target.value)];
                    if (dt) setAfterDate(dt);
                  }}
                  aria-label="Timeline observation date scrubber"
                />
                <div className="timeline-scrubber-labels">
                  <span>{windowStart}</span>
                  <span>Selected: {afterDate}</span>
                  <span>{windowEnd}</span>
                </div>
              </div>
            </div>

            {hydroLoading && <p className="small">Loading Open-Meteo ERA5 rainfall &amp; GloFAS historical discharge…</p>}
            {hydroError && <p className="small env-error-text">{hydroError}</p>}

            {hydroData?.series?.length > 0 && (
              <div style={{ marginTop: 10 }}>
                <ResponsiveContainer width="100%" height={225}>
                  <ComposedChart data={hydroData.series}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#21262d" />
                    <XAxis dataKey="label" stroke="#8b949e" fontSize={11} minTickGap={16} />
                    <YAxis yAxisId="rain" orientation="left" stroke="#58a6ff" fontSize={11} unit=" mm" />
                    <YAxis yAxisId="flow" orientation="right" stroke="#3fb950" fontSize={11} unit=" m³/s" />
                    <Tooltip
                      contentStyle={{ background: "#0d1117", border: "1px solid #30363d", fontSize: 12 }}
                    />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    {timelineDates.includes(afterDate) && (
                      <ReferenceLine
                        yAxisId="rain"
                        x={afterDate.slice(5)}
                        stroke="#e8b73a"
                        strokeWidth={2}
                        label={{ value: "Sat Obs", fill: "#e8b73a", fontSize: 10 }}
                      />
                    )}
                    <Bar
                      yAxisId="rain"
                      dataKey="precipitation"
                      name="Daily Precipitation (mm)"
                      fill="#58a6ff"
                      radius={[3, 3, 0, 0]}
                    />
                    <Line
                      yAxisId="flow"
                      dataKey="discharge"
                      name="GloFAS Discharge (m³/s)"
                      stroke="#3fb950"
                      strokeWidth={2}
                      dot={false}
                      connectNulls={false}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            )}
          </section>
        </div>

        {/* Right column: Selected-Region Geospatial Inspector & GloFAS Data-Quality Audit */}
        <aside className="flood-inspector-col">
          <section>
            <div className="eyebrow">GEOSPATIAL REGION INSPECTOR</div>
            <h3>{focusLabel}</h3>
            <p className="small" style={{ marginTop: 0 }}>
              Target Center: {formatCoord(focusCoord.lat, focusCoord.lon)} · 2°×2° Inspection Box
            </p>

            {/* Inundation Area Analysis */}
            <div className="flood-analysis-box">
              <div className="inspector-env-head">
                <span className="eyebrow" style={{ marginBottom: 0 }}>GEOREFERENCED FLOOD AREA ({afterDate})</span>
                <span className={`layer-pill ${analysis?.supported ? "active" : "planned"}`}>
                  {analysis?.supported ? (analysis.isSarProduct ? "SAR Classified" : "Optical Classified") : "Not Computed"}
                </span>
              </div>

              {analysisLoading && <p className="small">Sampling GIBS classification PNG tile pixels…</p>}
              {analysisError && <p className="small env-error-text">{analysisError}</p>}

              {analysis && !analysis.supported && (
                <div className="gibs-alert gibs-alert-warn" style={{ marginBottom: 0 }}>
                  <span>{analysis.reason}</span>
                </div>
              )}

              {analysis?.supported && (
                <>
                  <div className="env-metrics-grid env-hydro-grid" style={{ marginTop: 8 }}>
                    <div className="env-metric">
                      <span>{analysis.isSarProduct ? "OPEN WATER (SAR)" : "DETECTED FLOOD"}</span>
                      <strong style={{ color: analysis.isSarProduct ? "#58a6ff" : "#fa6469" }}>
                        {fmtKm2(analysis.isSarProduct ? analysis.permWaterKm2 : analysis.floodKm2)}
                      </strong>
                    </div>
                    <div className="env-metric">
                      <span>{analysis.isSarProduct ? "INUNDATED VEG" : "REF SURFACE WATER"}</span>
                      <strong style={{ color: analysis.isSarProduct ? "#3fb950" : "#32d2f5" }}>
                        {fmtKm2(analysis.isSarProduct ? analysis.inundVegKm2 : analysis.permWaterKm2)}
                      </strong>
                    </div>
                    <div className="env-metric">
                      <span>{analysis.isSarProduct ? "LAYOVER / HAND MASK" : "CLOUD / INSUFFICIENT"}</span>
                      <strong style={{ color: analysis.cloudLimited ? "#e8b73a" : "#e6edf3" }}>
                        {analysis.obscuredPct.toFixed(1)}%
                      </strong>
                    </div>
                    <div className="env-metric">
                      <span>ANALYZED WINDOW</span>
                      <strong>{fmtKm2(analysis.totalBoxAreaKm2)}</strong>
                    </div>
                  </div>
                  <p className="small" style={{ marginTop: 8, marginBottom: 0 }}>
                    Computed on tile z{analysis.zoom}/{analysis.row}/{analysis.col} using discrete official colormap classes ({analysis.validObservationPct.toFixed(1)}% valid unmasked surface).
                    {analysis.cloudLimited ? " High cloud/insufficient-data fraction limits optical flood visibility — compare with OPERA Sentinel-1 SAR where available." : ""}
                  </p>
                </>
              )}
            </div>

            {/* Historical / Current Environmental Context */}
            <div className="flood-analysis-box" style={{ marginTop: 14 }}>
              <div className="eyebrow" style={{ marginBottom: 6 }}>EVENT RAINFALL &amp; GLOFAS DISCHARGE</div>
              <div className="inspector-kv-grid">
                <div>
                  <span>Peak Window Rain</span>
                  <strong>{hydroData ? `${hydroData.maxPrecipitation.toFixed(1)} mm/d` : "—"}</strong>
                </div>
                <div>
                  <span>Peak GloFAS Flow</span>
                  <strong>
                    {hydroData?.maxDischarge !== null && hydroData?.maxDischarge !== undefined
                      ? `${hydroData.maxDischarge.toFixed(1)} m³/s`
                      : "—"}
                  </strong>
                </div>
              </div>
              {recentEnvData?.weather && (
                <div className="inspector-kv-grid" style={{ marginTop: 8 }}>
                  <div>
                    <span>Current Weather</span>
                    <strong>
                      {recentEnvData.weather.current.temperature?.toFixed(1)}°C · {recentEnvData.weather.current.precipitation?.toFixed(1)} mm
                    </strong>
                  </div>
                  <div>
                    <span>GloFAS Live Grid</span>
                    <strong>
                      {recentEnvData.flood?.coverage === "unsupported"
                        ? "No river grid"
                        : `${recentEnvData.flood?.currentDischarge?.toFixed(2) ?? "—"} m³/s`}
                    </strong>
                  </div>
                </div>
              )}
            </div>

            {/* Phase 4 Data Quality Flag Card */}
            {(recentEnvData?.flood?.gridQuality === "uncertain_offset" || hydroData?.nearbyMainstem) && (
              <div className="glofas-uncertainty-flag" style={{ marginTop: 14 }}>
                <strong>Data Quality Check — Uncertain GloFAS River Match</strong>
                <p className="small" style={{ margin: "6px 0 0 0", color: "#e6edf3" }}>
                  Selected coordinate ({focusCoord.lat.toFixed(3)}°, {focusCoord.lon.toFixed(3)}°) snapped to a 0.05° land/urban GloFAS cell reporting low discharge (
                  {recentEnvData?.flood?.gridQuality === "uncertain_offset"
                    ? `${recentEnvData.flood.currentDischarge?.toFixed(2)} m³/s`
                    : `${hydroData?.maxDischarge?.toFixed(2)} m³/s window max`}
                  ), rather than the nearby river mainstem.
                </p>
                <p className="small" style={{ margin: "6px 0 0 0", color: "#f2cc60" }}>
                  Nearest mainstem cell{" "}
                  <code>
                    {(recentEnvData?.flood?.nearbyMainstem || hydroData?.nearbyMainstem).gridLat.toFixed(3)}°,{" "}
                    {(recentEnvData?.flood?.nearbyMainstem || hydroData?.nearbyMainstem).gridLon.toFixed(3)}°
                  </code>{" "}
                  ({(recentEnvData?.flood?.nearbyMainstem || hydroData?.nearbyMainstem).distanceKm.toFixed(1)} km away) carries{" "}
                  <strong>{(recentEnvData?.flood?.nearbyMainstem || hydroData?.nearbyMainstem).peakDischarge.toFixed(1)} m³/s</strong> peak discharge. DelugeCorp does not alter V2 thresholds or substitute cells silently.
                </p>
              </div>
            )}

            {/* Clear Separation: Satellite Observation vs V2 AI Model + SAR Product Audit */}
            <div className="flood-analysis-box" style={{ marginTop: 14 }}>
              <div className="eyebrow" style={{ marginBottom: 6 }}>SATELLITE DETECTION VS AI PREDICTION</div>
              <ul className="flood-distinction-list">
                <li>
                  <strong>Satellite Flood / SAR Detection:</strong> Observed surface water and flood anomalies mapped post-pass by MODIS/VIIRS optical composites or OPERA Sentinel-1 C-band SAR.
                </li>
                <li>
                  <strong>DelugeCorp V2 LSTM &amp; Random Forest:</strong> Predictive hydrological models trained strictly on 1997–2024 Indian regional CSV datasets (
                  {matchedRegionalStation
                    ? `${matchedRegionalStation.name} V2 status: ${matchedRegionalStation.latest?.risk_level || "LOADED"} (${Math.round(matchedRegionalStation.latest?.predicted_discharge || 0).toLocaleString()} m³/s)`
                    : "outside regional 6-station calibration domain"}
                  ).
                </li>
                <li>
                  <strong>External SAR / HydroSAR Compatibility Audit:</strong> NASA GIBS <code>OPERA_L3_Dynamic_Surface_Water_Extent-Sentinel-1</code> (<code>31.25m</code> PNG) provides free, unified global CORS-enabled WMTS access. Copernicus GFM WMS (<code>geoserver.gfm.eodc.eu</code>) lacks public browser <code>Access-Control-Allow-Origin</code> headers and was excluded to keep GitHub Pages browser-native without proxies.
                </li>
              </ul>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
