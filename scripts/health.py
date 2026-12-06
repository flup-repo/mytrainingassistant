#!/usr/bin/env python3
"""Health dashboard data tool: the only sanctioned writer of health_data.json.

Every write first saves a timestamped copy to backups/. Run with -h for commands.
Garmin inputs are the raw JSON files saved from the Garmin MCP tools
(get_activities, get_activity_splits).
"""
import argparse
import datetime as dt
import json
import math
import os
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "health_data.json"
BACKUPS = ROOT / "backups"
LOGS = ROOT / "logs"
SYNCED = LOGS / ".synced"
KEEP_BACKUPS = 60
METRICS = ("weight", "vo2max", "restingHeartRate")
ZONE_IDS = ["recovery", "zone2", "tempo", "threshold", "max"]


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

MUSCLE_GROUP_BY_CATEGORY = {
    "BENCH_PRESS": "Chest",
    "FLYE": "Chest",
    "PUSH_UP": "Chest",
    "PULL_UP": "Back",
    "ROW": "Back",
    "DEADLIFT": "Back",
    "HYPEREXTENSION": "Back",
    "SHRUG": "Back",
    "CURL": "Biceps",
    "TRICEPS_EXTENSION": "Triceps",
    "SHOULDER_PRESS": "Shoulders",
    "LATERAL_RAISE": "Shoulders",
    "SHOULDER_STABILITY": "Shoulders",
    "SQUAT": "Legs",
    "LUNGE": "Legs",
    "CALF_RAISE": "Legs",
    "LEG_CURL": "Legs",
    "LEG_RAISE": "Core",
    "HIP_RAISE": "Legs",
    "HIP_STABILITY": "Legs",
    "HIP_SWING": "Legs",
    "CRUNCH": "Core",
    "PLANK": "Core",
    "SIT_UP": "Core",
    "CORE": "Core",
    "CHOP": "Core",
}


def pretty_exercise_name(category, name):
    raw = name if name else (category or "Exercise")
    return raw.replace("_", " ").strip().title()


def muscle_group_for(category):
    return MUSCLE_GROUP_BY_CATEGORY.get((category or "").upper(), "Other")


def epley_1rm(weight_kg, reps):
    if not weight_kg or not reps or weight_kg <= 0 or reps <= 0:
        return None
    if reps == 1:
        return round(float(weight_kg), 1)
    return round(float(weight_kg) * (1.0 + reps / 30.0), 1)


# ─── IO ───
def load():
    return json.loads(DATA.read_text())


def save(data):
    BACKUPS.mkdir(exist_ok=True)
    if DATA.exists():
        stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
        shutil.copy2(DATA, BACKUPS / f"health_data-{stamp}.json")
        for old in sorted(BACKUPS.glob("health_data-*.json"))[:-KEEP_BACKUPS]:
            old.unlink()
    DATA.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n")


def now_iso():
    return dt.datetime.now().astimezone().replace(microsecond=0).isoformat()


