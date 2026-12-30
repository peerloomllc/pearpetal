// PearPetal cycle projection - PURE functions over the day/period log, so they
// unit-test without a base. Produces the phase + predicted dates shown to the
// owner and (as a consented projection) to a partner.
//
// Prediction data lives only here (computed on demand) and in the consented
// shared-base projection; it is NEVER written to the private base, so nothing
// about prediction crosses the wire among your own devices.
//
// This is a calendar estimate refined by BBT when available. Explicitly NOT
// medical-grade and NOT contraception-grade (see the disclaimer the UI shows).

const FLOW_VALUES = new Set(['spotting', 'light', 'medium', 'heavy'])
// Bleeding flows infer a period START; spotting marks a bleeding day but does
// not by itself start a period.
const BLEEDING_FLOWS = new Set(['light', 'medium', 'heavy'])

const DEFAULT_CYCLE_LEN = 28
const MIN_CYCLE_LEN = 21 // the range of lengths a prediction uses
const MAX_CYCLE_LEN = 60
const DEFAULT_PERIOD_LEN = 5
const DEFAULT_LUTEAL_LEN = 14
const FERTILE_PRE = 5   // fertile window opens 5 days before ovulation
const FERTILE_POST = 1  // and closes 1 day after
const BBT_SHIFT_C = 0.2 // sustained rise (deg C) that marks the post-ovulation shift

