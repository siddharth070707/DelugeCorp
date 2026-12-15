# DelugeCorp V4 — Public Technical & SDG Project Report

**Live Application:** [https://siddharth070707.github.io/DelugeCorp/](https://siddharth070707.github.io/DelugeCorp/)  
**Repository:** [https://github.com/siddharth070707/DelugeCorp](https://github.com/siddharth070707/DelugeCorp)  
**Classification:** Academic Research Prototype (Non-Operational)

---

## 1. Executive Summary

DelugeCorp V4 evolves an India-only flood prediction prototype into a static, browser-native **Global Satellite Intelligence & Flood Prediction System** hosted entirely via GitHub Pages. Combining a lazy-loaded Three.js 3D Earth observatory, public NASA GIBS Earth-observation overlays, real-time Open-Meteo Weather and Copernicus GloFAS v4 river telemetry, a synchronized Before/After satellite flood comparison workspace, and validation-gated browser-side machine learning (`LSTM + Random Forest`), the platform enables end-to-end environmental and methodological analysis without paid cloud servers or API credentials.

## 2. UN Sustainable Development Goals (SDG) Alignment

- **SDG 11 — Sustainable Cities and Communities (Target 11.5):** Demonstrates open-data hydrological exposure inspection, floodplain monitoring, and disaster risk literacy without claiming operational warning status.
- **SDG 13 — Climate Action (Target 13.1 & 13.3):** Integrates multi-decade ERA5 precipitation archives (`1997–2025`), documented flood event timelines, and satellite inundation evidence to support climate resilience education.
- **SDG 15 — Life on Land (Target 15.1):** Tracks surface water anomalies and inundated vegetation across major global river corridors (`MODIS Combined Flood` and `OPERA Sentinel-1 DSWx`).

## 3. System Architecture & Client-Side Runtime

DelugeCorp V4 executes inference, spatial projection matching, and tile pixel classification directly inside the user's browser:

- **Core Regional Dashboard:** Retains the original 6 Indian river stations (`1997–2024` CSVs), Leaflet OpenStreetMap visualization, historical flood replay, scenario simulator, and V2/V3/V4 comparison.
- **Global Intelligence (Phase 1–3):** Lazy-loaded Three.js WebGL 3D globe rendering `world-atlas` 110m boundaries, dynamic NASA GIBS WMTS EPSG:4326 tiles (`True-Color`, `GPM IMERG Precipitation`, `MODIS Cloud Fraction`, `SMAP L4 Surface Soil Moisture`, `MODIS/VIIRS Flood`, and `OPERA Sentinel-1 SAR`), and live Open-Meteo Weather (`15m` cadence) + GloFAS v4 river discharge (`m³/s`) with bounded LRU caching, request cancellation, and tab-visibility polling pause.
- **Flood Intelligence (Phase 4):** Exact `GIBS EPSG:4326` Leaflet split-slider comparison workspace (`288° / 2^z` scale), supporting discrete optical (`MODIS 1/2/3-Day`, `VIIRS 1/3-Day`) and microwave C-band SAR (`OPERA L3 DSWx-S1`) layers, on-demand pixel-class area accounting (`km²`) explicitly disabled on RGB imagery, and documented global flood event timelines.
- **AI Intelligence (Phase 5 / 5B):** Runs quantized binary Random Forest (`DTRF`) and `float32` Residual LSTM inference directly in JavaScript (`src/mlEngine.js`) across `22` verified mainstem rivers in `6` continents, gated by chronological validation and input safety checks.

## 4. Data-Quality Audit: Off-Channel GloFAS Snapping

During global validation, four of the original six V2/V3 Indian stations exhibited abnormally low historical and live discharge magnitudes (`0.12–3.61 m³/s` median in legacy `backend/data/*.csv` vs expected regional mainstem flows). A `0.05°` (`~5 km`) GloFAS neighborhood grid audit proved that city-center coordinates in `backend/stations.json` snapped to adjacent urban or land cells rather than river channels:

| Station & River | Legacy CSV Coords | Legacy CSV Median / Train `p95` | Verified Mainstem Grid | Mainstem V4 `1997–2025` Train `p95` |
|---|---|---:|---|---:|
| Ganga at Varanasi | `25.32°N, 83.01°E` | `854.07` / `12,970.79 m³/s` | `25.325°, 83.025°` | `13,406.6 m³/s` |
| Mahanadi at Cuttack | `20.48°N, 85.88°E` | `771.68` / `9,310.08 m³/s` | `20.475°, 85.875°` | `9,339.1 m³/s` |
| Yamuna at Delhi | `28.66°N, 77.25°E` | `1.31` / `3.22 m³/s` | `28.725°, 77.175°` | `987.5 m³/s` |
| Brahmaputra at Guwahati | `26.18°N, 91.74°E` | `1.90` / `29.28 m³/s` | `26.225°, 91.725°` | `39,263.5 m³/s` |
| Godavari at Rajahmundry | `17.00°N, 81.77°E` | `0.12` / `2.06 m³/s` | `16.925°, 81.725°` | `17,511.6 m³/s` |
| Krishna at Vijayawada | `16.51°N, 80.61°E` | `3.61` / `36.68 m³/s` | `16.425°, 80.625°` | `4,844.6 m³/s` |

The original V2/V3 datasets and thresholds were preserved untouched; new mainstem datasets (`1997–2025`, `10,592` days/basin, `6.25 MB` total across `22` global basins) were collected cleanly in `backend/v4_data/` for V4.

## 5. Model Evolution & Genuine Evaluation Results

- **V4 Architecture:** Scale-invariant `log1p(Q)` z-score 32-unit Residual LSTM (`14`-day historical rain, flow, and cyclical day-of-year sin/cos inputs + observed 3-day persistence rain context) paired with a depth-bounded `60`-tree Random Forest (`v4-lstm-weights.json` `129 KB`, `v4-rf-trees.bin` `723 KB`, `v4-stations.json` `16 KB` = `0.85 MB`).
- **Benchmark Summary:**

| Model / Domain | Test `N` | MAE (`m³/s`) | RMSE (`m³/s`) | `R²` | `nMAE` | RF Acc | Macro-F1 | HIGH Recall |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **V2 Active** (India 6) | 9,198 | 252.93 | 847.50 | 0.9084 | — | 88.61% | 64.33% | — |
| **V3 Experimental** (India 6) | 9,198 | 210.01 | 776.77 | 0.9230 | — | 89.69% | 65.07% | — |
| **Persistence** (India 6) | 9,198 | 159.53 | 700.93 | — | — | 90.91% | 65.09% | — |
| **V4 Experimental** (Global 22) | 34,914 | **868.30** | **2,273.86** | **0.9964** | **0.0411** | 93.62% | **81.92%** | **80.17%** |
| **Persistence** (Global 22) | 34,914 | 961.11 | 2,349.36 | 0.9961 | 0.0515 | 93.91% | 79.75% | 76.92% |

- **V4 Confusion Matrix (`[LOW, MEDIUM, HIGH]`):** `[[28954, 1306, 39], [213, 2227, 299], [50, 322, 1504]]`.
- **Promotion Gate Outcome (`18/22` Enabled, `4/22` Monitoring Only):** Only rivers outperforming `72h` persistence `nMAE` with `R² >= 0.50` run experimental V4 predictions in the browser (`+9.2%` to `+36.6%` nMAE skill across promoted basins). Four slow-routing megabasins (`Amazon -9.6%`, `Paraná -148.9%`, `Orinoco -4.5%`, `Congo -40.1%`) failed to beat persistence and remain strictly **Environmental Monitoring Only**.
- **Python–JavaScript Parity (`12` held-out vectors):** `12/12` class matches, `0.00013%` max relative discharge deviation, `1.998e-9` max `HIGH`-risk probability difference.

## 6. Key Visual Documentation

- [Regional Dashboard](screenshots/01-regional-dashboard.png) · [3D Earth Observatory](screenshots/02-global-3d-earth.png) · [NASA GIBS Multi-Layer Overlays](screenshots/03-nasa-satellite-imagery.png) · [Open-Meteo Weather & GloFAS Grid Alert](screenshots/04-global-weather-monitoring.png)
- [Before/After Flood Comparison](screenshots/07-before-after-flood-comparison.png) · [OPERA Sentinel-1 SAR Water](screenshots/08-sentinel-1-sar-imagery.png) · [Live V4 Mainstem AI Prediction](screenshots/11-v4-live-ai-prediction.png) · [22-Basin Coverage & Promotion Gate](screenshots/14-global-river-coverage.png)

## 7. Governance, Risks & Limitations

1. **Non-Operational Status:** All outputs are academic research estimates; training `95th-percentile` thresholds are internal dimensionless scaling references rather than official danger levels.
2. **Retrospective Selection Disclosure:** Per-basin V4 promotion was decided using the chronological `2021–2025` test split; independent prospective forward validation remains necessary.
3. **No Superiority Claim Over GloFAS:** Live GloFAS `+72h` forecasts provide real-time hydrological context only, as multi-year archived GloFAS NWP reforecasts were unavailable for historical benchmarking.
4. **Strict Input Safety Gating:** Browser inference automatically blocks stale inputs, missing/gapped dates, and severely out-of-distribution spikes (`> 5×` V2 cap, `z > 6.0`, `> 8×` V4 `p95`, or `> 500 mm/d` rainfall).

---

*Adapted from [FloodWatch-AI](https://github.com/anurag-2705/FloodWatch-AI) under the MIT License. Imagery and environmental telemetry courtesy of NASA EOSDIS GIBS, Open-Meteo / ECMWF ERA5, Copernicus GloFAS v4, OpenStreetMap contributors, and Natural Earth.*
