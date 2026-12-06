/* ============================================
   Health Max — Application Logic
   ============================================ */

// ─── Default Demo Data (offline fallback when health_data.json is absent) ───
const DEFAULT_DATA = {
  lastSync: "2026-01-15T12:00:00",
  profile: { name: "Athlete", height: 178, birthYear: 1990 },
  metrics: {
    weight: [
      { date: "2026-01-01", value: 78.5 },
      { date: "2026-01-15", value: 77.8 }
    ],
    vo2max: [
      { date: "2026-01-01", value: 44.0, category: "Good" },
      { date: "2026-01-15", value: 45.2, category: "Good" }
    ],
    restingHeartRate: [
      { date: "2026-01-01", value: 60 },
      { date: "2026-01-15", value: 57 }
    ]
  },
  activities: [
    { id: "demo-1", date: "2026-01-14", type: "Base Training", distance: 6.00, avgHeartRate: 138, avgPace: "6:15", duration: "37:30" },
    { id: "demo-2", date: "2026-01-12", type: "Tempo Run", distance: 5.00, avgHeartRate: 156, avgPace: "5:20", duration: "26:40" },
    { id: "demo-3", date: "2026-01-10", type: "Recovery Walk/Run", distance: 4.00, avgHeartRate: 124, avgPace: "7:00", duration: "28:00" }
  ],
  // Generic fallback zones; personalized zones live in health_data.json.
  trainingZones: [
    { id: "recovery", label: "Z1 Recovery", min: 0, max: 130, color: "#0891B2" },
    { id: "zone2", label: "Z2 Aerobic Base", min: 130, max: 145, color: "#059669" },
    { id: "tempo", label: "Z3 Tempo", min: 145, max: 160, color: "#D97706" },
    { id: "threshold", label: "Z4 Threshold", min: 160, max: 175, color: "#E11D48" },
    { id: "max", label: "Z5 VO2max", min: 175, max: 191, color: "#7C3AED" }
  ],
  guidelines: [
    { icon: "📏", title: "10% Rule", text: "Do not increase total weekly distance by more than 10% to protect joints and tendons." },
    { icon: "🫁", title: "Nasal Breathing", text: "Maintain nasal breathing during base runs. Reduce pace if mouth breathing is required." },
    { icon: "👟", title: "Cadence Target", text: "Work toward 165–170 steps per minute to improve mechanical efficiency." }
  ]
};

// ─── Global State ───
const state = {
  raw: null,
  viewMode: "7days",
  filter: "all",
  strengthFilter: "all",
  strengthExercise: null
};

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// ─── Data Layer ───
// health_data.json is the single source of truth (managed by the agent SOP in
// gemini.md). The dashboard is read-only; DEFAULT_DATA is only an offline
// fallback for when the file can't be fetched (e.g. opened via file:///).
async function loadData() {
  try {
    const res = await fetch('health_data.json?t=' + Date.now());
    if (res.ok) return await res.json();
  } catch (e) {
    console.warn("Could not fetch health_data.json (are you using file:///?). Falling back to bundled defaults.");
  }
  return JSON.parse(JSON.stringify(DEFAULT_DATA));
}

