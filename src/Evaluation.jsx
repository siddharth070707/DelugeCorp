import {useState,useEffect} from "react";
import {
  LineChart,Line,XAxis,YAxis,Tooltip,
  ResponsiveContainer,Legend
} from "recharts";

export default function Evaluation(){
  const [data,setData]=useState(null);
  const [station,setStation]=useState("");
  const [error,setError]=useState(false);

  useEffect(()=>{
    fetch(`${import.meta.env.BASE_URL}evaluation.json`)
      .then(r=>{
        if(!r.ok) throw Error("Evaluation unavailable");
        return r.json();
      })
      .then(d=>{
        setData(d);
        setStation(Object.keys(d.series)[0]);
      })
      .catch(()=>setError(true));
  },[]);

  if(error) return <section>Evaluation unavailable.</section>;
  if(!data) return null;

  const c=data.comparison;
  const pct=v=>(v*100).toFixed(2)+"%";

  return <div className="evaluation-v2" id="evaluation">
    <div className="eyebrow">MODEL VALIDATION // V2</div>
    <h2>Predictive Intelligence Lab</h2>
    <p className="small">
      Held-out historical evaluation · {data.samples} samples
    </p>

    <div className="evaluation-grid">
      <section>
        <h2>Confusion Matrix</h2>
        <img className="matrix-image"
          src={`${import.meta.env.BASE_URL}confusion-matrix.png`}
          alt="Random Forest confusion matrix"/>
      </section>

      <section>
        <h2>Class-wise Performance</h2>
        <div className="table-scroll">
          <table>
            <thead><tr>
              <th>Risk</th><th>Precision</th>
              <th>Recall</th><th>F1</th><th>Support</th>
            </tr></thead>
            <tbody>
              {data.classes.map(k=>{
                const r=data.classification_report[k];
                return <tr key={k}>
                  <td>{k}</td>
                  <td>{pct(r.precision)}</td>
                  <td>{pct(r.recall)}</td>
                  <td>{pct(r["f1-score"])}</td>
                  <td>{r.support}</td>
                </tr>;
              })}
            </tbody>
          </table>
        </div>

        <h2>Persistence Baseline</h2>
        <table>
          <thead><tr>
            <th>Metric</th><th>AI</th><th>Baseline</th>
          </tr></thead>
          <tbody>
            <tr><td>Discharge MAE</td>
              <td>{c.lstm_mae.toFixed(2)}</td>
              <td>{c.persistence_mae.toFixed(2)}</td></tr>
            <tr><td>Risk accuracy</td>
              <td>{pct(c.rf_accuracy)}</td>
              <td>{pct(c.persistence_accuracy)}</td></tr>
            <tr><td>Macro F1</td>
              <td>{pct(c.rf_macro_f1)}</td>
              <td>{pct(c.persistence_macro_f1)}</td></tr>
          </tbody>
        </table>
        <p className="small">
          Persistence assumes today's discharge remains
          unchanged for the next three days.
          Lower MAE is better.
        </p>
      </section>
    </div>

    <section>
      <h2>Actual vs Predicted Discharge</h2>
      <select value={station}
        onChange={e=>setStation(e.target.value)}>
        {Object.keys(data.series).map(s=>
          <option key={s} value={s}>
            {s.replaceAll("_"," ").toUpperCase()}
          </option>)}
      </select>
      <ResponsiveContainer width="100%" height={340}>
        <LineChart data={data.series[station]||[]}>
          <XAxis dataKey="date" minTickGap={40}/>
          <YAxis/>
          <Tooltip contentStyle={{
            background:"#161b22",border:"1px solid #30363d"
          }}/>
          <Legend/>
          <Line dataKey="actual" stroke="#58a6ff" dot={false}/>
          <Line dataKey="predicted" stroke="#3fb950" dot={false}/>
          <Line dataKey="baseline" stroke="#d29922"
            strokeDasharray="5 5" dot={false}/>
        </LineChart>
      </ResponsiveContainer>
    </section>

    <section>
      <h2>Station Evaluation</h2>
      <div className="table-scroll"><table>
        <thead><tr>
          <th>Station</th><th>MAE</th><th>Baseline MAE</th>
          <th>R²</th><th>Accuracy</th>
        </tr></thead>
        <tbody>{data.stations.map(s=>
          <tr key={s.station}>
            <td>{s.station.replaceAll("_"," ")}</td>
            <td>{s.mae.toFixed(2)}</td>
            <td>{s.baseline_mae.toFixed(2)}</td>
            <td>{s.r2.toFixed(3)}</td>
            <td>{pct(s.accuracy)}</td>
          </tr>)}</tbody>
      </table></div>
    </section>

    <section>
      <h2>Dataset Integrity</h2>
      <div className="table-scroll"><table>
        <thead><tr>
          <th>Station</th><th>Records</th><th>Missing</th>
          <th>Duplicates</th><th>Negative values</th>
          <th>Date gaps</th>
        </tr></thead>
        <tbody>{data.data_quality.map(s=>
          <tr key={s.station}>
            <td>{s.station.replaceAll("_"," ")}</td>
            <td>{s.records.toLocaleString()}</td>
            <td>{s.missing_values}</td>
            <td>{s.duplicate_dates}</td>
            <td>{s.negative_rain+s.negative_discharge}</td>
            <td>{s.date_gaps}</td>
          </tr>)}</tbody>
      </table></div>
      <p className="small">
        Structural integrity checks do not verify hydrological
        accuracy or original dataset provenance.
      </p>
    </section>
  </div>;
}
