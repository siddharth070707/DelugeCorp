import React, { useEffect, useState } from "react";

export default function ModelComparison() {
  const [data, setData] = useState(null);
  const [v4, setV4] = useState(null);

  useEffect(() => {
    const base = import.meta.env.BASE_URL || "/";
    fetch(`${base}model-comparison.json`)
      .then((r) => r.json())
      .then(setData)
      .catch(console.error);
    fetch(`${base}v4-evaluation.json`)
      .then((r) => (r.ok ? r.json() : null))
      .then(setV4)
      .catch(() => {});
  }, []);

  if (!data) return null;

  const { v2, v3, baseline } = data;
  const pct = (n) => (n * 100).toFixed(2) + "%";
  const num = (n) => n.toFixed(2);
  const v4Global = v4?.global_test;

  const rows = [
    ["RF Accuracy", pct(v2.random_forest.accuracy),
      pct(v3.random_forest.accuracy),
      v4Global ? pct(v4Global.random_forest.accuracy) : "—",
      pct(baseline.persistence_accuracy)],
    ["Macro F1", pct(v2.random_forest.f1),
      pct(v3.random_forest.f1),
      v4Global ? pct(v4Global.random_forest.f1) : "—",
      pct(baseline.persistence_macro_f1)],
    ["LSTM MAE (m³/s)", num(v2.lstm.mae),
      num(v3.lstm.mae),
      v4Global ? num(v4Global.lstm.mae) : "—",
      num(baseline.persistence_mae)],
    ["LSTM RMSE (m³/s)", num(v2.lstm.rmse),
      num(v3.lstm.rmse),
      v4Global ? num(v4Global.lstm.rmse) : "—",
      num(baseline.persistence_rmse)],
    ["LSTM R²", v2.lstm.r2.toFixed(4),
      v3.lstm.r2.toFixed(4),
      v4Global ? v4Global.lstm.r2.toFixed(4) : "—",
      "—"]
  ];

  return (
    <section id="model-comparison" className="model-comparison">
      <div className="comparison-tag">
        DELUGECORP // RESEARCH & DEVELOPMENT
      </div>
      <h2>Model Evolution</h2>
      <p>Comparative analysis of forecasting architectures across V2/V3 (India 6-station) and V4 (Global 22-basin mainstem).</p>

      <div className="comparison-grid">
        <article>
          <small>V2 — STABLE (INDIA)</small>
          <h2>88.61%</h2>
          <p>Random Forest accuracy</p>
        </article>
        <article>
          <small>V3 — EXPERIMENTAL (INDIA)</small>
          <h2>{pct(v3.random_forest.accuracy)}</h2>
          <p>Residual LSTM + optimized RF</p>
        </article>
        <article>
          <small>V4 — EXPERIMENTAL (GLOBAL 22)</small>
          <h2>{v4Global ? pct(v4Global.random_forest.f1) : pct(1 - v3.lstm.mae / v2.lstm.mae)}</h2>
          <p>{v4Global ? `Macro-F1 · nMAE +${v4Global.skill_vs_persistence_nmae_pct.toFixed(1)}% vs Persist` : "MAE improvement over V2"}</p>
        </article>
      </div>

      <div style={{overflowX:"auto"}}>
        <table>
          <thead>
            <tr>
              <th>Metric</th>
              <th>V2 (India 6)</th>
              <th>V3 (India 6)</th>
              <th>V4 (Global 22*)</th>
              <th>Persist (India 6)</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row[0]}>
                {row.map((v,i) => <td key={i}>{v}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="comparison-note">
        *V2/V3 evaluated on 6 Indian CSVs (N={v2.samples.test.toLocaleString()}, 4 off-channel city grids).{" "}
        {v4Global ? `V4 evaluated on 22 verified mainstem global basins (N=${v4Global.samples.toLocaleString()}, 2021–2025; V4 persistence MAE ${v4Global.persistence.mae.toFixed(2)} m³/s, F1 ${pct(v4Global.persistence.macro_f1)}). ` : ""}
        Not an operational flood warning system.
      </p>
    </section>
  );
}