function exportData() {
  const data = state.raw;
  if (!data) return;
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `healthmax_export_${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showToast("Data exported successfully", "success");
}

// ─── Helpers ───
function escapeHtml(value) {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatDate(dateStr) {
  const d = new Date(dateStr + "T00:00:00");
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function formatDateShort(dateStr) {
  const d = new Date(dateStr + "T00:00:00");
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

// Anchor the rolling 7-day window to the most recent data point rather than
// "today", so the weekly view stays meaningful when syncs lapse for a while.
function weekWindowStart(data) {
  let latest = "";
  (data.activities || []).forEach(a => { if (a.date > latest) latest = a.date; });
  (data.strengthActivities || []).forEach(a => { if (a.date > latest) latest = a.date; });
  Object.values(data.metrics || {}).forEach(arr =>
    (arr || []).forEach(p => { if (p.date > latest) latest = p.date; })
  );
  const end = latest ? new Date(latest + "T00:00:00") : new Date();
  return new Date(end.getTime() - 6 * 86400000);
}

function getLatestDate(data) {
  let latest = "";
  (data.activities || []).forEach(a => { if (a.date > latest) latest = a.date; });
  (data.strengthActivities || []).forEach(a => { if (a.date > latest) latest = a.date; });
  Object.values(data.metrics || {}).forEach(arr =>
    (arr || []).forEach(p => { if (p.date > latest) latest = p.date; })
  );
  if (!latest && data.lastSync) latest = data.lastSync.slice(0, 10);
  return latest || new Date().toISOString().slice(0, 10);
}

// goodDir: "up" when increases are good (VO2), "down" when decreases are (HR, weight)
function makeTrend(delta, goodDir, unit = "") {
  if (delta === null) return null;
  const n = Number(delta);
  if (n === 0) return { value: `${delta}${unit}`, dir: "flat" };
  const dir = n > 0 ? "up" : "down";
  return { value: `${n > 0 ? "+" : ""}${delta}${unit}`, dir, good: dir === goodDir };
}

function getActivityTypeClass(type) {
  const map = {
    "Base Training": "type-base",
    "Intensity Run": "type-intensity",
    "Recovery Walk/Run": "type-recovery",
    "Interval Training": "type-interval",
    "Long Run": "type-long",
    "Tempo Run": "type-tempo"
  };
  return map[type] || "type-base";
}

// Derive the heart-rate color from the configured training zones so the
// dashboard never drifts from the thresholds defined in the data.
function getHRZoneColor(hr, zones) {
  const z = (zones || []).find(zone => hr >= zone.min && hr < zone.max)
    || (zones || []).find(zone => zone.id === "max" && hr >= zone.max);
  return z ? z.color : "#7C3AED";
}

function parseDurationToSeconds(durationStr) {
  if (!durationStr) return 0;
  const parts = durationStr.split(":").map(Number);
  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  } else if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  }
  return 0;
}

function formatSecondsToReadable(totalSeconds) {
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  
  if (hrs > 0) {
    return `${hrs}h ${mins}m`;
  }
  if (mins > 0) {
    return `${mins}m ${secs}s`;
  }
  return `${secs}s`;
}

// ─── Toast Notifications ───
function showToast(message, type = "info") {
  const container = document.getElementById("toastContainer");
  const toast = document.createElement("div");
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => toast.remove(), 3200);
}

// ─── Chart Instances ───
let chartVO2, chartHR, chartWeight, chartDistance, chartStrengthVolume, chartStrengthProgress;

const MUSCLE_GROUP_COLORS = {
  Chest: "#E8450A",
  Back: "#0891B2",
  Legs: "#059669",
  Shoulders: "#D97706",
  Biceps: "#7C3AED",
  Triceps: "#DB2777",
  Core: "#4F46E5",
  Other: "#6B665F"
};

// ─── Render Stat Cards ───
function renderStats(data, rawData) {
  const grid = document.getElementById("stats-grid");
  const m = data.metrics;
  const isAll = state.viewMode === "all";
  const isWeekly = state.viewMode === "7days";
  const isToday = state.viewMode === "today";

  // Helper to compute trend comparison against the baseline of the active interval
  function computeMetricDelta(metricKey) {
    const list = m[metricKey] || [];
    const rawList = rawData.metrics[metricKey] || [];

    if (list.length === 0) {
      return { current: null, valueStr: "—", change: null, category: "—" };
    }

    const current = list[list.length - 1];
    const valueStr = metricKey === "weight" ? Number(current.value).toFixed(1) : current.value;
    const category = current.category || "—";

    let baseline = null;
    if (isToday) {
      // For Today: compare with the last retrieved value from a previous date (< current.date)
      const prevItems = rawList.filter(item => item.date < current.date);
      baseline = prevItems.length > 0 ? prevItems[prevItems.length - 1] : null;
    } else {
      // For Intervals (All Time, 7 Days, Month): compare with the FIRST measurement of that interval
      baseline = list[0];
    }

    let change = null;
    if (current && baseline && current !== baseline) {
      const diff = current.value - baseline.value;
      change = metricKey === "restingHeartRate" ? Math.round(diff) : Number(diff.toFixed(1));
    }

    return { current, baseline, valueStr, change, category };
  }

  const vo2Res = computeMetricDelta("vo2max");
  const hrRes = computeMetricDelta("restingHeartRate");
  const wtRes = computeMetricDelta("weight");

  const vo2Value = vo2Res.valueStr;
  const vo2Category = vo2Res.category;
  const vo2Change = vo2Res.change;

  const hrValue = hrRes.valueStr;
  const hrChange = hrRes.change;

  const wtValue = wtRes.valueStr;
  const wtChange = wtRes.change;
  const wtCurrent = wtRes.current;

  // Weekly/Monthly totals — renderAll already narrows activities to the active window
  const displayActivities = data.activities;
  const periodDistance = displayActivities.reduce((s, a) => s + a.distance, 0);
  const periodCount = displayActivities.length;

  // Total running time
  const totalSeconds = displayActivities.reduce((s, a) => s + parseDurationToSeconds(a.duration), 0);
  const totalRunningTimeStr = formatSecondsToReadable(totalSeconds);

  // BMI
  const heightM = data.profile.height / 100;
  const bmi = wtCurrent ? (wtCurrent.value / (heightM * heightM)).toFixed(1) : "—";

  let periodSubtext = "this month";
  let unitPeriod = " this month";
  if (isAll) {
    periodSubtext = "overall";
    unitPeriod = " overall";
  } else if (isToday) {
    periodSubtext = "today";
    unitPeriod = " today";
  } else if (isWeekly) {
    periodSubtext = "this week";
    unitPeriod = " this week";
  } else if (state.viewMode && state.viewMode.includes("-")) {
    const [year, month] = state.viewMode.split("-");
    const mName = MONTH_NAMES[parseInt(month) - 1];
    if (mName) {
      periodSubtext = `in ${mName}`;
      unitPeriod = ` in ${mName}`;
    }
  }

  let hrSubtext = "vs previous reading";
  if (isAll) {
    hrSubtext = "vs start of data";
  } else if (isWeekly) {
    hrSubtext = "vs start of week";
  } else if (state.viewMode && state.viewMode.includes("-")) {
    const [year, month] = state.viewMode.split("-");
    const mName = MONTH_NAMES[parseInt(month) - 1];
    hrSubtext = mName ? `vs start of ${mName}` : "vs start of month";
  }

  const cards = [
    {
      icon: "🫁", label: "VO2 Max", value: vo2Value,
      unit: " mL/kg/min", accent: "cyan",
      trend: makeTrend(vo2Change, "up"),
      sub: escapeHtml(vo2Category)
    },
    {
      icon: "❤️", label: "Resting HR", value: hrValue,
      unit: " bpm", accent: "red",
      trend: makeTrend(hrChange, "down"),
      sub: hrSubtext
    },
    {
      icon: "⚖️", label: "Weight", value: wtValue,
      unit: " kg", accent: "amber",
      trend: makeTrend(wtChange, "down", " kg"),
      sub: `BMI ${bmi}`
    },
    {
      icon: "📏", label: isAll ? "All-Time Distance" : (isToday ? "Today's Distance" : (isWeekly ? "Weekly Distance" : "Monthly Distance")), value: periodDistance.toFixed(1),
      unit: " km", accent: "teal",
      trend: null,
      sub: `${periodCount} ${periodCount === 1 ? "activity" : "activities"} ${periodSubtext}`
    },
    {
      icon: "⏱️", label: "Total Time", value: totalRunningTimeStr,
      unit: "", accent: "purple",
      trend: null,
      sub: isAll ? "All Time" : (isToday ? "Today" : (isWeekly ? "Last 7 days" : (periodSubtext.startsWith("in ") ? periodSubtext : "This month")))
    },
    {
      icon: "🏃", label: "Activities", value: periodCount,
      unit: unitPeriod, accent: "blue",
      trend: null,
      sub: `${rawData.activities.length} total`
    }
  ];

  grid.innerHTML = cards.map(c => {
    let trendHtml = "";
    if (c.trend) {
      if (c.trend.dir === "flat") {
        trendHtml = `<span class="stat-trend trend-neutral">— ${c.trend.value}</span>`;
      } else {
        const cls = c.trend.good
          ? (c.trend.dir === "down" ? "trend-down-good" : "trend-up")
          : (c.trend.dir === "down" ? "trend-down-bad" : "trend-up-bad");
        const arrow = c.trend.dir === "up" ? "↑" : "↓";
        trendHtml = `<span class="stat-trend ${cls}">${arrow} ${c.trend.value}</span>`;
      }
    }
    return `
      <div class="stat-card" data-accent="${c.accent}">
        <span class="stat-icon">${c.icon}</span>
        <div class="stat-label">${c.label}</div>
        <div class="stat-value">${c.value}<span style="font-size:0.5em;font-weight:500;color:var(--text-muted)">${c.unit}</span></div>
        ${trendHtml}
        ${c.sub ? `<div style="font-size:0.72rem;color:var(--text-muted);margin-top:4px">${c.sub}</div>` : ""}
      </div>`;
  }).join("");
}

// ─── Render Charts ───
function chartDefaults() {
  return {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: "rgba(255, 255, 255, 0.98)",
        titleColor: "#161412",
        bodyColor: "#5C5753",
        borderColor: "rgba(0,0,0,0.08)",
        borderWidth: 1,
        cornerRadius: 10,
        padding: 12,
        titleFont: { family: "DM Sans", weight: "600" },
        bodyFont: { family: "DM Sans" },
        boxShadow: "0 4px 16px rgba(0,0,0,0.1)"
      }
    },
    scales: {
      x: {
        grid: { color: "rgba(0,0,0,0.05)", drawBorder: false },
        ticks: { color: "#9E9890", font: { family: "DM Sans", size: 11 } },
        border: { display: false }
      },
      y: {
        grid: { color: "rgba(0,0,0,0.05)", drawBorder: false },
        ticks: { color: "#9E9890", font: { family: "DM Sans", size: 11 } },
        border: { display: false }
      }
    }
  };
}

function createGradient(ctx, color1, color2) {
  const g = ctx.createLinearGradient(0, 0, 0, 240);
  g.addColorStop(0, color1);
  g.addColorStop(1, color2);
  return g;
}

// Toggle a "no data" overlay inside a chart's wrapper. Returns true when the
// dataset is empty so the caller can skip building the chart.
function setChartEmpty(canvasId, isEmpty) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return isEmpty;
  const wrap = canvas.parentElement;
  let msg = wrap.querySelector(".chart-empty");
  if (isEmpty) {
    canvas.style.visibility = "hidden";
    if (!msg) {
      msg = document.createElement("div");
      msg.className = "chart-empty";
      msg.textContent = "No data for this period.";
      wrap.appendChild(msg);
    }
  } else {
    canvas.style.visibility = "";
    if (msg) msg.remove();
  }
  return isEmpty;
}

function renderCharts(data) {
  const m = data.metrics;

  // Destroy existing
  [chartVO2, chartHR, chartWeight, chartDistance].forEach(c => c && c.destroy());
  chartVO2 = chartHR = chartWeight = chartDistance = null;

  // VO2 Max Chart
  const vo2Ctx = document.getElementById("vo2Chart").getContext("2d");
  if (!setChartEmpty("vo2Chart", m.vo2max.length === 0))
  chartVO2 = new Chart(vo2Ctx, {
    type: "line",
    data: {
      labels: m.vo2max.map(d => formatDateShort(d.date)),
      datasets: [{
        data: m.vo2max.map(d => d.value),
        borderColor: "#0891B2",
        backgroundColor: createGradient(vo2Ctx, "rgba(8,145,178,0.18)", "rgba(8,145,178,0)"),
        borderWidth: 2.5,
        fill: true,
        tension: 0.4,
        pointBackgroundColor: "#0891B2",
        pointBorderColor: "#ffffff",
        pointBorderWidth: 2.5,
        pointRadius: 5,
        pointHoverRadius: 8
      }]
    },
    options: {
      ...chartDefaults(),
      scales: {
        ...chartDefaults().scales,
        y: { ...chartDefaults().scales.y, suggestedMin: 34, suggestedMax: 42 }
      }
    }
  });

  // HR Chart
  const hrCtx = document.getElementById("hrChart").getContext("2d");
  if (!setChartEmpty("hrChart", m.restingHeartRate.length === 0))
  chartHR = new Chart(hrCtx, {
    type: "line",
    data: {
      labels: m.restingHeartRate.map(d => formatDateShort(d.date)),
      datasets: [{
        data: m.restingHeartRate.map(d => d.value),
        borderColor: "#DB2777",
        backgroundColor: createGradient(hrCtx, "rgba(219,39,119,0.18)", "rgba(219,39,119,0)"),
        borderWidth: 2.5,
        fill: true,
        tension: 0.4,
        pointBackgroundColor: "#DB2777",
        pointBorderColor: "#ffffff",
        pointBorderWidth: 2.5,
        pointRadius: 5,
        pointHoverRadius: 8
      }]
    },
    options: {
      ...chartDefaults(),
      scales: {
        ...chartDefaults().scales,
        y: { ...chartDefaults().scales.y, suggestedMin: 50, suggestedMax: 90 }
      }
    }
  });

  // Weight Chart
  const wtCtx = document.getElementById("weightChart").getContext("2d");
  if (!setChartEmpty("weightChart", m.weight.length === 0))
  chartWeight = new Chart(wtCtx, {
    type: "line",
    data: {
      labels: m.weight.map(d => formatDate(d.date)),
      datasets: [{
        data: m.weight.map(d => Number(d.value).toFixed(1)),
        borderColor: "#D97706",
        backgroundColor: createGradient(wtCtx, "rgba(217,119,6,0.15)", "rgba(217,119,6,0)"),
        borderWidth: 2.5,
        fill: true,
        tension: 0.4,
        pointBackgroundColor: "#D97706",
        pointBorderColor: "#ffffff",
        pointBorderWidth: 2.5,
        pointRadius: 5,
        pointHoverRadius: 8
      }]
    },
    options: chartDefaults()
  });

  // Distance Chart
  const distCtx = document.getElementById("distanceChart").getContext("2d");
  const sortedActs = [...data.activities].sort((a, b) => a.date.localeCompare(b.date));
  if (!setChartEmpty("distanceChart", sortedActs.length === 0))
  chartDistance = new Chart(distCtx, {
    type: "bar",
    data: {
      labels: sortedActs.map(a => formatDate(a.date)),
      datasets: [{
        data: sortedActs.map(a => a.distance),
        backgroundColor: sortedActs.map(a => getHRZoneColor(a.avgHeartRate, data.trainingZones) + "55"),
        borderColor: sortedActs.map(a => getHRZoneColor(a.avgHeartRate, data.trainingZones)),
        borderWidth: 2,
        borderRadius: 8,
        borderSkipped: false
      }]
    },
    options: {
      ...chartDefaults(),
      scales: {
        ...chartDefaults().scales,
        y: { ...chartDefaults().scales.y, beginAtZero: true }
      },
      plugins: {
        ...chartDefaults().plugins,
        tooltip: {
          ...chartDefaults().plugins.tooltip,
          callbacks: {
            label: ctx => `${ctx.parsed.y.toFixed(2)} km`
          }
        }
      }
    }
  });

  // Update badges
  updateBadges(data);
}

function updateBadges(data) {
  const vo2 = data.metrics.vo2max;
  if (vo2.length >= 2) {
    const diff = vo2[vo2.length - 1].value - vo2[vo2.length - 2].value;
    const badge = document.getElementById("vo2Badge");
    if (diff > 0) { badge.className = "badge badge-success"; badge.textContent = "↑ Improving"; }
    else if (diff < 0) { badge.className = "badge badge-danger"; badge.textContent = "↓ Declining"; }
    else { badge.className = "badge badge-neutral"; badge.textContent = "— Stable"; }
  }

  const hr = data.metrics.restingHeartRate;
  if (hr.length >= 2) {
    const diff = hr[hr.length - 1].value - hr[hr.length - 2].value;
    const badge = document.getElementById("hrBadge");
    if (diff < 0) { badge.className = "badge badge-success"; badge.textContent = "↓ Improving"; }
    else if (diff > 0) { badge.className = "badge badge-danger"; badge.textContent = "↑ Worsening"; }
    else { badge.className = "badge badge-neutral"; badge.textContent = "— Stable"; }
  }

  const wt = data.metrics.weight;
  const wtBadge = document.getElementById("weightBadge");
  if (wt.length >= 2) {
    const diff = wt[wt.length - 1].value - wt[wt.length - 2].value;
    if (diff < 0) { wtBadge.className = "badge badge-success"; wtBadge.textContent = "↓ Losing"; }
    else if (diff > 0) { wtBadge.className = "badge badge-warning"; wtBadge.textContent = "↑ Gaining"; }
    else { wtBadge.className = "badge badge-neutral"; wtBadge.textContent = "— Stable"; }
  } else {
    wtBadge.className = "badge badge-neutral"; wtBadge.textContent = "— Tracking";
  }
}

// ─── Render Activity Filters ───
function renderFilters(data) {
  const group = document.getElementById("filterGroup");
  const types = [...new Set((data.activities || []).map(a => a.type))].sort();

  // Reset to "All" if the active filter no longer exists in the data
  if (state.filter !== "all" && !types.includes(state.filter)) state.filter = "all";

  const buttons = [{ value: "all", label: "All" }, ...types.map(t => ({ value: t, label: t }))];
  group.innerHTML = buttons.map(b =>
    `<button class="filter-btn${b.value === state.filter ? " active" : ""}" data-filter="${escapeHtml(b.value)}">${escapeHtml(b.label)}</button>`
  ).join("");

  group.querySelectorAll(".filter-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      group.querySelectorAll(".filter-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      renderActivities(data, btn.dataset.filter);
    });
  });
}

// ─── Render Activity Table ───

function renderActivities(data, filter = "all") {
  state.filter = filter;
  const tbody = document.getElementById("activityBody");
  const empty = document.getElementById("emptyState");

  let acts = [...data.activities].sort((a, b) => b.date.localeCompare(a.date));
  if (filter !== "all") acts = acts.filter(a => a.type === filter);

  if (acts.length === 0) {
    tbody.innerHTML = "";
    empty.style.display = "block";
    return;
  }
  empty.style.display = "none";

  tbody.innerHTML = acts.map(a => `
    <tr>
      <td>${escapeHtml(formatDate(a.date))}</td>
      <td><span class="activity-type-badge ${getActivityTypeClass(a.type)}">${escapeHtml(a.type)}</span></td>
      <td>${a.distance.toFixed(2)} km</td>
      <td>
        <span class="hr-zone-dot" style="background:${getHRZoneColor(a.avgHeartRate, data.trainingZones)}"></span>
        ${escapeHtml(a.avgHeartRate)} bpm
      </td>
      <td>${escapeHtml(a.avgPace)} /km</td>
      <td>${escapeHtml(a.duration)}</td>
    </tr>
  `).join("");
}

// ─── Render Training Zones ───
// Zones are stored half-open [min, max), so display them as inclusive ranges:
// first zone "< max", top zone "min+", others "min–(max-1)".
function formatZoneRange(z, index, count) {
  if (index === 0 && z.min <= 0) return `< ${z.max} bpm`;
  if (index === count - 1) return `${z.min}+ bpm`;
  return `${z.min}–${z.max - 1} bpm`;
}

function renderZones(data) {
  const container = document.getElementById("zonesContainer");
  const activities = data.activities || [];
  const total = activities.length;
  const zones = data.trainingZones || [];
  const info = data.trainingZonesInfo;

  const note = info ? `
      <div class="zones-note">
        <div class="zones-note-title">${info.personalized ? "Personalized zones" : "Training zones"}${info.calculatedOn ? ` · calculated ${escapeHtml(formatDate(info.calculatedOn))}` : ""}</div>
        <div>Max HR ${escapeHtml(info.maxHeartRate)} · Resting HR ${escapeHtml(info.restingHeartRate)} · Threshold HR ${escapeHtml(info.lactateThresholdHeartRate)} bpm</div>
        ${info.garminNote ? `<div class="zones-note-garmin">${escapeHtml(info.garminNote)}</div>` : ""}
      </div>` : "";

  container.innerHTML = zones.map((z, i) => {
    let count = 0;
    activities.forEach(a => {
      const hr = a.avgHeartRate;
      if (hr >= z.min && hr < z.max) count++;
      // Edge case: if HR matches the absolute maximum, count it in the highest zone
      if (z.id === 'max' && hr >= z.max) count++;
    });

    const width = total > 0 ? (count / total) * 100 : 0;
    
    return `
      <div class="zone-bar">
        <span class="zone-label zone-label-stacked">
          ${escapeHtml(z.label)}
          <span class="zone-range-sub">(${escapeHtml(formatZoneRange(z, i, zones.length))})</span>
        </span>
        <div class="zone-track">
          <div class="zone-fill" style="width:${width}%;background:${escapeHtml(z.color)}"></div>
        </div>
        <span class="zone-range zone-range-count" style="color:${escapeHtml(z.color)}">
          ${count} runs (${Math.round(width)}%)
        </span>
      </div>`;
  }).join("") + note;
}

// ─── Render Guidelines ───
function renderGuidelines(data) {
  const container = document.getElementById("guidelinesContainer");
  container.innerHTML = data.guidelines.map(g => `
    <div class="guideline-item">
      <span class="guideline-icon">${escapeHtml(g.icon)}</span>
      <div>
        <div class="guideline-title">${escapeHtml(g.title)}</div>
        <div class="guideline-text">${escapeHtml(g.text)}</div>
      </div>
    </div>
  `).join("");
}

// ─── Render Coaching ───
function renderCoaching(data) {
  let coaching = data.coachingAdvice;

  // Use historical coaching from the dataset if available for the active month
  const history = data.coachingHistory || {};
  if (state.viewMode !== "7days" && state.viewMode !== "all" && history[state.viewMode]) {
    coaching = history[state.viewMode];
  }

  if (!coaching) {
    document.getElementById("coaching-card").style.display = "none";
    return;
  }
  document.getElementById("coaching-card").style.display = "block";
  document.getElementById("coachingDate").textContent = formatDate(coaching.date);

  const container = document.getElementById("coachingContainer");
  container.innerHTML = `
    <div class="coaching-summary">${escapeHtml(coaching.summary)}</div>
    <div class="coaching-grid">
      <div class="coaching-box obs-box">
        <h4>Observations</h4>
        <ul>
          ${(coaching.observations || []).map(o => `<li>${escapeHtml(o)}</li>`).join("")}
        </ul>
      </div>
      <div class="coaching-box action-box">
        <h4>Action Items</h4>
        <ul>
          ${(coaching.actionItems || []).map(a => `<li>${escapeHtml(a)}</li>`).join("")}
        </ul>
      </div>
    </div>
  `;
}

// ─── Render Peak Performance ───
function renderPeakPerformance(data) {
  const peak = data.maxPerformance2026;
  const records = data.personalRecords2026;
  const card = document.getElementById("peak-performance-card");
  if (!peak) {
    if (card) card.style.display = "none";
    return;
  }
  if (card) {
    card.style.display = "block";
    
    // Left column: Peak Run
    document.getElementById("peak-intro").innerHTML = `Locks in the maximum intensity athletic performance achieved in 2026 on <strong>${formatDate(peak.date)}</strong> as your benchmark.`;
    document.getElementById("peak-distance").textContent = `${peak.distance.toFixed(2)} km`;
    document.getElementById("peak-duration").textContent = peak.duration;
    document.getElementById("peak-pace").textContent = `${peak.avgPace} /km`;
    document.getElementById("peak-hr").textContent = `${peak.avgHeartRate} / ${peak.maxHeartRate} bpm`;
    document.getElementById("peak-cadence").textContent = `${peak.cadence.toFixed(1)} spm`;
    document.getElementById("peak-vo2").textContent = peak.vo2max;

    // Right column: Personal Records
    if (records) {
      document.getElementById("record-distance").textContent = `${records.maxDistance.value.toFixed(2)} km`;
      document.getElementById("record-duration").textContent = records.maxDuration.value;
      document.getElementById("record-pace").textContent = `${records.bestPace.value} /km`;
      document.getElementById("record-vo2").textContent = records.peakVo2Max.value;
      document.getElementById("record-hr").textContent = `${records.lowestRestingHR.value} bpm`;
      document.getElementById("record-weight").textContent = `${Number(records.lowestWeight.value).toFixed(1)} kg`;
    }
  }
}

// ─── Render Strength Training Section ───
function strengthExerciseKey(ex) {
  return ex.name ? `${ex.category}/${ex.name}` : ex.category;
}

function formatWeight(kg) {
  if (kg === null || kg === undefined) return "BW";
  return Number.isInteger(kg) ? `${kg} kg` : `${Number(kg).toFixed(1)} kg`;
}

function formatSetSummary(ex) {
  if (!ex.sets || ex.sets.length === 0) {
    const setsCount = ex.totalSets || 0;
    return `${setsCount} sets · ${ex.totalReps || 0} reps${ex.maxWeightKg ? ` @ ${formatWeight(ex.maxWeightKg)}` : ""}`;
  }
  return ex.sets.map(s => (
    s.weightKg !== null && s.weightKg !== undefined
      ? `${s.reps}×${Number.isInteger(s.weightKg) ? s.weightKg : Number(s.weightKg).toFixed(1)}kg`
      : `${s.reps}×BW`
  )).join(", ");
}

function getPeriodLabel(viewMode, todayDate) {
  if (viewMode === "all") return "All Time";
  if (viewMode === "today") return `Today (${formatDateShort(todayDate)})`;
  if (viewMode === "7days") return "Latest 7 Days";
  if (viewMode && viewMode.includes("-")) {
    const [year, month] = viewMode.split("-");
    const mName = MONTH_NAMES[parseInt(month, 10) - 1];
    if (mName) return `${mName} ${year}`;
  }
  return viewMode || "Latest 7 Days";
}

function renderStrengthStats(filteredData, rawData) {
  const grid = document.getElementById("strength-stats-grid");
  if (!grid) return;

  const sessions = filteredData.strengthActivities || [];
  const allSessions = rawData.strengthActivities || [];
  const count = sessions.length;
  const totalVol = sessions.reduce((s, a) => s + (a.totalVolumeKg || 0), 0);
  const totalSets = sessions.reduce((s, a) => s + (a.totalSets || 0), 0);
  const totalReps = sessions.reduce((s, a) => s + (a.totalReps || 0), 0);
  const totalSec = sessions.reduce((s, a) => s + parseDurationToSeconds(a.duration), 0);

  const avgVol = count > 0 ? Math.round(totalVol / count) : 0;
  const avgMin = count > 0 ? Math.round(totalSec / 60 / count) : 0;

  const cards = [
    {
      icon: "🏋️",
      label: "Strength Sessions",
      value: count,
      unit: count === 1 ? " session" : " sessions",
      accent: "purple",
      sub: `${allSessions.length} total all-time`
    },
    {
      icon: "🧱",
      label: "Total Volume",
      value: Math.round(totalVol).toLocaleString("en-US"),
      unit: " kg",
      accent: "amber",
      sub: count > 0 ? `Avg ${avgVol.toLocaleString("en-US")} kg / session` : "No weighted sets"
    },
    {
      icon: "🔁",
      label: "Sets & Reps",
      value: totalSets,
      unit: " sets",
      accent: "teal",
      sub: `${totalReps.toLocaleString("en-US")} total reps`
    },
    {
      icon: "⏱️",
      label: "Strength Time",
      value: totalSec > 0 ? formatSecondsToReadable(totalSec) : "0m",
      unit: "",
      accent: "blue",
      sub: count > 0 ? `Avg ${avgMin} min / session` : "No sessions"
    }
  ];

  grid.innerHTML = cards.map(c => `
    <div class="stat-card" data-accent="${c.accent}">
      <span class="stat-icon">${c.icon}</span>
      <div class="stat-label">${c.label}</div>
      <div class="stat-value">${c.value}<span style="font-size:0.5em;font-weight:500;color:var(--text-muted)">${c.unit}</span></div>
      <div style="font-size:0.72rem;color:var(--text-muted);margin-top:4px">${c.sub}</div>
    </div>
  `).join("");
}

function renderStrengthVolumeChart(sessions) {
  if (chartStrengthVolume) {
    chartStrengthVolume.destroy();
    chartStrengthVolume = null;
  }
  const badge = document.getElementById("strengthVolumeBadge");
  const sorted = [...sessions].sort((a, b) => a.date.localeCompare(b.date));

  if (setChartEmpty("strengthVolumeChart", sorted.length === 0)) {
    if (badge) { badge.className = "badge badge-neutral"; badge.textContent = "—"; }
    return;
  }

  if (badge) {
    if (sorted.length >= 2) {
      const diff = sorted[sorted.length - 1].totalVolumeKg - sorted[0].totalVolumeKg;
      if (diff > 0) { badge.className = "badge badge-success"; badge.textContent = `↑ +${Math.round(diff)} kg`; }
      else if (diff < 0) { badge.className = "badge badge-warning"; badge.textContent = `↓ ${Math.round(diff)} kg`; }
      else { badge.className = "badge badge-neutral"; badge.textContent = "— Stable"; }
    } else {
      badge.className = "badge badge-neutral";
      badge.textContent = `${Math.round(sorted[0].totalVolumeKg)} kg`;
    }
  }

  const ctx = document.getElementById("strengthVolumeChart").getContext("2d");
  chartStrengthVolume = new Chart(ctx, {
    type: "bar",
    data: {
      labels: sorted.map(s => formatDateShort(s.date)),
      datasets: [{
        data: sorted.map(s => s.totalVolumeKg || 0),
        backgroundColor: "rgba(124, 58, 237, 0.22)",
        borderColor: "#7C3AED",
        borderWidth: 2,
        borderRadius: 8,
        borderSkipped: false
      }]
    },
    options: {
      ...chartDefaults(),
      scales: {
        ...chartDefaults().scales,
        y: { ...chartDefaults().scales.y, beginAtZero: true }
      },
      plugins: {
        ...chartDefaults().plugins,
        tooltip: {
          ...chartDefaults().plugins.tooltip,
          callbacks: {
            title: items => {
              const s = sorted[items[0].dataIndex];
              return `${formatDate(s.date)} · ${s.name}`;
            },
            label: item => {
              const s = sorted[item.dataIndex];
              return `Volume: ${Math.round(s.totalVolumeKg)} kg (${s.totalSets} sets, ${s.totalReps} reps)`;
            },
            afterLabel: item => {
              const s = sorted[item.dataIndex];
              return (s.exercises || []).map(ex => `• ${ex.displayName}: ${formatSetSummary(ex)}`);
            }
          }
        }
      }
    }
  });
}

function renderStrengthExerciseProgress(sessions) {
  if (chartStrengthProgress) {
    chartStrengthProgress.destroy();
    chartStrengthProgress = null;
  }

  const select = document.getElementById("strengthExerciseSelect");
  const badge = document.getElementById("strengthProgressBadge");
  if (!select) return;

  // Collect all unique exercises in the active period
  const exerciseMap = new Map();
  const sorted = [...sessions].sort((a, b) => a.date.localeCompare(b.date));
  sorted.forEach(s => {
    (s.exercises || []).forEach(ex => {
      const key = strengthExerciseKey(ex);
      if (!exerciseMap.has(key)) {
        exerciseMap.set(key, { key, displayName: ex.displayName, muscleGroup: ex.muscleGroup, points: [] });
      }
      exerciseMap.get(key).points.push({
        date: s.date,
        maxWeightKg: ex.maxWeightKg,
        est1RM: ex.est1RM,
        totalReps: ex.totalReps,
        volumeKg: ex.volumeKg,
        summary: formatSetSummary(ex)
      });
    });
  });

  const exerciseList = Array.from(exerciseMap.values()).sort((a, b) => {
    if (b.points.length !== a.points.length) return b.points.length - a.points.length;
    return a.displayName.localeCompare(b.displayName);
  });

  if (exerciseList.length === 0) {
    select.innerHTML = `<option value="">No exercises</option>`;
    setChartEmpty("strengthProgressChart", true);
    if (badge) { badge.className = "badge badge-neutral"; badge.textContent = "—"; }
    return;
  }

  if (!state.strengthExercise || !exerciseMap.has(state.strengthExercise)) {
    state.strengthExercise = exerciseList[0].key;
  }

  select.innerHTML = exerciseList.map(ex => (
    `<option value="${escapeHtml(ex.key)}"${ex.key === state.strengthExercise ? " selected" : ""}>${escapeHtml(ex.displayName)} (${ex.points.length})</option>`
  )).join("");

  const chosen = exerciseMap.get(state.strengthExercise);
  const pts = chosen.points;
  const isWeighted = pts.some(p => p.maxWeightKg !== null && p.maxWeightKg !== undefined);

  if (setChartEmpty("strengthProgressChart", pts.length === 0)) return;

  if (badge) {
    if (isWeighted) {
      const bestW = Math.max(...pts.map(p => p.maxWeightKg || 0));
      const best1RM = Math.max(...pts.map(p => p.est1RM || 0));
      badge.className = "badge badge-success";
      badge.textContent = best1RM > 0 ? `Max ${bestW} kg · Est 1RM ${best1RM} kg` : `Max ${bestW} kg`;
    } else {
      const bestReps = Math.max(...pts.map(p => p.totalReps || 0));
      badge.className = "badge badge-success";
      badge.textContent = `Best ${bestReps} reps`;
    }
  }

  const ctx = document.getElementById("strengthProgressChart").getContext("2d");
  const datasets = isWeighted ? [
    {
      label: "Est. 1RM (kg)",
      data: pts.map(p => p.est1RM),
      borderColor: "#E8450A",
      backgroundColor: createGradient(ctx, "rgba(232,69,10,0.16)", "rgba(232,69,10,0)"),
      borderWidth: 2.5,
      fill: true,
      tension: 0.35,
      pointBackgroundColor: "#E8450A",
      pointBorderColor: "#ffffff",
      pointBorderWidth: 2.5,
      pointRadius: 5,
      pointHoverRadius: 8
    },
    {
      label: "Max Weight (kg)",
      data: pts.map(p => p.maxWeightKg),
      borderColor: "#0891B2",
      backgroundColor: "transparent",
      borderWidth: 2,
      borderDash: [5, 4],
      fill: false,
      tension: 0.35,
      pointBackgroundColor: "#0891B2",
      pointBorderColor: "#ffffff",
      pointBorderWidth: 2,
      pointRadius: 4,
      pointHoverRadius: 7
    }
  ] : [
    {
      label: "Total Reps",
      data: pts.map(p => p.totalReps),
      borderColor: "#059669",
      backgroundColor: createGradient(ctx, "rgba(5,150,105,0.16)", "rgba(5,150,105,0)"),
      borderWidth: 2.5,
      fill: true,
      tension: 0.35,
      pointBackgroundColor: "#059669",
      pointBorderColor: "#ffffff",
      pointBorderWidth: 2.5,
      pointRadius: 5,
      pointHoverRadius: 8
    }
  ];

  chartStrengthProgress = new Chart(ctx, {
    type: "line",
    data: {
      labels: pts.map(p => formatDateShort(p.date)),
      datasets
    },
    options: {
      ...chartDefaults(),
      plugins: {
        ...chartDefaults().plugins,
        legend: {
          display: isWeighted,
          position: "top",
          align: "end",
          labels: { boxWidth: 12, usePointStyle: true, font: { family: "DM Sans", size: 11 }, color: "#5C5753" }
        },
        tooltip: {
          ...chartDefaults().plugins.tooltip,
          callbacks: {
            title: items => `${formatDate(pts[items[0].dataIndex].date)} · ${chosen.displayName}`,
            afterBody: items => {
              const p = pts[items[0].dataIndex];
              return [`Sets: ${p.summary}`];
            }
          }
        }
      },
      scales: {
        ...chartDefaults().scales,
        y: { ...chartDefaults().scales.y, beginAtZero: true }
      }
    }
  });
}

// ─── Worked Muscles Map (Front & Back SVG) ───
const MUSCLE_LABELS = {
  chest: "Chest",
  shoulders: "Shoulders",
  biceps: "Biceps",
  triceps: "Triceps",
  forearms: "Forearms",
  abs: "Abs",
  obliques: "Obliques",
  traps: "Traps / Upper Back",
  lats: "Lats / Mid Back",
  lower_back: "Lower Back",
  glutes: "Glutes",
  quads: "Quads",
  hamstrings: "Hamstrings",
  calves: "Calves"
};

const EXERCISE_MUSCLE_MAP = {
  // Chest
  INCLINE_BARBELL_BENCH_PRESS: { primary: ["chest"], secondary: ["shoulders", "triceps"] },
  INCLINE_DUMBBELL_BENCH_PRESS: { primary: ["chest"], secondary: ["shoulders", "triceps"] },
  BARBELL_BENCH_PRESS: { primary: ["chest"], secondary: ["shoulders", "triceps"] },
  DUMBBELL_BENCH_PRESS: { primary: ["chest"], secondary: ["shoulders", "triceps"] },
  BENCH_PRESS: { primary: ["chest"], secondary: ["shoulders", "triceps"] },
  INCLINE_DUMBBELL_FLYE: { primary: ["chest"], secondary: ["shoulders"] },
  CABLE_CROSSOVER: { primary: ["chest"], secondary: ["shoulders"] },
  PUSH_UP: { primary: ["chest"], secondary: ["shoulders", "triceps", "abs"] },
  DIP: { primary: ["chest", "triceps"], secondary: ["shoulders"] },
  // Back
  SEATED_CABLE_ROW: { primary: ["lats", "traps"], secondary: ["shoulders", "biceps"] },
  BAND_ASSISTED_PULL_UP: { primary: ["lats"], secondary: ["biceps", "traps", "forearms"] },
  PULL_UP: { primary: ["lats"], secondary: ["biceps", "traps", "forearms"] },
  LAT_PULLDOWN: { primary: ["lats"], secondary: ["biceps", "traps"] },
  DEADLIFT: { primary: ["lower_back", "glutes", "hamstrings"], secondary: ["traps", "quads", "forearms"] },
  DUMBBELL_ROW: { primary: ["lats", "traps"], secondary: ["biceps", "shoulders"] },
  FACE_PULL: { primary: ["shoulders", "traps"], secondary: ["biceps"] },
  // Shoulders
  DUMBBELL_LATERAL_RAISE: { primary: ["shoulders"], secondary: ["traps"] },
  CABLE_LATERAL_RAISE: { primary: ["shoulders"], secondary: ["traps"] },
  DUMBBELL_SHOULDER_PRESS: { primary: ["shoulders"], secondary: ["triceps", "traps"] },
  OVERHEAD_PRESS: { primary: ["shoulders"], secondary: ["triceps", "traps"] },
  // Biceps
  STANDING_EZ_BAR_BICEPS_CURL: { primary: ["biceps"], secondary: ["forearms"] },
  INCLINE_DUMBBELL_BICEPS_CURL: { primary: ["biceps"], secondary: ["forearms"] },
  CABLE_BICEPS_CURL: { primary: ["biceps"], secondary: ["forearms"] },
  BARBELL_BICEPS_CURL: { primary: ["biceps"], secondary: ["forearms"] },
  // Triceps
  LYING_EZ_BAR_TRICEPS_EXTENSION: { primary: ["triceps"], secondary: [] },
  TRICEPS_PRESSDOWN: { primary: ["triceps"], secondary: [] },
  OVERHEAD_TRICEPS_EXTENSION: { primary: ["triceps"], secondary: [] },
  // Legs
  SQUAT: { primary: ["quads", "glutes"], secondary: ["hamstrings"] },
  BARBELL_BACK_SQUAT: { primary: ["quads", "glutes"], secondary: ["hamstrings", "lower_back"] },
  BULGARIAN_SPLIT_SQUAT: { primary: ["quads", "glutes"], secondary: ["hamstrings"] },
  LEG_EXTENSION: { primary: ["quads"], secondary: [] },
  LYING_LEG_CURL: { primary: ["hamstrings"], secondary: ["calves"] },
  STANDING_DUMBBELL_CALF_RAISE: { primary: ["calves"], secondary: [] },
  // Core
  CABLE_CRUNCH: { primary: ["abs"], secondary: ["obliques"] },
  CRUNCH: { primary: ["abs"], secondary: ["obliques"] },
  LEG_RAISE: { primary: ["abs"], secondary: ["obliques"] }
};

const MUSCLE_GROUP_FALLBACK = {
  Chest: { primary: ["chest"], secondary: ["shoulders", "triceps"] },
  Back: { primary: ["lats", "traps"], secondary: ["biceps", "lower_back"] },
  Shoulders: { primary: ["shoulders"], secondary: ["traps"] },
  Biceps: { primary: ["biceps"], secondary: ["forearms"] },
  Triceps: { primary: ["triceps"], secondary: [] },
  Legs: { primary: ["quads", "glutes"], secondary: ["hamstrings", "calves"] },
  Core: { primary: ["abs"], secondary: ["obliques"] }
};

function getExerciseMuscles(ex) {
  if (ex.name && EXERCISE_MUSCLE_MAP[ex.name]) return EXERCISE_MUSCLE_MAP[ex.name];
  if (ex.category && EXERCISE_MUSCLE_MAP[ex.category]) return EXERCISE_MUSCLE_MAP[ex.category];
  if (ex.category === "DEADLIFT") return EXERCISE_MUSCLE_MAP.DEADLIFT;
  if (ex.category === "SQUAT") return EXERCISE_MUSCLE_MAP.SQUAT;
  if (ex.category === "CALF_RAISE") return EXERCISE_MUSCLE_MAP.STANDING_DUMBBELL_CALF_RAISE;
  if (ex.category === "CURL") return EXERCISE_MUSCLE_MAP.CABLE_BICEPS_CURL;
  if (ex.category === "TRICEPS_EXTENSION") return EXERCISE_MUSCLE_MAP.TRICEPS_PRESSDOWN;
  if (ex.category === "BENCH_PRESS") return EXERCISE_MUSCLE_MAP.BENCH_PRESS;
  if (ex.category === "FLYE") return EXERCISE_MUSCLE_MAP.INCLINE_DUMBBELL_FLYE;
  if (ex.category === "ROW") return EXERCISE_MUSCLE_MAP.SEATED_CABLE_ROW;
  if (ex.category === "PULL_UP") return EXERCISE_MUSCLE_MAP.PULL_UP;
  if (ex.category === "CRUNCH") return EXERCISE_MUSCLE_MAP.CABLE_CRUNCH;
  if (ex.muscleGroup && MUSCLE_GROUP_FALLBACK[ex.muscleGroup]) {
    return MUSCLE_GROUP_FALLBACK[ex.muscleGroup];
  }
  return { primary: [], secondary: [] };
}

function buildMuscleMapSvg(muscleState) {
  const cls = key => {
    const st = muscleState[key];
    return `muscle-part${st ? ` is-${st}` : ""}`;
  };
  const titleFor = key => {
    const label = MUSCLE_LABELS[key] || key;
    const st = muscleState[key];
    return `${label}: ${st ? (st === "primary" ? "Primary" : "Secondary") : "Untargeted"}`;
  };
  // Mirror a half-body SVG path around center cx (flips every X coordinate: x -> 2*cx - x)
  const mirrorX = (d, cx) => d.replace(/([MLCQZ])\s*([^MLCQZ]*)/gi, (_, cmd, nums) => {
    const vals = nums.trim().match(/-?\d*\.?\d+/g);
    if (!vals) return cmd;
    const out = vals.map((v, idx) => (idx % 2 === 0 ? +(2 * cx - parseFloat(v)).toFixed(1) : v));
    return `${cmd}${out.join(" ")}`;
  });
  const pair = (key, leftPath, cx) => {
    const rightPath = mirrorX(leftPath, cx);
    const t = escapeHtml(titleFor(key));
    return `
      <path class="${cls(key)}" data-muscle="${key}" d="${leftPath}"><title>${t}</title></path>
      <path class="${cls(key)}" data-muscle="${key}" d="${rightPath}"><title>${t}</title></path>`;
  };
  const single = (key, pathD) => {
    const t = escapeHtml(titleFor(key));
    return `<path class="${cls(key)}" data-muscle="${key}" d="${pathD}"><title>${t}</title></path>`;
  };

  // Symmetrical body silhouette path centered at cx
  const bodySilhouette = cx => {
    const left = [
      `M ${cx} 14`,
      `C ${cx - 12} 14 ${cx - 15} 23 ${cx - 15} 34`,
      `C ${cx - 15} 44 ${cx - 11} 50 ${cx - 8} 53`,
      `L ${cx - 8} 63`,
      `C ${cx - 16} 66 ${cx - 32} 69 ${cx - 40} 79`,
      `C ${cx - 45} 87 ${cx - 49} 102 ${cx - 56} 122`,
      `L ${cx - 72} 166`,
      `L ${cx - 81} 174`,
      `L ${cx - 85} 187`,
      `L ${cx - 75} 192`,
      `L ${cx - 67} 181`,
      `L ${cx - 64} 172`,
      `L ${cx - 45} 131`,
      `L ${cx - 34} 105`,
      `C ${cx - 31} 124 ${cx - 26} 142 ${cx - 25} 156`,
      `C ${cx - 31} 168 ${cx - 34} 186 ${cx - 31} 214`,
      `C ${cx - 29} 238 ${cx - 26} 258 ${cx - 25} 274`,
      `C ${cx - 28} 292 ${cx - 26} 314 ${cx - 21} 333`,
      `L ${cx - 30} 341`,
      `C ${cx - 31} 345 ${cx - 21} 346 ${cx - 13} 344`,
      `L ${cx - 9} 336`,
      `C ${cx - 10} 316 ${cx - 8} 294 ${cx - 10} 274`,
      `C ${cx - 7} 252 ${cx - 4} 226 ${cx - 2} 198`,
      `L ${cx} 195`
    ].join(" ");
    // Mirror right side by reversing points isn't needed; draw full closed outline cleanly:
    const right = mirrorX(left, cx);
    return `<path class="body-outline" d="${left}"/><path class="body-outline" d="${right}"/>`;
  };

  // Front view (cx = 115)
  const fx = 115;
  const frontMuscles = [
    // Shoulders (deltoids)
    pair("shoulders", "M 98 67 C 84 70 76 77 73 91 C 78 96 86 92 92 84 C 96 77 98 72 98 67 Z", fx),
    // Chest (pectorals)
    pair("chest", "M 113 75 C 103 73 91 77 86 86 C 85 96 92 106 105 106 C 110 106 113 102 113 96 Z", fx),
    // Biceps
    pair("biceps", "M 86 92 C 78 95 72 104 68 119 C 72 125 78 126 83 118 C 87 109 89 99 86 92 Z", fx),
    // Forearms
    pair("forearms", "M 67 125 C 61 134 54 148 48 164 C 52 167 57 164 62 153 C 67 142 71 132 67 125 Z", fx),
    // Abs
    pair("abs", "M 113 109 L 101 109 C 99 124 100 144 104 162 C 107 168 111 170 113 170 Z", fx),
    // Obliques
    pair("obliques", "M 98 111 C 92 114 89 128 91 146 C 92 155 96 161 101 163 C 98 147 97 128 98 111 Z", fx),
    // Quads
    pair("quads", "M 93 176 C 85 189 83 214 87 244 C 91 257 98 261 103 255 C 107 236 108 211 105 188 Z", fx)
  ].join("");

  // Back view (cx = 345)
  const bx = 345;
  const backMuscles = [
    // Traps (upper back V)
    single("traps", "M 345 58 L 323 70 L 336 82 L 344 114 L 346 114 L 354 82 L 367 70 Z"),
    // Rear deltoids / shoulders
    pair("shoulders", "M 322 71 C 310 74 303 82 301 95 C 308 98 317 95 325 87 C 328 81 326 75 322 71 Z", bx),
    // Lats / mid-back
    pair("lats", "M 326 90 C 318 96 315 109 320 129 C 324 141 330 145 337 137 C 340 124 339 106 326 90 Z", bx),
    // Lower back
    single("lower_back", "M 339 135 L 351 135 L 349 162 L 341 162 Z"),
    // Triceps
    pair("triceps", "M 314 96 C 306 100 299 111 295 126 C 300 131 307 130 312 121 C 316 111 318 102 314 96 Z", bx),
    // Forearms (back)
    pair("forearms", "M 294 130 C 288 140 282 153 277 167 C 281 170 286 167 291 156 C 296 145 299 136 294 130 Z", bx),
    // Glutes
    pair("glutes", "M 343 166 C 330 165 318 172 317 186 C 317 197 327 202 338 200 C 342 199 344 194 343 185 Z", bx),
    // Hamstrings
    pair("hamstrings", "M 318 202 C 315 220 317 242 321 261 C 326 266 333 263 336 253 C 338 235 339 216 336 203 Z", bx),
    // Calves
    pair("calves", "M 322 276 C 317 288 318 308 323 326 C 327 330 332 326 334 313 C 335 297 334 282 329 275 Z", bx)
  ].join("");

  return `
    <svg class="muscle-map-svg" viewBox="0 0 460 365" role="img" aria-label="Worked muscles diagram showing front and back views">
      <g class="figure-front">
        ${bodySilhouette(fx)}
        ${frontMuscles}
        <text class="view-label" x="${fx}" y="358">Front</text>
      </g>
      <g class="figure-back">
        ${bodySilhouette(bx)}
        ${backMuscles}
        <text class="view-label" x="${bx}" y="358">Back</text>
      </g>
    </svg>`;
}

function renderMuscleMap(sessions, periodLabel) {
  const stage = document.getElementById("muscleMapStage");
  const breakdown = document.getElementById("muscleMapBreakdown");
  const subtitle = document.getElementById("muscleMapSubtitle");
  const badge = document.getElementById("muscleMapBadge");
  if (!stage || !breakdown) return;

  const sorted = [...(sessions || [])].sort((a, b) => b.date.localeCompare(a.date));

  const muscleState = {}; // key -> "primary" | "secondary"
  const muscleSets = {};  // key -> total primary/secondary sets count
  let exerciseCount = 0;

  sorted.forEach(s => {
    (s.exercises || []).forEach(ex => {
      exerciseCount += 1;
      const setsN = (ex.sets && ex.sets.length) ? ex.sets.length : (ex.totalSets || 0);
      const { primary, secondary } = getExerciseMuscles(ex);
      primary.forEach(m => {
        muscleState[m] = "primary";
        muscleSets[m] = (muscleSets[m] || 0) + setsN;
      });
      secondary.forEach(m => {
        if (muscleState[m] !== "primary") muscleState[m] = "secondary";
        muscleSets[m] = (muscleSets[m] || 0) + setsN;
      });
    });
  });

  stage.innerHTML = buildMuscleMapSvg(muscleState);

  if (badge) badge.textContent = periodLabel || "—";

  if (subtitle) {
    if (sorted.length === 0) {
      subtitle.textContent = `No strength sessions logged for ${periodLabel || "this period"}`;
    } else {
      const from = sorted[sorted.length - 1].date;
      const to = sorted[0].date;
      const rangeText = from === to ? formatDate(from) : `${formatDate(from)} – ${formatDate(to)}`;
      subtitle.textContent = `${sorted.length} ${sorted.length === 1 ? "session" : "sessions"} · ${exerciseCount} exercises · ${rangeText}`;
    }
  }

  const primaries = Object.keys(muscleState)
    .filter(k => muscleState[k] === "primary")
    .sort((a, b) => (muscleSets[b] || 0) - (muscleSets[a] || 0));
  const secondaries = Object.keys(muscleState)
    .filter(k => muscleState[k] === "secondary")
    .sort((a, b) => (muscleSets[b] || 0) - (muscleSets[a] || 0));

  if (sorted.length === 0) {
    breakdown.innerHTML = `<div class="strength-empty-inline">No strength workouts in this period. Select another time range at the top of the page.</div>`;
    return;
  }

  const primaryTags = primaries.map(k => (
    `<span class="muscle-tag muscle-tag-primary">${escapeHtml(MUSCLE_LABELS[k] || k)}</span>`
  )).join("");
  const secondaryTags = secondaries.map(k => (
    `<span class="muscle-tag muscle-tag-secondary">${escapeHtml(MUSCLE_LABELS[k] || k)}</span>`
  )).join("");

  const sessionLines = sorted.slice(0, 4).map(s => {
    const names = (s.exercises || []).map(e => e.displayName).join(", ");
    return `<div class="muscle-session-line"><strong>${escapeHtml(formatDateShort(s.date))}:</strong> ${escapeHtml(names)}</div>`;
  }).join("");
  const extraLine = sorted.length > 4
    ? `<div class="muscle-session-line">+ ${sorted.length - 4} more session(s) in period</div>`
    : "";

  breakdown.innerHTML = `
    <div class="muscle-breakdown-group">
      <h4>Primary (${primaries.length})</h4>
      <div class="muscle-tag-list">${primaryTags || `<span class="muscle-session-line">None</span>`}</div>
    </div>
    <div class="muscle-breakdown-group">
      <h4>Secondary (${secondaries.length})</h4>
      <div class="muscle-tag-list">${secondaryTags || `<span class="muscle-session-line">None</span>`}</div>
    </div>
    <div class="muscle-sessions-summary">
      ${sessionLines}${extraLine}
    </div>
  `;
}

function renderMuscleBalance(sessions) {
  const container = document.getElementById("muscleBalanceContainer");
  const badge = document.getElementById("muscleBalanceBadge");
  if (!container) return;

  const counts = {};
  let totalSets = 0;
  sessions.forEach(s => {
    (s.exercises || []).forEach(ex => {
      const grp = ex.muscleGroup || "Other";
      const n = (ex.sets && ex.sets.length) ? ex.sets.length : (ex.totalSets || 0);
      counts[grp] = (counts[grp] || 0) + n;
      totalSets += n;
    });
  });

  if (badge) badge.textContent = `${totalSets} sets`;

  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) {
    container.innerHTML = `<div class="strength-empty-inline">No strength sets logged for this period.</div>`;
    return;
  }

  container.innerHTML = entries.map(([group, count]) => {
    const pct = totalSets > 0 ? (count / totalSets) * 100 : 0;
    const color = MUSCLE_GROUP_COLORS[group] || MUSCLE_GROUP_COLORS.Other;
    return `
      <div class="zone-bar">
        <span class="zone-label">${escapeHtml(group)}</span>
        <div class="zone-track">
          <div class="zone-fill" style="width:${pct}%;background:${color}"></div>
        </div>
        <span class="zone-range zone-range-count" style="color:${color}">
          ${count} ${count === 1 ? "set" : "sets"} (${Math.round(pct)}%)
        </span>
      </div>`;
  }).join("");
}

function renderStrengthPRs(sessions) {
  const container = document.getElementById("strengthPrsContainer");
  const badge = document.getElementById("strengthPrsBadge");
  if (!container) return;

  const bestByExercise = new Map();
  sessions.forEach(s => {
    (s.exercises || []).forEach(ex => {
      const key = strengthExerciseKey(ex);
      const prev = bestByExercise.get(key);
      const isWeighted = ex.maxWeightKg !== null && ex.maxWeightKg !== undefined;
      const score = isWeighted ? (ex.est1RM || ex.maxWeightKg || 0) : (ex.totalReps || 0);
      if (!prev || score > prev.score) {
        bestByExercise.set(key, {
          displayName: ex.displayName,
          muscleGroup: ex.muscleGroup || "Other",
          isWeighted,
          maxWeightKg: ex.maxWeightKg,
          est1RM: ex.est1RM,
          totalReps: ex.totalReps,
          date: s.date,
          summary: formatSetSummary(ex),
          score
        });
      }
    });
  });

  const items = Array.from(bestByExercise.values()).sort((a, b) => (
    a.muscleGroup.localeCompare(b.muscleGroup) || a.displayName.localeCompare(b.displayName)
  ));

  if (badge) badge.textContent = `${items.length} ${items.length === 1 ? "exercise" : "exercises"}`;

  if (items.length === 0) {
    container.innerHTML = `<div class="strength-empty-inline">No exercises recorded in this period.</div>`;
    return;
  }

  container.innerHTML = items.map(item => {
    const color = MUSCLE_GROUP_COLORS[item.muscleGroup] || MUSCLE_GROUP_COLORS.Other;
    const headline = item.isWeighted
      ? `${formatWeight(item.maxWeightKg)}`
      : `${item.totalReps} reps`;
    const meta = item.isWeighted && item.est1RM
      ? `Est. 1RM ${item.est1RM} kg · ${formatDateShort(item.date)}`
      : `${item.summary} · ${formatDateShort(item.date)}`;
    return `
      <div class="strength-pr-item">
        <div class="strength-pr-top">
          <span class="muscle-pill" style="background:${color}18;color:${color}">${escapeHtml(item.muscleGroup)}</span>
        </div>
        <div class="strength-pr-name">${escapeHtml(item.displayName)}</div>
        <div class="strength-pr-value">${escapeHtml(headline)}</div>
        <div class="strength-pr-meta">${escapeHtml(meta)}</div>
      </div>`;
  }).join("");
}

function renderStrengthFilters(sessions) {
  const group = document.getElementById("strengthFilterGroup");
  if (!group) return;

  const groups = [...new Set(
    sessions.flatMap(s => (s.exercises || []).map(ex => ex.muscleGroup || "Other"))
  )].sort();

  if (state.strengthFilter !== "all" && !groups.includes(state.strengthFilter)) {
    state.strengthFilter = "all";
  }

  const buttons = [{ value: "all", label: "All" }, ...groups.map(g => ({ value: g, label: g }))];
  group.innerHTML = buttons.map(b => (
    `<button class="filter-btn${b.value === state.strengthFilter ? " active" : ""}" data-filter="${escapeHtml(b.value)}">${escapeHtml(b.label)}</button>`
  )).join("");

  group.querySelectorAll(".filter-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      group.querySelectorAll(".filter-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      renderStrengthTable(sessions, btn.dataset.filter);
    });
  });
}

function renderStrengthTable(sessions, filter = "all") {
  state.strengthFilter = filter;
  const tbody = document.getElementById("strengthBody");
  const empty = document.getElementById("strengthEmptyState");
  if (!tbody || !empty) return;

  let list = [...sessions].sort((a, b) => b.date.localeCompare(a.date));
  if (filter !== "all") {
    list = list.filter(s => (s.exercises || []).some(ex => (ex.muscleGroup || "Other") === filter));
  }

  if (list.length === 0) {
    tbody.innerHTML = "";
    empty.style.display = "block";
    return;
  }
  empty.style.display = "none";

  tbody.innerHTML = list.map(s => {
    const chips = (s.exercises || []).map(ex => {
      const color = MUSCLE_GROUP_COLORS[ex.muscleGroup] || MUSCLE_GROUP_COLORS.Other;
      return `
        <div class="exercise-chip">
          <span class="muscle-pill" style="background:${color}18;color:${color}">${escapeHtml(ex.muscleGroup || "Other")}</span>
          <span class="exercise-chip-name">${escapeHtml(ex.displayName)}</span>
          <span class="exercise-chip-sets">${escapeHtml(formatSetSummary(ex))}</span>
        </div>`;
    }).join("");

    return `
      <tr>
        <td>${escapeHtml(formatDate(s.date))}</td>
        <td><span class="activity-type-badge type-interval">${escapeHtml(s.name)}</span></td>
        <td><div class="exercise-chips">${chips}</div></td>
        <td>${escapeHtml(s.totalSets)} sets · ${escapeHtml(s.totalReps)} reps</td>
        <td>${Math.round(s.totalVolumeKg || 0).toLocaleString("en-US")} kg</td>
        <td>${escapeHtml(s.duration)}</td>
      </tr>`;
  }).join("");
}

function renderStrengthCoaching(data) {
  const card = document.getElementById("strength-coaching-card");
  if (!card) return;

  let coaching = data.strengthCoachingAdvice;
  const history = data.strengthCoachingHistory || {};
  if (state.viewMode !== "7days" && state.viewMode !== "all" && state.viewMode !== "today" && history[state.viewMode]) {
    coaching = history[state.viewMode];
  }

  if (!coaching) {
    card.style.display = "none";
    return;
  }

  card.style.display = "block";
  const dateEl = document.getElementById("strengthCoachingDate");
  if (dateEl && coaching.date) dateEl.textContent = formatDate(coaching.date);

  const container = document.getElementById("strengthCoachingContainer");
  if (!container) return;
  container.innerHTML = `
    <div class="coaching-summary">${escapeHtml(coaching.summary)}</div>
    <div class="coaching-grid">
      <div class="coaching-box obs-box">
        <h4>Observations</h4>
        <ul>
          ${(coaching.observations || []).map(o => `<li>${escapeHtml(o)}</li>`).join("")}
        </ul>
      </div>
      <div class="coaching-box action-box">
        <h4>Action Items</h4>
        <ul>
          ${(coaching.actionItems || []).map(a => `<li>${escapeHtml(a)}</li>`).join("")}
        </ul>
      </div>
    </div>
  `;
}

function renderStrengthSection(filteredData, rawData, todayDate) {
  const section = document.getElementById("strength-section");
  if (!section) return;

  const badge = document.getElementById("strengthPeriodBadge");
  if (badge) badge.textContent = getPeriodLabel(state.viewMode, todayDate);

  const sessions = filteredData.strengthActivities || [];
  renderStrengthStats(filteredData, rawData);
  renderStrengthCoaching(rawData);
  renderStrengthVolumeChart(sessions);
  renderStrengthExerciseProgress(sessions);
  renderMuscleMap(sessions, getPeriodLabel(state.viewMode, todayDate));
  renderMuscleBalance(sessions);
  renderStrengthPRs(sessions);
  renderStrengthFilters(sessions);
  renderStrengthTable(sessions, state.strengthFilter);
}

// ─── Populate Dropdown Selector ───
function populateTimeRangeSelect(data) {
  const select = document.getElementById("timeRangeSelect");
  if (!select) return;

  let html = `<option value="all"${state.viewMode === "all" ? " selected" : ""}>📅 All Time</option>`;
  html += `<option value="today"${state.viewMode === "today" ? " selected" : ""}>📅 Today</option>`;
  html += `<option value="7days"${state.viewMode === "7days" ? " selected" : ""}>📅 Latest 7 Days</option>`;

  // Get all unique months in YYYY-MM format from activities, strength activities, and metrics
  const months = new Set();
  (data.activities || []).forEach(a => months.add(a.date.slice(0, 7)));
  (data.strengthActivities || []).forEach(a => months.add(a.date.slice(0, 7)));
  data.metrics.weight.forEach(w => months.add(w.date.slice(0, 7)));
  data.metrics.vo2max.forEach(v => months.add(v.date.slice(0, 7)));
  data.metrics.restingHeartRate.forEach(h => months.add(h.date.slice(0, 7)));

  // Convert set to array, sort descending (newest first)
  const sortedMonths = Array.from(months).sort((a, b) => b.localeCompare(a));

  sortedMonths.forEach(m => {
    const [year, month] = m.split("-");
    const monthName = MONTH_NAMES[parseInt(month) - 1];
    html += `<option value="${escapeHtml(m)}"${state.viewMode === m ? " selected" : ""}>📅 ${monthName} ${year}</option>`;
  });

  select.innerHTML = html;
}

// ─── Render All ───
function renderAll(data) {
  const isAll = state.viewMode === "all";
  const isToday = state.viewMode === "today";
  const isWeekly = state.viewMode === "7days";
  const todayDate = isToday ? getLatestDate(data) : null;
  const weekStart = isWeekly ? weekWindowStart(data) : null;

  const allStrength = data.strengthActivities || [];
  let filteredData;
  if (isAll) {
    filteredData = {
      ...data,
      activities: [...data.activities],
      strengthActivities: [...allStrength],
      metrics: {
        weight: [...data.metrics.weight],
        vo2max: [...data.metrics.vo2max],
        restingHeartRate: [...data.metrics.restingHeartRate]
      }
    };
  } else if (isToday) {
    filteredData = {
      ...data,
      activities: data.activities.filter(a => a.date === todayDate),
      strengthActivities: allStrength.filter(a => a.date === todayDate),
      metrics: {
        ...data.metrics,
        weight: data.metrics.weight.filter(w => w.date <= todayDate),
        vo2max: data.metrics.vo2max.filter(v => v.date <= todayDate),
        restingHeartRate: data.metrics.restingHeartRate.filter(h => h.date <= todayDate)
      }
    };
  } else if (isWeekly) {
    filteredData = {
      ...data,
      activities: data.activities.filter(a => new Date(a.date + "T00:00:00") >= weekStart),
      strengthActivities: allStrength.filter(a => new Date(a.date + "T00:00:00") >= weekStart),
      metrics: {
        ...data.metrics,
        weight: data.metrics.weight.filter(w => new Date(w.date + "T00:00:00") >= weekStart),
        vo2max: data.metrics.vo2max.filter(v => new Date(v.date + "T00:00:00") >= weekStart),
        restingHeartRate: data.metrics.restingHeartRate.filter(h => new Date(h.date + "T00:00:00") >= weekStart)
      }
    };
  } else {
    filteredData = {
      ...data,
      activities: data.activities.filter(a => a.date.startsWith(state.viewMode)),
      strengthActivities: allStrength.filter(a => a.date.startsWith(state.viewMode)),
      metrics: {
        ...data.metrics,
        weight: data.metrics.weight.filter(w => w.date.startsWith(state.viewMode)),
        vo2max: data.metrics.vo2max.filter(v => v.date.startsWith(state.viewMode)),
        restingHeartRate: data.metrics.restingHeartRate.filter(h => h.date.startsWith(state.viewMode))
      }
    };
  }

  // Update header name & subtitle
  const nameEl = document.getElementById("headerName");
  if (nameEl) {
    nameEl.textContent = (data.profile && data.profile.name) ? data.profile.name : "";
  }
  const subtitleEl = document.getElementById("headerSubtitle");
  if (subtitleEl) {
    if (isAll) {
      subtitleEl.textContent = "All-Time Performance Summary";
    } else if (isToday) {
      subtitleEl.textContent = `Today's Performance (${formatDateShort(todayDate)})`;
    } else if (isWeekly) {
      subtitleEl.textContent = "Performance Dashboard";
    } else {
      const [year, month] = state.viewMode.split("-");
      subtitleEl.textContent = `${MONTH_NAMES[parseInt(month) - 1]} ${year} Progress Summary`;
    }
  }

  renderStats(filteredData, data);
  renderCharts(filteredData);
  renderCoaching(filteredData);
  renderPeakPerformance(data); // Keep annual records full
  renderFilters(filteredData);
  renderActivities(filteredData, state.filter);
  renderZones(filteredData);
  renderGuidelines(data);
  renderStrengthSection(filteredData, data, todayDate);

  // Sync time — turn the indicator amber once the data is a few days old
  const syncEl = document.getElementById("lastSyncTime");
  if (data.lastSync) {
    const d = new Date(data.lastSync);
    const mins = Math.floor((Date.now() - d.getTime()) / 60000);
    const days = Math.floor(mins / 1440);
    if (mins < 1) syncEl.textContent = "Synced just now";
    else if (mins < 60) syncEl.textContent = `Synced ${mins}m ago`;
    else if (days < 1) syncEl.textContent = `Synced ${Math.floor(mins / 60)}h ago`;
    else if (days <= 7) syncEl.textContent = `Synced ${days}d ago`;
    else syncEl.textContent = `Synced ${formatDate(data.lastSync.slice(0, 10))}`;
    const dot = document.querySelector(".sync-dot");
    if (dot) dot.classList.toggle("is-stale", days >= 3);
  }
}

// ─── Event Binding ───
function bindEvents() {
  document.getElementById("btnExport").addEventListener("click", exportData);
  
  const select = document.getElementById("timeRangeSelect");
  if (select) {
    select.addEventListener("change", (e) => {
      state.viewMode = e.target.value;
      renderAll(state.raw);
    });
  }

  const exerciseSelect = document.getElementById("strengthExerciseSelect");
  if (exerciseSelect) {
    exerciseSelect.addEventListener("change", (e) => {
      state.strengthExercise = e.target.value;
      renderAll(state.raw);
    });
  }
}

// ─── Init ───
document.addEventListener("DOMContentLoaded", async () => {
  state.raw = await loadData();
  populateTimeRangeSelect(state.raw);
  renderAll(state.raw);
  bindEvents();
});
