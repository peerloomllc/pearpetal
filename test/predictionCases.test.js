// Made-up logs for the cases where the prediction used to go wrong, and for
// normal logs, which have to keep giving the same answer every day of a year.
const test = require('node:test')
const assert = require('node:assert/strict')
const { projectionFromRows, cycleStarts, median, addDays, diffDays } = require('../src/prediction')

const bleed = (start, n, flow = 'medium') => Array.from({ length: n }, (_, i) => ({ date: addDays(start, i), flow }))
const log = (starts, n = 5) => starts.flatMap((s) => bleed(s, n))
const on = (days, today, periods = [], prefs) => projectionFromRows(days.filter((d) => d.date <= today), periods, { today, prefs })
const has = (p, want) => assert.deepEqual(Object.fromEntries(Object.keys(want).map((k) => [k, p[k]])), want)

const NORMAL = ['2026-08-09', '2026-09-06', '2026-10-04', '2026-11-01'] // 28 days apart

// --- a bleed in the middle ---------------------------------------------------

test('one light day in the middle of a cycle changes nothing', () => {
  const days = [...log(NORMAL), { date: '2026-11-15', flow: 'light' }]
  for (const [today, day] of [['2026-11-15', 15], ['2026-11-16', 16], ['2026-11-28', 28]]) {
    has(on(days, today), { dayOfCycle: day, cycleLen: 28, nextPeriodStart: '2026-11-29', ovulationEst: '2026-11-15', confidence: 'high' })
  }
  assert.deepEqual(cycleStarts(days, []), NORMAL)
})

test('two light days in the middle of a cycle change nothing', () => {
  has(on([...log(NORMAL), ...bleed('2026-11-17', 2, 'light')], '2026-11-19'), { dayOfCycle: 19, nextPeriodStart: '2026-11-29', confidence: 'high' })
})

test('the period after a bleed in the middle counts from its first day', () => {
  const days = [...log(NORMAL), ...bleed('2026-11-17', 2, 'light'), ...bleed('2026-11-29', 5)]
  has(on(days, '2026-11-29'), { dayOfCycle: 1, cycleLen: 28, nextPeriodStart: '2026-12-27' })
  assert.deepEqual(cycleStarts(days, []), [...NORMAL, '2026-11-29'])
})

test('three or more bleeding days from day 16 on count as a period', () => {
  has(on([...log(NORMAL), ...bleed('2026-11-17', 3)], '2026-11-19'), { dayOfCycle: 3, lastPeriodStart: '2026-11-17' })
})

test('a longer bleed soon after takes over as the start', () => {
  const days = [...log(NORMAL), ...bleed('2026-11-17', 3), ...bleed('2026-11-29', 5)]
  assert.deepEqual(cycleStarts(days, []), [...NORMAL, '2026-11-29'])
  // The same for a single light day just before the period.
  assert.deepEqual(cycleStarts([...log(NORMAL.slice(0, 3)), { date: '2026-10-27', flow: 'light' }, ...bleed('2026-11-01', 5)], []), NORMAL)
})

test('a period the person logged always counts, whatever the days around it say', () => {
  const logged = [{ start: '2026-11-15', end: '2026-11-15' }]
  has(on([...log(NORMAL), { date: '2026-11-15', flow: 'light' }], '2026-11-16', logged), { dayOfCycle: 2, lastPeriodStart: '2026-11-15' })
  assert.deepEqual(cycleStarts([], [{ start: '2026-11-01' }, { start: '2026-11-08' }]), ['2026-11-01', '2026-11-08'])
  assert.deepEqual(cycleStarts([...bleed('2026-11-01', 5), ...bleed('2026-11-15', 1)], [{ start: '2026-11-15' }]), ['2026-11-01', '2026-11-15'], 'nor does a logged period push out the one before')
  assert.deepEqual(cycleStarts(bleed('2026-11-01', 5), [{ start: '2026-11-02' }]), ['2026-11-02'], 'the logged date is the start of its bleed')
  assert.deepEqual(cycleStarts(bleed('2026-11-09', 6), [{ start: '2026-11-01' }]), ['2026-11-01'], 'a bleed never pushes out a logged period')
})

// --- a missed day ------------------------------------------------------------

