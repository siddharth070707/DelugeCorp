"""Export trained V2 LSTM weights, Random Forest decision trees, and historical CSVs for browser-side JS inference."""
import io
import json
import shutil
import struct
import zipfile
from pathlib import Path
import h5py
import joblib
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
BACKEND = ROOT / "backend"
MODEL_DIR = BACKEND / "ml_models"
OUT_DIR = ROOT / "public" / "model-data"


def _read_layer_vars(group):
    vars_group = group["cell"]["vars"] if "cell" in group else group["vars"]
    keys = sorted(vars_group.keys(), key=int)
    return [np.asarray(vars_group[k], dtype=np.float32) for k in keys]


def export_lstm():
    with zipfile.ZipFile(MODEL_DIR / "lstm.keras", "r") as zf:
        weights_bytes = zf.read("model.weights.h5")

    with h5py.File(io.BytesIO(weights_bytes), "r") as h5f:
        layers = h5f["layers"]
        lk, lrk, lb = _read_layer_vars(layers["lstm"])
        d1k, d1b = _read_layer_vars(layers["dense"])
        d2k, d2b = _read_layer_vars(layers["dense_1"])

    payload = {
        "units": int(lrk.shape[0]),
        "input_dim": int(lk.shape[0]),
        "lstm_kernel": lk.astype(np.float32).ravel().tolist(),
        "lstm_rec_kernel": lrk.astype(np.float32).ravel().tolist(),
        "lstm_bias": lb.astype(np.float32).ravel().tolist(),
        "dense1_kernel": d1k.astype(np.float32).ravel().tolist(),
        "dense1_bias": d1b.astype(np.float32).ravel().tolist(),
        "dense2_kernel": d2k.astype(np.float32).ravel().tolist(),
        "dense2_bias": d2b.astype(np.float32).ravel().tolist(),
    }
    out = OUT_DIR / "lstm-weights.json"
    out.write_text(json.dumps(payload, separators=(",", ":")))
    print(f"Exported {out} ({out.stat().st_size:,} bytes)")


def export_rf():
    rf = joblib.load(MODEL_DIR / "rf.joblib")
    n_trees = len(rf.estimators_)
    n_classes = len(rf.classes_)
    counts = np.array([t.tree_.node_count for t in rf.estimators_], dtype=np.uint32)
    total_nodes = int(counts.sum())
    assert int(counts.max()) < 65535, "Tree exceeds uint16 node index range"

    thresholds = np.empty(total_nodes, dtype=np.float64)
    probs = np.empty((total_nodes, n_classes), dtype=np.float32)
    left = np.empty(total_nodes, dtype=np.uint16)
    right = np.empty(total_nodes, dtype=np.uint16)
    feature = np.empty(total_nodes, dtype=np.int8)

    offset = 0
    for est in rf.estimators_:
        tr = est.tree_
        cnt = tr.node_count
        sl = slice(offset, offset + cnt)
        feat = tr.feature.astype(np.int8)
        feature[sl] = feat
        thresholds[sl] = tr.threshold.astype(np.float64)

        cl = tr.children_left.copy()
        cr = tr.children_right.copy()
        cl[cl < 0] = 0
        cr[cr < 0] = 0
        left[sl] = cl.astype(np.uint16)
        right[sl] = cr.astype(np.uint16)

        vals = tr.value[:, 0, :].astype(np.float64)
        sums = vals.sum(axis=1, keepdims=True)
        sums[sums == 0] = 1.0
        probs[sl] = (vals / sums).astype(np.float32)
        offset += cnt

    out = OUT_DIR / "rf-trees.bin"
    with open(out, "wb") as f:
        f.write(b"DTRF")
        f.write(struct.pack("<III", n_trees, total_nodes, n_classes))
        f.write(counts.tobytes())
        f.write(thresholds.tobytes())
        f.write(probs.tobytes())
        f.write(left.tobytes())
        f.write(right.tobytes())
        f.write(feature.tobytes())
    print(f"Exported {out} ({out.stat().st_size:,} bytes, {n_trees} trees, {total_nodes} nodes)")


def export_stations_and_csvs():
    stations = json.loads((BACKEND / "stations.json").read_text())
    thresholds = json.loads((MODEL_DIR / "thresholds.json").read_text())
    data_out = OUT_DIR / "data"
    data_out.mkdir(parents=True, exist_ok=True)

    enriched = []
    for idx, st in enumerate(stations, start=1):
        enriched.append({
            "id": idx,
            "slug": st["slug"],
            "name": st["name"],
            "river": st["river"],
            "lat": st["lat"],
            "lon": st["lon"],
            "danger_level": float(thresholds[st["slug"]]),
        })
        shutil.copy2(BACKEND / "data" / f"{st['slug']}.csv", data_out / f"{st['slug']}.csv")

    out = OUT_DIR / "stations.json"
    out.write_text(json.dumps(enriched, separators=(",", ":")))
    print(f"Exported {out} and {len(enriched)} CSV datasets")


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    export_lstm()
    export_rf()
    export_stations_and_csvs()


if __name__ == "__main__":
    main()
