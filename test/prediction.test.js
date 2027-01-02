const test = require('node:test')
const assert = require('node:assert/strict')
const { projectionFromRows, pregnancyProjection, projectCalendar, phaseOnDate, cycleStarts, median, addDays, diffDays } = require('../src/prediction')

const day = (date, flow, bbt) => (bbt === undefined ? { date, flow } : { date, flow, bbt })
const at = (today) => ({ today })

test('no history: not known, defaults to follicular', () => {
  const p = projectionFromRows([], [], at('2026-07-06'))
  assert.equal(p.known, false)
  assert.equal(p.phase, 'follicular')
  assert.equal(p.dayOfCycle, null)
  assert.equal(p.confidence, 'none')
})

test('infers a period start from a bleeding run and predicts the next period', () => {
  const days = [day('2026-07-01', 'medium'), day('2026-07-02', 'medium'), day('2026-07-03', 'light')]
  const p = projectionFromRows(days, [], at('2026-07-06'))
  assert.equal(p.known, true)
  assert.equal(p.dayOfCycle, 6)
  assert.equal(p.nextPeriodStart, addDays('2026-07-01', 28)) // one start -> default 28
  assert.equal(p.ovulationEst, addDays(p.nextPeriodStart, -14))
  assert.equal(diffDays(p.fertileStart, p.ovulationEst), 5)
  assert.equal(diffDays(p.ovulationEst, p.fertileEnd), 1)
  assert.equal(p.confidence, 'low') // single start, defaults used
})

test('uses the MEDIAN of recent cycle lengths (robust to one irregular cycle)', () => {
  // Gaps 28, 28, 40 -> median 28, not the mean the 40-day gap would drag up.
  const starts = [{ start: '2026-01-01' }, { start: '2026-01-29' }, { start: '2026-02-26' }, { start: '2026-04-07' }]
  const p = projectionFromRows([], starts, at('2026-04-10'))
  assert.equal(p.cycleLen, 28)
})

test('honors a user cycle-length pref when there is no gap history', () => {
  const p = projectionFromRows([day('2026-07-01', 'heavy')], [], { today: '2026-07-03', prefs: { avgCycleLength: 31 } })
  assert.equal(p.cycleLen, 31)
  assert.equal(p.nextPeriodStart, addDays('2026-07-01', 31))
})

test('a user luteal-length pref moves the ovulation estimate', () => {
  const p = projectionFromRows([day('2026-07-01', 'medium')], [], { today: '2026-07-03', prefs: { lutealLength: 12 } })
  assert.equal(p.ovulationEst, addDays(p.nextPeriodStart, -12))
})

test('BBT sustained rise overrides the calendar ovulation estimate', () => {
  const days = [day('2026-07-01', 'medium')]
  for (const d of ['2026-07-06', '2026-07-07', '2026-07-08', '2026-07-09', '2026-07-10', '2026-07-11', '2026-07-12']) days.push(day(d, null, 36.4))
  days.push(day('2026-07-13', null, 36.75), day('2026-07-14', null, 36.72), day('2026-07-15', null, 36.7))
  const p = projectionFromRows(days, [], at('2026-07-16'))
  assert.equal(p.ovulationSource, 'bbt')
  assert.equal(p.ovulationEst, '2026-07-12') // day before the first sustained shift
  assert.equal(p.confidence, 'high')
})

test('flow today reads as the menstrual phase', () => {
  const p = projectionFromRows([day('2026-07-06', 'medium')], [], at('2026-07-06'))
  assert.equal(p.phase, 'menstrual')
})

test('mid-cycle spotting or bleeding does not show menstrual, while a continuing period does', () => {
  const base = ['2026-07-01', '2026-07-02', '2026-07-03', '2026-07-04', '2026-07-05'].map((d) => day(d, 'medium'))
  const spot = projectionFromRows([...base, day('2026-07-12', 'spotting')], [], at('2026-07-12'))
  assert.equal(spot.phase, 'fertile')
  const bleed = projectionFromRows([...base, day('2026-07-12', 'light')], [], at('2026-07-12'))
  assert.equal(bleed.phase, 'fertile')
  const cont = projectionFromRows([...base, day('2026-07-06', 'light')], [], at('2026-07-06'))
  assert.equal(cont.phase, 'menstrual')
})

test('regular history without BBT still reads high confidence', () => {
  const starts = [{ start: '2026-04-01' }, { start: '2026-04-29' }, { start: '2026-05-27' }, { start: '2026-06-24' }]
  const p = projectionFromRows([], starts, at('2026-06-30'))
  assert.equal(p.confidence, 'high') // >=3 tight cycles
})

test('spotting alone does not start a period', () => {
  const p = projectionFromRows([day('2026-07-06', 'spotting')], [], at('2026-07-06'))
  assert.equal(p.known, false)
})

