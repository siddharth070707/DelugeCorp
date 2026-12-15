import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ForecastWeatherChart,
  RecentRainfallChart,
  RiverDischargeChart,
} from "./components/EnvironmentalCharts";
import GlobalEarth from "./components/GlobalEarth";
import {
  compassDirection,
  fetchEnvironmentalData,
  WEATHER_REFRESH_MS,
} from "./globe/environmentalClient";
import { formatCoord } from "./globe/geoUtils";
import {
  fetchLayerAvailability,
  latLonToTile,
  shiftIsoDate,
  todayUtcIso,
} from "./globe/gibsClient";
import { searchLocalLocations, searchRemoteGeocoder } from "./globe/globalCities";
import {
  createInitialLayerState,
  createInitialOpacityState,
  GLOBE_LAYERS,
  SATELLITE_LAYERS,
} from "./globe/layerRegistry";

const COLOR = { LOW: "#3fb27f", MEDIUM: "#e8b73a", HIGH: "#e5484d" };

function formatUtcTimestamp(isoStr) {
  if (!isoStr) return "Pending";
  return isoStr.replace("T", " ").slice(0, 19) + " UTC";
}

function formatCountdown(msRemaining) {
  const sec = Math.max(0, Math.ceil(msRemaining / 1000));
  const m = String(Math.floor(sec / 60)).padStart(2, "0");
  const s = String(sec % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function fmtVal(val, unit = "", digits = 1) {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  const str = digits === 0 ? Math.round(val).toLocaleString() : val.toFixed(digits);
  return unit ? `${str} ${unit}` : str;
}

export default function GlobalIntelligence({ stations, onOpenStationInDashboard }) {
  const globeRef = useRef(null);
  const [countries, setCountries] = useState([]);
  const [layers, setLayers] = useState(createInitialLayerState);
  const [opacities, setOpacities] = useState(createInitialOpacityState);
  const [observationDate, setObservationDate] = useState(() => shiftIsoDate(todayUtcIso(), -1));
  const [userPickedDate, setUserPickedDate] = useState(false);
  const [layerAvailability, setLayerAvailability] = useState({});
  const [tileStatus, setTileStatus] = useState({});
  const [selected, setSelected] = useState(null);
  const [hoverCoord, setHoverCoord] = useState(null);
  const [query, setQuery] = useState("");
  const [remoteHits, setRemoteHits] = useState([]);
  const [searchingRemote, setSearchingRemote] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);

  // Phase 3 live environmental telemetry state
  const [envData, setEnvData] = useState(null);
  const [envLoading, setEnvLoading] = useState(false);
  const [envError, setEnvError] = useState("");
  const [countdownMs, setCountdownMs] = useState(WEATHER_REFRESH_MS);
  const envAbortRef = useRef(null);

  const activeSatelliteLayers = useMemo(
    () => SATELLITE_LAYERS.filter((l) => layers[l.id]),
    [layers]
  );

  // Preload NASA GIBS domain availability for all supported satellite layers (306B XML each)
  useEffect(() => {
    const ctrl = new AbortController();
    let active = true;

    const refreshAll = async () => {
      const results = await Promise.allSettled(
        SATELLITE_LAYERS.map((layer) =>
          fetchLayerAvailability(layer, { force: false, signal: ctrl.signal })
        )
      );
      if (!active) return;

      setLayerAvailability((prev) => {
        const next = { ...prev };
        results.forEach((res, idx) => {
          if (res.status === "fulfilled") {
            next[SATELLITE_LAYERS[idx].id] = res.value;
          }
        });
        return next;
      });
    };

    refreshAll();

    const timer = setInterval(() => {
      if (!document.hidden) {
        refreshAll();
      }
    }, 60 * 1000);

    return () => {
      active = false;
      ctrl.abort();
      clearInterval(timer);
    };
  }, []);

  // Snap to latest available observation date automatically until the user manually picks a date
  useEffect(() => {
    if (userPickedDate) return;
    const primary = activeSatelliteLayers[0];
    if (!primary) return;
    const latest = layerAvailability[primary.id]?.latestDate;
    if (latest && latest !== observationDate) {
      setObservationDate(latest);
    }
  }, [activeSatelliteLayers, layerAvailability, userPickedDate, observationDate]);

  // Phase 3: fetch Weather & GloFAS hydrology when selected location changes (debounced + cancellable)
  const loadEnvironmental = useCallback(async (loc, force = false) => {
    if (!loc) return;
    if (envAbortRef.current) {
      envAbortRef.current.abort();
    }
    const ctrl = new AbortController();
    envAbortRef.current = ctrl;

    setEnvLoading(true);
    setEnvError("");

    try {
      const data = await fetchEnvironmentalData(loc.lat, loc.lon, {
        force,
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted) return;
      setEnvData(data);
      setCountdownMs(Math.max(0, (data.nextRefreshAtMs || Date.now() + WEATHER_REFRESH_MS) - Date.now()));
      if (data.isStale && (data.weatherError || data.floodError)) {
        setEnvError(data.weatherError || data.floodError);
      }
    } catch (err) {
      if (err.name === "AbortError") return;
      setEnvError(err.message || "Unable to fetch environmental telemetry.");
    } finally {
      if (envAbortRef.current === ctrl) {
        setEnvLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!selected) {
      if (envAbortRef.current) envAbortRef.current.abort();
      setEnvData(null);
      setEnvError("");
      setEnvLoading(false);
      return undefined;
    }

    setEnvLoading(true);
    setEnvError("");
    const timer = setTimeout(() => {
      loadEnvironmental(selected, false);
    }, 180);

    return () => {
      clearTimeout(timer);
      if (envAbortRef.current) envAbortRef.current.abort();
    };
  }, [selected, loadEnvironmental]);

  // Countdown & automatic 15-minute refresh (paused when tab is inactive)
  useEffect(() => {
    if (!selected) return undefined;

    const tick = () => {
      if (document.hidden) return;
      const targetMs = envData?.nextRefreshAtMs;
      if (!targetMs) return;
      const rem = targetMs - Date.now();
      setCountdownMs(Math.max(0, rem));
      if (rem <= 0 && !envLoading) {
        loadEnvironmental(selected, true);
      }
    };

    tick();
    const interval = setInterval(tick, 1000);
    const onVis = () => {
      if (!document.hidden) tick();
    };
    document.addEventListener("visibilitychange", onVis);

    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [selected, envData?.nextRefreshAtMs, envLoading, loadEnvironmental]);

  const localResults = useMemo(
    () => searchLocalLocations(query, countries, stations, 10),
    [query, countries, stations]
  );

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 3 || localResults.length >= 4) {
      setRemoteHits([]);
      setSearchingRemote(false);
      return undefined;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setSearchingRemote(true);
      const hits = await searchRemoteGeocoder(trimmed, ctrl.signal);
      if (!ctrl.signal.aborted) {
        setRemoteHits(hits);
        setSearchingRemote(false);
      }
    }, 320);

    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [query, localResults.length]);

  const combinedResults = useMemo(() => {
    const seen = new Set(localResults.map((x) => `${x.name.toLowerCase()}|${x.country.toLowerCase()}`));
    const extra = remoteHits.filter((x) => !seen.has(`${x.name.toLowerCase()}|${x.country.toLowerCase()}`));
    return [...localResults, ...extra].slice(0, 10);
  }, [localResults, remoteHits]);

  const handleChooseLocation = (loc) => {
    setSelected(loc);
    setDropdownOpen(false);
    setQuery(`${loc.name}${loc.country && loc.country !== loc.name ? `, ${loc.country}` : ""}`);
    const zoomDist = loc.kind === "Country" ? 2.15 : 1.72;
    globeRef.current?.flyTo(loc.lat, loc.lon, zoomDist, 750);
  };

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    if (combinedResults.length > 0) {
      handleChooseLocation(combinedResults[0]);
    }
  };

  const toggleLayer = (layer) => {
    if (!layer.implemented) return;
    setLayers((prev) => ({ ...prev, [layer.id]: !prev[layer.id] }));
  };

  const handleLatestClick = () => {
    const candidates = activeSatelliteLayers
      .map((l) => layerAvailability[l.id]?.latestDate)
      .filter(Boolean)
      .sort();
    const chosen = candidates.length ? candidates[0] : shiftIsoDate(todayUtcIso(), -1);
    setUserPickedDate(false);
    setObservationDate(chosen);
  };

  const matchedStation = selected?.station || stations.find((s) => s.name === selected?.name);

  const statusSummary = useMemo(() => {
    let loadingCount = 0;
    let totalTiles = 0;
    let loadedTiles = 0;
    let latestFetch = "";
    const warnings = [];

    for (const layer of activeSatelliteLayers) {
      const avail = layerAvailability[layer.id];
      const st = tileStatus[layer.id];
      if (avail?.status === "error") {
        warnings.push({ layer, kind: "error", message: avail.error });
      }
      if (layer.minDate && observationDate < layer.minDate) {
        warnings.push({
          layer,
          kind: "unavailable",
          message: `${layer.name} archive begins ${layer.minDate}; no observation on ${observationDate}.`,
          jumpDate: avail?.latestDate,
        });
      } else if (avail?.latestDate && observationDate > avail.latestDate) {
        warnings.push({
          layer,
          kind: "stale",
          message: `${layer.name} latest observation is ${avail.latestDate} (${layer.latencyLabel}); unavailable for ${observationDate}.`,
          jumpDate: avail.latestDate,
        });
      } else if (st?.status === "unavailable" || st?.status === "error") {
        warnings.push({
          layer,
          kind: st.status,
          message: st.error || `${layer.name} imagery unavailable for ${observationDate}.`,
          jumpDate: avail?.latestDate,
        });
      }

      if (st) {
        totalTiles += st.total || 0;
        loadedTiles += st.loaded || 0;
        if (st.status === "loading") loadingCount += 1;
        if (st.fetchedAt && st.fetchedAt > latestFetch) latestFetch = st.fetchedAt;
      }
      if (!latestFetch && avail?.fetchedAt) latestFetch = avail.fetchedAt;
    }

    return { loadingCount, totalTiles, loadedTiles, latestFetch, warnings };
  }, [activeSatelliteLayers, layerAvailability, tileStatus, observationDate]);

  const matchedEnv =
    selected &&
    envData &&
    Math.abs(envData.requestedLat - selected.lat) < 0.001 &&
    Math.abs(envData.requestedLon - selected.lon) < 0.001
      ? envData
      : null;

  const weather = matchedEnv?.weather;
  const flood = matchedEnv?.flood;

  let envBadge = { label: "IDLE", cls: "off" };
  if (envLoading || (selected && !matchedEnv && !envError)) {
    envBadge = { label: "SYNCING", cls: "planned" };
  } else if (envError && !matchedEnv) {
    envBadge = { label: "UNAVAILABLE", cls: "warn" };
  } else if (matchedEnv?.isStale) {
    envBadge = { label: "STALE CACHE", cls: "warn" };
  } else if (matchedEnv?.fromCache) {
    envBadge = { label: "CACHED", cls: "planned" };
  } else if (matchedEnv) {
    envBadge = { label: "VERIFIED", cls: "active" };
  }

  return (
    <div id="global-intelligence" className="global-intel-shell">
      <div className="global-intel-grid">
        <section className="globe-stage-panel">
          <div className="globe-toolbar">
            <div>
              <div className="eyebrow">PHASE 3 // SATELLITE + GLOBAL WEATHER &amp; FLOOD TELEMETRY</div>
              <h2>Interactive 3D Earth Observatory</h2>
            </div>

            <form className="globe-search-form" onSubmit={handleSearchSubmit}>
              <div className="globe-search-wrap">
                <input
                  type="search"
                  value={query}
                  placeholder="Search country, global city, or river station..."
                  aria-label="Search country or city"
                  onFocus={() => setDropdownOpen(true)}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setDropdownOpen(true);
                  }}
                />
                {dropdownOpen && query.trim().length > 0 && (
                  <div className="globe-search-results" role="listbox">
                    {combinedResults.map((item) => (
                      <button
                        type="button"
                        key={item.id}
                        className="globe-search-item"
                        onClick={() => handleChooseLocation(item)}
                      >
                        <div>
                          <strong>{item.name}</strong>
                          <small>{item.country}</small>
                        </div>
                        <span className="globe-kind-pill">{item.kind}</span>
                      </button>
                    ))}
                    {combinedResults.length === 0 && (
                      <div className="globe-search-empty">
                        {searchingRemote ? "Searching global index..." : "No matching country or city found."}
                      </div>
                    )}
                  </div>
                )}
              </div>
              <button type="submit" className="globe-search-btn">Locate</button>
            </form>
          </div>

          <div className="gibs-date-bar">
            <label className="gibs-date-field">
              <span>Satellite Observation Date (UTC)</span>
              <input
                type="date"
                value={observationDate}
                min="2020-01-01"
                max={todayUtcIso()}
                aria-label="Satellite observation date"
                onChange={(e) => {
                  if (e.target.value) {
                    setUserPickedDate(true);
                    setObservationDate(e.target.value);
                  }
                }}
              />
            </label>
            <button type="button" className="gibs-latest-btn" onClick={handleLatestClick}>
              Latest available imagery
            </button>
            <div className="gibs-meta-timestamps">
              <span>Sat Obs: <strong>{observationDate}</strong></span>
              <span>Sat Fetched: <strong>{formatUtcTimestamp(statusSummary.latestFetch)}</strong></span>
            </div>
          </div>

          {statusSummary.warnings.length > 0 && (
            <div className="gibs-alert-stack" role="status">
              {statusSummary.warnings.map((w) => (
                <div key={w.layer.id} className={`gibs-alert gibs-alert-${w.kind}`}>
                  <span>{w.message}</span>
                  {w.jumpDate && w.jumpDate !== observationDate && (
                    <button
                      type="button"
                      onClick={() => {
                        setUserPickedDate(true);
                        setObservationDate(w.jumpDate);
                      }}
                    >
                      Use {w.jumpDate}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="globe-viewport">
            <GlobalEarth
              ref={globeRef}
              stations={stations}
              layers={layers}
              opacities={opacities}
              observationDate={observationDate}
              layerAvailability={layerAvailability}
              selectedLocation={selected}
              onCountriesReady={setCountries}
              onSelectLocation={(loc) => {
                setSelected(loc);
                setDropdownOpen(false);
              }}
              onHoverCoord={setHoverCoord}
              onTileStatusChange={setTileStatus}
            />

            <div className="globe-hud-controls" aria-label="Globe camera controls">
              <button type="button" title="Zoom in" onClick={() => globeRef.current?.zoomBy(0.82)}>+</button>
              <button type="button" title="Zoom out" onClick={() => globeRef.current?.zoomBy(1.22)}>−</button>
              <button type="button" title="Reset camera view" onClick={() => globeRef.current?.resetView()}>Reset</button>
              <button type="button" title="Toggle fullscreen" onClick={() => globeRef.current?.toggleFullscreen()}>Fullscreen</button>
            </div>

            {statusSummary.loadingCount > 0 && (
              <div className="globe-hud-loading">
                Loading NASA GIBS tiles ({statusSummary.loadedTiles}/{statusSummary.totalTiles})…
              </div>
            )}

            <div className="globe-hud-readout">
              <span>
                {hoverCoord
                  ? `Cursor: ${formatCoord(hoverCoord.lat, hoverCoord.lon)}`
                  : selected
                    ? `Selected: ${formatCoord(selected.lat, selected.lon)}`
                    : "Drag to rotate · Scroll to zoom · Right-drag to pan · Click Earth to inspect"}
              </span>
            </div>
          </div>

          <div className="globe-station-strip">
            {stations.map((st) => (
              <button
                key={st.id}
                type="button"
                className={`globe-station-chip ${selected?.station?.id === st.id ? "active" : ""}`}
                onClick={() => {
                  const loc = {
                    kind: "River Station",
                    name: st.name,
                    country: `${st.river} Basin, India`,
                    lat: st.lat,
                    lon: st.lon,
                    station: st,
                  };
                  setSelected(loc);
                  globeRef.current?.flyTo(st.lat, st.lon, 1.78, 750);
                }}
              >
                <span className="dot" style={{ background: COLOR[st.latest?.risk_level] || "#8fa3bb" }} />
                <span>{st.name}</span>
              </button>
            ))}
          </div>
        </section>

        <aside className="globe-sidebar">
          <section>
            <div className="eyebrow">SPATIAL INSPECTOR</div>
            <h2>Selected Location</h2>
            {selected ? (
              <div className="location-card">
                <div className="location-kind">{selected.kind}</div>
                <h3>{selected.name}</h3>
                {selected.country && selected.country !== selected.name && (
                  <p className="small" style={{ marginTop: 0 }}>{selected.country}</p>
                )}
                <div className="coord-grid">
                  <div>
                    <span>LATITUDE</span>
                    <strong>{selected.lat.toFixed(4)}°</strong>
                  </div>
                  <div>
                    <span>LONGITUDE</span>
                    <strong>{selected.lon.toFixed(4)}°</strong>
                  </div>
                </div>
                <p className="small">WGS84: {formatCoord(selected.lat, selected.lon)}</p>

                {/* Live Weather & GloFAS Quick Snapshot inside Spatial Inspector */}
                <div className="inspector-env-summary">
                  <div className="inspector-env-head">
                    <span className="eyebrow" style={{ marginBottom: 0 }}>WEATHER &amp; HYDROLOGY</span>
                    <span className={`layer-pill ${envBadge.cls}`}>{envBadge.label}</span>
                  </div>
                  {envLoading && !matchedEnv && (
                    <p className="small">Fetching Open-Meteo Weather &amp; GloFAS discharge…</p>
                  )}
                  {weather && (
                    <div className="inspector-kv-grid">
                      <div>
                        <span>Temp / RH</span>
                        <strong>
                          {fmtVal(weather.current.temperature, weather.units.temperature)} · {fmtVal(weather.current.humidity, weather.units.humidity, 0)}
                        </strong>
                      </div>
                      <div>
                        <span>Precip / Wind</span>
                        <strong>
                          {fmtVal(weather.current.precipitation, weather.units.precipitation)} · {fmtVal(weather.current.windSpeed, weather.units.windSpeed)}
                        </strong>
                      </div>
                    </div>
                  )}
                  {flood && (
                    <div className="inspector-kv-grid">
                      <div>
                        <span>GloFAS Flow</span>
                        <strong>
                          {flood.coverage === "unsupported"
                            ? "No river grid"
                            : fmtVal(flood.currentDischarge, flood.unit, 2)}
                        </strong>
                      </div>
                      <div>
                        <span>7-Day Peak</span>
                        <strong>
                          {flood.coverage === "unsupported"
                            ? "—"
                            : fmtVal(flood.forecastPeak, flood.unit, 2)}
                        </strong>
                      </div>
                    </div>
                  )}
                  {flood?.gridQuality === "uncertain_offset" && (
                    <div className="glofas-uncertainty-flag" style={{ marginTop: 8 }}>
                      <strong>Uncertain River Grid Match:</strong>{" "}
                      {flood.uncertaintyReason}
                    </div>
                  )}
                  {envError && <p className="small env-error-text">{envError}</p>}
                </div>

                {activeSatelliteLayers.length > 0 && (
                  <div className="sat-obs-meta">
                    <div className="eyebrow" style={{ marginBottom: 6 }}>SATELLITE OBSERVATION METADATA</div>
                    {activeSatelliteLayers.map((layer) => {
                      const st = tileStatus[layer.id];
                      const avail = layerAvailability[layer.id];
                      const z = st?.zoom || 2;
                      const tCoord = latLonToTile(selected.lat, selected.lon, z);
                      const statusLabel = st?.status === "ok"
                        ? "Loaded"
                        : st?.status === "loading"
                          ? "Loading…"
                          : st?.status === "unavailable"
                            ? "Unavailable"
                            : st?.status === "error"
                              ? "Network Error"
                              : "Ready";
                      return (
                        <div key={layer.id} className="sat-meta-row">
                          <div>
                            <strong>{layer.name}</strong>
                            <small>
                              {layer.source} · {layer.latencyLabel} · Tile z{tCoord.z}/{tCoord.row}/{tCoord.col}
                            </small>
                            <small>
                              Sat Obs: {observationDate} · Latest published: {avail?.latestDate || "Checking…"}
                            </small>
                          </div>
                          <span className={`layer-pill ${st?.status === "ok" ? "active" : "planned"}`}>
                            {statusLabel}
                          </span>
                        </div>
                      );
                    })}
                    <p className="small" style={{ marginBottom: 0 }}>
                      Satellite imagery uses daily orbital observation dates (separate from 15-minute current weather timestamps).
                    </p>
                  </div>
                )}

                {matchedStation && (
                  <div className="station-telemetry-box">
                    <div className="eyebrow" style={{ marginBottom: 4 }}>HISTORICAL V2 PROTOTYPE (2024 CSV)</div>
                    <div className="telemetry-row">
                      <span>River Basin</span>
                      <strong>{matchedStation.river}</strong>
                    </div>
                    <div className="telemetry-row">
                      <span>V2 Risk Classification</span>
                      <span
                        className="badge"
                        style={{ background: COLOR[matchedStation.latest?.risk_level] || "#8fa3bb" }}
                      >
                        {matchedStation.latest?.risk_level || "NO DATA"}
                      </span>
                    </div>
                    <div className="telemetry-row">
                      <span>Historical V2 Forecast</span>
                      <strong>
                        {matchedStation.latest
                          ? `${Math.round(matchedStation.latest.predicted_discharge).toLocaleString()} m³/s`
                          : "—"}
                      </strong>
                    </div>
                    <div className="telemetry-row">
                      <span>Flood Threshold (P95)</span>
                      <strong>{Math.round(matchedStation.danger_level).toLocaleString()} m³/s</strong>
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenStationInDashboard(matchedStation.id)}
                    >
                      Inspect in Regional Dashboard
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <p className="small">
                Click any point on the 3D globe, pick one of the six monitored river stations, or search a country/city to inspect satellite observations, live weather, and GloFAS river discharge.
              </p>
            )}
          </section>

          <section>
            <div className="eyebrow">NASA GIBS &amp; VECTOR LAYERS</div>
            <h2>Satellite &amp; Earth Layers</h2>
            <p className="small">Public NASA GIBS WMTS EPSG:4326 products loaded on demand by camera view.</p>
            <div className="layer-list">
              {GLOBE_LAYERS.map((layer) => {
                const active = Boolean(layers[layer.id]);
                const avail = layerAvailability[layer.id];
                const st = tileStatus[layer.id];
                const opacity = opacities[layer.id] ?? layer.defaultOpacity ?? 0.85;

                let pillText = "OFF";
                let pillClass = "off";
                if (active) {
                  if (layer.isVector) {
                    pillText = "ACTIVE";
                    pillClass = "active";
                  } else if (st?.status === "unavailable") {
                    pillText = "UNAVAILABLE";
                    pillClass = "warn";
                  } else if (st?.status === "error") {
                    pillText = "ERROR";
                    pillClass = "warn";
                  } else if (st?.status === "loading") {
                    pillText = "SYNCING";
                    pillClass = "planned";
                  } else if (avail?.latestDate && observationDate > avail.latestDate) {
                    pillText = "STALE";
                    pillClass = "warn";
                  } else {
                    pillText = "ACTIVE";
                    pillClass = "active";
                  }
                }

                return (
                  <div key={layer.id} className="layer-item implemented">
                    <label className="layer-toggle">
                      <input
                        type="checkbox"
                        checked={active}
                        onChange={() => toggleLayer(layer)}
                      />
                      <div>
                        <strong>{layer.name}</strong>
                        <small>
                          {layer.source}
                          {layer.cadence ? ` · ${layer.cadence}` : ""}
                          {avail?.latestDate ? ` · Latest: ${avail.latestDate}` : ""}
                        </small>
                      </div>
                      <span className={`layer-pill ${pillClass}`}>{pillText}</span>
                    </label>

                    {active && !layer.isVector && (
                      <div className="layer-controls">
                        <label className="opacity-row">
                          <span>Opacity ({Math.round(opacity * 100)}%)</span>
                          <input
                            type="range"
                            min="0.1"
                            max="1"
                            step="0.05"
                            value={opacity}
                            aria-label={`${layer.name} opacity`}
                            onChange={(e) =>
                              setOpacities((prev) => ({
                                ...prev,
                                [layer.id]: Number(e.target.value),
                              }))
                            }
                          />
                        </label>

                        {layer.legend && (
                          <div className="layer-legend">
                            <div className="legend-header">
                              <span>{layer.legend.title}</span>
                              <span>{layer.legend.units}</span>
                            </div>
                            {layer.legend.type === "gradient" ? (
                              <>
                                <div className="legend-bar" style={{ background: layer.legend.gradient }} />
                                <div className="legend-ticks">
                                  {layer.legend.ticks.map((t) => (
                                    <span key={t}>{t}</span>
                                  ))}
                                </div>
                              </>
                            ) : (
                              <div className="legend-chips">
                                {layer.legend.items.map((item) => (
                                  <span key={item.label} className="legend-chip">
                                    <i style={{ background: item.color }} />
                                    {item.label}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        </aside>
      </div>

      {/* Phase 3: Full Environmental & Hydrological Telemetry Deck */}
      <section className="env-telemetry-deck" aria-live="polite">
        <div className="env-deck-header">
          <div>
            <div className="eyebrow">PHASE 3 // NEAR-REAL-TIME ENVIRONMENTAL &amp; HYDROLOGICAL MONITORING</div>
            <h2>
              {selected
                ? `${selected.name} — Atmospheric & GloFAS River Telemetry`
                : "Global Weather & River Monitoring"}
            </h2>
          </div>

          {selected && (
            <div className="env-refresh-controls">
              <span className={`layer-pill ${envBadge.cls}`}>{envBadge.label}</span>
              <div className="env-timestamps">
                <span>Weather valid: <strong>{weather?.observationTime || "—"}</strong></span>
                <span>Fetched: <strong>{formatUtcTimestamp(matchedEnv?.fetchedAt)}</strong></span>
                <span>Next refresh: <strong>{formatCountdown(countdownMs)}</strong></span>
              </div>
              <button
                type="button"
                className="env-refresh-btn"
                disabled={envLoading}
                onClick={() => loadEnvironmental(selected, true)}
              >
                {envLoading ? "Refreshing…" : "Refresh now"}
              </button>
            </div>
          )}
        </div>

        {!selected && (
          <p className="small">
            Select any location on the 3D Earth, search a global city or country, or choose a river station above to load Open-Meteo current weather (15-min model interval), 14-day precipitation history, 7-day forecast, and GloFAS v4 daily river discharge estimates.
          </p>
        )}

        {selected && envError && (
          <div className="gibs-alert gibs-alert-error" style={{ marginBottom: 14 }}>
            <span>
              {matchedEnv?.isStale
                ? `Refresh failed (${envError}). Showing cached observations from ${formatUtcTimestamp(matchedEnv.fetchedAt)}.`
                : `Environmental data unavailable: ${envError}`}
            </span>
          </div>
        )}

        {selected && matchedEnv && (
          <>
            <div className="env-top-grid">
              <article className="env-panel">
                <div className="env-panel-head">
                  <h3>Current Weather Conditions</h3>
                  <small>{weather?.source || "Open-Meteo Weather"} · 15-min update cadence</small>
                </div>
                {weather ? (
                  <>
                    <div className="env-metrics-grid">
                      <div className="env-metric">
                        <span>TEMPERATURE</span>
                        <strong>{fmtVal(weather.current.temperature, weather.units.temperature)}</strong>
                      </div>
                      <div className="env-metric">
                        <span>RELATIVE HUMIDITY</span>
                        <strong>{fmtVal(weather.current.humidity, weather.units.humidity, 0)}</strong>
                      </div>
                      <div className="env-metric">
                        <span>PRECIPITATION</span>
                        <strong>{fmtVal(weather.current.precipitation, weather.units.precipitation)}</strong>
                      </div>
                      <div className="env-metric">
                        <span>RAINFALL</span>
                        <strong>{fmtVal(weather.current.rain, weather.units.rain)}</strong>
                      </div>
                      <div className="env-metric">
                        <span>SURFACE PRESSURE</span>
                        <strong>{fmtVal(weather.current.pressure, weather.units.pressure)}</strong>
                      </div>
                      <div className="env-metric">
                        <span>WIND</span>
                        <strong>
                          {fmtVal(weather.current.windSpeed, weather.units.windSpeed)}{" "}
                          {compassDirection(weather.current.windDirection)} ({fmtVal(weather.current.windDirection, weather.units.windDirection, 0)})
                        </strong>
                      </div>
                      <div className="env-metric">
                        <span>CLOUD COVER</span>
                        <strong>{fmtVal(weather.current.cloudCover, weather.units.cloudCover, 0)}</strong>
                      </div>
                      <div className="env-metric">
                        <span>WEATHER GRID CELL</span>
                        <strong>
                          {weather.gridLat.toFixed(2)}°, {weather.gridLon.toFixed(2)}° ({weather.gridDistanceKm.toFixed(1)} km)
                        </strong>
                      </div>
                    </div>
                  </>
                ) : (
                  <p className="small">Current weather data unavailable for this request.</p>
                )}
              </article>

              <article className="env-panel">
                <div className="env-panel-head">
                  <h3>Global River Hydrology (GloFAS v4)</h3>
                  <small>{flood?.source || "Open-Meteo Global Flood"} · Daily model update</small>
                </div>
                {flood ? (
                  <>
                    <div className="env-metrics-grid env-hydro-grid">
                      <div className="env-metric">
                        <span>CURRENT DAY ESTIMATE</span>
                        <strong>
                          {flood.coverage === "unsupported"
                            ? "No coverage"
                            : fmtVal(flood.currentDischarge, flood.unit, 2)}
                        </strong>
                      </div>
                      <div className="env-metric">
                        <span>7-DAY FORECAST PEAK</span>
                        <strong>
                          {flood.coverage === "unsupported"
                            ? "—"
                            : fmtVal(flood.forecastPeak, flood.unit, 2)}
                        </strong>
                      </div>
                      <div className="env-metric">
                        <span>RIVER COVERAGE</span>
                        <strong>
                          {flood.coverage === "active"
                            ? "Active GloFAS Basin"
                            : flood.coverage === "dry"
                              ? "Dry / Arid Grid (0 m³/s)"
                              : "Unsupported (Ocean / Non-River)"}
                        </strong>
                      </div>
                      <div className="env-metric">
                        <span>MATCHED RIVER GRID</span>
                        <strong>
                          {flood.gridLat.toFixed(3)}°, {flood.gridLon.toFixed(3)}° ({flood.gridDistanceKm.toFixed(1)} km offset)
                        </strong>
                      </div>
                    </div>
                    <p className="small" style={{ marginTop: 10, marginBottom: 0 }}>
                      {flood.coverageNote} GloFAS estimates represent modeled hydrological grids rather than physical river gauges, and DelugeCorp V2 LSTM/RF models are not applied to unvalidated global locations.
                    </p>
                    {flood.gridQuality === "uncertain_offset" && flood.nearbyMainstem && (
                      <div className="glofas-uncertainty-flag" style={{ marginTop: 10 }}>
                        <strong>Data Quality Flag — Uncertain River Grid Alignment:</strong>{" "}
                        Requested coordinate ({selected.lat.toFixed(3)}°, {selected.lon.toFixed(3)}°) snapped to a low-flow/urban GloFAS cell rather than the nearby river mainstem. Nearest active mainstem cell at{" "}
                        <code>
                          {flood.nearbyMainstem.gridLat.toFixed(3)}°, {flood.nearbyMainstem.gridLon.toFixed(3)}°
                        </code>{" "}
                        ({flood.nearbyMainstem.distanceKm.toFixed(1)} km away) estimates{" "}
                        <strong>{flood.nearbyMainstem.latestDischarge.toFixed(1)} m³/s</strong> current /{" "}
                        <strong>{flood.nearbyMainstem.peakDischarge.toFixed(1)} m³/s</strong> 14d peak. Original V2 thresholds remain unmodified.
                      </div>
                    )}
                  </>
                ) : (
                  <p className="small">GloFAS hydrological data unavailable for this request.</p>
                )}
              </article>
            </div>

            <div className="env-charts-grid">
              <article className="env-panel">
                <div className="env-panel-head">
                  <h3>Recent 14-Day Rainfall</h3>
                  <small>Historical / recent analysis (mm/day)</small>
                </div>
                <RecentRainfallChart history={weather?.history} />
              </article>

              <article className="env-panel">
                <div className="env-panel-head">
                  <h3>Upcoming 7-Day Weather Forecast</h3>
                  <small>Open-Meteo daily precipitation (mm) &amp; temperature (°C)</small>
                </div>
                <ForecastWeatherChart forecast={weather?.forecast} />
              </article>

              <article className="env-panel env-chart-wide">
                <div className="env-panel-head">
                  <h3>River Discharge — 14-Day History &amp; 7-Day Forecast</h3>
                  <small>GloFAS v4 modeled discharge ({flood?.unit || "m³/s"}) · Historical solid blue vs Forecast dashed gold</small>
                </div>
                <RiverDischargeChart flood={flood} />
              </article>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
