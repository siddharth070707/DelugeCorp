import csv
import json
from datetime import date, timedelta
from pathlib import Path
from django.conf import settings
from django.core.management.base import BaseCommand
from django.db import transaction
from flood.ml import VERSION, predict
from flood.models import Prediction, Reading, Station


class Command(BaseCommand):
    help = "Import historical river data and generate predictions"

    def add_arguments(self, parser):
        parser.add_argument(
            "--all",
            action="store_true",
            help="Load all historical CSV rows into SQLite instead of the trailing 90 days needed for charts.",
        )

    @transaction.atomic
    def handle(self, *args, **options):
        base = Path(settings.BASE_DIR)
        stations = json.loads((base / "stations.json").read_text())
        thresholds = json.loads((base / "ml_models" / "thresholds.json").read_text())
        load_all = bool(options.get("all"))

        for s in stations:
            threshold = thresholds[s["slug"]]
            st, _ = Station.objects.update_or_create(
                name=s["name"],
                defaults={
                    "river": s["river"],
                    "lat": s["lat"],
                    "lon": s["lon"],
                    "danger_level": threshold,
                },
            )

            seen = {}
            with open(base / "data" / f"{s['slug']}.csv", newline="") as f:
                for row in csv.DictReader(f):
                    d_str = row.get("date", "").strip()
                    r_str = row.get("rain", "").strip()
                    q_str = row.get("discharge", "").strip()
                    if not d_str or not r_str or not q_str:
                        continue
                    seen[d_str] = (float(r_str), float(q_str))

            ordered_dates = sorted(seen.keys())
            seed_dates = ordered_dates if load_all else ordered_dates[-90:]

            Reading.objects.bulk_create(
                [
                    Reading(
                        station=st,
                        date=date.fromisoformat(d_str),
                        rainfall=seen[d_str][0],
                        discharge=seen[d_str][1],
                    )
                    for d_str in seed_dates
                ],
                ignore_conflicts=True,
                batch_size=500,
            )

            recent_dates = ordered_dates[-14:]
            recent_rain = [seen[d][0] for d in recent_dates]
            recent_dis = [seen[d][1] for d in recent_dates]
            future = [recent_rain[-1]] * 3

            q, risk, probability = predict(recent_rain, recent_dis, threshold, future)
            forecast_date = date.fromisoformat(recent_dates[-1]) + timedelta(days=3)

            Prediction.objects.update_or_create(
                station=st,
                forecast_time=forecast_date,
                defaults={
                    "predicted_discharge": q,
                    "risk_level": risk,
                    "probability": probability,
                    "forecast_rain_mm": sum(future),
                    "model_version": VERSION,
                },
            )

            self.stdout.write(self.style.SUCCESS(f"{st.name}: {len(seed_dates)} readings | {risk} | {q:.2f} m3/s"))