test('helpers: median and cycleStarts', () => {
  assert.equal(median([28, 30, 26]), 28)
  assert.equal(median([28, 30]), 29)
  const starts = cycleStarts([{ date: '2026-07-01', flow: 'medium' }, { date: '2026-07-02', flow: 'light' }], [{ start: '2026-06-01' }])
  assert.deepEqual(starts, ['2026-06-01', '2026-07-01'])
})

test('health conditions widen the fertile window and cap confidence', () => {
  const periods = [{ start: '2026-04-01' }, { start: '2026-04-29' }, { start: '2026-05-27' }, { start: '2026-06-24' }] // regular 28d
  const base = projectionFromRows([], periods, { today: '2026-07-01', prefs: {} })
  const withCond = projectionFromRows([], periods, { today: '2026-07-01', prefs: { conditions: ['pcos'] } })
  assert.equal(base.uncertain, false)
  assert.equal(withCond.uncertain, true)
  const width = (p) => diffDays(p.fertileStart, p.fertileEnd)
  assert.ok(width(withCond) > width(base)) // wider window under uncertainty
  assert.equal(base.confidence, 'high')
  assert.notEqual(withCond.confidence, 'high') // never high with a tracked condition
})

test('birth control flag is surfaced for the UI to soften fertile framing', () => {
  const on = projectionFromRows([], [{ start: '2026-06-01' }], { today: '2026-06-15', prefs: { birthControl: true } })
  assert.equal(on.birthControl, true)
  const off = projectionFromRows([], [{ start: '2026-06-01' }], { today: '2026-06-15', prefs: {} })
  assert.equal(off.birthControl, false)
})

test('calendar: projects period forward + fertile/ovulation both ways within range', () => {
  const pred = { known: true, cycleLen: 28, periodLen: 5, nextPeriodStart: '2026-08-01', ovulationEst: '2026-07-18', fertileStart: '2026-07-13', fertileEnd: '2026-07-19' }
  const m = projectCalendar(pred, '2026-08-01', '2026-08-31')
  // period: Aug 1-5 (this cycle) and Aug 29 (next cycle start = Aug 1 + 28)
  assert.ok(m.period.has('2026-08-01') && m.period.has('2026-08-05'))
  assert.ok(!m.period.has('2026-08-06'))
  assert.ok(m.period.has('2026-08-29'))
  // fertile window shifts +28d into Aug 10-16; ovulation Jul 18 -> Aug 15
  assert.ok(m.fertile.has('2026-08-10') && m.fertile.has('2026-08-16') && !m.fertile.has('2026-08-17'))
  assert.ok(m.ovulation.has('2026-08-15'))
  // nothing outside the range
  assert.ok(!m.period.has('2026-07-31') && !m.fertile.has('2026-09-01'))
})

test('calendar: birth control suppresses fertile + ovulation, keeps period', () => {
  const pred = { known: true, cycleLen: 28, periodLen: 5, nextPeriodStart: '2026-08-01', ovulationEst: '2026-07-18', fertileStart: '2026-07-13', fertileEnd: '2026-07-19', birthControl: true }
  const m = projectCalendar(pred, '2026-08-01', '2026-08-31')
  assert.ok(m.period.has('2026-08-01'))
  assert.equal(m.fertile.size, 0)
  assert.equal(m.ovulation.size, 0)
})

test('pregnancy: inactive unless goal is pregnant with dates', () => {
  assert.equal(pregnancyProjection({}, '2026-07-08').active, false)
  assert.equal(pregnancyProjection({ goal: 'pregnant' }, '2026-07-08').active, false) // no dates
  assert.equal(pregnancyProjection({ goal: 'track', pregnancy: { lmp: '2026-01-01' } }, '2026-07-08').active, false)
})

test('pregnancy: weeks/days, trimester, due date derived from LMP', () => {
  // LMP 2026-01-01, today +100 days -> 14 weeks 2 days, trimester 2.
  const p = pregnancyProjection({ goal: 'pregnant', pregnancy: { lmp: '2026-01-01' } }, addDays('2026-01-01', 100))
  assert.equal(p.active, true)
  assert.equal(p.gestDays, 100)
  assert.equal(p.weeks, 14)
  assert.equal(p.days, 2)
  assert.equal(p.trimester, 2)
  assert.equal(p.dueDate, addDays('2026-01-01', 280)) // 40 weeks from LMP
  assert.equal(p.daysUntilDue, 180)
})

test('pregnancy: dueDate-only derives the LMP and progress clamps', () => {
  const due = '2026-10-08'
  const p = pregnancyProjection({ goal: 'pregnant', pregnancy: { dueDate: due } }, due)
  assert.equal(p.active, true)
  assert.equal(p.lmp, addDays(due, -280))
  assert.equal(p.daysUntilDue, 0)
  assert.equal(p.weeks, 40)
  assert.equal(p.progress, 1) // at/after term, clamped
})