test('a forgotten day inside a period does not start a new one', () => {
  for (const gone of [['2026-11-04'], ['2026-11-02'], ['2026-11-02', '2026-11-03']]) {
    const days = log(NORMAL).filter((d) => !gone.includes(d.date))
    assert.deepEqual(cycleStarts(days, []), NORMAL, `without ${gone}`)
    has(on(days, '2026-11-10'), { dayOfCycle: 10, nextPeriodStart: '2026-11-29', confidence: 'high' })
  }
})

// --- cycles over 45 days -----------------------------------------------------

const LONG = ['2026-05-01', '2026-06-25', '2026-08-19', '2026-10-13'] // 55 days apart

test('55-day cycles are predicted 55 days apart', () => {
  has(on(log(LONG), '2026-11-27'), { cycleLen: 55, nextPeriodStart: '2026-12-07', late: 0, confidence: 'high' })
  has(on(log(LONG), '2026-12-05'), { nextPeriodStart: '2026-12-07', late: 0 })
  has(on(log(LONG), '2026-12-09'), { nextPeriodStart: '2026-12-07', late: 2 })
})

test('one single long cycle is an early estimate', () => {
  has(on(log(LONG.slice(2)), '2026-11-10'), { cycleLen: 55, nextPeriodStart: '2026-12-07', confidence: 'low' })
})

test('one skipped month in a longer log changes nothing', () => {
  const days = log(['2026-06-14', '2026-07-12', '2026-08-09', '2026-09-06', '2026-11-01'])
  has(on(days, '2026-11-10'), { cycleLen: 28, nextPeriodStart: '2026-11-29', confidence: 'medium' })
})

test('a length set by hand can be up to 60 days', () => {
  has(on(bleed('2026-11-01', 5), '2026-11-10', [], { avgCycleLength: 58 }), { cycleLen: 58, nextPeriodStart: '2026-12-29' })
  has(on(bleed('2026-11-01', 5), '2026-11-10', [], { avgCycleLength: 90 }), { cycleLen: 60 })
})

// --- short cycles ------------------------------------------------------------

test('cycles under 21 days still count, and the app is less sure of them', () => {
  const days = log(['2026-09-08', '2026-09-26', '2026-10-14', '2026-11-01'])
  has(on(days, '2026-11-03'), { dayOfCycle: 3, cycleLen: 21, nextPeriodStart: '2026-11-22', confidence: 'medium' })
})

// --- normal logs -------------------------------------------------------------

// What a normal log has to give: count from the last real start, and the middle
// length of the last six real cycles.
function expected (starts, today) {
  const past = starts.filter((s) => s <= today)
  const start = past[past.length - 1]
  const gaps = past.slice(1).map((s, i) => diffDays(past[i], s)).slice(-6)
  const len = gaps.length ? median(gaps) : 28
  return { lastPeriodStart: start, dayOfCycle: diffDays(start, today) + 1, cycleLen: len, nextPeriodStart: addDays(start, len), ovulationEst: addDays(start, len - 14) }
}

test('a normal year gives the same answer every day, however it is logged', () => {
  const starts = ['2025-12-20']
  for (const len of [28, 29, 27, 28, 30, 28, 26, 29, 28, 27, 31, 28, 28]) starts.push(addDays(starts[starts.length - 1], len))
  const lasts = [5, 4, 5, 6, 5, 5, 4, 5, 5, 6, 5, 4, 5, 5]
  const flows = ['medium', 'heavy', 'medium', 'light', 'light', 'light']
  const ways = {
    'day by day, spotting the day before': [starts.flatMap((s, i) => [{ date: addDays(s, -1), flow: 'spotting' }, ...bleed(s, lasts[i]).map((d, k) => ({ ...d, flow: flows[k] }))]), []],
    'only the first day': [log(starts, 1), []],
    'as a period': [starts.flatMap((s, i) => bleed(s, lasts[i])), starts.map((s, i) => ({ start: s, end: addDays(s, lasts[i] - 1) }))],
  }
  for (const [name, [days, periods]] of Object.entries(ways)) {
    for (let today = starts[0]; today <= '2027-01-05'; today = addDays(today, 1)) {
      const p = on(days, today, periods.filter((r) => r.start <= today))
      const want = expected(starts, today)
      assert.deepEqual(Object.fromEntries(Object.keys(want).map((k) => [k, p[k]])), want, `${name}, ${today}`)
      const cycles = starts.filter((s) => s <= today).length - 1
      if (cycles < 3) assert.equal(p.confidence, cycles ? 'medium' : 'low', `${name}, ${today}`)
    }
  }
})
