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
MODELS = BASE / "ml_candidates"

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

(ROOT/"reports"/"v3"/"evaluation.json").write_text(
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
fig.savefig(ROOT/"reports"/"v3"/"confusion-matrix.png",dpi=160)
plt.close(fig)

print(json.dumps(result["comparison"],indent=2))
print("Evaluation completed without retraining.")
