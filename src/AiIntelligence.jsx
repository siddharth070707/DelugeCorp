import { useCallback, useEffect, useMemo, useState } from "react";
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
import { fetchEnvironmentalData } from "./globe/environmentalClient";
import { analyzeFloodClassificationAtCoord } from "./globe/floodAnalysis";
import { formatCoord } from "./globe/geoUtils";
import { fetchLayerAvailability, shiftIsoDate, todayUtcIso } from "./globe/gibsClient";
import {
  COVERAGE_STATUS,
  getRiverById,
  GLOBAL_RIVERS,
  V2_DATASET_AUDIT,
} from "./globe/globalRivers";
import { GLOBE_LAYERS } from "./globe/layerRegistry";
import { evaluateLiveStationInference, evaluateLiveV4Inference } from "./globe/liveInference";

const RISK_COLOR = { LOW: "#3fb27f", MEDIUM: "#e8b73a", HIGH: "#e5484d" };

function fmtNum(v, unit = "", digits = 1) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const txt = digits === 0 ? Math.round(v).toLocaleString() : v.toFixed(digits);
  return unit ? `${txt} ${unit}` : txt;
}

function pct(v, digits = 2) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${(v * 100).toFixed(digits)}%`;
}

export default function AiIntelligence() {
  const [continentFilter, setContinentFilter] = useState("All");
  const [selectedId, setSelectedId] = useState(GLOBAL_RIVERS[0].id);

  const [v4Stations, setV4Stations] = useState([]);
  const [v4Eval, setV4Eval] = useState(null);
  const [comparisonData, setComparisonData] = useState(null);

  const [envRecord, setEnvRecord] = useState(null);
  const [envLoading, setEnvLoading] = useState(false);
  const [envError, setEnvError] = useState("");

  const [v4Inference, setV4Inference] = useState(null);
  const [v2Inference, setV2Inference] = useState(null);
  const [inferenceLoading, setInferenceLoading] = useState(false);

  const [satContext, setSatContext] = useState(null);
  const [satMeta, setSatMeta] = useState(null);
  const [satLoading, setSatLoading] = useState(false);
  const [satError, setSatError] = useState("");

  const [evalView, setEvalView] = useState("continent"); // continent | river | loco

  const floodLayer = useMemo(() => GLOBE_LAYERS.find((l) => l.id === "flood_extent"), []);
  const smapLayer = useMemo(() => GLOBE_LAYERS.find((l) => l.id === "smap_soil_moisture"), []);

  const v4StationMap = useMemo(() => {
    const map = new Map();
    for (const st of v4Stations) map.set(st.id, st);
    return map;
  }, [v4Stations]);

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
  const selectedV4Meta = v4StationMap.get(selectedRiver.id) || null;

  useEffect(() => {
    const base = import.meta.env.BASE_URL || "/";
    Promise.allSettled([
      fetch(`${base}model-comparison.json`).then((r) => (r.ok ? r.json() : null)),
      fetch(`${base}model-data/v4-stations.json`).then((r) => (r.ok ? r.json() : [])),
      fetch(`${base}v4-evaluation.json`).then((r) => (r.ok ? r.json() : null)),
    ]).then(([compRes, stRes, evalRes]) => {
      if (compRes.status === "fulfilled" && compRes.value) setComparisonData(compRes.value);
      if (stRes.status === "fulfilled" && Array.isArray(stRes.value)) setV4Stations(stRes.value);
      if (evalRes.status === "fulfilled" && evalRes.value) setV4Eval(evalRes.value);
    });
  }, []);

  const loadStationIntelligence = useCallback(
    async (river, v4Meta, force = false, signal) => {
      setEnvLoading(true);
      setInferenceLoading(true);
      setSatLoading(true);
      setEnvError("");
      setSatError("");

      // 1. Live Open-Meteo Weather & GloFAS v4 Discharge on demand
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

      // 2. Run Validation-Gated V4 Inference (+ legacy V2 comparison on Ganga/Mahanadi)
      try {
        const [v4Res, v2Res] = await Promise.all([
          v4Meta ? evaluateLiveV4Inference(river, fetchedEnv, v4Meta) : Promise.resolve(null),
          evaluateLiveStationInference(river, fetchedEnv),
        ]);
        if (!signal?.aborted) {
          setV4Inference(v4Res);
          setV2Inference(v2Res);
          setInferenceLoading(false);
        }
      } catch (err) {
        if (err.name === "AbortError") return;
        setV4Inference({ eligible: false, status: "error", reason: err.message });
        setInferenceLoading(false);
      }

      // 3. Contextual Satellite Surface Water + SMAP availability (never fed into AI models)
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
    loadStationIntelligence(selectedRiver, selectedV4Meta, false, ctrl.signal);
    return () => ctrl.abort();
  }, [selectedRiver, selectedV4Meta, loadStationIntelligence]);

  const chartData = useMemo(() => {
    if (!envRecord?.flood?.series) return [];
    const rainMap = new Map();
    for (const r of envRecord.weather?.history || []) rainMap.set(r.date, r.precipitation);
    for (const r of envRecord.weather?.forecast || []) {
      if (!rainMap.has(r.date)) rainMap.set(r.date, r.precipitation);
    }
    const targetDt =
      v4Inference?.targetDate ||
      v4Inference?.glofasForecast72h?.date ||
      envRecord.flood.series.find((x) => x.isForecast)?.date;

    return envRecord.flood.series.map((pt) => ({
      date: pt.date,
      label: pt.label,
      precipitation: rainMap.get(pt.date) ?? null,
      glofasHist: pt.historical,
      glofasFc: pt.forecast,
      v4Forecast:
        v4Inference?.eligible && pt.date === targetDt
          ? Math.round(v4Inference.aiForecast72h.predictedDischarge * 100) / 100
          : null,
      v2Forecast:
        v2Inference?.eligible && pt.date === targetDt
          ? Math.round(v2Inference.aiForecast72h.predictedDischarge * 100) / 100
          : null,
    }));
  }, [envRecord, v4Inference, v2Inference]);

  const promotedCount = v4Stations.filter((s) => s.promoted_experimental).length;
  const heldBackCount = Math.max(0, v4Stations.length - promotedCount);
  const selectedV4Promoted = Boolean(selectedV4Meta?.promoted_experimental);

  return (
    <div className="global-intel-shell ai-intel-shell">
      {/* Phase 5B Header & Global Model Coverage */}
      <section className="ai-header-card">
        <div className="flood-title-row">
          <div>
            <div className="eyebrow">PHASE 5B · GLOBAL V4 AI TRAINING, VALIDATION &amp; LIVE INFERENCE</div>
            <h2>Global River Network, Experimental V4 Inference &amp; Benchmark Comparison</h2>
            <p className="small" style={{ marginBottom: 0 }}>
              Scale-invariant `log1p`-normalized 32-unit Residual LSTM + depth-bounded Random Forest trained on {GLOBAL_RIVERS.length} verified mainstem basins (`1997–2025`), gated per basin against persistence skill.
            </p>
          </div>
          <div className="flood-disclaimer-pill">
            Experimental V4 Gate: {promotedCount}/{v4Stations.length || GLOBAL_RIVERS.length} basins validated
          </div>
        </div>

        <div className="ai-kpi-strip">
          <div className="env-metric">
            <span>VERIFIED RIVER REGISTRY</span>
            <strong>{GLOBAL_RIVERS.length} Basins (6 Continents)</strong>
          </div>
          <div className="env-metric">
            <span>V4 EXPERIMENTAL PROMOTED</span>
            <strong style={{ color: "#3fb950" }}>{promotedCount} / {v4Stations.length || 22} Basins Beat Persistence</strong>
          </div>
          <div className="env-metric">
            <span>HELD AT MONITORING ONLY</span>
            <strong style={{ color: "#e8b73a" }}>{heldBackCount} Slow Megabasins</strong>
          </div>
          <div className="env-metric">
            <span>V4 GLOBAL nMAE SKILL</span>
            <strong style={{ color: "#58a6ff" }}>
              {v4Eval ? `+${v4Eval.global_test.skill_vs_persistence_nmae_pct.toFixed(2)}% vs Persistence` : "Loading…"}
            </strong>
          </div>
        </div>
      </section>

      <div className="ai-workspace-grid">
        {/* Left column: 22-station selector with V4 gating pills */}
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
                const v4m = v4StationMap.get(r.id);
                const isPromoted = v4m?.promoted_experimental;
                const pillCls = isPromoted ? "active" : "planned";
                const pillTxt = v4m ? (isPromoted ? "V4 Exp" : "Monitoring") : "Checking";
                return (
                  <button
                    key={r.id}
                    type="button"
                    className={`ai-river-item ${selectedId === r.id ? "selected" : ""}`}
                    onClick={() => setSelectedId(r.id)}
                  >
                    <div className="ai-river-head">
                      <strong>{r.name}</strong>
                      <span className={`layer-pill ${pillCls}`}>{pillTxt}</span>
                    </div>
                    <small>
                      {r.country} ({r.continent}) · {r.lat.toFixed(2)}°, {r.lon.toFixed(2)}°
                      {v4m ? ` · Skill ${v4m.v4_skill_pct >= 0 ? "+" : ""}${v4m.v4_skill_pct.toFixed(1)}%` : ""}
                    </small>
                  </button>
                );
              })}
            </div>
          </section>
        </aside>

        {/* Main column: Live V4 Forecast vs GloFAS vs Persistence + Evaluation Tables */}
        <div className="ai-main-col">
          <section className="ai-detail-card">
            <div className="env-panel-head">
              <div>
                <div className="eyebrow">{selectedRiver.continent.toUpperCase()} · {selectedRiver.country.toUpperCase()}</div>
                <h3>{selectedRiver.name}</h3>
                <p className="small" style={{ margin: "2px 0 0 0" }}>
                  Verified Mainstem Coordinate: {formatCoord(selectedRiver.lat, selectedRiver.lon)} · GloFAS Grid:{" "}
                  <code>{selectedRiver.verifiedGridLat.toFixed(3)}°, {selectedRiver.verifiedGridLon.toFixed(3)}°</code> · Regime: {selectedRiver.regime}
                </p>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span className={`layer-pill ${selectedV4Promoted ? "active" : "planned"}`}>
                  {selectedV4Promoted ? "V4 Experimental Validated" : "Environmental Monitoring Only"}
                </span>
                <button
                  type="button"
                  className="layer-pill-btn"
                  onClick={() => loadStationIntelligence(selectedRiver, selectedV4Meta, true)}
                  disabled={envLoading}
                >
                  Refresh Live Feeds
                </button>
              </div>
            </div>

            {selectedRiver.coverage === COVERAGE_STATUS.AUDIT_BLOCKED_V2 && (
              <p className="small" style={{ color: "#e8b73a" }}>
                <strong>Mainstem Audit Correction:</strong> Legacy V2 CSV for {selectedRiver.city} used off-channel coordinates ({selectedRiver.legacyLat}°, {selectedRiver.legacyLon}°; p95 {selectedRiver.trainThreshold} m³/s). V4 trained directly on verified mainstem data (`1997–2025`, p95 {selectedV4Meta ? fmtNum(selectedV4Meta.threshold_p95, "m³/s", 0) : "—"}).
              </p>
            )}

            {envError && (
              <div className="gibs-alert gibs-alert-error">
                <span>{envError}</span>
              </div>
            )}

            {inferenceLoading && !v4Inference && (
              <p className="small">Validating 14-day aligned inputs and running browser inference…</p>
            )}

              {v4Inference && !v4Inference.eligible && (
              <div
                className={
                  v4Inference.status === "severe_ood" || v4Inference.status === "stale_inputs"
                    ? "glofas-uncertainty-flag"
                    : "ai-monitoring-banner"
                }
              >
                <strong>
                  {v4Inference.status === "severe_ood"
                    ? "Severely Out-of-Distribution Input Blocked — Safety Gate Active"
                    : v4Inference.status === "stale_inputs"
                      ? "Inference Paused — Stale Environmental Inputs"
                      : "Environmental Monitoring Only — Experimental V4 Gated Off"}
                </strong>
                <p className="small" style={{ margin: "4px 0 0 0", color: "#e6edf3" }}>
                  {v4Inference.reason}
                </p>
              </div>
            )}

            {v4Inference?.eligible && (
              <div className="ai-prediction-box">
                <div className="inspector-env-head">
                  <span className="eyebrow" style={{ marginBottom: 0 }}>
                    EXPERIMENTAL V4 AI VS GLOFAS +72H VS PERSISTENCE (+ legacy V2 where validated)
                  </span>
                  <span className="layer-pill active">{v4Inference.modelVersion}</span>
                </div>

                <div className="env-metrics-grid" style={{ marginTop: 10 }}>
                  <div className="env-metric">
                    <span>V4 AI +72H DISCHARGE</span>
                    <strong>{fmtNum(v4Inference.aiForecast72h.predictedDischarge, "m³/s", 0)}</strong>
                    <small>
                      Class:{" "}
                      <span style={{ color: RISK_COLOR[v4Inference.aiForecast72h.riskLevel], fontWeight: 700 }}>
                        {v4Inference.aiForecast72h.riskLevel}
                      </span>{" "}
                      ({Math.round(v4Inference.aiForecast72h.highRiskProbability * 100)}% HIGH prob)
                    </small>
                  </div>
                  <div className="env-metric">
                    <span>GLOFAS +72H FORECAST</span>
                    <strong style={{ color: "#3fb950" }}>
                      {fmtNum(v4Inference.glofasForecast72h?.predictedDischarge, "m³/s", 0)}
                    </strong>
                    <small>Target UTC: {v4Inference.glofasForecast72h?.date || v4Inference.targetDate}</small>
                  </div>
                  <div className="env-metric">
                    <span>72H PERSISTENCE BASELINE</span>
                    <strong style={{ color: "#e8b73a" }}>
                      {fmtNum(v4Inference.persistence72h.predictedDischarge, "m³/s", 0)}
                    </strong>
                    <small>
                      V4 Test Skill: +{selectedV4Meta?.v4_skill_pct.toFixed(1)}% nMAE · R² {selectedV4Meta?.v4_r2.toFixed(3)}
                    </small>
                  </div>
                  <div className="env-metric">
                    <span>
                      {v2Inference?.eligible ? "LEGACY V2 +72H (COMPARISON)" : "MODEL SCALING REFERENCE"}
                    </span>
                    <strong>
                      {v2Inference?.eligible
                        ? fmtNum(v2Inference.aiForecast72h.predictedDischarge, "m³/s", 0)
                        : fmtNum(v4Inference.thresholdReference, "m³/s", 0)}
                    </strong>
                    <small>
                      {v2Inference?.eligible
                        ? `V2 Class ${v2Inference.aiForecast72h.riskLevel} · Scale p95 ${fmtNum(v4Inference.thresholdReference, "m³/s", 0)}`
                        : "Train 95th-pct scaling ref (NOT official danger level)"}
                    </small>
                  </div>
                </div>

                <p className="small" style={{ marginTop: 8, marginBottom: 0 }}>
                  Window: <code>{v4Inference.windowStart}</code> → <code>{v4Inference.windowEnd}</code> → Target <code>{v4Inference.targetDate}</code> (fetched {v4Inference.fetchedAt?.replace("T", " ").slice(0, 19)} UTC). Source: {selectedRiver.sourceAttribution}.
                </p>

                {v4Inference.oodWarnings.length > 0 && (
                  <div className="glofas-uncertainty-flag" style={{ marginTop: 10 }}>
                    <strong>Out-of-Distribution Notice:</strong> {v4Inference.oodWarnings.join(" ")}
                  </div>
                )}
              </div>
            )}

            {/* Chart + Contextual Satellite Card */}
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
                      <Line yAxisId="flow" dataKey="glofasHist" name="GloFAS Historical Grid" stroke="#3fb950" strokeWidth={2} dot={false} connectNulls={false} />
                      <Line yAxisId="flow" dataKey="glofasFc" name="GloFAS +7d Forecast" stroke="#e8b73a" strokeWidth={2} strokeDasharray="5 4" dot={false} connectNulls={false} />
                      {v4Inference?.eligible && (
                        <Line yAxisId="flow" dataKey="v4Forecast" name="Experimental V4 +72h" stroke="#fa6469" strokeWidth={0} dot={{ r: 6, fill: "#fa6469" }} />
                      )}
                      {v2Inference?.eligible && (
                        <Line yAxisId="flow" dataKey="v2Forecast" name="Legacy V2 +72h" stroke="#a371f7" strokeWidth={0} dot={{ r: 5, fill: "#a371f7" }} />
                      )}
                    </ComposedChart>
                  </ResponsiveContainer>
                ) : (
                  <p className="small">{envLoading ? "Loading hydrological feeds…" : "Time series unavailable."}</p>
                )}
              </div>

              <div className="flood-analysis-box">
                <div className="inspector-env-head">
                  <span className="eyebrow" style={{ marginBottom: 0 }}>CONTEXTUAL SATELLITE INDICATORS</span>
                  <span className="layer-pill planned">Context Only · Not AI Input</span>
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
                      <span>MODIS / SMAP LATEST</span>
                      <strong style={{ fontSize: 12 }}>
                        {satMeta?.floodObsDate || "—"} / {satMeta?.smapLatestDate || "—"}
                      </strong>
                    </div>
                  </div>
                )}
                <p className="small" style={{ marginTop: 8, marginBottom: 0 }}>
                  NASA GIBS MODIS Flood &amp; SMAP Soil Moisture provide independent physical context around <code>{selectedRiver.city}</code> and are <strong>never</strong> fed into V2 or V4 inference inputs.
                </p>
              </div>
            </div>
          </section>

          {/* V2 vs V3 vs V4 vs Persistence Benchmark Section */}
          {v4Eval && (
            <section>
              <div className="env-panel-head">
                <div>
                  <div className="eyebrow">GENUINE GLOBAL BENCHMARKS (HELD-OUT N = {v4Eval.samples.test.toLocaleString()} SAMPLES)</div>
                  <h3>V2 vs V3 vs V4 Experimental vs Persistence Comparison</h3>
                </div>
                <small>
                  Train time: {v4Eval.training_duration_sec}s CPU · Exported V4 assets: {(v4Eval.exported_asset_sizes_bytes.total_browser_bytes / 1024).toFixed(0)} KB
                </small>
              </div>

              <div className="env-metrics-grid" style={{ marginBottom: 12 }}>
                <div className="env-metric">
                  <span>V4 GLOBAL R² / nMAE</span>
                  <strong style={{ color: "#3fb950" }}>
                    {v4Eval.global_test.lstm.r2.toFixed(4)} / {v4Eval.global_test.lstm.nmae.toFixed(4)}
                  </strong>
                  <small>vs Persistence nMAE {v4Eval.global_test.persistence.nmae.toFixed(4)} (+{v4Eval.global_test.skill_vs_persistence_nmae_pct.toFixed(2)}%)</small>
                </div>
                <div className="env-metric">
                  <span>V4 MACRO-F1 / HIGH RECALL</span>
                  <strong style={{ color: "#58a6ff" }}>
                    {pct(v4Eval.global_test.random_forest.f1)} / {pct(v4Eval.global_test.random_forest.high_recall)}
                  </strong>
                  <small>vs Persistence F1 {pct(v4Eval.global_test.persistence.macro_f1)} / HIGH {pct(v4Eval.global_test.persistence.high_recall)}</small>
                </div>
                <div className="env-metric">
                  <span>V4 GLOBAL MAE / RMSE</span>
                  <strong>
                    {v4Eval.global_test.lstm.mae.toFixed(1)} / {v4Eval.global_test.lstm.rmse.toFixed(1)} m³/s
                  </strong>
                  <small>vs Persistence MAE {v4Eval.global_test.persistence.mae.toFixed(1)} / RMSE {v4Eval.global_test.persistence.rmse.toFixed(1)}</small>
                </div>
                <div className="env-metric">
                  <span>CONFUSION MATRIX (L/M/H)</span>
                  <strong style={{ fontSize: 12 }}>
                    L:{v4Eval.global_test.confusion_matrix[0][0]} · M:{v4Eval.global_test.confusion_matrix[1][1]} · H:{v4Eval.global_test.confusion_matrix[2][2]}
                  </strong>
                  <small>Accuracy {pct(v4Eval.global_test.random_forest.accuracy)} · Macro Prec {pct(v4Eval.global_test.random_forest.precision)}</small>
                </div>
              </div>

              {comparisonData && (
                <div className="table-scroll" style={{ marginBottom: 14 }}>
                  <table>
                    <thead>
                      <tr>
                        <th>Model Version</th>
                        <th>Domain &amp; Test Window</th>
                        <th>Discharge MAE / RMSE</th>
                        <th>R² Score</th>
                        <th>RF Accuracy / Macro-F1</th>
                        <th>Status vs Persistence</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td><strong>V2 Active</strong></td>
                        <td>6 India City/River CSVs (N=9,198)</td>
                        <td>{comparisonData.v2.lstm.mae.toFixed(2)} / {comparisonData.v2.lstm.rmse.toFixed(2)}</td>
                        <td>{comparisonData.v2.lstm.r2.toFixed(4)}</td>
                        <td>{pct(comparisonData.v2.random_forest.accuracy)} / {pct(comparisonData.v2.random_forest.f1)}</td>
                        <td>Below persistence MAE ({comparisonData.baseline.persistence_mae.toFixed(2)})</td>
                      </tr>
                      <tr>
                        <td><strong>V3 Experimental</strong></td>
                        <td>6 India City/River CSVs (N=9,198)</td>
                        <td>{comparisonData.v3.lstm.mae.toFixed(2)} / {comparisonData.v3.lstm.rmse.toFixed(2)}</td>
                        <td>{comparisonData.v3.lstm.r2.toFixed(4)}</td>
                        <td>{pct(comparisonData.v3.random_forest.accuracy)} / {pct(comparisonData.v3.random_forest.f1)}</td>
                        <td>Below persistence MAE ({comparisonData.baseline.persistence_mae.toFixed(2)})</td>
                      </tr>
                      <tr>
                        <td><strong>V4 Experimental</strong></td>
                        <td>22 Mainstem Global Basins (N={v4Eval.samples.test.toLocaleString()})</td>
                        <td>{v4Eval.global_test.lstm.mae.toFixed(2)} / {v4Eval.global_test.lstm.rmse.toFixed(2)}</td>
                        <td>{v4Eval.global_test.lstm.r2.toFixed(4)}</td>
                        <td>{pct(v4Eval.global_test.random_forest.accuracy)} / {pct(v4Eval.global_test.random_forest.f1)}</td>
                        <td style={{ color: "#3fb950" }}>
                          Beats 22-basin persistence (nMAE +{v4Eval.global_test.skill_vs_persistence_nmae_pct.toFixed(2)}%, 18/22 promoted)
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              )}

              {/* Switcher between Per-Continent, Per-River (22), and LOCO Zero-Shot Holdout */}
              <div className="timeline-btn-group" style={{ marginBottom: 10 }}>
                <button type="button" className={evalView === "continent" ? "timeline-play-active" : ""} onClick={() => setEvalView("continent")}>
                  Per-Continent Test (6)
                </button>
                <button type="button" className={evalView === "river" ? "timeline-play-active" : ""} onClick={() => setEvalView("river")}>
                  Per-River Validation (22)
                </button>
                <button type="button" className={evalView === "loco" ? "timeline-play-active" : ""} onClick={() => setEvalView("loco")}>
                  Zero-Shot Continent Holdout (LOCO)
                </button>
              </div>

              {evalView === "continent" && (
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Continent</th>
                        <th>V4 nMAE</th>
                        <th>Persist nMAE</th>
                        <th>Skill vs Persist</th>
                        <th>MAE (m³/s)</th>
                        <th>V4 Macro-F1</th>
                        <th>HIGH Recall</th>
                      </tr>
                    </thead>
                    <tbody>
                      {v4Eval.per_continent_test.map((c) => (
                        <tr key={c.continent}>
                          <td><strong>{c.continent}</strong></td>
                          <td>{c.lstm.nmae.toFixed(4)}</td>
                          <td>{c.persistence.nmae.toFixed(4)}</td>
                          <td style={{ color: c.beats_persistence_nmae ? "#3fb950" : "#e8b73a" }}>
                            {c.skill_vs_persistence_nmae_pct >= 0 ? "+" : ""}{c.skill_vs_persistence_nmae_pct.toFixed(2)}%
                          </td>
                          <td>{c.lstm.mae.toFixed(1)}</td>
                          <td>{pct(c.random_forest.f1)}</td>
                          <td>{pct(c.random_forest.high_recall)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {evalView === "river" && (
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>River Station</th>
                        <th>Continent</th>
                        <th>V4 nMAE / Pers</th>
                        <th>Skill</th>
                        <th>R²</th>
                        <th>Macro-F1</th>
                        <th>HIGH Rec</th>
                        <th>Gate Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {v4Eval.per_river_test.map((r) => (
                        <tr key={r.id}>
                          <td><strong>{r.name}</strong></td>
                          <td>{r.continent}</td>
                          <td>{r.lstm.nmae.toFixed(4)} / {r.persistence.nmae.toFixed(4)}</td>
                          <td style={{ color: r.skill_vs_persistence_nmae_pct >= 0 ? "#3fb950" : "#e8b73a" }}>
                            {r.skill_vs_persistence_nmae_pct >= 0 ? "+" : ""}{r.skill_vs_persistence_nmae_pct.toFixed(1)}%
                          </td>
                          <td>{r.lstm.r2.toFixed(3)}</td>
                          <td>{pct(r.random_forest.f1, 1)}</td>
                          <td>{pct(r.random_forest.high_recall, 1)}</td>
                          <td>
                            <span className={`layer-pill ${r.promoted_experimental ? "active" : "planned"}`}>
                              {r.promoted_experimental ? "V4 Exp" : "Monitoring"}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {evalView === "loco" && (
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Held-Out Continent (Zero-Shot)</th>
                        <th>Basins</th>
                        <th>V4 nMAE</th>
                        <th>Persist nMAE</th>
                        <th>Transfer Skill</th>
                        <th>Macro-F1</th>
                      </tr>
                    </thead>
                    <tbody>
                      {v4Eval.loco_zero_shot_continent_holdout.map((l) => (
                        <tr key={l.held_out_continent}>
                          <td><strong>{l.held_out_continent}</strong></td>
                          <td>{l.basins}</td>
                          <td>{l.lstm.nmae.toFixed(4)}</td>
                          <td>{l.persistence.nmae.toFixed(4)}</td>
                          <td style={{ color: l.skill_vs_persistence_nmae_pct >= 0 ? "#3fb950" : "#e8b73a" }}>
                            {l.skill_vs_persistence_nmae_pct >= 0 ? "+" : ""}{l.skill_vs_persistence_nmae_pct.toFixed(2)}%
                          </td>
                          <td>{pct(l.random_forest.f1)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {/* Legacy V2 Coordinate Audit Table Preserved */}
          <section>
            <div className="eyebrow">LEGACY V2 / V3 DATASET AUDIT (`1997–2024` UNMODIFIED)</div>
            <h3>Why Four Original Indian Datasets Required Mainstem Coordinate Correction in V4</h3>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Legacy Dataset</th>
                    <th>Original CSV Coords</th>
                    <th>Median Q (CSV)</th>
                    <th>Train p95 (CSV)</th>
                    <th>V2 R²</th>
                    <th>Corrected V4 Mainstem p95</th>
                  </tr>
                </thead>
                <tbody>
                  {V2_DATASET_AUDIT.map((row) => {
                    const match = GLOBAL_RIVERS.find((gr) => gr.legacySlug === row.slug);
                    const v4m = match ? v4StationMap.get(match.id) : null;
                    return (
                      <tr key={row.slug}>
                        <td><strong>{row.station}</strong> ({row.river})</td>
                        <td>{row.csvLat.toFixed(2)}, {row.csvLon.toFixed(2)}</td>
                        <td>{row.qMedian.toFixed(2)} m³/s</td>
                        <td>{row.trainP95.toFixed(2)} m³/s</td>
                        <td>{row.v2R2.toFixed(3)}</td>
                        <td style={{ color: row.gridStatus === "mainstem_aligned" ? "#3fb950" : "#58a6ff" }}>
                          {v4m ? `${Math.round(v4m.threshold_p95).toLocaleString()} m³/s` : "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <section>
            <div className="eyebrow">SCIENTIFIC DISCLOSURES &amp; VALIDATION SCOPE</div>
            <h3>Methodological Limitations &amp; Promotion Governance</h3>
            <ul className="flood-distinction-list">
              <li>
                <strong>Promotion Selection Bias Disclosure:</strong> Individual river promotion (18 experimental basins promoted vs 4 megabasins held back) was decided on each basin&apos;s held-out chronological test split (`2021–2025`). Independent prospective forward validation on unseen future hydrological years remains necessary before operational reliance.
              </li>
              <li>
                <strong>No Superiority Claim Over GloFAS:</strong> Live Open-Meteo GloFAS v4 `+72h` forecasts are shown for context alongside V4 `+72h`, because multi-year archived GloFAS NWP reforecasts are unavailable for identical historical window benchmarking.
              </li>
              <li>
                <strong>No Global Accuracy Claim &amp; OOD Gating:</strong> V4 evaluation applies only to the 22 verified mainstem coordinates, and zero-shot Leave-One-Continent-Out skill varies substantially across regimes. Stale, incomplete, gapped, or severely out-of-distribution inputs are automatically blocked from generating risk classifications.
              </li>
              <li>
                <strong>Academic Research Prototype Only:</strong> Training-derived 95th-percentile discharge scales are internal dimensionless normalization constants, never official flood danger levels or emergency advisories.
              </li>
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
