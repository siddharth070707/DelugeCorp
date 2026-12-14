#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
source .venv/bin/activate

echo "=== DELUGECORP V2 UPGRADE ==="

BACKUP="$HOME/DelugeCorp-backup-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BACKUP"
cp -r src public backend/train.py README.md \
  index.html package.json package-lock.json "$BACKUP/"

echo ".venv_old/" >> .gitignore

mkdir -p public docs

echo "[1/7] Creating corporate identity"

cat > public/logo.svg <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
<rect width="100" height="100" rx="18" fill="#0d1117"/>
<path d="M50 10L88 32V68L50 90L12 68V32Z"
fill="none" stroke="#3fb950" stroke-width="5"/>
<path d="M25 43Q37 31 50 43T75 43
M25 56Q37 44 50 56T75 56
M25 69Q37 57 50 69T75 69"
fill="none" stroke="#3fb950" stroke-width="5"/>
</svg>
SVG

echo "[2/7] Evaluating existing models"

cat > backend/evaluate.py <<'PY'
import os
os.environ["TF_CPP_MIN_LOG_LEVEL"] = "2"

import json
from pathlib import Path
import numpy as np
import pandas as pd
import tensorflow as tf
import joblib
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

from sklearn.metrics import (
    confusion_matrix, classification_report,
    accuracy_score, f1_score,
    mean_absolute_error, mean_squared_error,
    r2_score
)
from flood.ml import feats

BASE = Path(__file__).resolve().parent
ROOT = BASE.parent
MODELS = BASE / "ml_models"

thresholds = json.loads(
    (MODELS / "thresholds.json").read_text()
)

lstm = tf.keras.models.load_model(
    MODELS / "lstm.keras", compile=False
)
rf = joblib.load(MODELS / "rf.joblib")

names = ["LOW", "MEDIUM", "HIGH"]

def labels(y):
    return np.where(y >= 1, 2,
                    np.where(y >= .75, 1, 0))

actual_all = []
pred_all = []
risk_all = []
class_all = []
baseline_all = []
baseline_classes = []
stations = []
quality = []
series = {}

for file in sorted((BASE / "data").glob("*.csv")):
    raw = pd.read_csv(file)
    raw["date"] = pd.to_datetime(raw["date"])
    df = raw.dropna().sort_values("date")
    df = df.drop_duplicates("date")

    quality.append({
        "station": file.stem,
        "records": len(raw),
        "missing_values": int(raw.isna().sum().sum()),
        "duplicate_dates": int(raw.date.duplicated().sum()),
        "negative_rain": int((raw.rain < 0).sum()),
        "negative_discharge": int((raw.discharge < 0).sum()),
        "date_gaps": int(
            (df.date.diff().dt.days.dropna() != 1).sum()
        ),
        "start": str(df.date.min().date()),
        "end": str(df.date.max().date())
    })

    rain = df.rain.to_numpy()
    discharge = df.discharge.to_numpy()
    dates = df.date.to_numpy()
    threshold = thresholds[file.stem]

    r, q, f, y, b, ds = [], [], [], [], [], []

    for i in range(max(14, int(len(df)*.85)), len(df)-2):
        target = i + 2
        if dates[target] - dates[i-14] != np.timedelta64(16,"D"):
            continue

        r.append(rain[i-14:i])
        q.append(np.clip(discharge[i-14:i]/threshold,0,5))
        f.append([rain[i-1]]*3)
        y.append(discharge[target])
        b.append(discharge[i-1])
        ds.append(str(dates[target])[:10])

    if not y:
        continue

    r,q,f,y,b = map(np.asarray,(r,q,f,y,b))

    p = lstm.predict(
        [np.stack([r/50,q],-1),f/50],
        verbose=0
    ).ravel()*5

    predicted = p*threshold
    actual_class = labels(y/threshold)
    predicted_class = rf.predict(feats(r,q,p,f))

    actual_all.extend(y)
    pred_all.extend(predicted)
    risk_all.extend(actual_class)
    class_all.extend(predicted_class)
    baseline_all.extend(b)
    baseline_classes.extend(labels(b/threshold))

    stations.append({
        "station": file.stem,
        "samples": len(y),
        "mae": float(mean_absolute_error(y,predicted)),
        "baseline_mae": float(mean_absolute_error(y,b)),
        "r2": float(r2_score(y,predicted)),
        "accuracy": float(accuracy_score(
            actual_class,predicted_class))
    })

    series[file.stem] = [
        {
            "date": d,
            "actual": round(float(a),2),
            "predicted": round(float(pv),2),
            "baseline": round(float(bv),2)
        }
        for d,a,pv,bv in zip(
            ds[-90:],y[-90:],predicted[-90:],b[-90:]
        )
    ]

    print("Evaluated:",file.stem)

cm = confusion_matrix(risk_all,class_all,labels=[0,1,2])

report = classification_report(
    risk_all,class_all,
    labels=[0,1,2],
    target_names=names,
    output_dict=True,
    zero_division=0
)