// --- phaseOnDate: the phase on an ARBITRARY date -----------------------------
// Needed by the daily flower note, which is scheduled days ahead and so has to
// know the phase on the day it fires, not the phase today.

test('phaseOnDate agrees with the projection for today, and projects both ways', () => {
  // Four tight 28-day cycles -> a known, high-confidence projection.
  const starts = ['2026-04-14', '2026-05-12', '2026-06-09', '2026-07-07']
  const days = starts.map((d) => ({ date: d, flow: 'medium' }))
  const pred = projectionFromRows(days, [], { today: '2026-07-10' })
  assert.equal(phaseOnDate(pred, '2026-07-10'), pred.phase)
  // Day 1 of the current cycle, and of the next two projected ones.
  for (const d of ['2026-07-07', '2026-08-04', '2026-09-01']) assert.equal(phaseOnDate(pred, d), 'menstrual')
  // Predicted ovulation, this cycle and one cycle on.
  assert.equal(phaseOnDate(pred, pred.ovulationEst), 'fertile')
  assert.equal(phaseOnDate(pred, addDays(pred.ovulationEst, pred.cycleLen)), 'fertile')
  // Before the fertile window opens is follicular; after it closes is luteal.
  assert.equal(phaseOnDate(pred, addDays(pred.fertileStart, -1)), 'follicular')
  assert.equal(phaseOnDate(pred, addDays(pred.fertileEnd, 1)), 'luteal')
  // A whole projected cycle only ever yields the four known phases.
  const seen = new Set()
  for (let i = 0; i < pred.cycleLen; i++) seen.add(phaseOnDate(pred, addDays('2026-08-04', i)))
  assert.deepEqual([...seen].sort(), ['fertile', 'follicular', 'luteal', 'menstrual'])
})

test('phaseOnDate: birth control drops the fertile framing, and an unknown projection yields null', () => {
  const pred = projectionFromRows([{ date: '2026-07-07', flow: 'medium' }], [], { today: '2026-07-10' })
  assert.equal(phaseOnDate({ ...pred, birthControl: true }, pred.ovulationEst), 'luteal')
  assert.equal(phaseOnDate({ known: false }, '2026-07-10'), null)
  assert.equal(phaseOnDate(null, '2026-07-10'), null)
})

// --- a late period ------------------------------------------------------------
// The count goes on from the last LOGGED period. Nothing starts a new cycle but a
// logged start.
const STEADY = ['2026-05-11', '2026-06-08', '2026-07-06', '2026-08-03'].map((start) => ({ start })) // next: 2026-08-31

test('late: counts on from the last logged period instead of starting a new cycle', () => {
  const expected = projectionFromRows([], STEADY, { today: '2026-08-31' })
  assert.equal(expected.late, 0)
  assert.equal(expected.daysUntilNextPeriod, 0)
  assert.equal(expected.dayOfCycle, 29)
  assert.equal(expected.phase, 'luteal')

  for (const [today, late] of [['2026-09-01', 1], ['2026-09-05', 5], ['2026-10-10', 40]]) {
    const p = projectionFromRows([], STEADY, { today })
    assert.equal(p.late, late)
    assert.equal(p.dayOfCycle, 29 + late)
    assert.equal(p.nextPeriodStart, '2026-08-31')
    assert.equal(p.lastPeriodStart, '2026-08-03')
    assert.equal(p.phase, 'luteal')
  }

  const logged = projectionFromRows([], [...STEADY, { start: '2026-09-05' }], { today: '2026-09-05' })
  assert.equal(logged.late, 0)
  assert.equal(logged.dayOfCycle, 1)
  assert.equal(logged.phase, 'menstrual')
})

test('late: the calendar projects nothing ahead and keeps the cycles that were', () => {
  const p = projectionFromRows([], STEADY, { today: '2026-09-01' })
  const ahead = projectCalendar(p, '2026-08-31', '2026-12-31')
  assert.equal(ahead.period.size + ahead.fertile.size + ahead.ovulation.size, 0)
  assert.ok(projectCalendar(p, '2026-08-01', '2026-08-31').ovulation.has('2026-08-17'))
  // On the expected day the period is still projected, starting that day.
  const due = projectionFromRows([], STEADY, { today: '2026-08-31' })
  assert.ok(projectCalendar(due, '2026-08-31', '2026-09-30').period.has('2026-08-31'))
})

test('late: a date past the expected start is still this cycle', () => {
  const p = projectionFromRows([], STEADY, { today: '2026-09-05' })
  assert.equal(phaseOnDate(p, '2026-09-05'), 'luteal')
  assert.equal(phaseOnDate(p, '2026-09-19'), 'luteal')
  assert.equal(phaseOnDate(p, '2026-08-17'), 'fertile')
})
