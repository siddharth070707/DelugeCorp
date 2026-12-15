"""Phase 5B — Lightweight Global V4 LSTM + Random Forest Training, Evaluation,
Geographic Holdout Validation, and Compact Browser Binary Export.

- Reads corrected 22-basin CSVs from backend/v4_data/ (leaves backend/data/ untouched).
- Fits ALL normalization parameters (log1p mean/std, p95 scale) strictly per basin train partition.
- Prevents temporal leakage (16-day boundary buffer) and geographical leakage (6-fold LOCO test).
- Trains CPU-efficient float32 Residual LSTM (32 units) with Adam + EarlyStopping in pure NumPy
  and depth-bounded RandomForestClassifier (scikit-learn), requiring zero GPU or bloat installs.
- Exports compact browser artifacts (public/model-data/v4-lstm-weights.json, v4-rf-trees.bin,
  v4-stations.json, public/v4-evaluation.json).
"""
import csv
import json
import math
import struct
import time
from datetime import datetime
from pathlib import Path

import joblib
import numpy as np
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import (
    accuracy_score,
    confusion_matrix,
    f1_score,
    mean_absolute_error,
    mean_squared_error,
    precision_score,
    r2_score,
    recall_score,
)

BASE = Path(__file__).resolve().parent
DATA_DIR = BASE / "v4_data"
MODEL_DIR = BASE / "v4_models"
PUBLIC_DIR = BASE.parent / "public"
BROWSER_MODEL_DIR = PUBLIC_DIR / "model-data"

MODEL_DIR.mkdir(exist_ok=True)
BROWSER_MODEL_DIR.mkdir(exist_ok=True)

WINDOW = 14
HORIZON = 3
MEDIUM_AT = 0.75
HIGH_AT = 1.0
RNG_SEED = 42


def _sigmoid(x):
    return np.where(x >= 0, 1.0 / (1.0 + np.exp(-x)), np.exp(x) / (1.0 + np.exp(x)))


