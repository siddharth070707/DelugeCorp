import os
os.environ["TF_CPP_MIN_LOG_LEVEL"] = "2"

import json
import numpy as np
import pandas as pd
import tensorflow as tf
import joblib

from pathlib import Path
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import (
    accuracy_score, precision_score,
    recall_score, f1_score,
    mean_absolute_error,
    mean_squared_error, r2_score
)
from flood.ml import feats

tf.keras.utils.set_random_seed(42)

BASE = Path(__file__).resolve().parent
MODEL_DIR = BASE / "ml_candidates"
MODEL_DIR.mkdir(exist_ok=True)

WINDOW = 14
HORIZON = 3

groups = {
    k: [] for k in ["train", "val", "test"]
}
thresholds = {}

print("Loading river datasets...")

for file in sorted((BASE / "data").glob("*.csv")):
    df = pd.read_csv(file)
    df["date"] = pd.to_datetime(df["date"])
    df = df.dropna().sort_values("date")
    df = df.drop_duplicates("date")

    rain = df.rain.to_numpy()
    discharge = df.discharge.to_numpy()
    dates = df.date.to_numpy()

    n = len(df)
    train_end = int(n * 0.70)
    val_end = int(n * 0.85)

    threshold = float(
        np.percentile(discharge[:train_end], 95)
    )

    if threshold <= 0:
        raise ValueError(f"Invalid threshold: {file.stem}")

    thresholds[file.stem] = threshold
    q = np.clip(discharge / threshold, 0, 5)

    for i in range(WINDOW, n - HORIZON + 1):
        target = i + HORIZON - 1

        if (dates[target] - dates[i-WINDOW]) != np.timedelta64(16, "D"):
            continue

        if target < train_end:
            split = "train"
        elif i >= train_end and target < val_end:
            split = "val"
        elif i >= val_end:
            split = "test"
        else:
            continue

        # Persistence-based rainfall forecast.
        # Avoid using actual future rainfall as input.
        future = np.repeat(rain[i-1], HORIZON)

        groups[split].append((
            rain[i-WINDOW:i],
            q[i-WINDOW:i],
            future,
            discharge[target] / threshold,
            threshold
        ))

    print(f"{file.stem}: {n} records")

def unpack(rows):
    r, q, f, y, t = map(np.array, zip(*rows))
    return r, q, f, y, t

def inputs(r, q, f):
    return [np.stack([r / 50, q], -1), f / 50]

def labels(y):
    return np.where(y >= 1, 2,
           np.where(y >= 0.75, 1, 0))

r1, q1, f1, y1, t1 = unpack(groups["train"])
r2, q2, f2, y2, t2 = unpack(groups["val"])
r3, q3, f3, y3, t3 = unpack(groups["test"])

print("Training samples:", len(y1))
print("Validation samples:", len(y2))
print("Testing samples:", len(y3))

print("\nBuilding LSTM model...")


history_input = tf.keras.Input(shape=(14, 2))
forecast_input = tf.keras.Input(shape=(3,))

x = tf.keras.layers.LSTM(
    64, return_sequences=True
)(history_input)

x = tf.keras.layers.LSTM(32)(x)
x = tf.keras.layers.Concatenate()(
    [x, forecast_input]
)
x = tf.keras.layers.Dense(
    64, activation="relu"
)(x)
x = tf.keras.layers.Dropout(0.15)(x)

delta = tf.keras.layers.Dense(
    1, kernel_initializer="zeros"
)(x)

last = tf.keras.layers.Cropping1D(
    cropping=(13, 0)
)(history_input)

last = tf.keras.layers.Flatten()(last)
last = tf.keras.layers.Reshape((2, 1))(last)
last = tf.keras.layers.Cropping1D(
    cropping=(1, 0)
)(last)
last = tf.keras.layers.Flatten()(last)
last = tf.keras.layers.Rescaling(0.2)(last)

output = tf.keras.layers.Add()([last, delta])
output = tf.keras.layers.ReLU()(output)

model = tf.keras.Model(
    [history_input, forecast_input], output
)

model.compile(optimizer="adam", loss="mse")

model.fit(
    inputs(r1, q1, f1),
    y1 / 5,
    validation_data=(inputs(r2, q2, f2), y2 / 5),
    epochs=30,
    batch_size=128,
    callbacks=[
        tf.keras.callbacks.EarlyStopping(
            patience=5,
            restore_best_weights=True
        )
    ],
    verbose=1
)

model.save(MODEL_DIR / "lstm.keras")

print("\nTraining Random Forest...")

# Train the RF on validation-period LSTM predictions
# rather than in-sample LSTM predictions.
p2 = model.predict(inputs(r2, q2, f2), verbose=0).ravel() * 5
p3 = model.predict(inputs(r3, q3, f3), verbose=0).ravel() * 5

rf = RandomForestClassifier(
    n_estimators=250,
    max_depth=18,
    class_weight="balanced",
    random_state=42,
    n_jobs=4
)

rf.fit(feats(r2, q2, p2, f2), labels(y2))

joblib.dump(rf, MODEL_DIR / "rf.joblib")

actual = labels(y3)
predicted = rf.predict(feats(r3, q3, p3, f3))

metrics = {
    "lstm": {
        "mae": float(mean_absolute_error(y3*t3, p3*t3)),
        "rmse": float(np.sqrt(mean_squared_error(y3*t3, p3*t3))),
        "r2": float(r2_score(y3*t3, p3*t3))
    },
    "random_forest": {
        "accuracy": float(accuracy_score(actual, predicted)),
        "precision": float(precision_score(
            actual, predicted, average="macro", zero_division=0)),
        "recall": float(recall_score(
            actual, predicted, average="macro", zero_division=0)),
        "f1": float(f1_score(
            actual, predicted, average="macro", zero_division=0))
    },
    "samples": {
        k: len(v) for k, v in groups.items()
    }
}

with open(MODEL_DIR / "metrics.json", "w") as f:
    json.dump(metrics, f, indent=4)

with open(MODEL_DIR / "thresholds.json", "w") as f:
    json.dump(thresholds, f, indent=4)

print("\n========== TRAINING RESULTS ==========")
print(json.dumps(metrics, indent=4))
print("\nBoth models saved successfully.")