// --- date helpers (UTC day arithmetic, no external deps) --------------------
function isoToDays (iso) { const [y, m, d] = iso.split('-').map(Number); return Math.floor(Date.UTC(y, m - 1, d) / 86400000) }
function daysToIso (n) { const dt = new Date(n * 86400000); const p = (x) => String(x).padStart(2, '0'); return `${dt.getUTCFullYear()}-${p(dt.getUTCMonth() + 1)}-${p(dt.getUTCDate())}` }
function addDays (iso, n) { return daysToIso(isoToDays(iso) + n) }
function diffDays (a, b) { return isoToDays(b) - isoToDays(a) }
// "Today" is the date on the WALL, in the timezone the phone is set to. It used
// to read the UTC date, which disagreed with the UI (src/ui/App.jsx todayIso,
// local) for part of every day anywhere but UTC. East of UTC that made logging a
// period between local midnight and mid-morning fail outright with "start is in
// the future"; west of UTC the dial counted a day further into the cycle than the
// calendar did all evening, and an ongoing period stamped tomorrow as a bleeding
// day. The ARITHMETIC above stays UTC-based on purpose: it is date-only, so UTC
// keeps it free of DST, and only the reading of the clock had to change.
function todayIso () { const d = new Date(); const p = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` }

function median (nums) {
  if (!nums.length) return null
  const s = [...nums].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2)
}
function clamp (n, lo, hi) { return (typeof n === 'number' && Number.isFinite(n)) ? Math.max(lo, Math.min(hi, Math.round(n))) : null }

// Runs of bleeding days, oldest first. Up to two days without a log do not end a
// run: a forgotten day is not a new period.
const MAX_BLEED_STEP = 3
function bleeds (dayRows) {
  const days = [...new Set(dayRows.filter((d) => BLEEDING_FLOWS.has(d.flow)).map((d) => d.date))].sort()
  const out = []
  for (const d of days) {
    const last = out[out.length - 1]
    if (last && diffDays(last.end, d) <= MAX_BLEED_STEP) { last.end = d; last.days++ } else out.push({ start: d, end: d, days: 1 })
  }
  return out
}

// The last bleeding day of the run (from bleeds()) that `start` belongs to.
function bleedEnd (runs, start) {
  const run = runs.find((b) => b.start <= start && b.end >= start)
  return run ? run.end : start
}

// Cycle starts, ascending: every period she logged, plus the runs of bleeding days
// that look like one. A run counts at once from 21 days after the last start, and
// from 15 days on once it has three bleeding days. A shorter or earlier run is a
// bleed in the middle of the cycle, unless it is at least as long as the run
// before it: then that earlier one was not the period.
function cycleStarts (dayRows, periodRows) {
  const runs = bleeds(dayRows)
  const logged = [...new Set(periodRows.map((p) => p.start))].map((start) => {
    const run = runs.find((b) => b.start <= start && b.end >= start)
    return { start, logged: true, days: run ? diffDays(start, run.end) + 1 : 1, run }
  })
  const taken = new Set(logged.map((c) => c.run))
  const all = [...logged, ...runs.filter((b) => !taken.has(b))].sort((a, b) => a.start.localeCompare(b.start))
  const out = []
  for (const c of all) {
    const last = out[out.length - 1]
    const since = last ? diffDays(last.start, c.start) : Infinity
    if (since < 15 && !last.logged && c.days > 1 && c.days >= last.days) out[out.length - 1] = c
    else if (c.logged || since >= 21 || (since >= 15 && c.days >= 3)) out.push(c)
  }
  return out.map((c) => c.start)
}

// Estimate ovulation for the current cycle from a sustained BBT rise. Returns the
// ISO date of estimated ovulation (the day BEFORE the first sustained shift), or
// null if there is not enough temperature data. Looks only at the current cycle.
function bbtOvulation (dayRows, cycleStart, today) {
  const temps = dayRows
    .filter((d) => typeof d.bbt === 'number' && diffDays(cycleStart, d.date) >= 0 && diffDays(d.date, today) >= 0)
    .sort((a, b) => a.date.localeCompare(b.date))
  if (temps.length < 8) return null // need a low-phase baseline plus a shift
  for (let i = 6; i < temps.length; i++) {
    const baseline = temps.slice(i - 6, i).reduce((s, t) => s + t.bbt, 0) / 6
    const shifted = temps[i].bbt >= baseline + BBT_SHIFT_C
    const sustained = shifted && temps[i + 1] && temps[i + 1].bbt >= baseline + BBT_SHIFT_C * 0.5
    if (sustained) return addDays(temps[i].date, -1)
  }
  return null
}

// Derive the full projection from day rows, explicit period rows, and optional
// user prefs { avgCycleLength, avgPeriodLength, lutealLength, goal }.
function projectionFromRows (dayRows, periodRows, opts = {}) {
  const today = opts.today || todayIso()
  const prefs = opts.prefs || {}
  const periodLen = clamp(prefs.avgPeriodLength, 2, 10) || DEFAULT_PERIOD_LEN
  const lutealLen = clamp(prefs.lutealLength, 9, 18) || DEFAULT_LUTEAL_LEN
  // Device-local health context (never crosses the wire). Tracked conditions imply
  // more cycle-to-cycle variability, so the fertile window is widened and the
  // confidence is capped. Hormonal birth control usually suppresses ovulation, so
  // the fertile-window framing is flagged as not-applicable for the UI to soften.
  const conditions = Array.isArray(prefs.conditions) ? prefs.conditions : []
  const uncertain = conditions.length > 0
  const birthControl = !!prefs.birthControl
  const fertilePre = FERTILE_PRE + (uncertain ? 2 : 0)
  const fertilePost = FERTILE_POST + (uncertain ? 1 : 0)

  const anyFlowDays = new Set(dayRows.filter((d) => FLOW_VALUES.has(d.flow)).map((d) => d.date))
  const starts = cycleStarts(dayRows, periodRows)
  if (!starts.length) return { known: false, phase: 'follicular', dayOfCycle: null, confidence: 'none', conditions, uncertain, birthControl }

  // Cycle length: median of recent usable gaps (robust to the odd irregular
  // cycle); fall back to the user's pref, then the default.
  const gaps = []
  for (let i = 1; i < starts.length; i++) gaps.push(diffDays(starts[i - 1], starts[i]))
  const usable = gaps.filter((g) => g >= 15 && g <= MAX_CYCLE_LEN).slice(-6)
  let cycleLen = usable.length ? median(usable) : (clamp(prefs.avgCycleLength, MIN_CYCLE_LEN, MAX_CYCLE_LEN) || DEFAULT_CYCLE_LEN)
  const raised = cycleLen < MIN_CYCLE_LEN
  cycleLen = Math.max(MIN_CYCLE_LEN, Math.min(MAX_CYCLE_LEN, cycleLen))

  // Always counted from the last period she LOGGED. When the expected date passes
  // with nothing logged the period is late: the count goes on, and nothing is
  // projected past it until a new start is logged.
  const cycleStart = starts[starts.length - 1]
  const dayOfCycle = Math.max(1, diffDays(cycleStart, today) + 1)
  const nextPeriodStart = addDays(cycleStart, cycleLen)
  const late = Math.max(0, diffDays(nextPeriodStart, today))

  // Ovulation: BBT-confirmed if we have a shift this cycle, else calendar
  // (next period minus the luteal length). Confidence rises with data.
  const bbtOv = bbtOvulation(dayRows, cycleStart, today)
  const ovulationEst = bbtOv || addDays(nextPeriodStart, -lutealLen)
  const fertileStart = addDays(ovulationEst, -fertilePre)
  const fertileEnd = addDays(ovulationEst, fertilePost)

  // Regularity: how spread out recent cycle lengths are.
  const spread = usable.length >= 2 ? Math.max(...usable) - Math.min(...usable) : null
  let confidence
  if (bbtOv) confidence = 'high'
  else if (usable.length >= 3 && spread != null && spread <= 4) confidence = 'high'
  else if (usable.length >= 1) confidence = 'medium'
  else confidence = 'low' // one start, defaults used
  // One long gap can just as well be a period she did not log, and a length raised
  // to the shortest one the app predicts is not hers.
  if (!bbtOv && usable.length === 1 && usable[0] > 45) confidence = 'low'
  if (!bbtOv && raised) confidence = confidence === 'high' ? 'medium' : 'low'
  // A tracked condition (PCOS, endometriosis, irregular cycles, ...) means cycles
  // vary more than the log alone shows, so never claim high confidence.
  if (uncertain && confidence === 'high') confidence = 'medium'

  let phase
  if (anyFlowDays.has(today) || dayOfCycle <= periodLen) phase = 'menstrual'
  else if (late) phase = 'luteal'
  else if (diffDays(fertileStart, today) >= 0 && diffDays(today, fertileEnd) >= 0) phase = 'fertile'
  else if (diffDays(today, ovulationEst) > 0) phase = 'follicular'
  else phase = 'luteal'

  return {
    known: true, phase, dayOfCycle, cycleLen, periodLen,
    lastPeriodStart: cycleStart,
    nextPeriodStart, daysUntilNextPeriod: diffDays(today, nextPeriodStart),
    late, // days past the expected start with no period logged; 0 when not late
    ovulationEst, ovulationSource: bbtOv ? 'bbt' : 'calendar',
    fertileStart, fertileEnd, confidence,
    conditions, uncertain, birthControl,
  }
}

// Project the predicted period / fertile / ovulation days across a date range, for
// the month calendar. Repeats the current-cycle pattern by cycle length. Predicted
// PERIOD days are only projected forward (k>=0); past periods come from the actual
// log in the UI. Fertile / ovulation are projected both ways (they are never logged).
// Returns { period, fertile, ovulation } as Sets of ISO dates. Birth control
// suppresses fertile / ovulation (the framing does not apply), matching the dial.
// While a period is late nothing is projected past it: the next one has no date yet.
function projectCalendar (pred, startIso, endIso) {
  const out = { period: new Set(), fertile: new Set(), ovulation: new Set() }
  if (!pred || !pred.known || !pred.nextPeriodStart) return out
  const L = pred.cycleLen || DEFAULT_CYCLE_LEN
  const pLen = pred.periodLen || DEFAULT_PERIOD_LEN
  const s = isoToDays(startIso); const e = isoToDays(endIso)
  const within = (n) => n >= s && n <= e
  const anchorP = isoToDays(pred.nextPeriodStart)
  const anchorO = pred.ovulationEst ? isoToDays(pred.ovulationEst) : null
  const anchorFs = pred.fertileStart ? isoToDays(pred.fertileStart) : null
  const anchorFe = pred.fertileEnd ? isoToDays(pred.fertileEnd) : null
  for (let k = -6; k <= 6; k++) {
    if (pred.late && k > 0) break
    if (k >= 0 && !pred.late) for (let d = 0; d < pLen; d++) { const n = anchorP + k * L + d; if (within(n)) out.period.add(daysToIso(n)) }
    if (!pred.birthControl) {
      if (anchorO != null) { const n = anchorO + k * L; if (within(n)) out.ovulation.add(daysToIso(n)) }
      if (anchorFs != null && anchorFe != null) for (let n = anchorFs + k * L; n <= anchorFe + k * L; n++) if (within(n)) out.fertile.add(daysToIso(n))
    }
  }
  return out
}

// Where an ARBITRARY date sits in the cycle, projecting the current cycle's
// pattern forward and back by cycle length (the same repetition projectCalendar
// uses). Needed because projectionFromRows only reports on TODAY, while a daily
// note scheduled days ahead has to know about the day it will fire. Returns
// { phase, dayOfCycle, cycleIndex, daysToOvulation, daysToNextPeriod }, or null
// when the projection has nothing to anchor on. `cycleIndex` counts projected
// cycles from `nextPeriodStart` (so the CURRENT cycle is -1); the daily note uses
// it to rotate its copy from one cycle to the next.
function cycleSlotOn (pred, dateIso) {
  if (!pred || !pred.known || !pred.nextPeriodStart) return null
  const L = pred.cycleLen || DEFAULT_CYCLE_LEN
  const pLen = pred.periodLen || DEFAULT_PERIOD_LEN
  const d = isoToDays(dateIso)
  const anchorP = isoToDays(pred.nextPeriodStart)
  // A late period: still the same cycle, however far past its expected end.
  const k = pred.late && d >= anchorP ? -1 : Math.floor((d - anchorP) / L)
  const cycleStart = anchorP + k * L
  const dayOfCycle = d - cycleStart + 1
  const daysToNextPeriod = cycleStart + L - d
  // The ovulation / fertile anchors sit in the CURRENT cycle, one cycle earlier
  // than nextPeriodStart, so their repetition index is one ahead of the period's
  // (the same off-by-one-cycle relationship projectCalendar's two anchors have).
  const j = k + 1
  const ov = pred.ovulationEst ? isoToDays(pred.ovulationEst) + j * L : null
  let phase = null
  const inFertile = !pred.birthControl && pred.fertileStart && pred.fertileEnd &&
    d >= isoToDays(pred.fertileStart) + j * L && d <= isoToDays(pred.fertileEnd) + j * L
  if (dayOfCycle <= pLen) phase = 'menstrual'
  else if (pred.late && d >= anchorP) phase = 'luteal'
  else if (inFertile) phase = 'fertile'
  else if (ov == null || d < ov) phase = 'follicular'
  else phase = 'luteal'
  return {
    phase, dayOfCycle, cycleIndex: k, daysToNextPeriod,
    daysToOvulation: ov == null ? null : ov - d,
  }
}

// Just the phase on a date: 'menstrual' | 'follicular' | 'fertile' | 'luteal',
// or null when there is nothing to project from.
function phaseOnDate (pred, dateIso) {
  const slot = cycleSlotOn(pred, dateIso)
  return slot ? slot.phase : null
}

// --- pregnancy (gestational) projection -------------------------------------
// When the user's goal is 'pregnant', the app shows a gestational view instead of
// cycle prediction. Pure: derived from the stored pregnancy dates + today, no log
// rows needed. Device-local only - never projected to a partner.
const GESTATION_DAYS = 280 // 40 weeks, dated from the last menstrual period (LMP)

// prefs.pregnancy = { lmp?: iso, dueDate?: iso } (either is enough; the other is
// derived at the standard 280-day offset). Returns { active:false } unless the
// goal is 'pregnant' and a usable date is present.
function pregnancyProjection (prefs = {}, todayArg) {
  if (!prefs || prefs.goal !== 'pregnant' || !prefs.pregnancy) return { active: false }
  const today = todayArg || todayIso()
  const { lmp, dueDate } = prefs.pregnancy
  const start = lmp || (dueDate ? addDays(dueDate, -GESTATION_DAYS) : null)
  const due = dueDate || (lmp ? addDays(lmp, GESTATION_DAYS) : null)
  if (!start || !due) return { active: false }
  const gestDays = Math.max(0, diffDays(start, today))
  const weeks = Math.floor(gestDays / 7)
  const days = gestDays % 7
  const trimester = weeks < 14 ? 1 : weeks < 28 ? 2 : 3
  const daysUntilDue = diffDays(today, due)
  const progress = Math.max(0, Math.min(1, gestDays / GESTATION_DAYS))
  return { active: true, lmp: start, dueDate: due, gestDays, weeks, days, trimester, daysUntilDue, progress }
}

module.exports = {
  projectionFromRows, pregnancyProjection, projectCalendar, phaseOnDate, cycleSlotOn, cycleStarts, bleeds, bleedEnd, bbtOvulation, median,
  isoToDays, daysToIso, addDays, diffDays, todayIso,
  FLOW_VALUES, BLEEDING_FLOWS, DEFAULT_CYCLE_LEN, MIN_CYCLE_LEN, MAX_CYCLE_LEN, DEFAULT_LUTEAL_LEN, DEFAULT_PERIOD_LEN, GESTATION_DAYS,
}
