<div align="center">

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
| Random Forest accuracy | 88.61% |
| Random Forest macro F1 | 0.6433 |
| LSTM R² | 0.9084 |
| LSTM MAE | 252.93 m³/s |
| LSTM RMSE | 847.50 m³/s |
| Test samples | 9,198 |

## Baseline comparison

| Metric | AI model | Persistence |
|---|---:|---:|
| MAE | 252.93 | 159.53 |
| Risk accuracy | 88.61% | 90.91% |
| Macro F1 | 0.6433 | 0.6509 |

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
uv pip install -r backend/requirements-train.txt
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
