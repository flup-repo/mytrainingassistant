#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = [
#     "garminconnect>=0.2.30",
# ]
# ///
"""Sync parsed strength-training workouts to Garmin Connect.

Validates exercises against Garmin's official Exercises.json catalog, resolves
personal exercise shorthand via scripts/strength_aliases.json, creates
a manual strength_training activity, and uploads exerciseSets.

Run via:
  uv run scripts/garmin_strength.py --help
"""
from __future__ import annotations

import argparse
import datetime as dt
import getpass
import json
import os
import re
import sys
import urllib.request
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = Path(__file__).resolve().parent
ALIASES_PATH = SCRIPTS_DIR / "strength_aliases.json"
ALIASES_EXAMPLE_PATH = SCRIPTS_DIR / "strength_aliases.example.json"
CATALOG_CACHE_PATH = SCRIPTS_DIR / ".garmin_exercises_cache.json"
CATALOG_URL = "https://connect.garmin.com/web-data/exercises/Exercises.json"


def load_dotenv(path: Path) -> None:
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


load_dotenv(ROOT / ".env")
DEFAULT_TOKENSTORE = Path(os.environ.get("GARMINTOKENS", Path.home() / ".garminconnect"))
DEFAULT_TIMEZONE = os.environ.get("GARMIN_TIMEZONE") or os.environ.get("TZ") or "UTC"


# ─── Catalog & Aliases ───
def load_catalog(refresh: bool = False) -> dict[str, dict[str, Any]]:
    if refresh or not CATALOG_CACHE_PATH.exists():
        req = urllib.request.Request(
            CATALOG_URL,
            headers={"User-Agent": "Mozilla/5.0"},
        )
        with urllib.request.urlopen(req, timeout=20) as resp:
            raw = json.loads(resp.read().decode("utf-8"))
        CATALOG_CACHE_PATH.write_text(json.dumps(raw))
    else:
        raw = json.loads(CATALOG_CACHE_PATH.read_text())
    return raw.get("categories", {})


def normalize_key(text: str) -> str:
    s = text.strip().lower()
    s = re.sub(r"\s+", " ", s)
    return s


def load_aliases() -> dict[str, dict[str, Any]]:
    path = ALIASES_PATH if ALIASES_PATH.exists() else ALIASES_EXAMPLE_PATH
    if not path.exists():
        return {}
    return json.loads(path.read_text()).get("aliases", {})


def save_aliases(aliases: dict[str, dict[str, Any]]) -> None:
    payload = {
        "_comment": (
            "Maps normalized lowercase handwritten exercise labels "
            "to Garmin Connect FIT (category, name) keys. Validated against Garmin's Exercises.json."
        ),
        "aliases": dict(sorted(aliases.items())),
    }
    ALIASES_PATH.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n")


def validate_exercise_key(
    catalog: dict[str, dict[str, Any]], category: str, name: str | None
) -> None:
    if category not in catalog:
        raise ValueError(f"Unknown Garmin exercise category: {category!r}")
    if name is not None:
        valid_names = catalog[category].get("exercises", {})
        if name not in valid_names:
            raise ValueError(
                f"Unknown Garmin exercise name {name!r} under category {category!r}"
            )


def pretty_exercise_name(category: str, name: str | None) -> str:
    raw = name if name else category
    return raw.replace("_", " ").title()


