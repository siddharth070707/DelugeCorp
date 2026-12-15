"""Model inference. No Django imports so train.py can reuse feats().
Everything is expressed relative to each station's flood threshold (95th percentile of discharge)."""
import io
import json
import os
import zipfile
from pathlib import Path
import h5py
import joblib
import numpy as np

MODEL_DIR = Path(os.environ.get("MODEL_DIR", Path(__file__).resolve().parent.parent / "ml_models"))
CLASSES = ["LOW", "MEDIUM", "HIGH"]
WINDOW, HORIZON = 14, 3          # 14 days of history -> forecast 3 days ahead
MEDIUM_AT, HIGH_AT = 0.75, 1.0   # fractions of the flood threshold
VERSION = "v2-forecast-rain"
_cache = {}


def _sigmoid(x):
    """Numerically stable logistic sigmoid matching float32 Keras recurrent activation."""
    return np.where(x >= 0, 1.0 / (1.0 + np.exp(-x)), np.exp(x) / (1.0 + np.exp(x)))


def _softplus(x):
    """Numerically stable softplus matching Keras/TensorFlow softplus."""
    return np.log1p(np.exp(-np.abs(x))) + np.maximum(x, 0.0)


def _read_layer_vars(group):
    """Return ordered float32 weight arrays from a Keras 3 HDF5 layer group."""
    vars_group = group["cell"]["vars"] if "cell" in group else group["vars"]
    keys = sorted(vars_group.keys(), key=int)
    return [np.asarray(vars_group[k], dtype=np.float32) for k in keys]


class NumpyLSTMModel:
    """Lightweight NumPy inference engine for the trained V2 Keras LSTM model."""

    def __init__(self, keras_path: Path):
        with zipfile.ZipFile(keras_path, "r") as zf:
            config = json.loads(zf.read("config.json").decode("utf-8"))
            self._validate_architecture(config)
            weights_bytes = zf.read("model.weights.h5")

        with h5py.File(io.BytesIO(weights_bytes), "r") as h5f:
            layers_grp = h5f["layers"]
            self.lstm_kernel, self.lstm_rec_kernel, self.lstm_bias = _read_layer_vars(layers_grp["lstm"])
            self.dense1_kernel, self.dense1_bias = _read_layer_vars(layers_grp["dense"])
            self.dense2_kernel, self.dense2_bias = _read_layer_vars(layers_grp["dense_1"])

        self.units = self.lstm_rec_kernel.shape[0]
        if self.lstm_kernel.shape[1] != 4 * self.units:
            raise ValueError(f"Unexpected LSTM kernel shape: {self.lstm_kernel.shape}")

    @staticmethod
    def _validate_architecture(config: dict):
        layers = {layer["name"]: layer for layer in config.get("config", {}).get("layers", [])}
        expected = {"input_layer", "lstm", "input_layer_1", "concatenate", "dense", "dropout", "dense_1"}
        if set(layers.keys()) != expected:
            raise ValueError(
                f"Unsupported Keras topology for NumPy runtime: {sorted(layers.keys())}. "
                "Set USE_TF_INFERENCE=1 with TensorFlow installed for experimental architectures."
            )
        lstm_cfg = layers["lstm"]["config"]
        if (
            lstm_cfg.get("activation") != "tanh"
            or lstm_cfg.get("recurrent_activation") != "sigmoid"
            or lstm_cfg.get("return_sequences") is not False
            or lstm_cfg.get("go_backwards") is not False
        ):
            raise ValueError("Unsupported LSTM layer configuration in lstm.keras.")
        if layers["dense"]["config"].get("activation") != "relu":
            raise ValueError("Expected ReLU activation in dense layer.")
        if layers["dense_1"]["config"].get("activation") != "softplus":
            raise ValueError("Expected softplus activation in dense_1 layer.")

    def predict(self, inputs, verbose=0):
        """Run batched forward pass matching Keras Functional predict([seq_x, fut_x])."""
        seq_x = np.asarray(inputs[0], dtype=np.float32)
        fut_x = np.asarray(inputs[1], dtype=np.float32)
        batch, timesteps, _ = seq_x.shape
        u = self.units

        h = np.zeros((batch, u), dtype=np.float32)
        c = np.zeros((batch, u), dtype=np.float32)

        for t in range(timesteps):
            z = seq_x[:, t, :] @ self.lstm_kernel + h @ self.lstm_rec_kernel + self.lstm_bias
            i = _sigmoid(z[:, :u])
            f = _sigmoid(z[:, u : 2 * u])
            cand = np.tanh(z[:, 2 * u : 3 * u])
            o = _sigmoid(z[:, 3 * u :])
            c = f * c + i * cand
            h = o * np.tanh(c)

        x = np.concatenate([h, fut_x], axis=-1)
        x = np.maximum(np.float32(0.0), x @ self.dense1_kernel + self.dense1_bias)
        return _softplus(x @ self.dense2_kernel + self.dense2_bias)


def feats(rain, q, pred, fut):
    """rain: (n,14) mm/day; q: (n,14) discharge / threshold; pred: (n,) predicted q; fut: (n,3) rain over the next 3 days."""
    return np.column_stack([
        rain[:, -3:].sum(1),
        rain[:, -7:].sum(1),
        rain.sum(1),
        fut.sum(1),
        q[:, -1],
        q[:, -1] - q[:, -4],
        pred,
    ])


def _load_lstm():
    keras_path = MODEL_DIR / "lstm.keras"
    if os.environ.get("USE_TF_INFERENCE") == "1":
        import tensorflow as tf
        return tf.keras.models.load_model(keras_path, compile=False)
    try:
        return NumpyLSTMModel(keras_path)
    except ValueError:
        import tensorflow as tf
        return tf.keras.models.load_model(keras_path, compile=False)


def _load():
    if not _cache:
        _cache["lstm"] = _load_lstm()
        _cache["rf"] = joblib.load(MODEL_DIR / "rf.joblib")
    return _cache


def predict_batch(rain_seqs, discharge_seqs, threshold, future_rains):
    """Vectorized inference for (N, 14) windows. Returns list of (discharge, risk, prob_high)."""
    m = _load()
    rain = np.asarray(rain_seqs, dtype=np.float64)
    q = np.clip(np.asarray(discharge_seqs, dtype=np.float64) / threshold, 0.0, 5.0)
    fut = np.asarray(future_rains, dtype=np.float64)

    preds = m["lstm"].predict([np.stack([rain / 50.0, q], -1), fut / 50.0], verbose=0).ravel() * 5.0
    probas = m["rf"].predict_proba(feats(rain, q, preds, fut))
    classes = m["rf"].classes_
    high_idx = int(np.where(classes == 2)[0][0]) if 2 in classes else None

    results = []
    for idx, pred in enumerate(preds):
        row_p = probas[idx]
        best_cls = int(classes[int(np.argmax(row_p))])
        p_high = float(row_p[high_idx]) if high_idx is not None else 0.0
        results.append((float(pred) * threshold, CLASSES[best_cls], p_high))
    return results


def predict(rain_14, discharge_14, threshold, future_rain=None):
    """Returns (predicted discharge m3/s in HORIZON days, risk label, probability of HIGH)."""
    fut = future_rain if future_rain is not None else [0.0] * HORIZON
    return predict_batch([rain_14], [discharge_14], threshold, [fut])[0]
