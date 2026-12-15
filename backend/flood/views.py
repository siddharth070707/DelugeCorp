import csv
import json
import math
from datetime import date
from functools import lru_cache
from pathlib import Path
import numpy as np
from django.conf import settings
from django.shortcuts import get_object_or_404
from rest_framework import generics, viewsets
from rest_framework.decorators import api_view
from rest_framework.response import Response
from . import ml
from .models import Alert, Station
from .serializers import AlertSerializer, PredictionSerializer, ReadingSerializer, StationSerializer


class StationViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = Station.objects.all()
    serializer_class = StationSerializer


class AlertList(generics.ListAPIView):
    queryset = Alert.objects.all()[:50]
    serializer_class = AlertSerializer


@api_view(["GET"])
def health(request):
    return Response({
        "status": "ok",
        "model_version": ml.VERSION,
        "stations": Station.objects.count(),
        "mode": "academic-historical-prototype",
    })


@api_view(["GET"])
def forecast(request, pk):
    st = get_object_or_404(Station, pk=pk)
    return Response({
        "station": StationSerializer(st).data,
        "readings": ReadingSerializer(st.readings.order_by("-date")[:60][::-1], many=True).data,
        "predictions": PredictionSerializer(st.predictions.all()[:24][::-1], many=True).data,
    })


def _parse_non_negative_float(payload, key, default=None):
    raw = payload.get(key, default)
    if raw is None or raw == "":
        raise ValueError(f"Missing required field: {key}")
    val = float(raw)
    if not math.isfinite(val) or val < 0:
        raise ValueError(f"Field '{key}' must be a finite non-negative number.")
    return val


@api_view(["POST"])
def what_if(request):
    """Body: {discharge, rain_3d, rain_next3, danger}. Past rain spread over the last 3 days; rain_next3 = forecast rain."""
    d = request.data
    if not isinstance(d, dict):
        return Response({"error": "JSON object payload required."}, status=400)
    try:
        q = _parse_non_negative_float(d, "discharge")
        rain = _parse_non_negative_float(d, "rain_3d")
        thr = _parse_non_negative_float(d, "danger")
        nxt = _parse_non_negative_float(d, "rain_next3", default=0.0)
        if thr <= 0:
            raise ValueError("Field 'danger' must be greater than zero.")
    except (TypeError, ValueError) as exc:
        return Response({"error": str(exc)}, status=400)

    out, risk, p = ml.predict([0] * 11 + [rain / 3] * 3, [q] * 14, thr, [nxt / 3] * 3)
    return Response({"predicted_discharge": round(out), "risk_level": risk, "probability": round(p, 3)})


# ---------------- Replay: re-run the model on real past dates ----------------
@lru_cache(maxsize=6)
def _series(name):
    base = Path(settings.BASE_DIR)
    stations = json.loads((base / "stations.json").read_text())
    slug = next(x["slug"] for x in stations if x["name"] == name)

    dates, rain_vals, dis_vals = [], [], []
    with open(base / "data" / f"{slug}.csv", newline="") as f:
        for row in csv.DictReader(f):
            dates.append(row["date"])
            rain_vals.append(float(row["rain"]))
            dis_vals.append(float(row["discharge"]))

    return {
        "dates": tuple(dates),
        "index": {d: idx for idx, d in enumerate(dates)},
        "rain": np.asarray(rain_vals, dtype=np.float32),
        "discharge": np.asarray(dis_vals, dtype=np.float32),
    }


def _label(ratio):
    return "HIGH" if ratio >= ml.HIGH_AT else "MEDIUM" if ratio >= ml.MEDIUM_AT else "LOW"


def _replay_payload(st, s, i, pred_tuple):
    W, H = ml.WINDOW, ml.HORIZON
    q, risk, p = pred_tuple
    dates, dis = s["dates"], s["discharge"]
    start, end = i - W + 1, i + 1 + H
    actual_q = float(dis[i + H])
    return {
        "issue_date": dates[i],
        "forecast_date": dates[i + H],
        "series": [{"date": dates[k], "discharge": float(dis[k])} for k in range(start, end)],
        "threshold": st.danger_level,
        "predicted_discharge": q,
        "predicted_risk": risk,
        "probability": p,
        "actual_discharge": actual_q,
        "actual_risk": _label(actual_q / st.danger_level),
    }


@api_view(["GET"])
def replay(request, pk):
    st = get_object_or_404(Station, pk=pk)
    s = _series(st.name)
    date_str = str(request.query_params.get("date", "")).strip()
    try:
        date.fromisoformat(date_str)
    except ValueError:
        return Response({"error": "Use a date like 2019-08-14."}, status=400)

    i = s["index"].get(date_str)
    if i is None or i < ml.WINDOW - 1 or i + ml.HORIZON >= len(s["dates"]):
        return Response({"error": "No data for that date. Valid range is 1984 to 2024."}, status=400)

    win_start = i - ml.WINDOW + 1
    win_end = i + 1
    rain_win = s["rain"][win_start:win_end].tolist()
    dis_win = s["discharge"][win_start:win_end].tolist()
    pred = ml.predict(rain_win, dis_win, st.danger_level, [float(rain_win[-1])] * ml.HORIZON)
    return Response(_replay_payload(st, s, i, pred))


@api_view(["GET"])
def replay_events(request, pk):
    """Biggest past flood peaks (discharge >= threshold) with the forecast the model would have issued 3 days before."""
    st = get_object_or_404(Station, pk=pk)
    s = _series(st.name)
    dates, rain, dis = s["dates"], s["rain"], s["discharge"]

    ev, last = [], None
    for idx in np.flatnonzero(dis >= st.danger_level):
        idx = int(idx)
        d = date.fromisoformat(dates[idx])
        if last is None or (d - last).days > 30:
            ev.append(idx)
        elif dis[idx] > dis[ev[-1]]:
            ev[-1] = idx
        last = d

    cut_date = dates[int(len(dates) * 0.85)]
    big = lambda indices: sorted(indices, key=lambda idx: -float(dis[idx]))
    pick = big([idx for idx in ev if dates[idx] >= cut_date])[:8] + big([idx for idx in ev if dates[idx] < cut_date])[:4]

    valid = [(pk_i, pk_i - ml.HORIZON) for pk_i in pick if pk_i - ml.HORIZON >= ml.WINDOW - 1]
    if not valid:
        return Response({"events": []})

    rain_seqs, dis_seqs, fut_rains = [], [], []
    for _, i in valid:
        win_start, win_end = i - ml.WINDOW + 1, i + 1
        r_slice = rain[win_start:win_end]
        rain_seqs.append(r_slice)
        dis_seqs.append(dis[win_start:win_end])
        fut_rains.append([float(r_slice[-1])] * ml.HORIZON)

    preds = ml.predict_batch(rain_seqs, dis_seqs, st.danger_level, fut_rains)
    out = []
    for (pk_i, i), (_, pred_risk, _) in zip(valid, preds):
        actual_q = float(dis[i + ml.HORIZON])
        out.append({
            "peak_date": dates[pk_i],
            "peak_discharge": round(float(dis[pk_i])),
            "issue_date": dates[i],
            "predicted": pred_risk,
            "actual": _label(actual_q / st.danger_level),
            "unseen": bool(dates[i] >= cut_date),
        })

    return Response({"events": sorted(out, key=lambda e: e["issue_date"], reverse=True)})
