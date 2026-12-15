import { useEffect, useMemo, useRef, useState } from "react";
import GlobalEarth from "./components/GlobalEarth";
import { formatCoord } from "./globe/geoUtils";
import { searchLocalLocations, searchRemoteGeocoder } from "./globe/globalCities";
import { createInitialLayerState, GLOBE_LAYERS } from "./globe/layerRegistry";

const COLOR = { LOW: "#3fb27f", MEDIUM: "#e8b73a", HIGH: "#e5484d" };

export default function GlobalIntelligence({ stations, onOpenStationInDashboard }) {
  const globeRef = useRef(null);
  const [countries, setCountries] = useState([]);
  const [layers, setLayers] = useState(createInitialLayerState);
  const [selected, setSelected] = useState(null);
  const [hoverCoord, setHoverCoord] = useState(null);
  const [query, setQuery] = useState("");
  const [remoteHits, setRemoteHits] = useState([]);
  const [searchingRemote, setSearchingRemote] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);

  const localResults = useMemo(
    () => searchLocalLocations(query, countries, stations, 10),
    [query, countries, stations]
  );

  // Optional free Open-Meteo geocoder fallback when local index has few hits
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

  const matchedStation = selected?.station || stations.find((s) => s.name === selected?.name);

  return (
    <div id="global-intelligence" className="global-intel-shell">
      <div className="global-intel-grid">
        <section className="globe-stage-panel">
          <div className="globe-toolbar">
            <div>
              <div className="eyebrow">PHASE 1 // GLOBAL SATELLITE INTELLIGENCE</div>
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

          <div className="globe-viewport">
            <GlobalEarth
              ref={globeRef}
              stations={stations}
              layers={layers}
              selectedLocation={selected}
              onCountriesReady={setCountries}
              onSelectLocation={(loc) => {
                setSelected(loc);
                setDropdownOpen(false);
              }}
              onHoverCoord={setHoverCoord}
            />

            <div className="globe-hud-controls" aria-label="Globe camera controls">
              <button type="button" title="Zoom in" onClick={() => globeRef.current?.zoomBy(0.82)}>+</button>
              <button type="button" title="Zoom out" onClick={() => globeRef.current?.zoomBy(1.22)}>−</button>
              <button type="button" title="Reset camera view" onClick={() => globeRef.current?.resetView()}>Reset</button>
              <button type="button" title="Toggle fullscreen" onClick={() => globeRef.current?.toggleFullscreen()}>Fullscreen</button>
            </div>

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

                {matchedStation ? (
                  <div className="station-telemetry-box">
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
                      <span>3-Day Forecast</span>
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
                ) : (
                  <p className="small">
                    Phase 1 spatial selection active. Satellite rainfall, soil moisture, and flood extent overlays for global coordinates are scheduled for Phase 2.
                  </p>
                )}
              </div>
            ) : (
              <p className="small">
                Click any point on the 3D globe, pick one of the six monitored river stations, or search a country/city to inspect its coordinates.
              </p>
            )}
          </section>

          <section>
            <div className="eyebrow">MODULAR ARCHITECTURE</div>
            <h2>Earth &amp; Satellite Layers</h2>
            <p className="small">Active vector/station layers and planned Phase 2 satellite ingestion slots.</p>
            <div className="layer-list">
              {GLOBE_LAYERS.map((layer) => {
                const active = Boolean(layers[layer.id]);
                return (
                  <div
                    key={layer.id}
                    className={`layer-item ${layer.implemented ? "implemented" : "planned"}`}
                  >
                    <label className="layer-toggle">
                      <input
                        type="checkbox"
                        checked={active}
                        disabled={!layer.implemented}
                        onChange={() => toggleLayer(layer)}
                      />
                      <div>
                        <strong>{layer.name}</strong>
                        <small>{layer.source}</small>
                      </div>
                      <span className={`layer-pill ${layer.implemented ? "active" : "planned"}`}>
                        {layer.implemented ? "ACTIVE" : `PHASE ${layer.phase}`}
                      </span>
                    </label>
                  </div>
                );
              })}
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
