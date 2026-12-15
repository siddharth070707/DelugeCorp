import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  Bar,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { fetchEnvironmentalData } from "./globe/environmentalClient";
import { analyzeFloodClassificationAtCoord } from "./globe/floodAnalysis";
import { formatCoord } from "./globe/geoUtils";
import { fetchLayerAvailability, shiftIsoDate, todayUtcIso } from "./globe/gibsClient";
import {
  COVERAGE_STATUS,
  getRiverById,
  GLOBAL_RIVERS,
  V2_DATASET_AUDIT,
  V4_FEASIBILITY_PLAN,
} from "./globe/globalRivers";
import { GLOBE_LAYERS } from "./globe/layerRegistry";
import { evaluateLiveStationInference } from "./globe/liveInference";

const RISK_COLOR = { LOW: "#3fb27f", MEDIUM: "#e8b73a", HIGH: "#e5484d" };

const COVERAGE_BADGE = {
  [COVERAGE_STATUS.VALIDATED_V2]: {
    label: "V2 Validated (Experimental)",
    cls: "active",
  },
  [COVERAGE_STATUS.AUDIT_BLOCKED_V2]: {
    label: "V2 Blocked · Off-Channel Audit",
    cls: "stale",
  },
  [COVERAGE_STATUS.MONITORING_ONLY]: {
    label: "Environmental Monitoring Only",
    cls: "planned",
  },
};

function fmtNum(v, unit = "", digits = 1) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const txt = digits === 0 ? Math.round(v).toLocaleString() : v.toFixed(digits);
  return unit ? `${txt} ${unit}` : txt;
}

