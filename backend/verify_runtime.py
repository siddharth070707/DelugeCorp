"""Verify NumPy LSTM + Random Forest runtime parity (when TF is installed) and process RSS."""
import csv
import json
import os
import sys
from pathlib import Path
import numpy as np

BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE))

from flood import ml


def _rss_mb():
    status = Path("/proc/self/status")
    if status.exists():
        info = {}
        for line in status.read_text().splitlines():
            if line.startswith(("VmRSS:", "VmHWM:")):
                k, v = line.split(":", 1)
                info[k] = round(int(v.strip().split()[0]) / 1024.0, 2)
        return info
    return {}


def _load_sample_windows(limit_per_station=25):
    thresholds = json.loads((BASE / "ml_models" / "thresholds.json").read_text())
    stations = json.loads((BASE / "stations.json").read_text())
    samples = []
    for st in stations:
        thr = thresholds[st["slug"]]
        with open(BASE / "data" / f"{st['slug']}.csv", newline="") as f:
            rows = list(csv.DictReader(f))
        step = max(1, (len(rows) - 20) // limit_per_station)
        for i in range(14, len(rows) - 3, step):
            win = rows[i - 14 : i]
            rain = [float(r["rain"]) for r in win]
            dis = [float(r["discharge"]) for r in win]
            fut = [rain[-1]] * 3
            samples.append((rain, dis, thr, fut))
            if len(samples) % limit_per_station == 0:
                break
    # Add edge cases matching what_if simulator inputs
    samples.append(([0.0] * 11 + [40.0] * 3, [3000.0] * 14, 8000.0, [0.0] * 3))
    samples.append(([0.0] * 14, [0.0] * 14, 100.0, [0.0] * 3))
    samples.append(([80.0] * 14, [60000.0] * 14, 10000.0, [50.0] * 3))
    return samples


def main():
    samples = _load_sample_windows()
    models = ml._load()
    np_lstm = models["lstm"]
    rf = models["rf"]

    max_lstm_diff = 0.0
    rf_mismatches = 0
    max_prob_diff = 0.0

    has_tf = False
    try:
        os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "2")
        import tensorflow as tf
        tf_lstm = tf.keras.models.load_model(ml.MODEL_DIR / "lstm.keras", compile=False)
        has_tf = True
    except ImportError:
        tf_lstm = None

    for rain_14, dis_14, thr, fut in samples:
        r_arr = np.asarray(rain_14, dtype=np.float64)[None]
        q_arr = np.clip(np.asarray(dis_14, dtype=np.float64)[None] / thr, 0.0, 5.0)
        f_arr = np.asarray(fut, dtype=np.float64)[None]
        inputs = [np.stack([r_arr / 50.0, q_arr], -1), f_arr / 50.0]

        np_raw = float(np_lstm.predict(inputs, verbose=0)[0, 0]) * 5.0
        np_out, np_risk, np_prob = ml.predict(rain_14, dis_14, thr, fut)

        if has_tf:
            tf_raw = float(tf_lstm.predict(inputs, verbose=0)[0, 0]) * 5.0
            max_lstm_diff = max(max_lstm_diff, abs(tf_raw - np_raw))

            tf_proba = dict(zip(rf.classes_, rf.predict_proba(ml.feats(r_arr, q_arr, np.array([tf_raw]), f_arr))[0]))
            tf_risk = ml.CLASSES[int(max(tf_proba, key=tf_proba.get))]
            tf_prob = float(tf_proba.get(2, 0.0))

            if tf_risk != np_risk:
                rf_mismatches += 1
            max_prob_diff = max(max_prob_diff, abs(tf_prob - np_prob))

    print(f"Samples tested: {len(samples)}")
    if has_tf:
        print(f"TF vs NumPy LSTM max abs diff (normalized pred): {max_lstm_diff:.3e}")
        print(f"RF classification mismatches: {rf_mismatches}")
        print(f"RF HIGH-probability max diff: {max_prob_diff:.3e}")
        assert max_lstm_diff < 1e-4, f"LSTM parity failed: {max_lstm_diff}"
        assert rf_mismatches == 0, f"RF classification mismatch count: {rf_mismatches}"
    else:
        print("TensorFlow not installed in this environment; ran lightweight NumPy+RF inference check.")

    print("Process memory (MB):", _rss_mb())


if __name__ == "__main__":
    main()
