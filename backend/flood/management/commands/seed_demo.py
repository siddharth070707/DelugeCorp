import json
import pandas as pd

from datetime import timedelta
from pathlib import Path
from django.conf import settings
from django.core.management.base import BaseCommand
from django.db import transaction
from flood.models import Station, Reading, Prediction
from flood.ml import predict

class Command(BaseCommand):
    help = "Import historical river data and generate predictions"

    @transaction.atomic
    def handle(self, *args, **options):
        base = Path(settings.BASE_DIR)

        stations = json.loads(
            (base / "stations.json").read_text()
        )

        thresholds = json.loads(
            (base / "ml_models/thresholds.json").read_text()
        )

        for s in stations:
            threshold = thresholds[s["slug"]]

            st, _ = Station.objects.update_or_create(
                name=s["name"],
                defaults={
                    "river": s["river"],
                    "lat": s["lat"],
                    "lon": s["lon"],
                    "danger_level": threshold
                }
            )

            df = pd.read_csv(
                base / "data" / f"{s['slug']}.csv",
                parse_dates=["date"]
            ).dropna().sort_values("date")

            df = df.drop_duplicates("date")

            Reading.objects.bulk_create([
                Reading(
                    station=st,
                    date=r.date.date(),
                    rainfall=float(r.rain),
                    discharge=float(r.discharge)
                )
                for r in df.itertuples()
            ], ignore_conflicts=True, batch_size=1000)

            recent = df.tail(14)
            future = [float(recent.rain.iloc[-1])] * 3

            q, risk, probability = predict(
                recent.rain.tolist(),
                recent.discharge.tolist(),
                threshold,
                future
            )

            forecast_date = (
                recent.date.iloc[-1].date()
                + timedelta(days=3)
            )

            Prediction.objects.update_or_create(
                station=st,
                forecast_time=forecast_date,
                defaults={
                    "predicted_discharge": q,
                    "risk_level": risk,
                    "probability": probability,
                    "forecast_rain_mm": sum(future),
                    "model_version": "FloodIQ-v1"
                }
            )

            self.stdout.write(self.style.SUCCESS(
                f"{st.name}: {len(df)} readings | "
                f"{risk} | {q:.2f} m3/s"
            ))
