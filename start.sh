#!/usr/bin/env bash
set -e

cd "$(dirname "$0")"
source .venv/bin/activate

cd backend
python manage.py migrate
python manage.py seed_demo
python manage.py runserver 127.0.0.1:8000 &
BACKEND_PID=$!

trap 'kill "$BACKEND_PID" 2>/dev/null || true' EXIT

cd ..
npm run dev