result = {
    "samples": len(actual_all),
    "classes": names,
    "confusion_matrix": cm.tolist(),
    "classification_report": report,
    "stations": stations,
    "data_quality": quality,
    "series": series,
    "comparison": {
        "lstm_mae": float(mean_absolute_error(
            actual_all,pred_all)),
        "persistence_mae": float(mean_absolute_error(
            actual_all,baseline_all)),
        "lstm_rmse": float(np.sqrt(mean_squared_error(
            actual_all,pred_all))),
        "persistence_rmse": float(np.sqrt(mean_squared_error(
            actual_all,baseline_all))),
        "rf_accuracy": float(accuracy_score(
            risk_all,class_all)),
        "persistence_accuracy": float(accuracy_score(
            risk_all,baseline_classes)),
        "rf_macro_f1": float(f1_score(
            risk_all,class_all,average="macro")),
        "persistence_macro_f1": float(f1_score(
            risk_all,baseline_classes,average="macro"))
    }
}

(ROOT/"public"/"evaluation.json").write_text(
    json.dumps(result,indent=2,allow_nan=False)
)

plt.style.use("dark_background")
fig,ax = plt.subplots(figsize=(7,6))
ax.imshow(cm,cmap="Greens")
ax.set_xticks(range(3),names)
ax.set_yticks(range(3),names)
ax.set_xlabel("Predicted class")
ax.set_ylabel("Actual class")
ax.set_title("DelugeCorp | Random Forest Confusion Matrix")

for i in range(3):
    for j in range(3):
        ax.text(j,i,str(cm[i,j]),ha="center",va="center",
                color="black" if cm[i,j]>cm.max()/2 else "white")

fig.tight_layout()
fig.savefig(ROOT/"public"/"confusion-matrix.png",dpi=160)
plt.close(fig)

print(json.dumps(result["comparison"],indent=2))
print("Evaluation completed without retraining.")
PY

python backend/evaluate.py

echo "[3/7] Building analytics dashboard"

cat > src/Evaluation.jsx <<'JSX'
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
    fetch("/evaluation.json")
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
          src="/confusion-matrix.png"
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
JSX

python - <<'PY'
from pathlib import Path

p=Path("src/App.jsx")
s=p.read_text()

if 'import Evaluation from' not in s:
    s='import Evaluation from "./Evaluation";\n'+s

s=s.replace(
    '<h1>Flood<span>IQ</span></h1>',
    '<h1>Deluge<span>Corp</span></h1>'
)
s=s.replace(
    '<div className="logo">F</div>',
    '<img className="corporate-logo" src="/logo.svg" alt="DelugeCorp"/>'
)
s=s.replace(
    'HYDROLOGICAL INTELLIGENCE',
    'PREDICT THE INEVITABLE'
)
s=s.replace(
    '<ModelIntelligence />',
    '<ModelIntelligence />\n<Evaluation />'
)
s=s.replace(
    '<a href="#models">AI intelligence</a>',
    '<a href="#models">AI intelligence</a>\n'
    '<a href="#evaluation">Validation lab</a>'
)
p.write_text(s)

p=Path("index.html")
s=p.read_text()
if 'href="/logo.svg"' not in s:
    s=s.replace('</head>',
        '<link rel="icon" href="/logo.svg" type="image/svg+xml"/>\n</head>')
p.write_text(s)
PY

cat >> src/styles.css <<'CSS'

/* DELUGECORP V2 */
.corporate-logo {
  width:52px;
  height:52px;
  border-radius:12px;
}

.evaluation-v2 {
  max-width:1500px;
  margin:24px auto;
  padding:20px;
  color:#c9d1d9;
}

.evaluation-v2 section {
  margin:16px 0;
  background:#161b22;
  border:1px solid #30363d;
  border-radius:12px;
  padding:20px;
  min-width:0;
}

.evaluation-grid {
  display:grid;
  grid-template-columns:1fr 1fr;
  gap:16px;
}

.matrix-image {
  display:block;
  width:100%;
  max-width:550px;
  margin:auto;
  border-radius:10px;
}

.table-scroll {
  overflow-x:auto;
}

.evaluation-v2 table {
  width:100%;
  border-collapse:collapse;
  font-size:13px;
}

.evaluation-v2 th,
.evaluation-v2 td {
  padding:12px;
  border-bottom:1px solid #30363d;
  text-align:left;
}

.evaluation-v2 th {
  color:#3fb950;
  background:#0d1117;
}

.evaluation-v2 tr:hover {
  background:#21262d;
}

@media(max-width:850px) {
  .evaluation-grid {
    grid-template-columns:1fr;
  }
}
CSS

echo "[4/7] Generating professional README"

python - <<'PY'
import json
from pathlib import Path

m=json.loads(Path("backend/ml_models/metrics.json").read_text())
e=json.loads(Path("public/evaluation.json").read_text())
c=e["comparison"]

