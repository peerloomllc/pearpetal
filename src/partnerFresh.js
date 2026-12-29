// Bring a partner's copy of the shared phase up to today.
//
// The owner writes `phase:current` as { phase, dayOfCycle } for the day she wrote
// it, and only rewrites it when her log changes. If she logs nothing for three
// days, the partner's copy still says the day she last wrote, three days behind
// her own screen, and no amount of syncing fixes it because nothing new was sent
// (reported 2026-10-12 by an iPhone couple). Every shared row already carries the
// owner-signed `updatedAt`, so the partner can count the days since then itself.
//
// The day count is purely date-based on the owner's side until a new period is
// logged, so advancing it here matches her screen. The phase NAME is recomputed
// only when the share carries the fertile window (fertility / full scope); on a
// phase-only share the partner cannot know where the window falls without being
// sent it, so the stored name stands until her next write. The owner also
// re-sends once per day when she opens the app (`refreshSharesIfNewDay`), which
// corrects anything this cannot.
//
// Pure, so it is tested without a network.

const { diffDays, DEFAULT_PERIOD_LEN } = require('./prediction')

const pad2 = (x) => String(x).padStart(2, '0')

// The wall-clock date of a timestamp in this phone's timezone, matching todayIso.
function isoOfMs (ms) {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

// The date of a timestamp on the owner's clock. `tz` is the owner's offset in
// minutes, sent with the phase row. Without one (an older app) this phone's own.
function ownerDate (ms, phase) {
  const tz = phase?.tz
  return Number.isInteger(tz) && Math.abs(tz) <= 14 * 60 ? new Date(ms + tz * 60000).toISOString().slice(0, 10) : isoOfMs(ms)
}

function freshPartnerPhase (phase, predict, today) {
  if (!phase || phase.dayOfCycle == null || !Number.isFinite(phase.updatedAt)) return { phase, predict }
  const elapsed = diffDays(ownerDate(phase.updatedAt, phase), today)
  if (!(elapsed > 0)) return { phase, predict }

  const day = phase.dayOfCycle + elapsed
  const p = predict ? { ...predict } : predict
  // Past the expected date with nothing new from her, the count goes on and the
  // fertile dates go, the same as her own screen (prediction.js).
  const past = !!(p && p.nextPeriodStart && diffDays(p.nextPeriodStart, today) > 0)
  if (past) for (const k of ['fertileStart', 'fertileEnd', 'ovulationEst']) if (p[k]) p[k] = null

  // The period length is not sent, so the default stands in for it: a period
  // already showing ends after it.
  let name = phase.phase
  if (past) name = 'luteal'
  else if (day <= DEFAULT_PERIOD_LEN && name === 'menstrual') name = 'menstrual'
  else if (p && p.fertileStart && p.fertileEnd && p.ovulationEst) {
    if (diffDays(p.fertileStart, today) >= 0 && diffDays(today, p.fertileEnd) >= 0) name = 'fertile'
    else if (diffDays(today, p.ovulationEst) > 0) name = 'follicular'
    else name = 'luteal'
  }
  return { phase: { ...phase, phase: name, dayOfCycle: day, advancedBy: elapsed }, predict: p }
}

module.exports = { freshPartnerPhase, isoOfMs, ownerDate }
