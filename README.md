<div align="center">

<img src="public/logo.svg" width="100"/>

# DELUGECORP V4

### Global Satellite Intelligence & Flood Prediction System

**Live Website:** [https://siddharth070707.github.io/DelugeCorp/](https://siddharth070707.github.io/DelugeCorp/) · **Technical Report:** [docs/PROJECT_REPORT.md](docs/PROJECT_REPORT.md)

![React](https://img.shields.io/badge/React-18.3-61DAFB)
![Vite](https://img.shields.io/badge/Vite-6.4-646CFF)
![Three.js](https://img.shields.io/badge/3D_Earth-Three.js-black)
![NASA GIBS](https://img.shields.io/badge/Satellite-NASA_GIBS-blue)
![License](https://img.shields.io/badge/License-MIT-green)

</div>

## Overview

DelugeCorp V4 is an academic hydro-meteorological research prototype combining browser-native **Long Short-Term Memory (LSTM)** and **Random Forest (RF)** models, **interactive 3D Earth satellite visualization**, **multi-date flood extent comparison**, and **on-demand global river and weather telemetry** hosted statically via GitHub Pages.

> **Important Notice:** DelugeCorp is an academic prototype for historical research and environmental exploration only. It is **not** an operational flood forecasting or public emergency warning system.

## Screenshot Gallery

| Regional Hydrology & Simulator | 3D Global Earth Observatory |
| :---: | :---: |
| ![Regional Dashboard](docs/screenshots/01-regional-dashboard.png) | ![3D Earth Observatory](docs/screenshots/02-global-3d-earth.png) |
| **Multi-Layer NASA GIBS Overlays** | **Open-Meteo Weather & GloFAS Grid Alert** |
| ![NASA GIBS Overlays](docs/screenshots/03-nasa-satellite-imagery.png) | ![Global Weather & Hydrology](docs/screenshots/04-global-weather-monitoring.png) |
| **Before / After MODIS Flood Split Slider** | **OPERA Sentinel-1 C-Band SAR Water** |
| ![Before After Flood Comparison](docs/screenshots/07-before-after-flood-comparison.png) | ![Sentinel-1 SAR Water](docs/screenshots/08-sentinel-1-sar-imagery.png) |
| **Live V4 +72h Inference vs GloFAS & Persistence** | **22-Basin Coverage & Persistence Gate** |
| ![Live V4 Prediction](docs/screenshots/11-v4-live-ai-prediction.png) | ![22 Basin Coverage](docs/screenshots/14-global-river-coverage.png) |

## Key Features

- **Regional Hydrology Dashboard (V2 Active):**
  - Six Indian river stations (`Varanasi`, `Delhi`, `Guwahati`, `Rajahmundry`, `Vijayawada`, `Cuttack`), interactive Leaflet map, historical discharge curves, historical flood replay (`1997–2024`), What-If scenario simulator, and held-out V2/V3 evaluation metrics & confusion matrix.
- **3D Global Satellite Intelligence:**
  - Interactive lazy-loaded Three.js 3D Earth (`world-atlas` 110m vector boundaries, graticule, smooth camera transitions, global city/country search, fullscreen/reset controls).
  - Live public **NASA GIBS WMTS EPSG:4326** satellite overlays (`VIIRS True-Color`, `GPM IMERG Precipitation`, `MODIS Cloud Fraction`, `SMAP L4 Surface Soil Moisture`, `MODIS Combined Flood 1/2/3-Day`, `VIIRS Flood`, and `OPERA Sentinel-1 SAR Water`) with dynamic viewport tiling, opacity sliders, availability checking, legends, and bounded caches.
  - Real-time **Open-Meteo Weather** (15-min model step + 14-day history + 7-day forecast) and **Open-Meteo GloFAS v4 River Discharge** with auto-refresh timers, tab-visibility pause, offline stale indicators, and nearby-mainstem GloFAS grid misalignment warnings.
- **Satellite Flood Intelligence Workspace:**
  - Exact GIBS `EPSG:4326` Before/After map comparison with a draggable split divider, temporal availability checks, **Historical Flood Explorer** timeline playback aligned with ERA5 rainfall + GloFAS discharge, georeferenced flood pixel area accounting (refused on optical RGB imagery), and verified historical global events (Rio Grande do Sul, Eastern Bangladesh, Central Europe Oder, North Queensland Sentinel-1 SAR, Punjab VIIRS, and Assam).
- **Responsible Global AI Intelligence (`22` Basins / `6` Continents):**
  - Validation-gated browser-side V4 Residual LSTM + Random Forest inference across 22 verified mainstem river coordinates, strictly enabling experimental inference on the `18` basins beating persistence (`4` slow continental megabasins held at *Environmental Monitoring Only*), plus hard OOD/stale/gap gating and contextual satellite indicators.

## System Architecture

```mermaid
flowchart TD
    B[Static React + Vite SPA on GitHub Pages] --> M[Browser ML Engine: Float32 LSTM + Packed DTRF]
    B --> G[NASA GIBS WMTS EPSG:4326 Tile Endpoints]
    B --> W[Open-Meteo Weather & ERA5 Archive APIs]
    B --> F[Open-Meteo Global Flood API - GloFAS v4]
    D[22-Basin 1997-2025 Python Audit & Training] --> A[Exported Assets < 1 MB: v4-lstm-weights.json & v4-rf-trees.bin]
    A --> M
```

## Data Sources & Attribution

| Data Source | Products / Variables | Cadence / Coverage | Access & Attribution |
|---|---|---|---|
| **NASA GIBS (WMTS EPSG:4326)** | `VIIRS_NOAA20_CorrectedReflectance_TrueColor`, `MODIS_Combined_Flood_1/2/3-Day`, `VIIRS_Combined_Flood_1/3-Day`, `IMERG_Precipitation_Rate`, `MODIS_Aqua_Cloud_Fraction_Day`, `SMAP_L4_Analyzed_Surface_Soil_Moisture`, `OPERA_L3_Dynamic_Surface_Water_Extent-Sentinel-1` | Daily orbital/composite (`P1D`); OPERA S1 `6–12d` SAR swath (`Nov 2024+`) | Public CORS-enabled NASA EOSDIS Worldview / GIBS imagery |
| **Open-Meteo Weather & ERA5 Archive** | Temperature, RH, precipitation, rain, pressure, wind, cloud cover, historical `precipitation_sum` | 15-min current + daily archive/forecast | CC BY 4.0 Open-Meteo / ECMWF ERA5 |
| **Open-Meteo Global Flood API (GloFAS v4)** | Daily river discharge (`m³/s`, `0.05°` ~5 km hydrological grid) | Daily reanalysis (`1997–2025` non-null) + forecast | Copernicus CEMS / EFAS-GloFAS |
| **OpenStreetMap / Natural Earth** | Regional map tiles & `world-atlas` 110m vector boundaries | Static / OSM tile CDN | OpenStreetMap contributors / Natural Earth |

## AI Methodology & Genuine Model Evaluation

- **V2 Active (India `6`-Station CSVs):** 32-unit Keras/NumPy LSTM + Random Forest trained on `1997–2024` regional CSVs (`9,198` held-out test samples; accuracy `88.61%`, Macro-F1 `64.33%`, MAE `252.93 m³/s`, R² `0.9084`). Grid audit established that `4` of `6` legacy CSVs (`Delhi`, `Guwahati`, `Rajahmundry`, `Vijayawada`) used off-channel city coordinates (`median 0.12–3.61 m³/s`), whereas `Varanasi` and `Cuttack` hit river mainstems.
- **V3 Experimental (India `6`-Station CSVs):** Stacked `64→32` residual LSTM (`MAE 210.01 m³/s`, R² `0.9230`, RF accuracy `89.69%`, Macro-F1 `65.07%`). Both V2 and V3 lagged aggregate `72h` persistence (`MAE 159.53 m³/s`, `90.91%` accuracy).
- **V4 Global Experimental (`22` Mainstem Basins, `1997–2025`):** Pure-CPU scale-invariant `log1p(Q)` z-score 32-unit Residual LSTM (`sin`/`cos` day-of-year seasonal context) + compact 60-tree Random Forest (`v4-lstm-weights.json` `129 KB`, `v4-rf-trees.bin` `723 KB`, `v4-stations.json` `16 KB` = **`0.85 MB`** total):

| Model / Domain | Test Samples | MAE (m³/s) | RMSE (m³/s) | R² | nMAE | RF Accuracy | Macro-F1 | HIGH Recall |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **V2 Active** (India 6) | 9,198 | 252.93 | 847.50 | 0.9084 | — | 88.61% | 64.33% | — |
| **V3 Experimental** (India 6) | 9,198 | 210.01 | 776.77 | 0.9230 | — | 89.69% | 65.07% | — |
| **Persistence** (India 6) | 9,198 | 159.53 | 700.93 | — | — | 90.91% | 65.09% | — |
| **V4 Experimental** (Global 22) | 34,914 | **868.30** | **2,273.86** | **0.9964** | **0.0411** | 93.62% | **81.92%** | **80.17%** |
| **Persistence** (Global 22) | 34,914 | 961.11 | 2,349.36 | 0.9961 | 0.0515 | 93.91% | 79.75% | 76.92% |

- **Python–JavaScript V4 Parity (`12` held-out test vectors):** `12/12` exact class matches, `0.00013%` max relative discharge difference, `1.998e-9` max `HIGH`-risk probability difference.

## Global River Coverage (`18` Experimental + `4` Monitoring Only)

- **Promoted Experimental V4 (`18/22` — beat basin persistence nMAE with `R² ≥ 0.50`):**
  - *Asia (`9`):* Ganga (`Varanasi +33.9%`), Mahanadi (`Cuttack +14.2%`), Yamuna (`Delhi +9.2%`), Brahmaputra (`Guwahati +15.6%`), Godavari (`Rajahmundry +25.3%`), Krishna (`Vijayawada +10.2%`), Mekong (`Kratie +5.6%`), Yangtze (`Wuhan +29.8%`), Indus (`Sukkur +34.9%`).
  - *North America (`3`):* Mississippi (`Vicksburg +31.2%`), Missouri (`Hermann +14.7%`), Mackenzie (`Norman Wells +20.8%`).
  - *Europe (`3`):* Danube (`Budapest +27.5%`), Rhine (`Cologne +31.3%`), Elbe (`Dresden +32.5%`).
  - *Africa (`2`):* Nile (`Cairo +34.2%`), Niger (`Niamey +36.6%`).
  - *Oceania (`1`):* Murray (`Mildura +22.6%`).
- **Held at Environmental Monitoring Only (`4/22` — slow routing megabasins where persistence outperformed V4):** Amazon (`Óbidos -9.6%`), Paraná (`Corrientes -148.9%`), Orinoco (`Ciudad Bolívar -4.5%`), Congo (`Kinshasa -40.1%`).

## Local Development & Reproducibility

Requires Node.js `>= 20` and Python `>= 3.11` (optional for backend/training).

```bash
git clone https://github.com/siddharth070707/DelugeCorp.git
cd DelugeCorp
npm ci
npm run dev       # Local Vite dev server at http://localhost:5173/DelugeCorp/
npm run build     # Optimized production build -> dist/
npm run preview   # Verify dist/ locally at http://localhost:4173/DelugeCorp/
```

To reproduce V4 data collection and CPU training/evaluation (requires `numpy`, `scikit-learn`, `joblib`, `requests`):

```bash
python3 backend/download_v4_data.py
python3 backend/train_v4.py
```

## GitHub Pages Deployment

The repository deploys automatically via [deploy-pages.yml](file:///home/nikhil/DelugeCorp-live/.github/workflows/deploy-pages.yml) on every push to `main`:
1. Installs Node dependencies (`npm ci`) and builds static assets with `base: "/DelugeCorp/"` (`npm run build`).
2. Validates exported V2 and V4 model weights, binary Random Forest trees, evaluation JSONs, and `/DelugeCorp/` asset references.
3. Publishes `dist/` directly to GitHub Pages via `actions/deploy-pages@v4`.

## Scientific Limitations & Governance

- **Academic Prototype Only:** Not validated or authorized for real-time disaster response, civil warning, or evacuation decisions.
- **Basin Promotion Selection Disclosure:** Basin-level V4 experimental promotion (`18/22`) was determined using the `2021–2025` chronological historical test split; independent prospective forward validation remains necessary.
- **No Claim of Superiority Over GloFAS:** Live GloFAS `+72h` forecasts are displayed for hydrological context; archived multi-year GloFAS NWP reforecasts were unavailable for identical-window benchmarking.
- **Thresholds & Models:** Training `95th-percentile` thresholds are internal dimensionless scaling references only (`NOT` official danger thresholds). Satellite layers (`MODIS`, `VIIRS`, `SMAP`, `OPERA Sentinel-1`) are strictly contextual and are not fed into V2 or V4 ML inputs. Severely out-of-distribution, stale, or gapped inputs are automatically blocked.

## Credits & License

- Adapted from [FloodWatch-AI](https://github.com/anurag-2705/FloodWatch-AI) by Anurag Bhardwaj (MIT License retained in [LICENSE](file:///home/nikhil/DelugeCorp-live/LICENSE)).
- Data courtesy of NASA EOSDIS GIBS, Open-Meteo (ECMWF ERA5 & Copernicus GloFAS v4), OpenStreetMap contributors, and Natural Earth.