# ─── Formatting ───
def mmss(seconds):
    seconds = int(round(seconds))
    h, rem = divmod(seconds, 3600)
    m, s = divmod(rem, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"


def pace(seconds, km):
    return mmss(seconds / km) if km else "0:00"


def to_seconds(text):
    parts = [int(p) for p in text.split(":")]
    total = 0
    for p in parts:
        total = total * 60 + p
    return total


def round_half_up(x):
    return int(math.floor(x + 0.5))


# ─── Commands ───
def cmd_add_run(args):
    raw = json.loads(Path(args.file).read_text())
    acts = raw if isinstance(raw, list) else raw.get("activities", [])
    data = load()
    known = {a["id"] for a in data["activities"]}
    latest = max((a["date"] for a in data["activities"]), default="")
    added = []
    for a in acts:
        aid = str(a.get("activityId"))
        type_key = (a.get("activityType") or {}).get("typeKey", "")
        date = (a.get("startTimeLocal") or "")[:10]
        if aid in known or "run" not in type_key:
            continue
        if args.id and aid not in args.id:
            continue
        if not args.id and date < latest:
            continue
        km = (a.get("distance") or 0) / 1000
        dur = a.get("duration") or 0
        added.append({
            "id": aid,
            "date": date,
            "type": a.get("activityName") or "Running",
            "distance": round(km + 1e-9, 2),
            "avgHeartRate": int(round(a.get("averageHR") or 0)),
            "avgPace": pace(dur, km),
            "duration": mmss(dur),
        })
        print(f"{date} {aid}: {km:.2f} km {mmss(dur)} {pace(dur, km)}/km "
              f"avgHR {a.get('averageHR')} maxHR {a.get('maxHR')} "
              f"cadence {round(a.get('averageRunningCadenceInStepsPerMinute') or 0, 1)}")
    if not added:
        print("No new runs.")
        return
    data["activities"] = sorted(added + data["activities"], key=lambda a: a["date"], reverse=True)
    save(data)
    print(f"Added {len(added)} run(s).")


def _build_strength_exercises(sets_payload, summarized_fallback=None):
    grouped = {}
    order = []
    if sets_payload:
        for s in sets_payload.get("exerciseSets", []):
            if s.get("setType") != "ACTIVE":
                continue
            ex_list = s.get("exercises") or []
            ex_info = ex_list[0] if ex_list else {}
            cat = ex_info.get("category") or "UNKNOWN"
            name = ex_info.get("name")
            key = (cat, name)
            if key not in grouped:
                grouped[key] = []
                order.append(key)
            reps = int(s.get("repetitionCount") or 0)
            w_raw = s.get("weight")
            w_kg = round(w_raw / 1000.0, 2) if (w_raw is not None and w_raw > 0) else None
            grouped[key].append({"reps": reps, "weightKg": w_kg})

    exercises = []
    if order:
        for cat, name in order:
            ex_sets = grouped[(cat, name)]
            total_reps = sum(x["reps"] for x in ex_sets)
            weighted = [x for x in ex_sets if x["weightKg"] is not None]
            max_w = max((x["weightKg"] for x in weighted), default=None)
            vol = round(sum(x["reps"] * x["weightKg"] for x in weighted), 1)
            est_1rm = max((epley_1rm(x["weightKg"], x["reps"]) for x in weighted), default=None)
            exercises.append({
                "category": cat,
                "name": name,
                "displayName": pretty_exercise_name(cat, name),
                "muscleGroup": muscle_group_for(cat),
                "sets": ex_sets,
                "totalReps": total_reps,
                "maxWeightKg": max_w,
                "volumeKg": vol,
                "est1RM": est_1rm,
            })
    elif summarized_fallback:
        for s in summarized_fallback:
            cat = s.get("category") or "UNKNOWN"
            name = s.get("subCategory")
            total_reps = int(s.get("reps") or 0)
            n_sets = int(s.get("sets") or 0)
            max_w_raw = s.get("maxWeight")
            max_w = round(max_w_raw / 1000.0, 2) if (max_w_raw is not None and max_w_raw > 0) else None
            vol = round((s.get("volume") or 0) / 1000.0, 1)
            exercises.append({
                "category": cat,
                "name": name,
                "displayName": pretty_exercise_name(cat, name),
                "muscleGroup": muscle_group_for(cat),
                "sets": [],
                "totalSets": n_sets,
                "totalReps": total_reps,
                "maxWeightKg": max_w,
                "volumeKg": vol,
                "est1RM": None,
            })
    return exercises


def cmd_add_strength(args):
    raw = json.loads(Path(args.file).read_text())
    acts = raw if isinstance(raw, list) else raw.get("activities", [])
    sets_by_id = {}
    for sf in (args.sets or []):
        payload = json.loads(Path(sf).read_text())
        if isinstance(payload, dict) and payload.get("activityId") is not None:
            sets_by_id[str(payload["activityId"])] = payload

    data = load()
    existing = {a["id"]: a for a in data.get("strengthActivities", [])}
    upserted = 0

    for a in acts:
        aid = str(a.get("activityId"))
        type_key = (a.get("activityType") or {}).get("typeKey", "")
        if type_key != "strength_training":
            continue
        if args.id and aid not in args.id:
            continue
        if aid in existing and not args.force and not (args.id and aid in args.id) and aid not in sets_by_id:
            continue

        date = (a.get("startTimeLocal") or "")[:10]
        dur = a.get("duration") or 0
        exercises = _build_strength_exercises(sets_by_id.get(aid), a.get("summarizedExerciseSets"))
        total_sets = sum(len(ex["sets"]) or ex.get("totalSets", 0) for ex in exercises) or int(a.get("activeSets") or a.get("totalSets") or 0)
        total_reps = sum(ex["totalReps"] for ex in exercises) or int(a.get("totalReps") or 0)
        total_vol = round(sum(ex["volumeKg"] for ex in exercises), 1)

        entry = {
            "id": aid,
            "date": date,
            "name": a.get("activityName") or "Strength Training",
            "duration": mmss(dur),
            "totalSets": total_sets,
            "totalReps": total_reps,
            "totalVolumeKg": total_vol,
            "exercises": exercises,
        }
        existing[aid] = entry
        upserted += 1
        print(f"{date} {aid}: {entry['name']} {entry['duration']} — "
              f"{total_sets} sets, {total_reps} reps, {total_vol:.1f} kg ({len(exercises)} exercises)")

    if not upserted:
        print("No new strength activities.")
        return
    data["strengthActivities"] = sorted(
        existing.values(), key=lambda x: (x["date"], x["id"]), reverse=True
    )
    save(data)
    print(f"Upserted {upserted} strength activity(ies). Total: {len(data['strengthActivities'])}.")


def cmd_upsert(args):
    data = load()
    arr = data["metrics"][args.metric]
    value = float(args.value) if args.metric != "restingHeartRate" else int(args.value)
    entry = {"date": args.date, "value": value}
    if args.metric == "vo2max":
        entry["category"] = args.category
    for e in arr:
        if e["date"] == args.date:
            e.update(entry)
            break
    else:
        arr.append(entry)
    arr.sort(key=lambda e: e["date"])
    save(data)
    print(f"{args.metric} {args.date} = {value}")


def cmd_set_strength_coaching(args):
    payload = json.loads(Path(args.file).read_text())
    for key in ("date", "summary", "observations", "actionItems"):
        if key not in payload:
            sys.exit(f"strength coaching JSON missing required field: {key}")
    data = load()
    if args.month:
        hist = data.setdefault("strengthCoachingHistory", {})
        hist[args.month] = payload
        data["strengthCoachingHistory"] = dict(sorted(hist.items(), reverse=True))
    else:
        data["strengthCoachingAdvice"] = payload
    save(data)
    target = f"strengthCoachingHistory[{args.month}]" if args.month else "strengthCoachingAdvice"
    print(f"Updated {target} (date={payload['date']}).")


def cmd_set_sync(args):
    data = load()
    data["lastSync"] = now_iso()
    save(data)
    print("lastSync =", data["lastSync"])


def rhr_median(data, days, end=None):
    rhr = data["metrics"]["restingHeartRate"]
    end = end or rhr[-1]["date"]
    start = (dt.date.fromisoformat(end) - dt.timedelta(days=days - 1)).isoformat()
    excluded = set(data.get("trainingZonesInfo", {}).get("restingHeartRateExcludedDates", []))
    vals = [e["value"] for e in rhr if start <= e["date"] <= end and e["date"] not in excluded]
    return statistics.median(vals), start, end, len(vals)


def cmd_rhr_median(args):
    data = load()
    med, start, end, n = rhr_median(data, args.days)
    used = data.get("trainingZonesInfo", {}).get("restingHeartRate")
    print(f"{args.days}-day RHR median {start}..{end}: {med} (n={n}); zones use {used}")
    if used is not None and abs(med - used) >= 3:
        print("RECALCULATE: shift >= 3 bpm")


def cmd_threshold(args):
    raw = json.loads(Path(args.file).read_text())
    laps = raw.get("lapDTOs", [])
    window = args.minutes * 60
    total = weighted = 0.0
    used = []
    for lap in reversed(laps):
        if total >= window:
            break
        total += lap["duration"]
        weighted += lap["averageHR"] * lap["duration"]
        used.append(lap.get("lapIndex"))
    print(f"Threshold HR ≈ {weighted / total:.1f} bpm over final {total / 60:.1f} min (laps {sorted(used)})")


def compute_zones(max_hr, rest, lt):
    hrr = max_hr - rest
    raw = [rest + p * hrr for p in (0.6, 0.7, 0.8, 0.9)]
    b = [round_half_up(x) for x in raw]
    b[3] = lt + 1  # Z4 ends exactly at threshold HR (inclusive)
    # Nudge Z2/Z3 bound up by 1 when raw is ~.4-.5 so Z2 and Z3 have balanced widths
    if b[2] - b[1] > b[1] - b[0]:
        b[1] += 1
    return raw, b


def zones_from_bounds(b, max_hr, existing):
    old = {z["id"]: z for z in existing}
    mins = [0] + b
    maxs = b + [max_hr + 1]
    return [{**old[i], "id": i, "min": lo, "max": hi} for i, lo, hi in zip(ZONE_IDS, mins, maxs)]


def cmd_zones(args):
    data = load()
    raw, b = compute_zones(args.max, args.rest, args.lt)
    zones = zones_from_bounds(b, args.max, data["trainingZones"])
    print("raw bounds:", " / ".join(f"{x:.1f}" for x in raw))
    for z, (lo, hi) in zip(zones, [(z["min"], z["max"]) for z in zones]):
        print(f"  {z['label']:<16} {lo:>3}–{hi - 1}")
    if abs(raw[3] - args.lt) > 2:
        print(f"WARNING: raw Z4/Z5 bound {raw[3]:.1f} is >2 bpm from threshold {args.lt}; check inputs")
    if not args.apply:
        print("(dry run; add --apply to write health_data.json)")
        return
    info = data["trainingZonesInfo"]
    info.update({"calculatedOn": dt.date.today().isoformat(), "maxHeartRate": args.max,
                 "restingHeartRate": args.rest, "lactateThresholdHeartRate": args.lt})
    data["trainingZones"] = zones
    save(data)
    print("Applied. Update the ...Source fields in trainingZonesInfo to describe the new inputs.")


def cmd_rollover(args):
    data = load()
    month = args.month
    if month in data["coachingHistory"] and not args.force:
        sys.exit(f"coachingHistory[{month}] already exists (use --force to overwrite)")
    y, m = map(int, month.split("-"))
    last_day = (dt.date(y + m // 12, m % 12 + 1, 1) - dt.timedelta(days=1)).isoformat()
    entry = json.loads(json.dumps(data["coachingAdvice"]))
    entry["date"] = last_day
    data["coachingHistory"][month] = entry
    data["coachingHistory"] = dict(sorted(data["coachingHistory"].items(), reverse=True))
    save(data)
    print(f"Copied coachingAdvice into coachingHistory[{month}]; rewrite it as a month summary if needed.")


# ─── Validation ───
def cmd_validate(args):
    if not DATA.exists():
        print("health_data.json not found; skipping data validation")
        return 0
    data = load()
    errors, warnings = [], []
    date_re = re.compile(r"^\d{4}-\d{2}-\d{2}$")

    try:
        dt.datetime.fromisoformat(data["lastSync"])
    except (KeyError, ValueError):
        errors.append("lastSync missing or not ISO 8601")

    for name in METRICS:
        arr = data["metrics"].get(name, [])
        dates = [e.get("date", "") for e in arr]
        bad = [d for d in dates if not date_re.match(d)]
        if bad:
            errors.append(f"metrics.{name}: bad dates {bad[:3]}")
        if dates != sorted(dates):
            errors.append(f"metrics.{name}: not chronological")
        dups = {d for d in dates if dates.count(d) > 1}
        if dups:
            errors.append(f"metrics.{name}: duplicate dates {sorted(dups)}")

    acts = data["activities"]
    ids = [a["id"] for a in acts]
    if len(ids) != len(set(ids)):
        errors.append("activities: duplicate ids")
    if [a["date"] for a in acts] != sorted((a["date"] for a in acts), reverse=True):
        warnings.append("activities: not newest-first")
    for a in acts:
        if a["distance"] and abs(to_seconds(a["duration"]) / a["distance"] - to_seconds(a["avgPace"])) > 3:
            errors.append(f"activity {a['date']} {a['id']}: avgPace {a['avgPace']} != duration/distance")

    s_acts = data.get("strengthActivities", [])
    s_ids = [a["id"] for a in s_acts]
    if len(s_ids) != len(set(s_ids)):
        errors.append("strengthActivities: duplicate ids")
    if [a["date"] for a in s_acts] != sorted((a["date"] for a in s_acts), reverse=True):
        warnings.append("strengthActivities: not newest-first")
    for a in s_acts:
        if not date_re.match(a.get("date", "")):
            errors.append(f"strengthActivity {a.get('id')}: bad date {a.get('date')!r}")
        if a.get("totalSets", 0) < 0 or a.get("totalReps", 0) < 0 or a.get("totalVolumeKg", 0) < 0:
            errors.append(f"strengthActivity {a.get('id')}: negative totals")

    zones = data["trainingZones"]
    if [z["id"] for z in zones] != ZONE_IDS:
        errors.append(f"trainingZones ids must be {ZONE_IDS}")
    if zones and zones[0]["min"] != 0:
        errors.append("trainingZones: first zone must start at 0")
    for lo, hi in zip(zones, zones[1:]):
        if lo["max"] != hi["min"]:
            errors.append(f"trainingZones: gap/overlap between {lo['id']} and {hi['id']}")
    info = data.get("trainingZonesInfo", {})
    thr = next((z for z in zones if z["id"] == "threshold"), None)
    if thr and info.get("lactateThresholdHeartRate") != thr["max"] - 1:
        errors.append("trainingZonesInfo.lactateThresholdHeartRate must equal Z4 upper bound")

    # Monthly rollover: every finished month since the first history entry needs an entry.
    hist = data.get("coachingHistory", {})
    sync_month = data.get("lastSync", "")[:7]
    if hist and sync_month:
        y, mo = map(int, min(hist).split("-"))
        while f"{y:04d}-{mo:02d}" < sync_month:
            key = f"{y:04d}-{mo:02d}"
            if key not in hist:
                warnings.append(f"coachingHistory missing {key}: run rollover {key}")
            y, mo = (y + 1, 1) if mo == 12 else (y, mo + 1)

    # Data fidelity: numbers with units in coachingAdvice should exist in the data.
    known_nums, known_times = set(), set()

    def walk(node, skip=False):
        if isinstance(node, dict):
            for k, v in node.items():
                walk(v, skip or k in ("coachingAdvice", "coachingHistory", "strengthCoachingAdvice", "strengthCoachingHistory"))
        elif isinstance(node, list):
            for v in node:
                walk(v, skip)
        elif isinstance(node, bool):
            pass
        elif isinstance(node, (int, float)):
            known_nums.add(round(float(node), 2))
        elif isinstance(node, str) and not skip and re.fullmatch(r"\d{1,2}:\d{2}(:\d{2})?", node):
            known_times.add(node)

    walk(data)
    for z in zones:
        known_nums.add(float(z["max"] - 1))
    ca = data.get("coachingAdvice", {})
    text = " ".join([ca.get("summary", "")] + ca.get("observations", []) + ca.get("actionItems", []))
    unknown = set()
    for nums, _unit in re.findall(r"((?:\d+(?:\.\d+)?)(?:\s*-\s*\d+(?:\.\d+)?)?)\s*(bpm|kg|km)\b", text):
        for n in re.split(r"\s*-\s*", nums):
            if round(float(n), 2) not in known_nums:
                unknown.add(n)
    for t in re.findall(r"(\d{1,2}:\d{2})(?:-\d{1,2}:\d{2})?\s*/km", text):
        if t not in known_times:
            unknown.add(t + " /km")
    if unknown:
        warnings.append("coachingAdvice cites values not found in the data (OK only for targets or "
                        "derived figures): " + ", ".join(sorted(unknown)))

    for w in warnings:
        print("WARN ", w)
    for e in errors:
        print("ERROR", e)
    print(f"validate: {len(errors)} error(s), {len(warnings)} warning(s)")
    return 1 if errors else 0


# ─── NotebookLM ───
def notebooklm(*argv):
    p = subprocess.run(["notebooklm", *argv], capture_output=True, text=True)
    out = p.stdout + p.stderr
    if "CERTIFICATE_VERIFY_FAILED" in out:
        sys.exit("BLOCKED: SSL certificate verification failed. The VPN is on; ask the user to "
                 "turn it off, then rerun. Do not bypass certificate checks.")
    if p.returncode:
        sys.exit(f"notebooklm {' '.join(argv)} failed:\n{out}")
    return out


def pending_logs():
    synced = set(SYNCED.read_text().split()) if SYNCED.exists() else set()
    return [p for p in sorted(LOGS.glob("health-data-*.md")) if p.name not in synced]


def cmd_notebook(args):
    if args.action == "preflight":
        notebooklm("list")
        print("NotebookLM reachable. Pending logs:", [p.name for p in pending_logs()] or "none")
        return
    notebook_id = os.environ.get("NOTEBOOKLM_ID")
    if not notebook_id:
        sys.exit("NOTEBOOKLM_ID is not set. Set it in .env or the environment (see .env.example).")
    notebooklm("use", notebook_id)
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir) / "health_data.txt"
        shutil.copy2(DATA, tmp)
        print(notebooklm("source", "add", str(tmp)).strip().splitlines()[-1])
    for log in pending_logs():
        print(notebooklm("source", "add", str(log)).strip().splitlines()[-1], log.name)
        with SYNCED.open("a") as f:
            f.write(log.name + "\n")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("add-run", help="add new runs from a saved get_activities JSON file")
    p.add_argument("file")
    p.add_argument("--id", nargs="*", help="only these activity ids (also allows older dates)")
    p.set_defaults(fn=cmd_add_run)

    p = sub.add_parser("add-strength", help="add/update strength activities from saved get_activities + get_activity_exercise_sets JSON files")
    p.add_argument("file", help="saved get_activities JSON file")
    p.add_argument("--sets", nargs="*", help="saved get_activity_exercise_sets JSON files")
    p.add_argument("--id", nargs="*", help="only these activity ids")
    p.add_argument("--force", action="store_true", help="overwrite existing strength entries")
    p.set_defaults(fn=cmd_add_strength)

    p = sub.add_parser("upsert", help="add or replace one metric point")
    p.add_argument("metric", choices=METRICS)
    p.add_argument("date")
    p.add_argument("value")
    p.add_argument("--category", default="Above Average", help="vo2max category")
    p.set_defaults(fn=cmd_upsert)

    p = sub.add_parser("set-strength-coaching", help="set strengthCoachingAdvice (or --month for history) from JSON")
    p.add_argument("file", help="JSON file with date, summary, observations, actionItems")
    p.add_argument("--month", help="YYYY-MM key to store under strengthCoachingHistory")
    p.set_defaults(fn=cmd_set_strength_coaching)

    p = sub.add_parser("set-sync", help="set lastSync to now")
    p.set_defaults(fn=cmd_set_sync)

    p = sub.add_parser("rhr-median", help="resting HR median (uses restingHeartRateExcludedDates)")
    p.add_argument("--days", type=int, default=30)
    p.set_defaults(fn=cmd_rhr_median)

    p = sub.add_parser("threshold", help="threshold HR from a saved get_activity_splits JSON file")
    p.add_argument("file")
    p.add_argument("--minutes", type=int, default=20)
    p.set_defaults(fn=cmd_threshold)

    p = sub.add_parser("zones", help="compute Karvonen zones; --apply writes health_data.json")
    p.add_argument("--max", type=int, required=True)
    p.add_argument("--rest", type=int, required=True)
    p.add_argument("--lt", type=int, required=True)
    p.add_argument("--apply", action="store_true")
    p.set_defaults(fn=cmd_zones)

    p = sub.add_parser("rollover", help="copy coachingAdvice into coachingHistory[YYYY-MM]")
    p.add_argument("month")
    p.add_argument("--force", action="store_true")
    p.set_defaults(fn=cmd_rollover)

    p = sub.add_parser("validate", help="check data integrity and coaching fidelity")
    p.set_defaults(fn=cmd_validate)

    p = sub.add_parser("notebook", help="NotebookLM: preflight, or sync dataset + pending logs")
    p.add_argument("action", choices=["preflight", "sync"])
    p.set_defaults(fn=cmd_notebook)

    args = ap.parse_args()
    sys.exit(args.fn(args) or 0)


if __name__ == "__main__":
    main()