readme=f"""<div align="center">

<img src="public/logo.svg" width="100"/>

# DELUGECORP

### Predict the inevitable.

**AI-Powered Flood Prediction System**

![Python](https://img.shields.io/badge/Python-3.11-blue)
![React](https://img.shields.io/badge/React-Frontend-61DAFB)
![TensorFlow](https://img.shields.io/badge/TensorFlow-LSTM-orange)
![License](https://img.shields.io/badge/License-MIT-green)

</div>

## Overview

DelugeCorp is an academic flood prediction prototype
combining Long Short-Term Memory and Random Forest models
for three-day river discharge forecasting and risk classification.

## Features

- Interactive river monitoring map
- Six Indian river stations
- Historical flood replay
- What-if scenario simulator
- Random Forest risk classification
- LSTM discharge forecasting
- Confusion matrix and class-wise evaluation
- Persistence baseline comparison
- Dataset integrity analysis
- GitHub-inspired dark interface

## Architecture

```mermaid
flowchart TD
    A[Historical rainfall and discharge] --> B[Preprocessing]
    B --> C[14-day input sequence]
    C --> D[LSTM forecast]
    D --> E[Random Forest classifier]
    E --> F[Django REST API]
    F --> G[React dashboard]
    B --> H[Held-out evaluation]
    H --> G
```

## Model performance

| Metric | Result |
|---|---:|
| Random Forest accuracy | {m['random_forest']['accuracy']*100:.2f}% |
| Random Forest macro F1 | {m['random_forest']['f1']:.4f} |
| LSTM R² | {m['lstm']['r2']:.4f} |
| LSTM MAE | {m['lstm']['mae']:.2f} m³/s |
| LSTM RMSE | {m['lstm']['rmse']:.2f} m³/s |
| Test samples | {e['samples']:,} |

## Baseline comparison

| Metric | AI model | Persistence |
|---|---:|---:|
| MAE | {c['lstm_mae']:.2f} | {c['persistence_mae']:.2f} |
| Risk accuracy | {c['rf_accuracy']*100:.2f}% | {c['persistence_accuracy']*100:.2f}% |
| Macro F1 | {c['rf_macro_f1']:.4f} | {c['persistence_macro_f1']:.4f} |

![Confusion matrix](public/confusion-matrix.png)

## Technology stack

Python, TensorFlow, scikit-learn, Django REST Framework,
SQLite, React, Vite, Leaflet and Recharts.

## Installation

Requires Python 3.11, uv, Node.js and npm.

```bash
git clone https://github.com/siddharth070707/DelugeCorp.git
cd DelugeCorp
uv venv --python 3.11 .venv
source .venv/bin/activate
uv pip install -r backend/requirements.txt
npm ci
./start.sh
```

Dashboard: http://localhost:5173

Backend: http://127.0.0.1:8000/api/stations/

## Reproduce evaluation

```bash
source .venv/bin/activate
python backend/evaluate.py
```

Existing trained models are included. Retraining is optional.

## Limitations

- Historical academic prototype, not a live warning service.
- Risk thresholds are statistical, not official flood levels.
- Dataset provenance and station coordinates require validation.
- Some discharge magnitudes require hydrological verification.
- Rainfall forecasting uses persistence during evaluation.
- Model performance does not establish operational reliability.
- Do not use for emergency or evacuation decisions.

## Attribution

Adapted from [FloodWatch-AI](https://github.com/anurag-2705/FloodWatch-AI)
by Anurag Bhardwaj under the MIT License.

Original copyright and license retained.

The upstream project identifies Open-Meteo, ERA5 and GloFAS
as data sources; independent verification remains necessary.

Map data: OpenStreetMap contributors.

## License

MIT — see LICENSE.
"""

Path("README.md").write_text(readme)
PY

echo "[5/7] Checking frontend security"

if npm install -D vite@^6.4.4 && npm run build; then
    echo "Compatible Vite upgrade built successfully."
else
    echo "Upgrade unsuccessful; restoring dependency files."
    cp "$BACKUP/package.json" package.json
    cp "$BACKUP/package-lock.json" package-lock.json
    npm ci
fi

npm audit || echo "Security findings remain; review required."

echo "[6/7] Running validation"

(cd backend && python manage.py check)

python - <<'PY'
import sys
sys.path.insert(0,"backend")
from flood.ml import predict

result=predict([10]*14,[1000]*14,5000,[10]*3)
assert len(result)==3
assert result[0]>=0
assert result[1] in ["LOW","MEDIUM","HIGH"]
assert 0<=result[2]<=1
print("Model inference smoke test passed:",result)
PY

npm run build

echo "[7/7] Preparing GitHub update"

git add README.md .gitignore index.html \
    src public backend/evaluate.py \
    package.json package-lock.json upgrade_v2.sh

git diff --cached --stat

echo "======================================"
echo "DELUGECORP V2 UPGRADE COMPLETE"
echo "Backup: $BACKUP"
echo "Review staged changes before committing."
echo "======================================"
