// The partner's copy of the owner's day count moves on by itself between her
// writes (reported 2026-10-12: his screen sat days behind hers). See
// src/partnerFresh.js.

const test = require('node:test')
const assert = require('node:assert/strict')
const { freshPartnerPhase, ownerDate } = require('../src/partnerFresh')

// Noon local time on an ISO date, so the written-on date is unambiguous.
const at = (iso) => new Date(iso + 'T12:00:00').getTime()

test('the day count moves on by the days since she last wrote', () => {
  const phase = { phase: 'follicular', dayOfCycle: 12, updatedAt: at('2026-10-09') }
  const predict = { nextPeriodStart: '2026-10-26' }
  const r = freshPartnerPhase(phase, predict, '2026-10-12')
  assert.equal(r.phase.dayOfCycle, 15)
  assert.equal(r.phase.advancedBy, 3)
  assert.equal(r.phase.phase, 'follicular') // phase-only share: name stands
  assert.equal(r.predict.nextPeriodStart, '2026-10-26')
})

test('written today: returned as it is', () => {
  const phase = { phase: 'luteal', dayOfCycle: 20, updatedAt: at('2026-10-12') }
  const r = freshPartnerPhase(phase, null, '2026-10-12')
  assert.equal(r.phase, phase)
})

test('no timestamp or no day count: returned as it is', () => {
  const a = { phase: 'luteal', dayOfCycle: 20 }
  assert.equal(freshPartnerPhase(a, null, '2026-10-12').phase, a)
  const b = { phase: 'follicular', dayOfCycle: null, updatedAt: at('2026-10-01') }
  assert.equal(freshPartnerPhase(b, null, '2026-10-12').phase, b)
})

test('with the fertile window shared, the phase name is recomputed', () => {
  // Cycle started 2026-10-01 (day 1), 28 days: next 10-29, ovulation 10-15.
  const phase = { phase: 'follicular', dayOfCycle: 8, updatedAt: at('2026-10-08') }
  const predict = { nextPeriodStart: '2026-10-29', ovulationEst: '2026-10-15', fertileStart: '2026-10-10', fertileEnd: '2026-10-16' }
  assert.equal(freshPartnerPhase(phase, predict, '2026-10-12').phase.phase, 'fertile')
  assert.equal(freshPartnerPhase(phase, predict, '2026-10-20').phase.phase, 'luteal')
  assert.equal(freshPartnerPhase(phase, predict, '2026-10-09').phase.phase, 'follicular')
})

test('a period showing ends after the default length', () => {
  const phase = { phase: 'menstrual', dayOfCycle: 2, updatedAt: at('2026-10-02') }
  const predict = { nextPeriodStart: '2026-10-29', ovulationEst: '2026-10-15', fertileStart: '2026-10-10', fertileEnd: '2026-10-16' }
  assert.equal(freshPartnerPhase(phase, predict, '2026-10-04').phase.phase, 'menstrual')
  assert.equal(freshPartnerPhase(phase, predict, '2026-10-07').phase.phase, 'follicular')
})

test('past the predicted period the count goes on and the fertile dates go, like her own screen', () => {
  // Day 20 on 10-20 with the next period 10-29 means a 28-day cycle from 10-01.
  const phase = { phase: 'luteal', dayOfCycle: 20, updatedAt: at('2026-10-20') }
  const predict = { nextPeriodStart: '2026-10-29', ovulationEst: '2026-10-15', fertileStart: '2026-10-10', fertileEnd: '2026-10-16' }
  const r = freshPartnerPhase(phase, predict, '2026-10-31')
  assert.equal(r.phase.dayOfCycle, 31)
  assert.equal(r.phase.phase, 'luteal')
  assert.equal(r.predict.nextPeriodStart, '2026-10-29')
  assert.equal(r.predict.fertileStart, null)
  assert.equal(r.predict.fertileEnd, null)
  assert.equal(r.predict.ovulationEst, null)
  // On the expected day itself nothing is late yet.
  assert.equal(freshPartnerPhase(phase, predict, '2026-10-29').predict.ovulationEst, '2026-10-15')
  // The stored copy is not changed.
  assert.equal(predict.ovulationEst, '2026-10-15')
})

test('a phase-only share past the predicted period', () => {
  const phase = { phase: 'fertile', dayOfCycle: 14, updatedAt: at('2026-10-14') }
  const r = freshPartnerPhase(phase, { nextPeriodStart: '2026-10-29' }, '2026-11-02')
  assert.equal(r.phase.dayOfCycle, 33)
  assert.equal(r.phase.phase, 'luteal')
  assert.deepEqual(r.predict, { nextPeriodStart: '2026-10-29' })
})

test('days are counted by the owner\'s clock when it came along', () => {
  // Written at 07:30 on the 10th in Sydney (UTC+11), which is still the 9th in UTC.
  const phase = { phase: 'luteal', dayOfCycle: 20, updatedAt: Date.parse('2026-10-09T20:30:00Z'), tz: 660 }
  assert.equal(ownerDate(phase.updatedAt, phase), '2026-10-10')
  assert.equal(freshPartnerPhase(phase, null, ownerDate(Date.parse('2026-10-10T12:59:00Z'), phase)).phase.dayOfCycle, 20)
  assert.equal(freshPartnerPhase(phase, null, ownerDate(Date.parse('2026-10-10T13:01:00Z'), phase)).phase.dayOfCycle, 21)
  // Without it, or with nonsense in its place, this phone's own clock counts.
  const now = Date.now()
  for (const tz of [undefined, 'x', 9999, 1.5]) assert.equal(ownerDate(now, { tz }), ownerDate(now, null))
})
