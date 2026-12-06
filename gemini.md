# Health Dashboard Automation SOP

`health_data.json` is the single source of truth; `app.js` renders it read-only. Never hardcode data in `app.js`.
All writes to `health_data.json` go through [`scripts/health.py`](scripts/health.py), which automatically saves a timestamped copy to `backups/` before every write.

## Data Model & Conventions
- **Keys the app reads**: `lastSync`, `profile` (`name`, `height`, `birthYear` — `age` is derived), `metrics.{weight,vo2max,restingHeartRate}`, `activities`, `strengthActivities`, `trainingZones`, `trainingZonesInfo`, `guidelines`, `maxPerformance2026`, `personalRecords2026`, `coachingAdvice`, `coachingHistory`, `strengthCoachingAdvice`, `strengthCoachingHistory`.
- **Order**: `metrics.*` arrays are oldest→newest (last element is current); `activities` and `strengthActivities` are newest→oldest (prepend new entries).
- **Plain text only**: all string fields are HTML-escaped on render — do not embed HTML or markdown in summaries, observations, or guidelines.
- **HR zone colors** are derived from `trainingZones` in `health_data.json`.

## Personalized Heart Rate Zones (NOT Garmin's zones)
`trainingZones` in `health_data.json` (and inputs in `trainingZonesInfo`) are **personalized** from the user's running history, not Garmin's generic age-based defaults.
- **Never** copy Garmin's zone boundaries or `hrTimeInZone_*` values into `health_data.json` or coaching text.
- Always classify effort using **our** zones in `health_data.json`.
- Ranges are stored half-open `[min, max)` and displayed as inclusive (`< Z1.max`, `min–(max-1)`, `Z5.min+`).

**When to recalculate**: after a new all-out effort sets a higher max or threshold HR, or when `python3 scripts/health.py rhr-median` reports a shift of ≥ 3 bpm from `trainingZonesInfo.restingHeartRate`.
1. **Max HR**: keep `trainingZonesInfo.maxHeartRate` until a new all-out running effort records a higher `maxHR` or the user asks to replace it.
2. **Resting HR**: `python3 scripts/health.py rhr-median` (30-day median of `metrics.restingHeartRate`, excluding dates in `trainingZonesInfo.restingHeartRateExcludedDates`).
3. **Threshold HR**: `python3 scripts/health.py threshold <splits.json>` (average HR over the final ~20 min of a hard ~30 min continuous run from `mcp_garmin_get_activity_splits`).
4. **Apply**: `python3 scripts/health.py zones --max <max> --rest <rest> --lt <lt> --apply` (updates `health_data.json`), then update any changed `...Source` strings in `trainingZonesInfo`.

## Step 1: Preflight & Retrieve Latest Garmin Data
1. **NotebookLM preflight** (fail fast before Garmin work if VPN is blocking SSL):
   `python3 scripts/health.py notebook preflight`
   If this reports `BLOCKED: SSL certificate verification failed`, note that the VPN is on, continue with the local Garmin update, and ask the user to turn off the VPN at the end so you can run `notebook sync`.
2. **Inspect current state quickly** (do not read all of `health_data.json` in chunks): run a short `python3 -c` snippet to print `lastSync`, the last entry of `metrics.{weight,vo2max,restingHeartRate}`, recent `activities`, `personalRecords2026`, and `trainingZones`.
3. Fetch Garmin data since `lastSync` (no need to re-fetch `get_user_profile`):
   - **Weight**: `mcp_garmin_get_weigh_ins` (`startDate` = last weight date, `endDate` = today)
   - **VO2 Max**: `mcp_garmin_get_vo2max_range` (`startDate` = last vo2max date, `endDate` = today)
   - **Resting HR**: `mcp_garmin_get_resting_heart_rate` for each missing date up to today
   - **Activities**: `mcp_garmin_get_activities` (`limit: 5`); for any hard run, also call `mcp_garmin_get_activity_splits`

## Step 2: Update Local Application Data
Use `scripts/health.py` (never overwrite `activities` — prepend new runs):
```bash
python3 scripts/health.py add-run <saved_get_activities.json>
python3 scripts/health.py add-strength <saved_get_activities.json> --sets <saved_exercise_sets_1.json> [...]
python3 scripts/health.py upsert weight YYYY-MM-DD <kg>
python3 scripts/health.py upsert vo2max YYYY-MM-DD <val>
python3 scripts/health.py upsert restingHeartRate YYYY-MM-DD <bpm>
python3 scripts/health.py set-sync
python3 scripts/health.py rhr-median
```
Update `personalRecords2026` and `maxPerformance2026` if a run sets a new 2026 best.

