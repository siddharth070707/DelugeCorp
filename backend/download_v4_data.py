"""Download and validate 1997-2025 daily ERA5 rainfall & GloFAS v4 river discharge
for the 22 verified mainstem river stations into backend/v4_data/.

- Preserves legacy backend/data/*.csv and backend/stations.json completely untouched.
- Queries verified mainstem coordinates (`verified_grid_lat`, `verified_grid_lon`).
- Records full provenance, licensing, missing-value, timestamp, and river-grid checks.
"""
import csv
import json
import math
import statistics
import time
from datetime import datetime, timezone
from pathlib import Path
import requests

BASE = Path(__file__).resolve().parent
OUT_DIR = BASE / "v4_data"
OUT_DIR.mkdir(exist_ok=True)

ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive"
FLOOD_URL = "https://flood-api.open-meteo.com/v1/flood"

# Empirically verified GloFAS v4 non-null reanalysis window on Open-Meteo starts 1997-01-01
SPANS = [
    ("1997-01-01", "2006-12-31"),
    ("2007-01-01", "2016-12-31"),
    ("2017-01-01", "2025-12-31"),
]


def haversine_km(lat1, lon1, lat2, lon2):
    r = 6371.0
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = (
        math.sin(dlat / 2) ** 2
        + math.cos(math.radians(lat1))
        * math.cos(math.radians(lat2))
        * math.sin(dlon / 2) ** 2
    )
    return r * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def get_json(url, params):
    for attempt in range(5):
        resp = requests.get(url, params=params, timeout=90)
        if resp.status_code == 200:
            return resp.json()
        wait_s = 12 * (attempt + 1)
        print(f"  HTTP {resp.status_code} retry in {wait_s}s: {resp.text[:100]}")
        time.sleep(wait_s)
    resp.raise_for_status()


def main():
    stations = json.loads((BASE / "v4_stations.json").read_text())
    manifest = {
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "requested_target_span": "1990-01-01 .. 2025-12-31",
        "effective_source_span": "1997-01-01 .. 2025-12-31 (Open-Meteo GloFAS v4 reanalysis returns null for 1990-1995)",
        "sources": {
            "rainfall": {
                "provider": "Open-Meteo Historical Weather API (ECMWF ERA5 / ERA5-Land)",
                "variable": "precipitation_sum",
                "unit": "mm/day",
                "license": "CC BY 4.0 (attribution required)",
            },
            "discharge": {
                "provider": "Open-Meteo Global Flood API (Copernicus GloFAS v4 reanalysis)",
                "variable": "river_discharge",
                "unit": "m^3/s",
                "license": "Copernicus CEMS / EFAS-GloFAS (free non-commercial & research)",
            },
        },
        "stations": [],
    }

    total_bytes = 0
    for idx, st in enumerate(stations, 1):
        sid = st["id"]
        q_lat = st["verified_grid_lat"]
        q_lon = st["verified_grid_lon"]
        csv_path = OUT_DIR / f"{sid}.csv"

        print(f"[{idx}/{len(stations)}] Downloading {st['name']} @ ({q_lat}, {q_lon})...")
        rain_by_date = {}
        flow_by_date = {}
        weather_grid = None
        flood_grid = None

        for start_d, end_d in SPANS:
            w_raw = get_json(
                ARCHIVE_URL,
                {
                    "latitude": q_lat,
                    "longitude": q_lon,
                    "start_date": start_d,
                    "end_date": end_d,
                    "daily": "precipitation_sum",
                    "timezone": "UTC",
                },
            )
            f_raw = get_json(
                FLOOD_URL,
                {
                    "latitude": q_lat,
                    "longitude": q_lon,
                    "start_date": start_d,
                    "end_date": end_d,
                    "daily": "river_discharge",
                },
            )
            weather_grid = (w_raw["latitude"], w_raw["longitude"])
            flood_grid = (f_raw["latitude"], f_raw["longitude"])

            for dt, val in zip(w_raw["daily"]["time"], w_raw["daily"]["precipitation_sum"]):
                if val is not None and math.isfinite(float(val)) and float(val) >= 0:
                    rain_by_date[dt] = float(val)
            for dt, val in zip(f_raw["daily"]["time"], f_raw["daily"]["river_discharge"]):
                if val is not None and math.isfinite(float(val)) and float(val) >= 0:
                    flow_by_date[dt] = float(val)
            time.sleep(0.4)

        common_dates = sorted(set(rain_by_date.keys()) & set(flow_by_date.keys()))
        rows = [(d, rain_by_date[d], flow_by_date[d]) for d in common_dates]

        with csv_path.open("w", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(["date", "rain", "discharge"])
            for d, r_val, q_val in rows:
                writer.writerow([d, f"{r_val:.3f}", f"{q_val:.4f}"])

        f_size = csv_path.stat().st_size
        total_bytes += f_size
        qs = [r[2] for r in rows]
        rs = [r[1] for r in rows]
        grid_offset_km = haversine_km(st["lat"], st["lon"], flood_grid[0], flood_grid[1])

        # Validate continuity (expected 1-day spacing across 1997-2025)
        gaps = 0
        for j in range(1, len(common_dates)):
            d1 = datetime.strptime(common_dates[j - 1], "%Y-%m-%d")
            d2 = datetime.strptime(common_dates[j], "%Y-%m-%d")
            if (d2 - d1).days != 1:
                gaps += 1

        meta = {
            "id": sid,
            "name": st["name"],
            "river": st["river"],
            "country": st["country"],
            "continent": st["continent"],
            "requested_lat": q_lat,
            "requested_lon": q_lon,
            "weather_grid": weather_grid,
            "flood_grid": flood_grid,
            "channel_to_grid_km": round(grid_offset_km, 2),
            "rows": len(rows),
            "start_date": common_dates[0],
            "end_date": common_dates[-1],
            "date_gaps": gaps,
            "rain_mean_mm": round(statistics.mean(rs), 3),
            "rain_max_mm": round(max(rs), 2),
            "discharge_min_m3s": round(min(qs), 2),
            "discharge_median_m3s": round(statistics.median(qs), 2),
            "discharge_mean_m3s": round(statistics.mean(qs), 2),
            "discharge_max_m3s": round(max(qs), 2),
            "csv_bytes": f_size,
        }
        manifest["stations"].append(meta)
        print(
            f"  -> {len(rows)} rows, {f_size/1024:.1f} KB, gaps={gaps}, "
            f"Q med={meta['discharge_median_m3s']:.1f} max={meta['discharge_max_m3s']:.1f} m3/s"
        )
        if meta["discharge_median_m3s"] < 5:
            raise ValueError(f"Unexpected low median flow at {sid}: {meta['discharge_median_m3s']}")

    manifest["total_csv_bytes"] = total_bytes
    (OUT_DIR / "manifest.json").write_text(json.dumps(manifest, indent=2))
    print(f"\nCompleted {len(stations)} basins. Total CSV size: {total_bytes / (1024*1024):.2f} MB")


if __name__ == "__main__":
    main()