# ─── Workout Parsing & Payload Construction ───
def resolve_workout(
    workout: dict[str, Any],
    catalog: dict[str, dict[str, Any]],
    aliases: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    date_str = workout.get("date")
    if not date_str or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date_str):
        raise ValueError(f"Workout 'date' must be YYYY-MM-DD, got: {date_str!r}")

    start_time = workout.get("startTimeLocal", "09:00:00")
    if re.fullmatch(r"\d{2}:\d{2}", start_time):
        start_time += ":00"
    if not re.fullmatch(r"\d{2}:\d{2}:\d{2}", start_time):
        raise ValueError(f"Invalid 'startTimeLocal': {start_time!r}")

    duration_min = int(workout.get("durationMinutes", 20))
    if duration_min <= 0:
        raise ValueError(f"'durationMinutes' must be > 0, got: {duration_min}")

    activity_name = workout.get("activityName", "Gym")
    time_zone = workout.get("timeZone", DEFAULT_TIMEZONE)

    exercises_in = workout.get("exercises", [])
    if not exercises_in:
        raise ValueError("Workout must contain at least one exercise in 'exercises'")

    resolved_exercises = []
    for idx, ex in enumerate(exercises_in, start=1):
        raw_name = ex.get("rawName", "")
        category = ex.get("category")
        name = ex.get("name")
        display = ex.get("display")

        if not category and raw_name:
            norm = normalize_key(raw_name)
            match = aliases.get(norm)
            if not match:
                # Try stripping degree sign / punctuation
                norm_plain = re.sub(r"[^a-z0-9 ]+", " ", norm)
                norm_plain = re.sub(r"\s+", " ", norm_plain).strip()
                match = aliases.get(norm_plain)
            if match:
                category = match["category"]
                name = match.get("name")
                display = display or match.get("display")

        if not category:
            raise ValueError(
                f"Exercise #{idx} ({raw_name!r}) has no 'category' and no matching alias in {ALIASES_PATH.name}"
            )

        validate_exercise_key(catalog, category, name)

        sets_in = ex.get("sets", [])
        if not sets_in:
            raise ValueError(f"Exercise #{idx} ({raw_name or category}) has no sets")

        resolved_sets = []
        for s_idx, s in enumerate(sets_in, start=1):
            reps = int(s["reps"])
            if reps <= 0:
                raise ValueError(f"Exercise #{idx} set #{s_idx}: reps must be > 0")
            weight_kg = s.get("weightKg")
            if weight_kg is not None:
                weight_kg = float(weight_kg)
                if weight_kg < 0:
                    raise ValueError(f"Exercise #{idx} set #{s_idx}: weightKg must be >= 0")
            resolved_sets.append({"reps": reps, "weightKg": weight_kg})

        resolved_exercises.append(
            {
                "rawName": raw_name,
                "category": category,
                "name": name,
                "display": display or pretty_exercise_name(category, name),
                "sets": resolved_sets,
            }
        )

    return {
        "date": date_str,
        "startTimeLocal": start_time,
        "durationMinutes": duration_min,
        "activityName": activity_name,
        "timeZone": time_zone,
        "exercises": resolved_exercises,
    }


def build_exercise_sets_payload(
    activity_id: int, resolved: dict[str, Any]
) -> dict[str, Any]:
    exercise_sets: list[dict[str, Any]] = []
    for ex in resolved["exercises"]:
        for s in ex["sets"]:
            weight_g = (
                int(round(s["weightKg"] * 1000))
                if s["weightKg"] is not None and s["weightKg"] > 0
                else None
            )
            exercise_sets.append(
                {
                    "exercises": [
                        {
                            "category": ex["category"],
                            "name": ex["name"],
                            "probability": 100,
                        }
                    ],
                    "duration": 0,
                    "repetitionCount": s["reps"],
                    "weight": weight_g,
                    "setType": "ACTIVE",
                    "startTime": None,
                    "wktStepIndex": None,
                    "messageIndex": None,
                }
            )
            exercise_sets.append(
                {
                    "exercises": [],
                    "duration": 0,
                    "repetitionCount": None,
                    "weight": None,
                    "setType": "REST",
                    "startTime": None,
                    "wktStepIndex": None,
                    "messageIndex": None,
                }
            )
    return {
        "activityId": activity_id,
        "exerciseSets": exercise_sets,
    }


def print_preview(resolved: dict[str, Any]) -> None:
    print(f"Activity : {resolved['activityName']} (strength_training)")
    print(f"Date/Time: {resolved['date']} {resolved['startTimeLocal']} ({resolved['timeZone']})")
    print(f"Duration : {resolved['durationMinutes']} min")
    print()
    print("| Set | Note Label | Garmin Exercise | Key | Reps | Weight (kg) |")
    print("|---:|---|---|---|---:|---:|")
    set_num = 0
    total_reps = 0
    total_volume = 0.0
    for ex in resolved["exercises"]:
        key = f"{ex['category']}/{ex['name']}" if ex["name"] else ex["category"]
        for s in ex["sets"]:
            set_num += 1
            reps = s["reps"]
            w = s["weightKg"]
            total_reps += reps
            if w:
                total_volume += reps * w
            w_str = f"{w:.1f}" if w is not None else "BW"
            print(f"| {set_num} | {ex['rawName'] or '-'} | {ex['display']} | `{key}` | {reps} | {w_str} |")
    print()
    print(f"Totals: {set_num} sets, {total_reps} reps, {total_volume:.1f} kg volume")


