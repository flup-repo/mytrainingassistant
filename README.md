# My Training Assistant

A local-first health, running, and strength-training dashboard with Garmin Connect sync and AI coaching automation.

## Features
- **Running & Cardio Dashboard**: VO2 Max, resting heart rate, weight trends, running distance, personalized Karvonen heart-rate zones, and annual records.
- **Strength Training Overview**: Session volume trends, per-exercise progression (max weight & estimated 1RM), interactive front/back worked-muscles SVG map, muscle group balance, and personal bests.
- **AI Coaching Assessments**: Monthly and weekly coaching summaries with data-fidelity validation (`scripts/health.py validate`).
- **Garmin Connect Strength Uploader**: Parse handwritten or JSON strength workouts and upload exercise sets to Garmin Connect (`scripts/garmin_strength.py`).
- **Privacy by Design**: All personal health data (`health_data.json`, `logs/`, `backups/`, `gym_equipment.json`, `scripts/strength_aliases.json`, `.env`) is gitignored and stays strictly local.

## Quick Start
1. Copy the example config files if you use the sync scripts:
   ```bash
   cp .env.example .env
   cp gym_equipment.example.json gym_equipment.json
   cp scripts/strength_aliases.example.json scripts/strength_aliases.json
   ```
2. Serve the dashboard locally (opening `index.html` via `file:///` is blocked by browser CORS):
   ```bash
   npx -y serve@latest . -l 3000
   ```
   Without a local `health_data.json`, the dashboard renders built-in demo data.

## Scripts
- `python3 scripts/health.py -h` — Manage `health_data.json` (add runs/strength sessions, upsert metrics, calculate personalized HR zones, validate data, sync to NotebookLM).
- `uv run scripts/garmin_strength.py -h` — Search Garmin's exercise catalog, manage exercise aliases, validate workouts, and upload strength sets to Garmin Connect.