class NumpyResidualLSTM:
    """32-unit Residual LSTM regressor trained with Adam + EarlyStopping in float32 NumPy."""

    def __init__(self, in_dim=4, ctx_dim=3, units=32, dense_units=32, seed=42):
        rng = np.random.default_rng(seed)
        self.in_dim = in_dim
        self.ctx_dim = ctx_dim
        self.units = units
        self.dense_units = dense_units

        # Glorot uniform & orthogonal init matching Keras conventions
        lim_lk = math.sqrt(6.0 / (in_dim + units))
        self.lk = rng.uniform(-lim_lk, lim_lk, (in_dim, 4 * units)).astype(np.float32)

        # 4 separate orthogonal (units, units) blocks for (i, f, g, o) gates -> (units, 4*units)
        self.lrk = (
            np.concatenate(
                [np.linalg.qr(rng.standard_normal((units, units)))[0] for _ in range(4)],
                axis=1,
            ).astype(np.float32)
            * 0.5
        )
        self.lb = np.zeros(4 * units, dtype=np.float32)
        self.lb[units : 2 * units] = 1.0  # Forget gate bias = +1 for gradient stability

        lim_d1 = math.sqrt(6.0 / ((units + ctx_dim) + dense_units))
        self.d1k = rng.uniform(-lim_d1, lim_d1, (units + ctx_dim, dense_units)).astype(np.float32)
        self.d1b = np.zeros(dense_units, dtype=np.float32)

        lim_d2 = math.sqrt(6.0 / (dense_units + 1))
        self.d2k = rng.uniform(-lim_d2, lim_d2, (dense_units, 1)).astype(np.float32) * 0.25
        self.d2b = np.zeros(1, dtype=np.float32)

    def params(self):
        return [self.lk, self.lrk, self.lb, self.d1k, self.d1b, self.d2k, self.d2b]

    def set_params(self, arrs):
        self.lk, self.lrk, self.lb, self.d1k, self.d1b, self.d2k, self.d2b = [a.copy() for a in arrs]

    def predict_delta_z(self, x_seq, x_ctx, batch_size=2048):
        preds = np.empty(len(x_seq), dtype=np.float32)
        u = self.units
        for start in range(0, len(x_seq), batch_size):
            xs = x_seq[start : start + batch_size]
            xc = x_ctx[start : start + batch_size]
            b = len(xs)
            h = np.zeros((b, u), dtype=np.float32)
            c = np.zeros((b, u), dtype=np.float32)
            for t in range(xs.shape[1]):
                z = xs[:, t, :] @ self.lk + h @ self.lrk + self.lb
                ig = _sigmoid(z[:, :u])
                fg = _sigmoid(z[:, u : 2 * u])
                cg = np.tanh(z[:, 2 * u : 3 * u])
                og = _sigmoid(z[:, 3 * u :])
                c = fg * c + ig * cg
                h = og * np.tanh(c)
            cat = np.concatenate([h, xc], axis=1)
            d1 = np.maximum(0.0, cat @ self.d1k + self.d1b)
            preds[start : start + batch_size] = (d1 @ self.d2k + self.d2b).ravel()
        return preds

    def _forward_backward(self, xs, xc, y_delta):
        u = self.units
        bsz, steps, _ = xs.shape
        hs = [np.zeros((bsz, u), dtype=np.float32)]
        cs = [np.zeros((bsz, u), dtype=np.float32)]
        igs, fgs, cgs, ogs, tanhc = [], [], [], [], []

        for t in range(steps):
            z = xs[:, t, :] @ self.lk + hs[-1] @ self.lrk + self.lb
            ig = _sigmoid(z[:, :u])
            fg = _sigmoid(z[:, u : 2 * u])
            cg = np.tanh(z[:, 2 * u : 3 * u])
            og = _sigmoid(z[:, 3 * u :])
            c_new = fg * cs[-1] + ig * cg
            tc = np.tanh(c_new)
            h_new = og * tc
            igs.append(ig)
            fgs.append(fg)
            cgs.append(cg)
            ogs.append(og)
            cs.append(c_new)
            tanhc.append(tc)
            hs.append(h_new)

        cat = np.concatenate([hs[-1], xc], axis=1)
        d1_pre = cat @ self.d1k + self.d1b
        d1 = np.maximum(0.0, d1_pre)
        out = (d1 @ self.d2k + self.d2b).ravel()

        # Smooth Huber-like MSE loss for robustness against extreme monsoon outliers
        err = out - y_delta
        abs_e = np.abs(err)
        delta_huber = np.float32(1.5)
        loss = float(
            np.mean(
                np.where(abs_e <= delta_huber, 0.5 * err * err, delta_huber * (abs_e - 0.5 * delta_huber))
            )
        )
        dout = np.clip(err, -delta_huber, delta_huber)[:, None] / bsz

        gd2k = d1.T @ dout + 1e-4 * self.d2k
        gd2b = dout.sum(axis=0)
        dd1 = (dout @ self.d2k.T) * (d1_pre > 0)
        gd1k = cat.T @ dd1 + 1e-4 * self.d1k
        gd1b = dd1.sum(axis=0)
        dh = (dd1 @ self.d1k.T)[:, :u]
        dc = np.zeros_like(dh)

        glk = np.zeros_like(self.lk)
        glrk = np.zeros_like(self.lrk)
        glb = np.zeros_like(self.lb)

        for t in range(steps - 1, -1, -1):
            og = ogs[t]
            ig = igs[t]
            fg = fgs[t]
            cg = cgs[t]
            tc = tanhc[t]
            c_prev = cs[t]

            dog = dh * tc * og * (1.0 - og)
            dc_tot = dh * og * (1.0 - tc * tc) + dc
            dig = dc_tot * cg * ig * (1.0 - ig)
            dfg = dc_tot * c_prev * fg * (1.0 - fg)
            dcg = dc_tot * ig * (1.0 - cg * cg)

            dz = np.concatenate([dig, dfg, dcg, dog], axis=1)
            glk += xs[:, t, :].T @ dz
            glrk += hs[t].T @ dz
            glb += dz.sum(axis=0)

            dh = dz @ self.lrk.T
            dc = dc_tot * fg

        glk += 1e-4 * self.lk
        glrk += 1e-4 * self.lrk
        grads = [glk, glrk, glb, gd1k, gd1b, gd2k, gd2b]
        # Global gradient norm clip (5.0)
        norm = math.sqrt(sum(float(np.sum(g * g)) for g in grads))
        if norm > 5.0:
            scale = np.float32(5.0 / norm)
            grads = [g * scale for g in grads]
        return loss, grads

    def fit(self, x_seq, x_ctx, y_delta, val_seq, val_ctx, val_y, epochs=16, batch_size=512, lr=1.5e-3, patience=3):
        rng = np.random.default_rng(RNG_SEED)
        ps = self.params()
        m_adam = [np.zeros_like(p) for p in ps]
        v_adam = [np.zeros_like(p) for p in ps]
        beta1, beta2, eps = 0.9, 0.999, 1e-7
        step = 0
        best_val = float("inf")
        best_weights = [p.copy() for p in ps]
        wait = 0
        n = len(x_seq)

        history = []
        for ep in range(1, epochs + 1):
            t0 = time.perf_counter()
            perm = rng.permutation(n)
            tr_losses = []
            for start in range(0, n, batch_size):
                idx = perm[start : start + batch_size]
                loss, grads = self._forward_backward(x_seq[idx], x_ctx[idx], y_delta[idx])
                tr_losses.append(loss)
                step += 1
                bc1 = 1.0 - beta1**step
                bc2 = 1.0 - beta2**step
                for k, (p, g) in enumerate(zip(ps, grads)):
                    m_adam[k] = beta1 * m_adam[k] + (1.0 - beta1) * g
                    v_adam[k] = beta2 * v_adam[k] + (1.0 - beta2) * (g * g)
                    m_hat = m_adam[k] / bc1
                    v_hat = v_adam[k] / bc2
                    p -= lr * m_hat / (np.sqrt(v_hat) + eps)

            val_pred = self.predict_delta_z(val_seq, val_ctx)
            val_loss = float(np.mean((val_pred - val_y) ** 2))
            dt = time.perf_counter() - t0
            history.append({"epoch": ep, "train_huber": float(np.mean(tr_losses)), "val_mse": val_loss, "sec": round(dt, 2)})
            print(f"  Epoch {ep:02d}/{epochs} | train_loss={history[-1]['train_huber']:.4f} | val_mse={val_loss:.4f} ({dt:.1f}s)")

            if val_loss < best_val - 1e-4:
                best_val = val_loss
                best_weights = [p.copy() for p in ps]
                wait = 0
            else:
                wait += 1
                if wait >= patience:
                    print(f"  Early stopping at epoch {ep} (best val_mse={best_val:.4f})")
                    break

        self.set_params(best_weights)
        return history

    def to_json_dict(self):
        return {
            "version": "v4-global-normalized-lstm",
            "units": int(self.units),
            "in_dim": int(self.in_dim),
            "ctx_dim": int(self.ctx_dim),
            "dense_units": int(self.dense_units),
            "lk": self.lk.ravel().tolist(),
            "lrk": self.lrk.ravel().tolist(),
            "lb": self.lb.ravel().tolist(),
            "d1k": self.d1k.ravel().tolist(),
            "d1b": self.d1b.ravel().tolist(),
            "d2k": self.d2k.ravel().tolist(),
            "d2b": self.d2b.ravel().tolist(),
        }