# ─── Garmin Auth Helper ───
def connect_garmin(tokenstore: Path):
    from garminconnect import Garmin

    if not tokenstore.exists():
        raise SystemExit(
            f"No Garmin OAuth tokens found at {tokenstore}.\n"
            f"Run: uv run scripts/garmin_strength.py login --tokenstore {tokenstore}"
        )
    api = Garmin()
    api.login(str(tokenstore))
    return api


# ─── Commands ───
def cmd_search(args: argparse.Namespace) -> None:
    catalog = load_catalog(refresh=args.refresh)
    q = args.query.upper()
    hits = []
    for cat, info in sorted(catalog.items()):
        if q in cat:
            hits.append((cat, None))
        for name in sorted(info.get("exercises", {}).keys()):
            if q in name or q in cat:
                hits.append((cat, name))
    for cat, name in hits[: args.limit]:
        if name is None:
            print(f"{cat}  (category only)")
        else:
            print(f"{cat} / {name}")
    print(f"\nShowing {min(len(hits), args.limit)} of {len(hits)} matches.")


def cmd_alias(args: argparse.Namespace) -> None:
    aliases = load_aliases()
    if args.alias_cmd == "list":
        for k, v in sorted(aliases.items()):
            key = f"{v['category']}/{v['name']}" if v.get("name") else v["category"]
            print(f"{k!r:28} -> {key} ({v.get('display', '')})")
        return

    if args.alias_cmd == "add":
        catalog = load_catalog()
        cat = args.category.upper()
        name = args.name.upper() if args.name and args.name.lower() != "null" else None
        validate_exercise_key(catalog, cat, name)
        norm = normalize_key(args.label)
        aliases[norm] = {
            "category": cat,
            "name": name,
            "display": args.display or pretty_exercise_name(cat, name),
        }
        save_aliases(aliases)
        print(f"Saved alias {norm!r} -> {cat}/{name}")


def cmd_validate(args: argparse.Namespace) -> None:
    catalog = load_catalog()
    aliases = load_aliases()
    workout = json.loads(Path(args.file).read_text())
    resolved = resolve_workout(workout, catalog, aliases)
    print_preview(resolved)
    if args.show_payload:
        payload = build_exercise_sets_payload(0, resolved)
        print("\nExercise sets payload preview:")
        print(json.dumps(payload, indent=2))


def cmd_login(args: argparse.Namespace) -> None:
    from garminconnect import Garmin

    tokenstore = Path(args.tokenstore).expanduser()
    email = args.email or os.environ.get("GARMIN_EMAIL") or input("Garmin email: ").strip()
    password = os.environ.get("GARMIN_PASSWORD") or getpass.getpass("Garmin password: ")
    tokenstore.mkdir(parents=True, exist_ok=True)
    api = Garmin(email=email, password=password, prompt_mfa=lambda: input("MFA code: ").strip())
    api.login(str(tokenstore))
    if hasattr(api, "client") and hasattr(api.client, "dump"):
        api.client.dump(str(tokenstore))
    elif hasattr(api, "garth") and hasattr(api.garth, "dump"):
        api.garth.dump(str(tokenstore))
    print(f"Saved Garmin OAuth tokens to {tokenstore}")


