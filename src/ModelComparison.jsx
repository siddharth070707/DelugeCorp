import React, { useEffect, useState } from "react";

export default function ModelComparison() {
  const [data, setData] = useState(null);

  useEffect(() => {
    fetch(`${import.meta.env.BASE_URL}model-comparison.json`)
      .then(r => r.json())
      .then(setData)
      .catch(console.error);
  }, []);

  if (!data) return null;

  const { v2, v3, baseline } = data;
  const pct = n => (n * 100).toFixed(2) + "%";
  const num = n => n.toFixed(2);

  const rows = [
    ["RF Accuracy", pct(v2.random_forest.accuracy),
      pct(v3.random_forest.accuracy),
      pct(baseline.persistence_accuracy)],
    ["Macro F1", pct(v2.random_forest.f1),
      pct(v3.random_forest.f1),
      pct(baseline.persistence_macro_f1)],
    ["LSTM MAE", num(v2.lstm.mae),
      num(v3.lstm.mae),
      num(baseline.persistence_mae)],
    ["LSTM RMSE", num(v2.lstm.rmse),
      num(v3.lstm.rmse),
      num(baseline.persistence_rmse)],
    ["LSTM R²", v2.lstm.r2.toFixed(4),
      v3.lstm.r2.toFixed(4), "—"]
  ];

  return (
    <section id="model-comparison" className="model-comparison">
      <div className="comparison-tag">
        DELUGECORP // RESEARCH & DEVELOPMENT
      </div>
      <h2>Model Evolution</h2>
      <p>Comparative analysis of forecasting architectures.</p>

      <div className="comparison-grid">
        <article>
          <small>V2 — STABLE</small>
          <h2>88.61%</h2>
          <p>Random Forest accuracy</p>
        </article>
        <article>
          <small>V3 — EXPERIMENTAL</small>
          <h2>{pct(v3.random_forest.accuracy)}</h2>
          <p>Residual LSTM + optimized RF</p>
        </article>
        <article>
          <small>ERROR REDUCTION</small>
          <h2>{pct(1-v3.lstm.mae/v2.lstm.mae)}</h2>
          <p>MAE improvement over V2</p>
        </article>
      </div>

      <div style={{overflowX:"auto"}}>
        <table>
          <thead>
            <tr>
              <th>Metric</th>
              <th>V2</th>
              <th>V3</th>
              <th>Persistence</th>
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
        Experimental historical evaluation.
        Persistence remains stronger on several metrics.
        Dataset provenance is unverified.
        Not an operational flood warning system.
      </p>
    </section>
  );
}