## Step 3: Generate Personalized Coaching Advice
- **Monthly rollover**: when a calendar month ends, first archive that month's finalized summary under `coachingHistory["YYYY-MM"]` (`python3 scripts/health.py rollover YYYY-MM`, then refine as a full-month recap).
- Update `coachingAdvice` (`date`, `summary`, `observations`, `actionItems`) and `strengthCoachingAdvice` when new strength sessions are logged.
- **Equipment-aware strength coaching**: Consult `gym_equipment.json` (gitignored local file; see [`gym_equipment.example.json`](gym_equipment.example.json)) before recommending strength exercises or load progressions — only suggest exercises supported by the user's gym equipment and respect its weight limits.
- **Data-fidelity rules**:
  - Concrete numbers with units (`bpm`, `kg`, `km`, `/km`) must match values in `health_data.json`, simple arithmetic on them (e.g. monthly total km, HR deltas), or explicit future targets in `actionItems`.
  - Per-km split patterns from `get_activity_splits` (e.g. HR drift, progressive finish) may be described qualitatively in `observations` without inventing unstored split numbers, or stored in an optional `splits` field on the activity if cited numerically.
  - Run `python3 scripts/health.py validate` and resolve any errors or unexpected warnings.

## Step 4: Sync to NotebookLM
1. Write the daily dated log to `logs/health-data-YYYY-MM-DD.md` (persistent; never delete logs in `logs/`).
2. Upload `health_data.json` and all unsynced logs in `logs/` (tracked via `logs/.synced`):
   ```bash
   python3 scripts/health.py notebook sync
   ```
   If blocked by VPN SSL inspection, leave the log in `logs/` — the next `notebook sync` will automatically upload all pending logs.

## Step 5: Local Dashboard & Visual Verification
Serve the dashboard locally (`file:///` is blocked by CORS):
```bash
npx -y serve@latest . -l 3000
```
Whenever `index.html`, `app.js`, or `styles.css` is modified, verify the rendered page at `http://localhost:3000` (e.g. via headless Chrome / `chrome-devtools` screenshot) in addition to running `node --check app.js`.

## Strength Training: Sync Handwritten Notes Photo to Garmin Connect
Use [`scripts/garmin_strength.py`](scripts/garmin_strength.py) (run via `uv run`), `scripts/strength_aliases.json` (gitignored; see [`scripts/strength_aliases.example.json`](scripts/strength_aliases.example.json)), and `gym_equipment.json`:
1. **Parse photo**: Read the handwritten notes into a temporary JSON file with `date` (`YYYY-MM-DD`), `startTimeLocal` (default `09:00:00`), `durationMinutes` (default `20`), `activityName` (default `"Gym"`), and `exercises` (`[{rawName, sets: [{reps, weightKg}]}]`). Cross-check `gym_equipment.json` when disambiguating equipment type (barbell vs dumbbell vs EZ bar vs cable) and sanity-checking weights against configured bar weights.
2. **Map & validate**:
   - Search unknown Garmin exercise keys with `uv run scripts/garmin_strength.py search <keyword>`.
   - Save new shorthand mappings with `uv run scripts/garmin_strength.py alias add "<label>" <CATEGORY> [NAME]`.
   - Validate and preview with `uv run scripts/garmin_strength.py validate <workout.json>`.
3. **Confirm with user**: Show the parsed table (flagging any ambiguous digits or new exercise mappings) and always ask for the approximate session duration (defaulting to `20` min if unspecified) before uploading.
4. **Upload & verify**:
   - One-time OAuth token setup (if `~/.garminconnect` does not exist): `uv run scripts/garmin_strength.py login`.
   - Upload: `uv run scripts/garmin_strength.py upload <workout.json>` (or `--activity-id <id>` to attach sets to an existing activity).
   - Verify read-back via `mcp_garmin_get_activity_exercise_sets`.
5. **Full sync (automatic)**: Immediately after verifying the Garmin Connect upload, always run the full local dashboard & NotebookLM sync (Steps 1–4 above) automatically — do not ask the user first.

## Git & PR Workflow
- `master` is protected: **never** commit or push directly to `master`.
- Always create a feature branch from `master`, push the branch, and open a Pull Request targeting `master`.
- Keep commits authored solely by the user — never add AI `Co-authored-by` trailers.