def load_station_series(station):
    csv_path = DATA_DIR / f"{station['id']}.csv"
    dates, rains, discharges = [], [], []
    with csv_path.open("r", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            dates.append(row["date"])
            rains.append(float(row["rain"]))
            discharges.append(float(row["discharge"]))
    return dates, np.array(rains, dtype=np.float32), np.array(discharges, dtype=np.float32)


def build_station_samples(station):
    dates, rain, discharge = load_station_series(station)
    n = len(dates)
    train_end = int(n * 0.70)
    val_end = int(n * 0.85)

    # Strictly fit basin parameters on train slice [0:train_end] ONLY
    tr_q = discharge[:train_end]
    tr_log = np.log1p(tr_q)
    mu_log = float(np.mean(tr_log))
    sigma_log = float(max(0.25, np.std(tr_log)))
    threshold_p95 = float(max(1.0, np.percentile(tr_q, 95)))

    doys = np.array([datetime.strptime(d, "%Y-%m-%d").timetuple().tm_yday for d in dates], dtype=np.float32)
    sin_doy = np.sin(2.0 * math.pi * doys / 365.25).astype(np.float32)
    cos_doy = np.cos(2.0 * math.pi * doys / 365.25).astype(np.float32)

    rain_log = (np.log1p(np.maximum(0.0, rain)) / 4.0).astype(np.float32)
    q_z = np.clip((np.log1p(np.maximum(0.0, discharge)) - mu_log) / sigma_log, -6.0, 6.0).astype(np.float32)

    # Date epoch array for fast gap checks
    day_ordinals = np.array([datetime.strptime(d, "%Y-%m-%d").toordinal() for d in dates], dtype=np.int32)

    splits = {"train": [], "val": [], "test": []}
    for i in range(WINDOW, n - HORIZON + 1):
        target = i + HORIZON - 1
        if day_ordinals[target] - day_ordinals[i - WINDOW] != 16:
            continue

        if target < train_end:
            split = "train"
        elif i >= train_end and target < val_end:
            split = "val"
        elif i >= val_end:
            split = "test"
        else:
            continue

        seq = np.stack(
            [
                rain_log[i - WINDOW : i],
                q_z[i - WINDOW : i],
                sin_doy[i - WINDOW : i],
                cos_doy[i - WINDOW : i],
            ],
            axis=-1,
        )
        recent_r3 = float(np.log1p(np.mean(rain[i - 3 : i])) / 4.0)
        ctx = np.array([recent_r3, sin_doy[target], cos_doy[target]], dtype=np.float32)
        z_last = float(q_z[i - 1])
        z_target = float(q_z[target])
        splits[split].append(
            {
                "seq": seq,
                "ctx": ctx,
                "delta_z": np.float32(z_target - z_last),
                "z_last": np.float32(z_last),
                "rain14": rain[i - WINDOW : i],
                "q_last": float(discharge[i - 1]),
                "q_minus4": float(discharge[i - 4]),
                "y_true": float(discharge[target]),
                "date": dates[target],
                "window_dates": dates[i - WINDOW : i],
                "sin_t": float(sin_doy[target]),
                "cos_t": float(cos_doy[target]),
            }
        )

    stats = {
        "id": station["id"],
        "name": station["name"],
        "river": station["river"],
        "country": station["country"],
        "continent": station["continent"],
        "mu_log": mu_log,
        "sigma_log": sigma_log,
        "threshold_p95": threshold_p95,
        "train_rows": train_end,
        "train_end_date": dates[train_end - 1],
        "val_end_date": dates[val_end - 1],
        "test_start_date": splits["test"][0]["date"] if splits["test"] else None,
        "test_end_date": splits["test"][-1]["date"] if splits["test"] else None,
    }
    return stats, splits


def build_rf_features(rows, pred_q, stats_map):
    feats = np.empty((len(rows), 10), dtype=np.float32)
    for k, (row, pq) in enumerate(zip(rows, pred_q)):
        st = stats_map[row["station_id"]]
        thr = st["threshold_p95"]
        r14 = row["rain14"]
        r3 = float(np.log1p(np.sum(r14[-3:])))
        r7 = float(np.log1p(np.sum(r14[-7:])))
        r14s = float(np.log1p(np.sum(r14)))
        ql = row["q_last"]
        qm4 = row["q_minus4"]
        z_pred = (math.log1p(max(0.0, pq)) - st["mu_log"]) / st["sigma_log"]
        feats[k] = [
            r3,
            r7,
            r14s,
            min(8.0, ql / thr),
            max(-5.0, min(5.0, (ql - qm4) / thr)),
            min(8.0, pq / thr),
            float(row["z_last"]),
            float(z_pred - row["z_last"]),
            row["sin_t"],
            row["cos_t"],
        ]
    return feats


def risk_classes(y, thr):
    ratio = y / thr
    return np.where(ratio >= HIGH_AT, 2, np.where(ratio >= MEDIUM_AT, 1, 0))


def pack_rows(station_list, splits_by_id, split_name):
    all_rows = []
    for st in station_list:
        for item in splits_by_id[st["id"]][split_name]:
            all_rows.append({**item, "station_id": st["id"]})
    x_seq = np.stack([r["seq"] for r in all_rows]).astype(np.float32)
    x_ctx = np.stack([r["ctx"] for r in all_rows]).astype(np.float32)
    y_dz = np.array([r["delta_z"] for r in all_rows], dtype=np.float32)
    return all_rows, x_seq, x_ctx, y_dz


def decode_discharge(rows, delta_z_pred, stats_map):
    out = np.empty(len(rows), dtype=np.float64)
    for i, (r, dz) in enumerate(zip(rows, delta_z_pred)):
        st = stats_map[r["station_id"]]
        z_hat = np.clip(float(r["z_last"]) + float(dz), -6.5, 6.5)
        out[i] = max(0.0, math.expm1(z_hat * st["sigma_log"] + st["mu_log"]))
    return out


def compute_metrics(y_true, y_pred, persist_pred, thrs, actual_cls, rf_cls, persist_cls):
    nmae_ai = float(np.mean(np.abs(y_true - y_pred) / thrs))
    nmae_pers = float(np.mean(np.abs(y_true - persist_pred) / thrs))
    nrmse_ai = float(math.sqrt(np.mean(((y_true - y_pred) / thrs) ** 2)))
    nrmse_pers = float(math.sqrt(np.mean(((y_true - persist_pred) / thrs) ** 2)))
    log_rmse_ai = float(math.sqrt(np.mean((np.log1p(y_true) - np.log1p(y_pred)) ** 2)))
    log_rmse_pers = float(math.sqrt(np.mean((np.log1p(y_true) - np.log1p(persist_pred)) ** 2)))

    mae = float(mean_absolute_error(y_true, y_pred))
    rmse = float(math.sqrt(mean_squared_error(y_true, y_pred)))
    r2 = float(r2_score(y_true, y_pred))
    p_mae = float(mean_absolute_error(y_true, persist_pred))
    p_rmse = float(math.sqrt(mean_squared_error(y_true, persist_pred)))
    p_r2 = float(r2_score(y_true, persist_pred))

    acc = float(accuracy_score(actual_cls, rf_cls))
    prec = float(precision_score(actual_cls, rf_cls, average="macro", zero_division=0))
    rec = float(recall_score(actual_cls, rf_cls, average="macro", zero_division=0))
    f1 = float(f1_score(actual_cls, rf_cls, average="macro", zero_division=0))
    high_rec = float(recall_score(actual_cls == 2, rf_cls == 2, zero_division=0))

    p_acc = float(accuracy_score(actual_cls, persist_cls))
    p_f1 = float(f1_score(actual_cls, persist_cls, average="macro", zero_division=0))
    p_high_rec = float(recall_score(actual_cls == 2, persist_cls == 2, zero_division=0))

    cm = confusion_matrix(actual_cls, rf_cls, labels=[0, 1, 2]).tolist()
    return {
        "samples": int(len(y_true)),
        "lstm": {
            "mae": mae,
            "rmse": rmse,
            "r2": r2,
            "nmae": nmae_ai,
            "nrmse": nrmse_ai,
            "log_rmse": log_rmse_ai,
        },
        "persistence": {
            "mae": p_mae,
            "rmse": p_rmse,
            "r2": p_r2,
            "nmae": nmae_pers,
            "nrmse": nrmse_pers,
            "log_rmse": log_rmse_pers,
            "accuracy": p_acc,
            "macro_f1": p_f1,
            "high_recall": p_high_rec,
        },
        "random_forest": {
            "accuracy": acc,
            "precision": prec,
            "recall": rec,
            "f1": f1,
            "high_recall": high_rec,
        },
        "confusion_matrix": cm,
        "skill_vs_persistence_nmae_pct": round((1.0 - nmae_ai / max(1e-9, nmae_pers)) * 100.0, 2),
        "beats_persistence_nmae": bool(nmae_ai < nmae_pers),
        "beats_persistence_macro_f1": bool(f1 > p_f1),
    }


def export_compact_rf_binary(rf, out_path: Path):
    """Export sklearn RandomForestClassifier to compact DTRF v1 binary format for browser inference."""
    n_trees = len(rf.estimators_)
    n_classes = int(rf.n_classes_)
    tree_counts = np.array([e.tree_.node_count for e in rf.estimators_], dtype=np.uint32)
    total_nodes = int(tree_counts.sum())

    thresholds = np.empty(total_nodes, dtype=np.float64)
    probs = np.empty((total_nodes, n_classes), dtype=np.float32)
    left = np.empty(total_nodes, dtype=np.uint16)
    right = np.empty(total_nodes, dtype=np.uint16)
    feature = np.empty(total_nodes, dtype=np.int8)

    cursor = 0
    for est in rf.estimators_:
        t = est.tree_
        cnt = t.node_count
        if cnt >= 65535:
            raise ValueError(f"Tree exceeded uint16 node limit: {cnt}")
        thresholds[cursor : cursor + cnt] = t.threshold
        vals = t.value[:, 0, :]
        row_sums = np.maximum(1e-12, vals.sum(axis=1, keepdims=True))
        probs[cursor : cursor + cnt] = (vals / row_sums).astype(np.float32)
        left[cursor : cursor + cnt] = np.clip(t.children_left, 0, cnt - 1).astype(np.uint16)
        right[cursor : cursor + cnt] = np.clip(t.children_right, 0, cnt - 1).astype(np.uint16)
        feature[cursor : cursor + cnt] = np.where(t.children_left == -1, -1, t.feature).astype(np.int8)
        cursor += cnt

    with out_path.open("wb") as f:
        f.write(struct.pack("<4sIII", b"DTRF", n_trees, total_nodes, n_classes))
        f.write(tree_counts.tobytes())
        f.write(thresholds.tobytes())
        f.write(probs.tobytes())
        f.write(left.tobytes())
        f.write(right.tobytes())
        f.write(feature.tobytes())


def main():
    t_start = time.perf_counter()
    stations = json.loads((BASE / "v4_stations.json").read_text())
    stats_map = {}
    splits_by_id = {}

    print("1. Building chronological leakage-free datasets for 22 global stations...")
    for st in stations:
        stats, splits = build_station_samples(st)
        stats_map[st["id"]] = stats
        splits_by_id[st["id"]] = splits
        print(
            f"  {st['id']:30s} | p95={stats['threshold_p95']:9.1f} | "
            f"train={len(splits['train'])} val={len(splits['val'])} test={len(splits['test'])}"
        )

    tr_rows, xtr_s, xtr_c, ytr_dz = pack_rows(stations, splits_by_id, "train")
    va_rows, xva_s, xva_c, yva_dz = pack_rows(stations, splits_by_id, "val")
    te_rows, xte_s, xte_c, yte_dz = pack_rows(stations, splits_by_id, "test")

    print(f"\nTotal chronological samples: train={len(tr_rows)}, val={len(va_rows)}, test={len(te_rows)}")
    print("\n2. Training Global V4 Residual LSTM (32 units, float32 NumPy Adam)...")
    lstm = NumpyResidualLSTM(in_dim=4, ctx_dim=3, units=32, dense_units=32, seed=RNG_SEED)
    t_lstm0 = time.perf_counter()
    lstm_history = lstm.fit(xtr_s, xtr_c, ytr_dz, xva_s, xva_c, yva_dz, epochs=12, batch_size=512, lr=1.5e-3, patience=3)
    lstm_train_sec = time.perf_counter() - t_lstm0

    # Generate validation & test LSTM predictions
    va_dz_pred = lstm.predict_delta_z(xva_s, xva_c)
    te_dz_pred = lstm.predict_delta_z(xte_s, xte_c)
    va_q_pred = decode_discharge(va_rows, va_dz_pred, stats_map)
    te_q_pred = decode_discharge(te_rows, te_dz_pred, stats_map)

    print("\n3. Training Global V4 Random Forest on out-of-sample validation predictions...")
    t_rf0 = time.perf_counter()
    va_feats = build_rf_features(va_rows, va_q_pred, stats_map)
    te_feats = build_rf_features(te_rows, te_q_pred, stats_map)
    va_thrs = np.array([stats_map[r["station_id"]]["threshold_p95"] for r in va_rows])
    te_thrs = np.array([stats_map[r["station_id"]]["threshold_p95"] for r in te_rows])

    va_y = np.array([r["y_true"] for r in va_rows])
    te_y = np.array([r["y_true"] for r in te_rows])
    te_persist = np.array([r["q_last"] for r in te_rows])

    va_cls = risk_classes(va_y, va_thrs)
    te_cls = risk_classes(te_y, te_thrs)
    te_persist_cls = risk_classes(te_persist, te_thrs)

    rf = RandomForestClassifier(
        n_estimators=60,
        max_depth=10,
        min_samples_leaf=10,
        class_weight="balanced",
        random_state=RNG_SEED,
        n_jobs=-1,
    )
    rf.fit(va_feats, va_cls)
    rf_train_sec = time.perf_counter() - t_rf0
    te_rf_cls = rf.predict(te_feats)

    global_metrics = compute_metrics(te_y, te_q_pred, te_persist, te_thrs, te_cls, te_rf_cls, te_persist_cls)
    print("\nGlobal V4 Test Summary:", json.dumps(global_metrics, indent=2))

    # Per-river metrics
    per_river = []
    idx_by_id = {}
    for i, r in enumerate(te_rows):
        idx_by_id.setdefault(r["station_id"], []).append(i)

    for st in stations:
        idxs = idx_by_id[st["id"]]
        m = compute_metrics(
            te_y[idxs], te_q_pred[idxs], te_persist[idxs], te_thrs[idxs],
            te_cls[idxs], te_rf_cls[idxs], te_persist_cls[idxs]
        )
        per_river.append({
            "id": st["id"],
            "name": st["name"],
            "river": st["river"],
            "country": st["country"],
            "continent": st["continent"],
            **m,
            "promoted_experimental": bool(m["beats_persistence_nmae"] and m["lstm"]["r2"] >= 0.50),
        })

    # Per-continent metrics (chronological held-out years)
    per_continent = []
    for cont in sorted(set(s["continent"] for s in stations)):
        idxs = [i for i, r in enumerate(te_rows) if stats_map[r["station_id"]]["continent"] == cont]
        m = compute_metrics(
            te_y[idxs], te_q_pred[idxs], te_persist[idxs], te_thrs[idxs],
            te_cls[idxs], te_rf_cls[idxs], te_persist_cls[idxs]
        )
        per_continent.append({"continent": cont, **m})

    # 4. Geographically Held-Out Evaluation (Leave-One-Continent-Out zero-shot basin transfer)
    print("\n4. Running Leave-One-Continent-Out (LOCO) Zero-Shot Transfer Evaluation...")
    loco_results = []
    for held_cont in sorted(set(s["continent"] for s in stations)):
        train_sts = [s for s in stations if s["continent"] != held_cont]
        test_sts = [s for s in stations if s["continent"] == held_cont]

        ltr_r, lxtr_s, lxtr_c, lytr_dz = pack_rows(train_sts, splits_by_id, "train")
        lva_r, lxva_s, lxva_c, lyva_dz = pack_rows(train_sts, splits_by_id, "val")
        lte_r, lxte_s, lxte_c, _ = pack_rows(test_sts, splits_by_id, "test")

        l_lstm = NumpyResidualLSTM(in_dim=4, ctx_dim=3, units=32, dense_units=32, seed=RNG_SEED)
        l_lstm.fit(lxtr_s, lxtr_c, lytr_dz, lxva_s, lxva_c, lyva_dz, epochs=6, batch_size=512, lr=1.5e-3, patience=2)

        l_va_q = decode_discharge(lva_r, l_lstm.predict_delta_z(lxva_s, lxva_c), stats_map)
        l_te_q = decode_discharge(lte_r, l_lstm.predict_delta_z(lxte_s, lxte_c), stats_map)

        l_va_thrs = np.array([stats_map[r["station_id"]]["threshold_p95"] for r in lva_r])
        l_te_thrs = np.array([stats_map[r["station_id"]]["threshold_p95"] for r in lte_r])
        l_va_y = np.array([r["y_true"] for r in lva_r])
        l_te_y = np.array([r["y_true"] for r in lte_r])
        l_te_p = np.array([r["q_last"] for r in lte_r])

        l_rf = RandomForestClassifier(
            n_estimators=40, max_depth=9, min_samples_leaf=10, class_weight="balanced", random_state=RNG_SEED, n_jobs=-1
        )
        l_rf.fit(build_rf_features(lva_r, l_va_q, stats_map), risk_classes(l_va_y, l_va_thrs))
        l_rf_cls = l_rf.predict(build_rf_features(lte_r, l_te_q, stats_map))

        lm = compute_metrics(
            l_te_y, l_te_q, l_te_p, l_te_thrs,
            risk_classes(l_te_y, l_te_thrs), l_rf_cls, risk_classes(l_te_p, l_te_thrs)
        )
        loco_results.append({"held_out_continent": held_cont, "basins": len(test_sts), **lm})
        print(
            f"  LOCO [{held_cont:14s}] nMAE={lm['lstm']['nmae']:.4f} vs Pers={lm['persistence']['nmae']:.4f} "
            f"({lm['skill_vs_persistence_nmae_pct']:+.2f}%) | MacroF1={lm['random_forest']['f1']:.3f}"
        )

    # 5. Export Python models & Lightweight Browser Binaries
    lstm_json_path = BROWSER_MODEL_DIR / "v4-lstm-weights.json"
    rf_bin_path = BROWSER_MODEL_DIR / "v4-rf-trees.bin"
    v4_stations_path = BROWSER_MODEL_DIR / "v4-stations.json"

    lstm_json_path.write_text(json.dumps(lstm.to_json_dict()))
    export_compact_rf_binary(rf, rf_bin_path)
    joblib.dump(rf, MODEL_DIR / "v4_rf.joblib")
    (MODEL_DIR / "v4_lstm.json").write_text(json.dumps(lstm.to_json_dict()))

    browser_stations = []
    r_by_id = {r["id"]: r for r in per_river}
    for st in stations:
        s = stats_map[st["id"]]
        ev = r_by_id[st["id"]]
        browser_stations.append({
            **st,
            "mu_log": s["mu_log"],
            "sigma_log": s["sigma_log"],
            "threshold_p95": s["threshold_p95"],
            "v4_nmae": ev["lstm"]["nmae"],
            "persistence_nmae": ev["persistence"]["nmae"],
            "v4_skill_pct": ev["skill_vs_persistence_nmae_pct"],
            "v4_r2": ev["lstm"]["r2"],
            "v4_accuracy": ev["random_forest"]["accuracy"],
            "v4_macro_f1": ev["random_forest"]["f1"],
            "v4_high_recall": ev["random_forest"]["high_recall"],
            "promoted_experimental": ev["promoted_experimental"],
        })
    v4_stations_path.write_text(json.dumps(browser_stations, indent=2))

    # Build clean 2-basin Indian overlap comparison against V2/V3 test period (2021-2024 vs 2021-2025)
    total_sec = time.perf_counter() - t_start
    eval_report = {
        "model_version": "v4-global-normalized-experimental",
        "generated_at_utc": datetime.utcnow().isoformat() + "Z",
        "training_duration_sec": round(total_sec, 1),
        "lstm_training_sec": round(lstm_train_sec, 1),
        "rf_training_sec": round(rf_train_sec, 1),
        "exported_asset_sizes_bytes": {
            "v4_lstm_weights_json": lstm_json_path.stat().st_size,
            "v4_rf_trees_bin": rf_bin_path.stat().st_size,
            "v4_stations_json": v4_stations_path.stat().st_size,
            "total_browser_bytes": (
                lstm_json_path.stat().st_size + rf_bin_path.stat().st_size + v4_stations_path.stat().st_size
            ),
        },
        "samples": {"train": len(tr_rows), "val": len(va_rows), "test": len(te_rows)},
        "lstm_training_history": lstm_history,
        "global_test": global_metrics,
        "per_continent_test": per_continent,
        "per_river_test": per_river,
        "loco_zero_shot_continent_holdout": loco_results,
        "notes": [
            "All metrics reported strictly on held-out test years (final 15% of 1997-2025, ~2021-08 to 2025-12).",
            "Basin log1p mean/std and p95 thresholds were fit exclusively on each station's training slice (first 70%).",
            "Trained thresholds are internal dimensionless scaling references, never official government danger levels.",
            "Future weather is not leaked: LSTM context uses recent observed 3-day persistence rainfall + target day-of-year sin/cos.",
        ],
    }
    (PUBLIC_DIR / "v4-evaluation.json").write_text(json.dumps(eval_report, indent=2))

    # Parity sample vector (exact 1st 12 test rows) written for Python<->JS parity test
    parity_rows = []
    for k in range(12):
        r = te_rows[k]
        st = stats_map[r["station_id"]]
        parity_rows.append({
            "station_id": r["station_id"],
            "date": r["date"],
            "window_dates": r["window_dates"],
            "mu_log": st["mu_log"],
            "sigma_log": st["sigma_log"],
            "threshold_p95": st["threshold_p95"],
            "rain14": [float(x) for x in r["rain14"]],
            "q14": [
                max(0.0, math.expm1(float(r["seq"][t, 1]) * st["sigma_log"] + st["mu_log"]))
                for t in range(WINDOW)
            ],
            "target_date": r["date"],
            "py_pred_discharge": float(te_q_pred[k]),
            "py_rf_class": int(te_rf_cls[k]),
            "py_rf_high_prob": float(rf.predict_proba(te_feats[k : k + 1])[0, 2]),
        })
    (MODEL_DIR / "v4_parity_vectors.json").write_text(json.dumps(parity_rows, indent=2))

    print(
        f"\nCompleted Phase 5B training + LOCO evaluation in {total_sec:.1f}s!\n"
        f"Exported browser V4 assets total: {eval_report['exported_asset_sizes_bytes']['total_browser_bytes'] / (1024*1024):.2f} MB"
    )


if __name__ == "__main__":
    main()