def cmd_upload(args: argparse.Namespace) -> None:
    catalog = load_catalog()
    aliases = load_aliases()
    workout = json.loads(Path(args.file).read_text())
    resolved = resolve_workout(workout, catalog, aliases)
    print_preview(resolved)

    start_iso = f"{resolved['date']}T{resolved['startTimeLocal']}.000"
    if args.dry_run:
        print("\n[DRY RUN] Would create/update Garmin Connect strength_training activity:")
        print(f"  start_datetime = {start_iso}")
        print(f"  time_zone      = {resolved['timeZone']}")
        print(f"  duration_min   = {resolved['durationMinutes']}")
        print(f"  activity_name  = {resolved['activityName']}")
        payload = build_exercise_sets_payload(args.activity_id or 0, resolved)
        print(f"  exerciseSets   = {len(payload['exerciseSets'])} entries ({len(payload['exerciseSets']) // 2} active sets)")
        return

    tokenstore = Path(args.tokenstore).expanduser()
    api = connect_garmin(tokenstore)

    activity_id = args.activity_id
    if not activity_id:
        created = api.create_manual_activity(
            start_datetime=start_iso,
            time_zone=resolved["timeZone"],
            type_key="strength_training",
            distance_km=0.0,
            duration_min=resolved["durationMinutes"],
            activity_name=resolved["activityName"],
        )
        activity_id = int(created["activityId"])
        print(f"\nCreated Garmin activity: {activity_id}")
    else:
        print(f"\nUsing existing Garmin activity: {activity_id}")

    payload = build_exercise_sets_payload(activity_id, resolved)
    api.set_activity_exercise_sets(activity_id, payload)
    print(f"Uploaded {len(payload['exerciseSets']) // 2} active sets to activity {activity_id}.")

    # Read back for immediate verification
    readback = api.get_activity_exercise_sets(activity_id)
    active_sets = [s for s in readback.get("exerciseSets", []) if s.get("setType") == "ACTIVE"]
    expected_sets = sum(len(ex["sets"]) for ex in resolved["exercises"])
    print(f"Verified read-back: {len(active_sets)}/{expected_sets} active sets present.")
    print(f"URL: https://connect.garmin.com/modern/activity/{activity_id}")
    if len(active_sets) != expected_sets:
        sys.exit(1)


def main() -> None:
    p = argparse.ArgumentParser(description="Sync strength-training workouts to Garmin Connect.")
    sub = p.add_subparsers(dest="cmd", required=True)

    s_search = sub.add_parser("search", help="Search Garmin Exercises.json catalog")
    s_search.add_argument("query", help="Keyword to search in category or exercise name")
    s_search.add_argument("--limit", type=int, default=30)
    s_search.add_argument("--refresh", action="store_true", help="Re-download Exercises.json")
    s_search.set_defaults(func=cmd_search)

    s_alias = sub.add_parser("alias", help="Manage personal exercise aliases")
    sub_alias = s_alias.add_subparsers(dest="alias_cmd", required=True)
    sub_alias.add_parser("list", help="List configured aliases")
    sa_add = sub_alias.add_parser("add", help="Add or update an exercise alias")
    sa_add.add_argument("label", help="Handwritten label (e.g. 'incline db press')")
    sa_add.add_argument("category", help="Garmin category (e.g. BENCH_PRESS)")
    sa_add.add_argument("name", nargs="?", default=None, help="Garmin exercise name or 'null'")
    sa_add.add_argument("--display", help="Optional human-readable display name")
    s_alias.set_defaults(func=cmd_alias)

    s_val = sub.add_parser("validate", help="Validate a workout JSON and print preview")
    s_val.add_argument("file", help="Path to workout JSON")
    s_val.add_argument("--show-payload", action="store_true")
    s_val.set_defaults(func=cmd_validate)

    s_login = sub.add_parser("login", help="One-time Garmin Connect login (saves OAuth tokens)")
    s_login.add_argument("--email", help="Garmin Connect email (or set GARMIN_EMAIL)")
    s_login.add_argument("--tokenstore", default=str(DEFAULT_TOKENSTORE))
    s_login.set_defaults(func=cmd_login)

    s_up = sub.add_parser("upload", help="Create activity (if needed) and upload exerciseSets")
    s_up.add_argument("file", help="Path to workout JSON")
    s_up.add_argument("--activity-id", type=int, help="Attach sets to an existing Garmin activity ID")
    s_up.add_argument("--dry-run", action="store_true", help="Validate and print payload without uploading")
    s_up.add_argument("--tokenstore", default=str(DEFAULT_TOKENSTORE))
    s_up.set_defaults(func=cmd_upload)

    args = p.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