export default function AiIntelligence() {
  const [continentFilter, setContinentFilter] = useState("All");
  const [selectedId, setSelectedId] = useState(GLOBAL_RIVERS[0].id);

  const [envRecord, setEnvRecord] = useState(null);
  const [envLoading, setEnvLoading] = useState(false);
  const [envError, setEnvError] = useState("");

  const [inference, setInference] = useState(null);
  const [inferenceLoading, setInferenceLoading] = useState(false);

  const [satContext, setSatContext] = useState(null);
  const [satMeta, setSatMeta] = useState(null);
  const [satLoading, setSatLoading] = useState(false);
  const [satError, setSatError] = useState("");

  const [comparisonData, setComparisonData] = useState(null);

  const floodLayer = useMemo(() => GLOBE_LAYERS.find((l) => l.id === "flood_extent"), []);
  const smapLayer = useMemo(() => GLOBE_LAYERS.find((l) => l.id === "smap_soil_moisture"), []);

  const continents = useMemo(() => {
    const uniq = Array.from(new Set(GLOBAL_RIVERS.map((r) => r.continent)));
    return ["All", ...uniq];
  }, []);

  const visibleRivers = useMemo(
    () =>
      continentFilter === "All"
        ? GLOBAL_RIVERS
        : GLOBAL_RIVERS.filter((r) => r.continent === continentFilter),
    [continentFilter]
  );

  const selectedRiver = useMemo(() => getRiverById(selectedId), [selectedId]);

  useEffect(() => {
    fetch(`${import.meta.env.BASE_URL}model-comparison.json`)
      .then((r) => (r.ok ? r.json() : null))
      .then(setComparisonData)
      .catch(() => {});
  }, []);

  const loadStationIntelligence = useCallback(
    async (river, force = false, signal) => {
      setEnvLoading(true);
      setInferenceLoading(true);
      setSatLoading(true);
      setEnvError("");
      setSatError("");

      // 1. Fetch live Open-Meteo Weather & GloFAS v4 Discharge on demand
      let fetchedEnv = null;
      try {
        fetchedEnv = await fetchEnvironmentalData(river.lat, river.lon, { force, signal });
        if (!signal?.aborted) {
          setEnvRecord(fetchedEnv);
          setEnvLoading(false);
        }
      } catch (err) {
        if (err.name === "AbortError") return;
        setEnvRecord(null);
        setEnvError(err.message || "Failed to fetch live environmental inputs.");
        setEnvLoading(false);
      }

      // 2. Run gated browser-side V2 AI inference (strictly refused unless validated)
      try {
        const res = await evaluateLiveStationInference(river, fetchedEnv);
        if (!signal?.aborted) {
          setInference(res);
          setInferenceLoading(false);
        }
      } catch (err) {
        if (err.name === "AbortError") return;
        setInference({
          eligible: false,
          status: "error",
          reason: err.message || "Browser ML inference error.",
        });
        setInferenceLoading(false);
      }

      // 3. Contextual Satellite Surface Water + SMAP availability (never fed into V2 inputs)
      if (floodLayer) {
        try {
          const [floodAvail, smapAvail] = await Promise.all([
            fetchLayerAvailability(floodLayer, { signal }),
            smapLayer ? fetchLayerAvailability(smapLayer, { signal }) : Promise.resolve(null),
          ]);
          const obsDate = floodAvail?.latestDate || shiftIsoDate(todayUtcIso(), -2);
          const cls = await analyzeFloodClassificationAtCoord({
            layer: floodLayer,
            dateStr: obsDate,
            lat: river.lat,
            lon: river.lon,
            boxHalfDeg: 1.0,
            signal,
          });
          if (!signal?.aborted) {
            setSatContext(cls);
            setSatMeta({
              floodObsDate: obsDate,
              smapLatestDate: smapAvail?.latestDate || "Checking…",
            });
            setSatLoading(false);
          }
        } catch (err) {
          if (err.name === "AbortError") return;
          setSatContext(null);
          setSatError(err.message || "Contextual satellite tile unavailable.");
          setSatLoading(false);
        }
      } else {
        setSatLoading(false);
      }
    },
    [floodLayer, smapLayer]
  );

  useEffect(() => {
    const ctrl = new AbortController();
    loadStationIntelligence(selectedRiver, false, ctrl.signal);
    return () => ctrl.abort();
  }, [selectedRiver, loadStationIntelligence]);

  // Combined 14-day history + 7-day forecast chart comparing GloFAS with V2 experimental +72h marker
  const chartData = useMemo(() => {
    if (!envRecord?.flood?.series) return [];
    const rainMap = new Map();
    for (const r of envRecord.weather?.history || []) {
      rainMap.set(r.date, r.precipitation);
    }
    for (const r of envRecord.weather?.forecast || []) {
      if (!rainMap.has(r.date)) rainMap.set(r.date, r.precipitation);
    }
    const aiDate = inference?.glofasForecast72h?.date || envRecord.flood.series.find((x) => x.isForecast)?.date;
    return envRecord.flood.series.map((pt, idx) => ({
      date: pt.date,
      label: pt.label,
      precipitation: rainMap.get(pt.date) ?? null,
      glofasHist: pt.historical,
      glofasFc: pt.forecast,
      v2Forecast:
        inference?.eligible &&
        (pt.date === aiDate || (!aiDate && idx === envRecord.flood.series.length - 1))
          ? Math.round(inference.aiForecast72h.predictedDischarge * 100) / 100
          : null,
    }));
  }, [envRecord, inference]);

  const badge = COVERAGE_BADGE[selectedRiver.coverage];
  const counts = useMemo(() => {
    return {
      total: GLOBAL_RIVERS.length,
      validated: GLOBAL_RIVERS.filter((r) => r.coverage === COVERAGE_STATUS.VALIDATED_V2).length,
      blocked: GLOBAL_RIVERS.filter((r) => r.coverage === COVERAGE_STATUS.AUDIT_BLOCKED_V2).length,
      monitoring: GLOBAL_RIVERS.filter((r) => r.coverage === COVERAGE_STATUS.MONITORING_ONLY).length,
    };
  }, []);

  return (
    <div className="global-intel-shell ai-intel-shell">
      {/* Phase 5 Header & Global Coverage Metrics */}
      <section className="ai-header-card">
        <div className="flood-title-row">
          <div>
            <div className="eyebrow">PHASE 5 · RESPONSIBLE GLOBAL AI INTELLIGENCE</div>
            <h2>Global River Network, Live Model Gating &amp; V4 Expansion Audit</h2>
            <p className="small" style={{ marginBottom: 0 }}>
              On-demand hydrological &amp; weather feeds across {counts.total} verified river basins in 6 continents, strict validation-gated browser V2 LSTM/RF inference, and empirical GloFAS grid &amp; V4 feasibility auditing.
            </p>
          </div>
          <div className="flood-disclaimer-pill">
            Experimental V2 live inference: 2/{counts.total} stations validated
          </div>
        </div>

        <div className="ai-kpi-strip">
          <div className="env-metric">
            <span>VERIFIED RIVER REGISTRY</span>
            <strong>{counts.total} Stations (6 Continents)</strong>
          </div>
          <div className="env-metric">
            <span>V2 MAINSTEM VALIDATED</span>
            <strong style={{ color: "#3fb950" }}>{counts.validated} Stations (Ganga, Mahanadi)</strong>
          </div>
          <div className="env-metric">
            <span>V2 OFF-CHANNEL BLOCKED</span>
            <strong style={{ color: "#e8b73a" }}>{counts.blocked} India City-Grid CSVs</strong>
          </div>
          <div className="env-metric">
            <span>MONITORING ONLY (GLOBAL)</span>
            <strong style={{ color: "#58a6ff" }}>{counts.monitoring} International Basins</strong>
          </div>
        </div>
      </section>

      <div className="ai-workspace-grid">
        {/* Left column: 22-river selector grouped by continent & coverage status */}
        <aside className="ai-registry-col">
          <section>
            <div className="eyebrow">GLOBAL RIVER REGISTRY ({visibleRivers.length})</div>
            <h3>Select Basin Location</h3>

            <div className="ai-continent-filters">
              {continents.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`layer-pill-btn ${continentFilter === c ? "active" : ""}`}
                  onClick={() => setContinentFilter(c)}
                >
                  {c}
                </button>
              ))}
            </div>

            <div className="ai-river-list">
              {visibleRivers.map((r) => {
                const stBadge = COVERAGE_BADGE[r.coverage];
                return (
                  <button
                    key={r.id}
                    type="button"
                    className={`ai-river-item ${selectedId === r.id ? "selected" : ""}`}
                    onClick={() => setSelectedId(r.id)}
                  >
                    <div className="ai-river-head">
                      <strong>{r.name}</strong>
                      <span className={`layer-pill ${stBadge.cls}`}>
                        {r.coverage === COVERAGE_STATUS.VALIDATED_V2
                          ? "V2 AI"
                          : r.coverage === COVERAGE_STATUS.AUDIT_BLOCKED_V2
                            ? "Audit Blocked"
                            : "Monitoring Only"}
                      </span>
                    </div>
                    <small>
                      {r.country} ({r.continent}) · {r.lat.toFixed(2)}°, {r.lon.toFixed(2)}°
                    </small>
                  </button>
                );
              })}
            </div>
          </section>
        </aside>

        {/* Main column: Station Intelligence, Experimental AI vs GloFAS, Satellite Context, Dataset Audit */}
        <div className="ai-main-col">
          <section className="ai-detail-card">
            <div className="env-panel-head">
              <div>
                <div className="eyebrow">{selectedRiver.continent.toUpperCase()} · {selectedRiver.country.toUpperCase()}</div>
                <h3>{selectedRiver.name}</h3>
                <p className="small" style={{ margin: "2px 0 0 0" }}>
                  Verified River Coordinate: {formatCoord(selectedRiver.lat, selectedRiver.lon)} · GloFAS 0.05° Grid:{" "}
                  <code>{selectedRiver.verifiedGridLat.toFixed(3)}°, {selectedRiver.verifiedGridLon.toFixed(3)}°</code> · Regime: {selectedRiver.regime}
                </p>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span className={`layer-pill ${badge.cls}`}>{badge.label}</span>
                <button
                  type="button"
                  className="layer-pill-btn"
                  onClick={() => loadStationIntelligence(selectedRiver, true)}
                  disabled={envLoading}
                >
                  Refresh Live Feeds
                </button>
              </div>
            </div>

            <p className="small" style={{ marginTop: 4 }}>{selectedRiver.validationNote}</p>

            {envError && (
              <div className="gibs-alert gibs-alert-error">
                <span>{envError}</span>
              </div>
            )}

            {/* Gated Live Inference vs Environmental Monitoring Only */}
            {inferenceLoading && !inference && (
              <p className="small">Validating 14-day aligned inputs and model eligibility…</p>
            )}

            {inference && !inference.eligible && (
              <div
                className={
                  selectedRiver.coverage === COVERAGE_STATUS.AUDIT_BLOCKED_V2
                    ? "glofas-uncertainty-flag"
                    : "ai-monitoring-banner"
                }
              >
                <strong>
                  {selectedRiver.coverage === COVERAGE_STATUS.AUDIT_BLOCKED_V2
                    ? "V2 AI Inference Blocked — Off-Channel Training Dataset Mismatch"
                    : "Environmental Monitoring Only — No Experimental AI Prediction Generated"}
                </strong>
                <p className="small" style={{ margin: "4px 0 0 0", color: "#e6edf3" }}>
                  {inference.reason}
                </p>
              </div>
            )}

            {inference?.eligible && (
              <div className="ai-prediction-box">
                <div className="inspector-env-head">
                  <span className="eyebrow" style={{ marginBottom: 0 }}>
                    EXPERIMENTAL V2 AI FORECAST VS GLOFAS &amp; PERSISTENCE (+72H HORIZON)
                  </span>
                  <span className="layer-pill active">{inference.modelVersion}</span>
                </div>

                <div className="env-metrics-grid" style={{ marginTop: 10 }}>
                  <div className="env-metric">
                    <span>V2 AI 72H DISCHARGE</span>
                    <strong>{fmtNum(inference.aiForecast72h.predictedDischarge, "m³/s", 0)}</strong>
                    <small className="small">
                      Class:{" "}
                      <span style={{ color: RISK_COLOR[inference.aiForecast72h.riskLevel], fontWeight: 700 }}>
                        {inference.aiForecast72h.riskLevel}
                      </span>{" "}
                      ({Math.round(inference.aiForecast72h.highRiskProbability * 100)}% HIGH prob)
                    </small>
                  </div>
                  <div className="env-metric">
                    <span>GLOFAS +72H MODEL FORECAST</span>
                    <strong style={{ color: "#3fb950" }}>
                      {fmtNum(inference.glofasForecast72h?.predictedDischarge, "m³/s", 0)}
                    </strong>
                    <small className="small">
                      Target date: {inference.glofasForecast72h?.date || "N/A"}
                    </small>
                  </div>
                  <div className="env-metric">
                    <span>72H PERSISTENCE BASELINE</span>
                    <strong style={{ color: "#e8b73a" }}>
                      {fmtNum(inference.persistence72h.predictedDischarge, "m³/s", 0)}
                    </strong>
                    <small className="small">
                      Class: {inference.persistence72h.riskLevel} (Latest observed day)
                    </small>
                  </div>
                  <div className="env-metric">
                    <span>V2 TRAINING 95TH-PCT SCALE</span>
                    <strong>{fmtNum(inference.thresholdReference, "m³/s", 0)}</strong>
                    <small className="small">Normalization scale only — not an official danger level</small>
                  </div>
                </div>

                <p className="small" style={{ marginTop: 8, marginBottom: 0 }}>
                  Input window: <code>{inference.windowStart}</code> → <code>{inference.windowEnd}</code> (14 aligned days fetched {inference.fetchedAt?.replace("T", " ").slice(0, 19)} UTC). Source: {selectedRiver.sourceAttribution}.
                </p>

                {inference.oodWarnings.length > 0 && (
                  <div className="glofas-uncertainty-flag" style={{ marginTop: 10 }}>
                    <strong>Out-of-Distribution Notice:</strong> {inference.oodWarnings.join(" ")}
                  </div>
                )}

                <div className="glofas-uncertainty-flag" style={{ marginTop: 10 }}>
                  <strong>Scientific Caution:</strong> Held-out V2/V3 test metrics (`model-comparison.json`) show 72h persistence achieved lower aggregate MAE (`159.53` vs V2 `252.93 m³/s`). Experimental V2 predictions are academic outputs only and must not be treated as operational flood warnings.
                </div>
              </div>
            )}

            {/* Live GloFAS & Weather Chart + Contextual Satellite Surface Water */}
            <div className="ai-subgrid" style={{ marginTop: 14 }}>
              <div className="flood-analysis-box">
                <div className="env-panel-head">
                  <span className="eyebrow" style={{ marginBottom: 0 }}>14-DAY RAINFALL &amp; GLOFAS DISCHARGE (+7D FORECAST)</span>
                  <small>
                    {envRecord?.flood
                      ? `Live Flow: ${fmtNum(envRecord.flood.currentDischarge, "m³/s", 1)} · 7d Peak: ${fmtNum(envRecord.flood.forecastPeak, "m³/s", 1)}`
                      : "Pending"}
                  </small>
                </div>
                {chartData.length > 0 ? (
                  <ResponsiveContainer width="100%" height={235}>
                    <ComposedChart data={chartData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#21262d" />
                      <XAxis dataKey="label" stroke="#8b949e" fontSize={11} minTickGap={14} />
                      <YAxis yAxisId="rain" orientation="left" stroke="#58a6ff" fontSize={11} unit=" mm" />
                      <YAxis yAxisId="flow" orientation="right" stroke="#3fb950" fontSize={11} unit=" m³/s" />
                      <Tooltip contentStyle={{ background: "#0d1117", border: "1px solid #30363d", fontSize: 12 }} />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      {envRecord?.flood?.todayUtc && (
                        <ReferenceLine
                          yAxisId="rain"
                          x={envRecord.flood.todayUtc.slice(5)}
                          stroke="#8b949e"
                          strokeDasharray="3 3"
                          label={{ value: "Today", fill: "#8b949e", fontSize: 10 }}
                        />
                      )}
                      <Bar yAxisId="rain" dataKey="precipitation" name="Precipitation (mm)" fill="#58a6ff" />
                      <Line yAxisId="flow" dataKey="glofasHist" name="GloFAS Observed/Recent" stroke="#3fb950" strokeWidth={2} dot={false} connectNulls={false} />
                      <Line yAxisId="flow" dataKey="glofasFc" name="GloFAS +7d Forecast" stroke="#e8b73a" strokeWidth={2} strokeDasharray="5 4" dot={false} connectNulls={false} />
                      {inference?.eligible && (
                        <Line yAxisId="flow" dataKey="v2Forecast" name="Experimental V2 +72h" stroke="#fa6469" strokeWidth={0} dot={{ r: 6, fill: "#fa6469" }} />
                      )}
                    </ComposedChart>
                  </ResponsiveContainer>
                ) : (
                  <p className="small">{envLoading ? "Loading hydrological feeds…" : "Time series unavailable."}</p>
                )}
              </div>

              {/* Contextual Satellite & Soil Moisture Card */}
              <div className="flood-analysis-box">
                <div className="inspector-env-head">
                  <span className="eyebrow" style={{ marginBottom: 0 }}>CONTEXTUAL SATELLITE INDICATORS</span>
                  <span className="layer-pill planned">Context Only · Not Model Input</span>
                </div>
                {satLoading && <p className="small">Querying NASA GIBS MODIS Flood &amp; SMAP availability…</p>}
                {satError && <p className="small env-error-text">{satError}</p>}
                {satContext?.supported && (
                  <div className="env-metrics-grid env-hydro-grid" style={{ marginTop: 8 }}>
                    <div className="env-metric">
                      <span>DETECTED FLOOD (2°×2°)</span>
                      <strong style={{ color: "#fa6469" }}>{fmtNum(satContext.floodKm2, "km²", 1)}</strong>
                    </div>
                    <div className="env-metric">
                      <span>SURFACE WATER</span>
                      <strong style={{ color: "#32d2f5" }}>{fmtNum(satContext.permWaterKm2, "km²", 0)}</strong>
                    </div>
                    <div className="env-metric">
                      <span>OPTICAL CLOUD / MASK</span>
                      <strong>{satContext.obscuredPct.toFixed(1)}%</strong>
                    </div>
                    <div className="env-metric">
                      <span>SAT OBS / SMAP LATEST</span>
                      <strong style={{ fontSize: 12 }}>
                        {satMeta?.floodObsDate || "—"} / {satMeta?.smapLatestDate || "—"}
                      </strong>
                    </div>
                  </div>
                )}
                <p className="small" style={{ marginTop: 8, marginBottom: 0 }}>
                  MODIS 3-Day Flood &amp; SMAP L4 soil moisture products provide independent orbital context around <code>{selectedRiver.city}</code> and are <strong>never</strong> injected into the 14-day rainfall/discharge V2 models.
                </p>
              </div>
            </div>
          </section>

          {/* Existing Dataset Audit Table + Preserved V2 vs V3 Comparison + Approved-Gated V4 Plan */}
          <section>
            <div className="eyebrow">EXISTING MODEL &amp; DATASET AUDIT</div>
            <h3>V2 / V3 Historical CSV Coordinate Audit (`1997–2024`, 10,227 Days / Station)</h3>
            <p className="small" style={{ marginTop: 0 }}>
              Original training CSVs (`backend/data/*.csv`) and `thresholds.json` remain unmodified. Four stations used city-center coordinates that missed mainstem rivers on the 0.05° GloFAS grid; aggregate V2 `R² = 0.908` is dominated by Ganga and Mahanadi.
            </p>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Dataset</th>
                    <th>CSV Coords</th>
                    <th>Median Q</th>
                    <th>Train p95 Scale</th>
                    <th>V2 MAE / Persist</th>
                    <th>V2 R²</th>
                    <th>Grid Audit Verdict</th>
                  </tr>
                </thead>
                <tbody>
                  {V2_DATASET_AUDIT.map((row) => (
                    <tr key={row.slug}>
                      <td><strong>{row.station}</strong> ({row.river})</td>
                      <td>{row.csvLat.toFixed(2)}, {row.csvLon.toFixed(2)}</td>
                      <td>{row.qMedian.toFixed(2)} m³/s</td>
                      <td>{row.trainP95.toFixed(2)} m³/s</td>
                      <td>{row.v2Mae.toFixed(2)} / {row.persistenceMae.toFixed(2)}</td>
                      <td>{row.v2R2.toFixed(3)}</td>
                      <td>
                        <span className={`layer-pill ${row.gridStatus === "mainstem_aligned" ? "active" : "stale"}`}>
                          {row.gridStatus === "mainstem_aligned" ? "Mainstem OK" : "Off-Channel City Cell"}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {comparisonData && (
              <div className="flood-analysis-box" style={{ marginTop: 14 }}>
                <div className="eyebrow" style={{ marginBottom: 6 }}>PRESERVED V2 VS V3 BENCHMARKS (HELD-OUT N = {comparisonData.v2.samples.test.toLocaleString()})</div>
                <p className="small" style={{ margin: 0 }}>
                  <strong>V2 Active:</strong> Accuracy {(comparisonData.v2.random_forest.accuracy * 100).toFixed(2)}%, Macro-F1 {(comparisonData.v2.random_forest.f1 * 100).toFixed(2)}%, LSTM MAE {comparisonData.v2.lstm.mae.toFixed(2)} m³/s (R² {comparisonData.v2.lstm.r2.toFixed(4)}) ·{" "}
                  <strong>V3 Experimental:</strong> Accuracy {(comparisonData.v3.random_forest.accuracy * 100).toFixed(2)}%, Macro-F1 {(comparisonData.v3.random_forest.f1 * 100).toFixed(2)}%, LSTM MAE {comparisonData.v3.lstm.mae.toFixed(2)} m³/s (R² {comparisonData.v3.lstm.r2.toFixed(4)}) ·{" "}
                  <strong>Persistence Baseline:</strong> Accuracy {(comparisonData.baseline.persistence_accuracy * 100).toFixed(2)}%, Macro-F1 {(comparisonData.baseline.persistence_macro_f1 * 100).toFixed(2)}%, MAE {comparisonData.baseline.persistence_mae.toFixed(2)} m³/s.{" "}
                  <strong>V4 Status:</strong> Not trained or promoted (no V4 accuracy claimed).
                </p>
              </div>
            )}
          </section>

          <section>
            <div className="inspector-env-head">
              <div>
                <div className="eyebrow">GLOBAL MODEL EXPANSION FEASIBILITY</div>
                <h3>Proposed Lightweight V4 Architecture &amp; Training Resource Estimate</h3>
              </div>
              <span className="layer-pill planned">Awaiting Approval · No Bulk Download Executed</span>
            </div>
            <p className="small" style={{ marginTop: 4 }}>{V4_FEASIBILITY_PLAN.proposedArchitecture}</p>

            <div className="env-metrics-grid" style={{ marginTop: 10 }}>
              <div className="env-metric">
                <span>BASIN SCOPE</span>
                <strong>{V4_FEASIBILITY_PLAN.proposedBasinsCount} Verified Rivers</strong>
              </div>
              <div className="env-metric">
                <span>EST. CSV ARCHIVE</span>
                <strong>~{V4_FEASIBILITY_PLAN.estimatedCsvStorageMb} MB</strong>
              </div>
              <div className="env-metric">
                <span>EST. BROWSER ARTIFACTS</span>
                <strong>&lt; {V4_FEASIBILITY_PLAN.estimatedBrowserBundleMb} MB</strong>
              </div>
              <div className="env-metric">
                <span>EST. TRAINING TIME</span>
                <strong>{V4_FEASIBILITY_PLAN.estimatedTrainingTime}</strong>
              </div>
            </div>

            <ul className="flood-distinction-list" style={{ marginTop: 10 }}>
              {V4_FEASIBILITY_PLAN.leakageControls.map((item) => (
                <li key={item}>{item}</li>
              ))}
              <li>
                <strong>Promotion Gate:</strong> {V4_FEASIBILITY_PLAN.promotionGate}
              </li>
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
