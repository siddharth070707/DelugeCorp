import ModelComparison from "./ModelComparison";
import Evaluation from "./Evaluation";
import { localRequest } from "./localApi";
import { lazy, Suspense, useEffect, useState } from "react";
import { MapContainer, TileLayer, CircleMarker, Popup, useMap } from "react-leaflet";
import { LineChart, Line, XAxis, YAxis, Tooltip, ReferenceLine, ResponsiveContainer, Legend } from "recharts";

const GlobalIntelligence = lazy(() => import("./GlobalIntelligence"));
const FloodIntelligence = lazy(() => import("./FloodIntelligence"));
const AiIntelligence = lazy(() => import("./AiIntelligence"));

const EXTERNAL_API = import.meta.env.VITE_API ? import.meta.env.VITE_API.replace(/\/+$/, "") : "";
const COLOR = { LOW: "#3fb27f", MEDIUM: "#e8b73a", HIGH: "#e5484d" };
const apiFetch = (p, opts) => (EXTERNAL_API ? fetch(EXTERNAL_API + p, opts) : localRequest(p, opts));
const get = (p) => apiFetch(p).then((r) => r.json());
const post = (p, b) => apiFetch(p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
const Badge = ({ risk }) => <span className="badge" style={{ background: COLOR[risk] || "#8fa3bb" }}>{risk || "NO DATA"}</span>;

function MapInvalidator() {
  const map = useMap();
  useEffect(() => {
    map.invalidateSize();
    const timer = setTimeout(() => map.invalidateSize(), 250);
    return () => clearTimeout(timer);
  }, [map]);
  return null;
}

function Chart({ id }) {
  const [d, setD] = useState(null);
  useEffect(() => { get(`/forecast/${id}/`).then(setD); }, [id]);
  if (!d) return <p className="small">Loading…</p>;
  const rows = d.readings.map((r) => ({ t: r.date.slice(5), actual: Math.round(r.discharge) }));
  const last = d.predictions[d.predictions.length - 1];
  if (last) rows.push({ t: last.forecast_time.slice(5), forecast: Math.round(last.predicted_discharge) });
  return (
    <ResponsiveContainer width="100%" height={230}>
      <LineChart data={rows}>
        <XAxis dataKey="t" stroke="#8fa3bb" fontSize={11} minTickGap={30} />
        <YAxis stroke="#8fa3bb" fontSize={11} unit=" m³/s" domain={["auto", "auto"]} />
        <Tooltip contentStyle={{ background: "#0f1c2e", border: "1px solid #26405f" }} /><Legend />
        <ReferenceLine y={d.station.danger_level} stroke="#e5484d" strokeDasharray="4 4" label={{ value: "Flood threshold", fill: "#e5484d", fontSize: 11 }} />
        <Line dataKey="actual" name="Observed discharge" stroke="#5aa2ff" dot={false} />
        <Line dataKey="forecast" name="3-day forecast" stroke="#e8b73a" dot={{ r: 5 }} />
      </LineChart>
    </ResponsiveContainer>
  );
}

function Replay({ id }) {
  const [events, setEvents] = useState(null); const [date, setDate] = useState(""); const [r, setR] = useState(null); const [err, setErr] = useState("");
  useEffect(() => { get(`/replay/events/${id}/`).then((j) => setEvents(j.events || [])).catch(() => setEvents([])); }, [id]);
  const run = async (d) => {
    if (!d) return; setDate(d); setErr("");
    const res = await apiFetch(`/replay/${id}/?date=${d}`); const j = await res.json();
    if (res.ok) setR(j); else { setR(null); setErr(j.error || "Replay failed"); }
  };
  const rows = r ? r.series.map((x) => ({ t: x.date.slice(2), observed: Math.round(x.discharge), forecast: x.date === r.forecast_date ? Math.round(r.predicted_discharge) : undefined })) : [];
  const hit = (events || []).filter((e) => e.predicted !== "LOW").length;
  return (
    <section><h2>Replay past floods</h2>
      <p className="small">Pick a real past date. The model sees only data up to that day and forecasts 3 days ahead. Rainfall is estimated using a persistence forecast.</p>
      <div className="row"><input type="date" min="1997-01-14" max="2024-12-01" value={date} onChange={(e) => setDate(e.target.value)} /><button style={{ marginTop: 0 }} onClick={() => run(date)}>Replay this date</button></div>
      {err && <p className="small">{err}</p>}
      {r && <>
        <p>Predicted <Badge risk={r.predicted_risk} /> · Actual <Badge risk={r.actual_risk} /> · forecast {Math.round(r.predicted_discharge).toLocaleString()} vs actual {Math.round(r.actual_discharge).toLocaleString()} m³/s</p>
        <ResponsiveContainer width="100%" height={220}><LineChart data={rows}>
          <XAxis dataKey="t" stroke="#8fa3bb" fontSize={11} minTickGap={25} /><YAxis stroke="#8fa3bb" fontSize={11} />
          <Tooltip contentStyle={{ background: "#0f1c2e", border: "1px solid #26405f" }} /><Legend />
          <ReferenceLine y={r.threshold} stroke="#e5484d" strokeDasharray="4 4" />
          <ReferenceLine x={r.issue_date.slice(2)} stroke="#8fa3bb" label={{ value: "Forecast issued", fill: "#8fa3bb", fontSize: 11 }} />
          <Line dataKey="observed" name="Observed" stroke="#5aa2ff" dot={false} /><Line dataKey="forecast" name="Model forecast" stroke="#e8b73a" dot={{ r: 6 }} />
        </LineChart></ResponsiveContainer></>}
      {events && events.length > 0 && <>
        <p className="small" style={{ marginTop: 10 }}>Biggest past flood peaks. Model flagged MEDIUM/HIGH 3 days ahead for {hit} of {events.length}.</p>
        {events.map((e) => (
          <div key={e.peak_date} className="alert" style={{ borderColor: COLOR[e.actual] }}>
            Peak {e.peak_date} · {e.peak_discharge.toLocaleString()} m³/s · predicted <Badge risk={e.predicted} /> {e.unseen && <span className="small">(not in training data)</span>}
            <button style={{ marginTop: 4 }} onClick={() => run(e.issue_date)}>Replay forecast from {e.issue_date}</button>
          </div>))}</>}
    </section>
  );
}

function WhatIf() {
  const [f, setF] = useState({ discharge: 3000, rain_3d: 120, rain_next3: 0, danger: 8000 }); const [out, setOut] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const run = async () => setOut(await (await post("/predict/", f)).json());
  return (
    <section><h2>Flood scenario simulator</h2><p className="small">Educational simulation using simplified rainfall and discharge inputs.</p>
      <div className="row"><label>River discharge (m³/s)<input type="number" value={f.discharge} onChange={set("discharge")} /></label>
        <label>Rain, last 3 days (mm)<input type="number" value={f.rain_3d} onChange={set("rain_3d")} /></label></div>
      <label>Forecast rain, next 3 days (mm)<input type="number" value={f.rain_next3} onChange={set("rain_next3")} /></label>
      <label>Flood threshold (m³/s)<input type="number" value={f.danger} onChange={set("danger")} /></label>
      <button onClick={run}>Predict risk</button>
      {out && <p>Risk <Badge risk={out.risk_level} /> · forecast {out.predicted_discharge} m³/s · high-risk probability {Math.round(out.probability * 100)}%</p>}
    </section>
  );
}

export default function App() {
  const [stations, setStations] = useState([]); const [alerts, setAlerts] = useState([]); const [sel, setSel] = useState(null);
  const [page, setPage] = useState(() => {
    if (window.location.hash === "#global-intelligence") return "global";
    if (window.location.hash === "#flood-intelligence") return "flood";
    if (window.location.hash === "#ai-intelligence") return "ai";
    return "regional";
  });
  const [tileUrl, setTileUrl] = useState("https://tile.openstreetmap.org/{z}/{x}/{y}.png");
  useEffect(() => {
    const load = () => { get("/stations/").then((s) => { setStations(s); setSel((c) => c ?? s[0]?.id); }); get("/alerts/").then(setAlerts); };
    load(); const t = setInterval(load, 60000); return () => clearInterval(t);
  }, []);
  const openRegionalAnchor = (hash) => {
    setPage("regional");
    setTimeout(() => {
      const target = document.getElementById(hash);
      if (target) target.scrollIntoView({ behavior: "smooth" });
    }, 40);
  };
  const cur = stations.find((s) => s.id === sel);
  return (<>
    
    <header>
      <div className="brand">
        <img className="corporate-logo" src={`${import.meta.env.BASE_URL}logo.svg`} alt="DelugeCorp"/>
        <div>
          <h1>Deluge<span>Corp</span></h1>
          <div className="small">PREDICT THE INEVITABLE</div>
        </div>
      </div>
      <div className="system-status">
        <span className="status-dot"></span>
        Historical analysis mode
      </div>
    </header>

    <div className="hero">
      <div className="eyebrow">AI-POWERED FLOOD PREDICTION</div>
      <h1>Flood Intelligence Center</h1>
      <p>River discharge forecasting and flood risk analysis
      powered by Random Forest and LSTM.</p>
      <div className="notice">
        Academic prototype — historical data, not a live warning system.
      </div>
    </div>

    <div className="stats-grid">
      <div className="stat">
        <span>RIVER STATIONS</span>
        <strong>{stations.length}</strong>
        <small>Regional datasets</small>
      </div>
      <div className="stat">
        <span>AI MODELS</span>
        <strong>02</strong>
        <small>Random Forest + LSTM</small>
      </div>
      <div className="stat">
        <span>FORECAST HORIZON</span>
        <strong>72h</strong>
        <small>14-day historical input</small>
      </div>
      <div className="stat">
        <span>HIGH RISK CLASSIFICATIONS</span>
        <strong>{stations.filter(s => s.latest?.risk_level === "HIGH").length}</strong>
        <small>Historical predictions only</small>
      </div>
    </div>

    <nav className="navigation">
      <a href="#overview" className={page === "regional" ? "active" : ""} onClick={(e) => { if (page !== "regional") { e.preventDefault(); openRegionalAnchor("overview"); } }}>Overview</a>
      <a href="#analytics" onClick={(e) => { if (page !== "regional") { e.preventDefault(); openRegionalAnchor("analytics"); } }}>River analytics</a>
      <a href="#simulation" onClick={(e) => { if (page !== "regional") { e.preventDefault(); openRegionalAnchor("simulation"); } }}>Simulation</a>
      <a href="#models" onClick={(e) => { if (page !== "regional") { e.preventDefault(); openRegionalAnchor("models"); } }}>AI intelligence</a>
      <a href="#evaluation" onClick={(e) => { if (page !== "regional") { e.preventDefault(); openRegionalAnchor("evaluation"); } }}>Validation lab</a>
      <button
        type="button"
        className={`nav-tab ${page === "global" ? "active" : ""}`}
        onClick={() => {
          setPage("global");
          window.history.replaceState(null, "", "#global-intelligence");
        }}
      >
        Global Intelligence
      </button>
      <button
        type="button"
        className={`nav-tab ${page === "flood" ? "active" : ""}`}
        onClick={() => {
          setPage("flood");
          window.history.replaceState(null, "", "#flood-intelligence");
        }}
      >
        Flood Intelligence
      </button>
      <button
        type="button"
        className={`nav-tab ${page === "ai" ? "active" : ""}`}
        onClick={() => {
          setPage("ai");
          window.history.replaceState(null, "", "#ai-intelligence");
        }}
      >
        AI Intelligence
      </button>
    </nav>
    
    {page === "global" ? (
      <Suspense fallback={<div className="global-intel-shell"><section><p className="small">Loading 3D Global Intelligence…</p></section></div>}>
        <GlobalIntelligence
          stations={stations}
          onOpenStationInDashboard={(stationId) => {
            setSel(stationId);
            openRegionalAnchor("analytics");
          }}
        />
      </Suspense>
    ) : page === "flood" ? (
      <Suspense fallback={<div className="global-intel-shell"><section><p className="small">Loading Satellite Flood Intelligence…</p></section></div>}>
        <FloodIntelligence stations={stations} />
      </Suspense>
    ) : page === "ai" ? (
      <Suspense fallback={<div className="global-intel-shell"><section><p className="small">Loading Global AI Intelligence…</p></section></div>}>
        <AiIntelligence />
      </Suspense>
    ) : (
    <>
    <main id="overview">
      <div style={{ display: "grid", gap: 16 }}>
        
    <section>
      <div className="eyebrow">GEOSPATIAL ANALYSIS</div>
      <h2>River Monitoring Network</h2>
      <p className="small">Select a river location to explore historical predictions.</p>
      <div className="station-grid">
        {stations.map(s => (
          <button key={s.id}
            className={"station-button " + (sel === s.id ? "selected" : "")}
            onClick={() => setSel(s.id)}>
            <strong>{s.name}</strong>
            <small>{s.river}</small>
            <Badge risk={s.latest?.risk_level} />
          </button>
        ))}
      </div>
    
          <MapContainer center={[23, 81]} zoom={5} scrollWheelZoom={true} className="map">
            <MapInvalidator />
            <TileLayer
              key={tileUrl}
              url={tileUrl}
              maxZoom={18}
              attribution="© OpenStreetMap contributors"
              eventHandlers={{
                tileerror: () => setTileUrl((cur) => cur.includes("openstreetmap.org") ? "https://{s}.tile.openstreetmap.fr/osmfr/{z}/{x}/{y}.png" : cur)
              }}
            />
            {stations.map((s) => (
              <CircleMarker key={s.id} center={[s.lat, s.lon]} radius={s.id === sel ? 14 : 10}
                pathOptions={{ color: COLOR[s.latest?.risk_level] || "#8fa3bb", fillOpacity: 0.7 }} eventHandlers={{ click: () => setSel(s.id) }}>
                <Popup>{s.name} ({s.river})<br />Risk: {s.latest?.risk_level || "no data"}</Popup>
              </CircleMarker>))}
          </MapContainer></section>
        <section id="analytics"><h2>{cur ? `${cur.name}, ${cur.river}` : "Select a station"} {cur && <Badge risk={cur.latest?.risk_level} />}</h2>
          {sel && <Chart id={sel} />}</section>
        {sel && <Replay id={sel} key={sel} />}
      </div>
      <div style={{ display: "grid", gap: 16, alignContent: "start" }}>
        <section><h2>Active alerts</h2>
          {alerts.length === 0 && <p className="small">No recorded alerts. Live monitoring is disabled.</p>}
          {alerts.map((a) => <div key={a.id} className="alert" style={{ borderColor: COLOR[a.severity] }}><Badge risk={a.severity} /> {a.message}<div className="small">{new Date(a.sent_at).toLocaleString()}</div></div>)}
        </section>
        <div id="simulation"><WhatIf /></div>
      </div>
    
    </main>
    <ModelIntelligence />
<Evaluation />
<ModelComparison />
    </>
    )}

    <footer>
      <strong>DelugeCorp</strong> — Intelligent Flood Prediction System
      <p>Academic AI Mini Project | Random Forest &amp; LSTM</p>
    </footer>
    </>);
    
}

function ModelIntelligence() {
  const [metrics, setMetrics] = useState(null);

  useEffect(() => {
    fetch(`${import.meta.env.BASE_URL}metrics.json`)
      .then(r => {
        if (!r.ok) throw new Error("Metrics unavailable");
        return r.json();
      })
      .then(setMetrics)
      .catch(() => setMetrics(null));
  }, []);

  return (
    <div id="models" className="model-section">
      <div className="eyebrow">MACHINE LEARNING ANALYTICS</div>
      <h2>AI Model Intelligence</h2>
      <p className="small">Evaluation on held-out historical data.</p>
      {metrics ? <div className="model-grid">
        <section>
          <div className="eyebrow">CLASSIFICATION ENGINE</div>
          <h2>Random Forest</h2>
          {Object.entries(metrics.random_forest).map(([k,v]) => (
            <div className="metric" key={k}>
              <div className="metric-label">
                <span>{k.toUpperCase()}</span>
                <strong>{(v*100).toFixed(2)}%</strong>
              </div>
              <div className="track">
                <div style={{width: (v*100)+"%"}} />
              </div>
            </div>
          ))}
        </section>
        <section>
          <div className="eyebrow">FORECASTING ENGINE</div>
          <h2>Long Short-Term Memory</h2>
          <div className="model-score">
            {metrics.lstm.r2.toFixed(4)}
          </div>
          <p className="small">R² regression score</p>
          <p>MAE: {metrics.lstm.mae.toFixed(2)} m³/s</p>
          <p>RMSE: {metrics.lstm.rmse.toFixed(2)} m³/s</p>
          <p>Test samples: {metrics.samples.test.toLocaleString()}</p>
        </section>
      </div> : <p>Evaluation metrics unavailable.</p>}
      <p className="small">These metrics do not establish operational flood warning reliability.</p>
    </div>
  );
}
