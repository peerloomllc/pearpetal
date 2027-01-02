// Drive the real engine IPC loop on one peer (init, then the device-local
// methods) and assert the worklet behaviour. Cross-peer replication is covered
// in @peerloom/core's two-peer test; here we only need the local method table.

const test = require('node:test')
const { after, before } = require('node:test')
const assert = require('node:assert/strict')
const EventEmitter = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Corestore = require('corestore')
const { createGroupEngine } = require('@peerloom/core/engine')
const { applyPetalOp } = require('../src/petalWire')
const petalMethods = require('../src/petalMethods')
const { addDays, todayIso } = require('../src/prediction')
const { _setDeviceLinkEnabledForTest } = require('../src/deviceLink')
// These exercise the core-group FALLBACK path (device-link is the shipped default
// now, 2026-07-12); pin the flag off so this file keeps covering that path.
before(() => _setDeviceLinkEnabledForTest(false))

const _tmpDirs = []
function tmpStore () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pearpetal-'))
  _tmpDirs.push(dir)
  return new Corestore(dir)
}
after(() => { for (const d of _tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} } })

function fakeSwarm () {
  const ee = new EventEmitter()
  ee.left = []
  ee.join = () => ({ flushed: async () => {} })
  ee.leave = (topic) => { ee.left.push(topic) }
  ee.destroy = async () => {}
  return ee
}

// A driver around the engine's IPC loop: feed a method call, await its reply.
function driver () {
  const responses = []
  const read = new EventEmitter()
  const engine = createGroupEngine({
    appId: 'pearpetal', corestore: tmpStore(), createSwarm: fakeSwarm,
    applyOps: applyPetalOp, methods: petalMethods,
  })
  engine.start({ read, write: (buf) => responses.push(JSON.parse(buf.toString())) })
  let nextId = 1
  const call = async (method, args) => {
    const id = nextId++
    read.emit('data', Buffer.from(JSON.stringify({ id, method, args }) + '\n'))
    for (let i = 0; i < 200; i++) {
      const r = responses.find(x => x.id === id)
      if (r) { if (r.error) throw new Error(r.error); return r.result }
      await new Promise(res => setTimeout(res, 10))
    }
    throw new Error('timed out: ' + method)
  }
  return { engine, call }
}

// Someone joined this share: their own signed member row, as partner:join writes it.
async function joined (engine, groupId, displayName = 'Sam') {
  const { signValue } = require('@peerloom/core/records')
  const sodium = require('sodium-universal')
  const publicKey = Buffer.alloc(sodium.crypto_sign_PUBLICKEYBYTES); const secretKey = Buffer.alloc(sodium.crypto_sign_SECRETKEYBYTES)
  sodium.crypto_sign_keypair(publicKey, secretKey)
  const pubkey = publicKey.toString('hex')
  await engine.append(groupId, { type: 'put', key: 'member:' + pubkey, value: signValue({ displayName, pubkey, updatedAt: Date.now() }, secretKey) })
  await engine.bases.get(groupId).update()
}
async function sharedRows (engine, groupId) {
  const base = engine.bases.get(groupId)
  await base.update()
  const out = {}
  for await (const { key, value } of base.view.createReadStream()) out[key.toString()] = value
  return out
}

test('donation reminder: fresh is not due, dismiss marks it shown', async () => {
  const { engine, call } = driver()
  await call('init', {})
  const s1 = await call('donation:status', {})
  assert.equal(s1.due, false) // first use just now, 14 days not elapsed
  assert.equal(s1.shown, false)
  assert.equal(typeof s1.firstUseAt, 'number')
  await call('donation:dismiss', {})
  const s2 = await call('donation:status', {})
  assert.equal(s2.shown, true)
  assert.equal(s2.due, false)
  await engine.close()
})

test('donation reminder: due once 14 days have elapsed, then dismiss stops it', async () => {
  const { engine, call } = driver()
  await call('init', {})
  // Seed a first-use 15 days ago (the nudge triggers at 14). Seeding the localDb
  // row directly stands in for "the app has been in use for two weeks".
  const fifteenDaysAgo = Date.now() - 15 * 24 * 60 * 60 * 1000
  await engine.localDb.put('donateReminder', { firstUseAt: fifteenDaysAgo, shown: false })

  const due = await call('donation:status', {})
  assert.equal(due.due, true) // 14 days elapsed and not yet shown -> due
  assert.equal(due.shown, false)
  assert.equal(due.firstUseAt, fifteenDaysAgo) // existing first-use is preserved, not reset

  // The UI marks it shown the moment it surfaces, so it never nags twice.
  await call('donation:dismiss', {})
  const after = await call('donation:status', {})
  assert.equal(after.shown, true)
  assert.equal(after.due, false)
  await engine.close()
})

// A 1x1 transparent PNG / GIF as base64 data URLs (enough to exercise the blob path).
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const GIF = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

test('profile: set + get round-trips name and a blob-stored avatar', async () => {
  const { engine, call } = driver()
  await call('init', {})
  const set = await call('profile:set', { displayName: '  Ada  ', avatar: PNG })
  assert.equal(set.displayName, 'Ada') // trimmed
  assert.ok(set.avatar && set.avatar.startsWith('data:image/'))
  const got = await call('profile:get', {})
  assert.equal(got.displayName, 'Ada')
  assert.ok(got.avatar && got.avatar.startsWith('data:image/')) // resolved back from the blob store
  await engine.close()
})

test('profile: a GIF avatar keeps its type (animated avatars survive)', async () => {
  const { engine, call } = driver()
  await call('init', {})
  const set = await call('profile:set', { displayName: 'Bea', avatar: GIF })
  assert.ok(set.avatar.startsWith('data:image/gif'))
  // name-only edit preserves the avatar (no re-append needed)
  const after = await call('profile:set', { displayName: 'Bea B' })
  assert.ok(after.avatar && after.avatar.startsWith('data:image/gif'))
  await engine.close()
})

test('profile: name + avatar are projected into the share:meta claim', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  await call('profile:set', { displayName: 'Ada', avatar: PNG })
  const { groupId } = await call('share:create', { scope: 'phase' })
  const base = engine.bases.get(groupId)
  await base.update()
  const meta = (await base.view.get('share:meta'))?.value
  assert.equal(meta.displayName, 'Ada')
  assert.ok(meta.avatarBlob && meta.avatarBlob.key && meta.avatarBlob.id) // id is a hyperblobs id object
  assert.equal(typeof meta.avatarHash, 'string')
  assert.equal(meta.avatarType, 'image/png')
  assert.ok(meta.ownerPubkey) // owner recorded -> owner-write-only still holds
  await engine.close()
})

test('profile: clearing the avatar removes the pointer', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('profile:set', { displayName: 'Ada', avatar: PNG })
  const cleared = await call('profile:set', { displayName: 'Ada', avatar: null })
  assert.equal(cleared.avatar, undefined)
  await engine.close()
})

test('profile: an oversized avatar is rejected', async () => {
  const { engine, call } = driver()
  await call('init', {})
  const big = 'data:image/png;base64,' + 'A'.repeat(3 * 1024 * 1024) // ~2.25MB decoded, over the 2MB cap
  await assert.rejects(() => call('profile:set', { displayName: 'Ada', avatar: big }))
  await engine.close()
})

// period:log records the span AND stamps bleeding flow across it, so the calendar
// and dial (which key off logged flow) actually reflect an added period.
test('period:log stamps bleeding flow across the span and records the span', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const start = addDays(todayIso(), -30)
  const end = addDays(todayIso(), -26) // a 5-day period, fully in the past
  const r = await call('period:log', { start, end })
  assert.equal(r.marked, 5)
  const byDate = Object.fromEntries((await call('day:getAll', {})).map(d => [d.date, d]))
  for (let i = 0; i < 5; i++) assert.equal(byDate[addDays(start, i)]?.flow, 'medium', 'day ' + i + ' should be logged as flow')
  const periods = await call('period:getAll', {})
  assert.ok(periods.find(p => p.start === start && p.end === end), 'explicit span row recorded')
  // and the logged bleeding anchors the cycle -> prediction now knows the cycle
  assert.equal((await call('cycle:prediction', {})).known, true)
  await engine.close()
})

test('period:log preserves a day that already has a chosen flow', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const start = addDays(todayIso(), -20)
  const heavyDay = addDays(start, 1)
  await call('day:set', { date: heavyDay, flow: 'heavy' }) // user already picked an intensity
  const r = await call('period:log', { start, end: addDays(start, 4) })
  assert.equal(r.marked, 4) // 5-day span minus the pre-set heavy day
  const byDate = Object.fromEntries((await call('day:getAll', {})).map(d => [d.date, d]))
  assert.equal(byDate[heavyDay].flow, 'heavy') // not clobbered
  assert.equal(byDate[start].flow, 'medium')
  await engine.close()
})

// The day sheet's "Remove this day" leans on both halves of this: the row leaves
// day:getAll and day:get, and a day with nothing on it has no row to delete, which
// is why the button only appears once something is logged.
test('day:delete removes the day from the log, and an unlogged day has nothing to delete', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const date = addDays(todayIso(), -3)
  await call('day:set', { date, flow: 'light', symptoms: ['cramps'], notes: 'sore' })
  assert.equal((await call('day:get', { date })).flow, 'light')

  await call('day:delete', { date })
  assert.equal(await call('day:get', { date }), null)
  assert.equal((await call('day:getAll', {})).find(d => d.date === date), undefined)

  await assert.rejects(() => call('day:delete', { date: addDays(todayIso(), -9) }), /day not found/)
  // and it can be logged again afterwards - the tombstone is not a permanent block
  await call('day:set', { date, flow: 'heavy' })
  assert.equal((await call('day:get', { date })).flow, 'heavy')
  await engine.close()
})

test('notifications: defaults are opt-out (disabled) with categories on', async () => {
  const { engine, call } = driver()
  await call('init', {})
  const n = await call('notifications:get', {})
  assert.equal(n.enabled, false)
  assert.equal(n.discreet, false)
  assert.equal(n.period, true)
  assert.equal(n.fertility, true)
  assert.equal(n.time, '09:00')
  await engine.close()
})

test('notifications:set persists + validates, get reflects it', async () => {
  const { engine, call } = driver()
  await call('init', {})
  const saved = await call('notifications:set', { enabled: true, discreet: true, period: false, time: '7:05' })
  assert.equal(saved.enabled, true)
  assert.equal(saved.discreet, true)
  assert.equal(saved.period, false)
  assert.equal(saved.time, '07:05') // normalized to 2-digit hour
  await call('notifications:set', { time: 'garbage' }) // rejected, keeps prior
  assert.equal((await call('notifications:get', {})).time, '07:05')
  await engine.close()
})

test('notifications:schedule: empty when disabled; events once enabled + history', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  // Three tight ~28-day past periods -> a trustworthy projection.
  for (const back of [84, 56, 28]) {
    const start = addDays(todayIso(), -back)
    await call('period:log', { start, end: addDays(start, 4) })
  }
  // Disabled -> nothing scheduled even with history.
  assert.deepEqual((await call('notifications:schedule', {})).events, [])
  // Enabled -> future cycle events appear.
  await call('notifications:set', { enabled: true })
  const sched = await call('notifications:schedule', {})
  assert.equal(sched.enabled, true)
  assert.ok(sched.events.length > 0)
  assert.ok(sched.events.every((e) => e.dateIso >= todayIso()))
  assert.ok(sched.events.some((e) => e.category === 'period-due'))
  await engine.close()
})

test('network:get defaults the relay ON; network:set persists and updates the live cache', async () => {
  const { engine, call } = driver()
  await call('init', {})
  const relay = require('../src/relay')

  // Opt-OUT, not opt-in: a user who never opens this setting still connects on
  // a network that cannot hole-punch.
  const fresh = await call('network:get', {})
  assert.equal(fresh.useRelay, true)
  assert.equal(fresh.relayConfigured, true)
  assert.equal(fresh.relayKey, relay.RELAY_PUBLIC_KEY_Z)

  const off = await call('network:set', { useRelay: false })
  assert.equal(off.useRelay, false)
  assert.equal((await call('network:get', {})).useRelay, false)
  // The swarm's relayThrough hook reads this cache synchronously per dial, so
  // the toggle has to take effect without a reconnect.
  assert.equal(relay.useRelayCached(), false)

  await call('network:set', { useRelay: true })
  assert.equal(relay.useRelayCached(), true)

  // An empty patch leaves the stored value alone rather than resetting it.
  await call('network:set', { useRelay: false })
  assert.equal((await call('network:set', {})).useRelay, false)
  await engine.close()
})

test('network:stats reports the client-side counters and degrades on a bare swarm', async () => {
  const { engine, call } = driver()
  await call('init', {})
  const relay = require('../src/relay')
  relay._resetStats()

  // The test swarm is a plain EventEmitter with no dht and no stats, standing in
  // for "the engine is up but nothing has connected". Every hyperdht-sourced
  // field must come back null rather than throwing.
  const s = await call('network:stats', {})
  assert.equal(s.connections, 0)
  assert.equal(s.relaying, null)
  assert.equal(s.punches, null)
  assert.equal(s.connects, null)
  assert.equal(s.randomizedNat, false)
  assert.equal(s.relayConfigured, true)
  assert.deepEqual(s.policy, { dials: 0, direct: 0, offered: 0, suppressed: 0 })

  // Our own counters are the half hyperdht does not keep, so they must survive
  // the trip through IPC.
  relay.decideRelay({ force: true, randomized: false, useRelay: true, relayKey: relay.RELAY_PUBLIC_KEY })
  assert.equal((await call('network:stats', {})).policy.offered, 1)
  await engine.close()
})

test('share:connected: false for a fresh share (no peer) and an unknown group', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const { groupId } = await call('share:create', { scope: 'phase' })
  assert.deepEqual(await call('share:connected', { groupId }), { connected: false })
  assert.deepEqual(await call('share:connected', { groupId: 'nope' }), { connected: false })
  await engine.close()
})

test('share:list includes an empty joiners list until someone joins', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const { groupId } = await call('share:create', { scope: 'phase' })
  const row = (await call('share:list', {})).find((s) => s.groupId === groupId)
  assert.ok(row)
  assert.deepEqual(row.joiners, [])
  assert.equal(row.revoked, false)
  await engine.close()
})

// share:revoke SOFT-CLOSES: writes the tombstone into the owner-signed share:meta
// and flags the membership, but KEEPS the base (so the partner can still learn it
// ended). share:remove is the hard teardown.
test('share:revoke soft-closes: meta tombstoned, base kept, no more projection; share:remove destroys', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  // enough history that a projection exists to (not) push
  for (const back of [56, 28]) { const start = addDays(todayIso(), -back); await call('period:log', { start, end: addDays(start, 4) }) }
  const { groupId } = await call('share:create', { scope: 'fertility' })
  await joined(engine, groupId)

  const r = await call('share:revoke', { groupId })
  assert.equal(r.revoked, true)
  assert.equal(r.removed, false)
  // share:list still shows it, now flagged revoked with a timestamp.
  const listed = (await call('share:list', {})).find((s) => s.groupId === groupId)
  assert.ok(listed, 'revoked share still listed (base kept alive)')
  assert.equal(listed.revoked, true)
  assert.ok(typeof listed.revokedAt === 'number' && listed.revokedAt > 0)

  // Idempotent.
  assert.equal((await call('share:revoke', { groupId })).already, true)

  // A later log change must NOT resurrect/re-project the revoked share (refreshShares
  // skips it) - the share stays revoked.
  const day = addDays(todayIso(), -1)
  await call('day:set', { date: day, flow: 'medium' })
  const stillRevoked = (await call('share:list', {})).find((s) => s.groupId === groupId)
  assert.equal(stillRevoked.revoked, true, 'a log change does not un-revoke the share')

  // Remove permanently: base is destroyed + membership forgotten.
  await call('share:remove', { groupId })
  assert.equal((await call('share:list', {})).find((s) => s.groupId === groupId), undefined)
  await engine.close()
})

// The notes switch belongs to the full scope alone. A narrower share that recorded
// notes:true would claim a consent its projection never acts on, and the record and
// the wire must not disagree about what was consented to.
test('the notes switch is refused on anything but a full share, at create and after', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})

  await assert.rejects(() => call('share:create', { scope: 'phase', notes: true }), /full share/)
  await assert.rejects(() => call('share:create', { scope: 'fertility', notes: true }), /full share/)

  const fertility = await call('share:create', { scope: 'fertility' })
  await assert.rejects(() => call('share:setNotes', { groupId: fertility.groupId, notes: true }), /full share/)
  await assert.rejects(() => call('share:setNotes', { groupId: 'nope', notes: true }), /share not found/)

  // Full: off by default, on when asked for, and share:list reports it either way.
  const full = await call('share:create', { scope: 'full' })
  assert.equal(full.notes, false, 'off unless asked for')
  assert.equal((await call('share:list', {})).find((x) => x.groupId === full.groupId).notes, false)
  await call('share:setNotes', { groupId: full.groupId, notes: true })
  assert.equal((await call('share:list', {})).find((x) => x.groupId === full.groupId).notes, true)

  // A share that has ended does not quietly start sending notes again.
  await joined(engine, full.groupId)
  await call('share:revoke', { groupId: full.groupId })
  await assert.rejects(() => call('share:setNotes', { groupId: full.groupId, notes: true }), /has ended/)
  await engine.close()
})

// The owner's mark on a day must match what a partner can actually read: a note,
// inside the window, while a live Full share has notes on. Nothing otherwise.
test('share:notedDates lists only the days a partner can read notes on', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const today = todayIso()
  const old = addDays(today, -30)
  await call('day:set', { date: today, notes: 'in the window' })
  await call('day:set', { date: addDays(today, -1), symptoms: ['cramps'] }) // no note
  await call('day:set', { date: old, notes: 'too old to send' })

  assert.deepEqual((await call('share:notedDates', {})).dates, [], 'no share, no mark')
  const full = await call('share:create', { scope: 'full' })
  const off = await call('share:notedDates', {})
  assert.equal(off.notesOn, false)
  assert.deepEqual(off.dates, [], 'a full share with notes off sends none')
  assert.equal(off.windowStart, addDays(today, -21))

  await call('share:setNotes', { groupId: full.groupId, notes: true })
  const on = await call('share:notedDates', {})
  assert.equal(on.notesOn, true)
  assert.deepEqual(on.dates, [today], 'only the noted day inside the window')

  await call('share:setNotes', { groupId: full.groupId, notes: false })
  assert.deepEqual((await call('share:notedDates', {})).dates, [], 'switching off clears the mark')

  await call('share:setNotes', { groupId: full.groupId, notes: true })
  await call('share:revoke', { groupId: full.groupId })
  assert.deepEqual((await call('share:notedDates', {})).dates, [], 'an ended share marks nothing')
  await engine.close()
})

test('share:revoke is idempotent: revoking an already-gone share is ok, not an error', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const { groupId } = await call('share:create', { scope: 'phase' })
  assert.equal((await call('share:revoke', { groupId })).ok, true)
  // A second revoke (double-fire / reload race) must not throw "share not found".
  const again = await call('share:revoke', { groupId })
  assert.equal(again.ok, true)
  assert.equal(again.already, true)
  await engine.close()
})

test('member:publish is a no-op when this device has joined no shares', async () => {
  const { engine, call } = driver()
  await call('init', {})
  const r = await call('member:publish', {})
  assert.equal(r.published, 0)
  await engine.close()
})

test('period:log with no end marks through today (ongoing period)', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const start = addDays(todayIso(), -2)
  const r = await call('period:log', { start })
  assert.equal(r.marked, 3) // start, start+1, today
  const byDate = Object.fromEntries((await call('day:getAll', {})).map(d => [d.date, d]))
  assert.equal(byDate[todayIso()]?.flow, 'medium')
  const span = (await call('period:getAll', {})).find(p => p.start === start)
  assert.equal(span.end, null) // ongoing
  await engine.close()
})

// An ONGOING period (no end) fills through today, but never further than a period
// actually lasts. Onboarding asks "when did your last period start?" as a
// historical anchor; answering "10 days ago" used to stamp 11 straight days of
// medium flow and leave the dial reading "Menstrual - day 11".
test('period:log with no end does not fill past the average period length', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const start = addDays(todayIso(), -10)
  const r = await call('period:log', { start })
  assert.equal(r.marked, 5) // the default 5-day period, not 11 days
  const days = (await call('day:getAll', {})).filter((d) => d.flow === 'medium').map((d) => d.date).sort()
  assert.equal(days[0], start)
  assert.equal(days.at(-1), addDays(start, 4))
  const byDate = Object.fromEntries((await call('day:getAll', {})).map((d) => [d.date, d]))
  assert.equal(byDate[todayIso()], undefined) // today is NOT marked as bleeding
  const span = (await call('period:getAll', {})).find((p) => p.start === start)
  assert.equal(span.end, null) // the end stays honestly unknown
  await engine.close()
})

test('period:log with no end respects a custom average period length', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  await call('prefs:set', { avgPeriodLength: 7 })
  const start = addDays(todayIso(), -10)
  const r = await call('period:log', { start })
  assert.equal(r.marked, 7)
  await engine.close()
})

test('a recent ongoing period still fills only up to today', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const start = addDays(todayIso(), -2)
  const r = await call('period:log', { start })
  assert.equal(r.marked, 3) // start, start+1, today - unchanged
  await engine.close()
})

// --- Apple Health / Health Connect import (proposals/2026-07-30-health-import.md)
// The merge rules are unit-tested pure in healthImport.test.js; these run them
// through the real engine to prove they actually land in the private base.

test('health:import writes gaps into the log and records provenance per field', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const d1 = addDays(todayIso(), -3)
  const d2 = addDays(todayIso(), -2)
  const r = await call('health:import', {
    source: 'healthkit',
    samples: [{ date: d1, bbt: 36.4 }, { date: d2, flow: 'light', bbt: 36.6 }],
  })
  assert.equal(r.written, 2)
  assert.equal(r.added, 3) // two temperatures and one flow
  const byDate = Object.fromEntries((await call('day:getAll', {})).map((d) => [d.date, d]))
  assert.equal(byDate[d1].bbt, 36.4)
  assert.deepEqual(byDate[d1].sources, { bbt: 'healthkit' })
  assert.equal(byDate[d2].flow, 'light')
  assert.deepEqual(byDate[d2].sources, { flow: 'healthkit', bbt: 'healthkit' })
  await engine.close()
})

test('health:import never overwrites a value the user typed', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const d = addDays(todayIso(), -3)
  await call('day:set', { date: d, flow: 'heavy' })          // typed by hand
  const r = await call('health:import', { source: 'healthkit', samples: [{ date: d, flow: 'light', bbt: 36.5 }] })
  assert.equal(r.keptManual, 1)
  const row = await call('day:get', { date: d })
  assert.equal(row.flow, 'heavy')                             // untouched
  assert.equal(row.bbt, 36.5)                                 // the empty slot filled
  assert.deepEqual(row.sources, { bbt: 'healthkit' })          // and only that is marked imported
  await engine.close()
})

test('health:import is idempotent: the same range twice adds nothing', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const d = addDays(todayIso(), -3)
  const samples = [{ date: d, bbt: 36.4 }]
  await call('health:import', { source: 'healthconnect', samples })
  const second = await call('health:import', { source: 'healthconnect', samples })
  assert.equal(second.written, 0)
  assert.equal(second.unchanged, 1)
  assert.equal((await call('day:getAll', {})).length, 1) // one row, not two
  await engine.close()
})

test('health:import refuses an unknown source', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  await assert.rejects(() => call('health:import', { source: 'fitbit', samples: [] }), /source must be/)
  await engine.close()
})

test('an imported BBT feeds the prediction like any other', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const start = addDays(todayIso(), -20)
  await call('period:log', { start, end: addDays(start, 4) })
  // A low-phase baseline then a sustained rise, all from the platform.
  const samples = []
  for (let i = 6; i < 14; i++) samples.push({ date: addDays(start, i), bbt: i < 12 ? 36.3 : 36.6 })
  await call('health:import', { source: 'healthkit', samples })
  const pred = await call('cycle:prediction', {})
  assert.equal(pred.known, true)
  assert.equal(pred.ovulationSource, 'bbt') // the import moved the prediction off calendar
  await engine.close()
})

// --- file import (DECISIONS.md 2026-07-30: files are the primary path) -------

test('health:importFile parses an Apple Health export and merges it', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const d = addDays(todayIso(), -4)
  const xml = `<HealthData>
 <Record type="HKQuantityTypeIdentifierBasalBodyTemperature" unit="degC" startDate="${d} 07:00:00 +0000" value="36.42"/>
 <Record type="HKCategoryTypeIdentifierMenstrualFlow" startDate="${d} 00:00:00 +0000" value="HKCategoryValueMenstrualFlowHeavy"/>
</HealthData>`
  const r = await call('health:importFile', { text: xml })
  assert.equal(r.format, 'apple-health')
  assert.equal(r.read, 2)
  assert.equal(r.added, 2)
  const row = await call('day:get', { date: d })
  assert.equal(row.bbt, 36.42)
  assert.equal(row.flow, 'heavy')
  assert.deepEqual(row.sources, { bbt: 'file', flow: 'file' })
  await engine.close()
})

test('health:importFile takes a CSV and converts Fahrenheit on the way in', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const d = addDays(todayIso(), -3)
  const r = await call('health:importFile', { text: `date,temp,unit\n${d},97.7,F\n` })
  assert.equal(r.format, 'csv')
  const row = await call('day:get', { date: d })
  assert.ok(Math.abs(row.bbt - 36.5) < 0.01)
  await engine.close()
})

test('health:importFile leaves a hand-typed value alone', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const d = addDays(todayIso(), -3)
  await call('day:set', { date: d, flow: 'light' })
  const r = await call('health:importFile', { text: `date,flow,temp\n${d},heavy,36.4\n` })
  assert.equal(r.keptManual, 1)
  const row = await call('day:get', { date: d })
  assert.equal(row.flow, 'light')   // untouched
  assert.equal(row.bbt, 36.4)       // the gap filled
  await engine.close()
})

test('health:importFile refuses a file it does not recognise, and an empty one', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const r = await call('health:importFile', { text: 'this is not a health export' })
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'unrecognised')
  await assert.rejects(() => call('health:importFile', { text: '   ' }), /no file contents/)
  await engine.close()
})

// --- boot path (the blank-screen fix) ---------------------------------------
// App.jsx renders nothing at all - no screen, no bottom nav - until cycle:status
// comes back, so this one call decides whether the app is usable. It used to be
// followed by partner:list to tell a viewer from a fresh install, and that does
// base.update() per shared base, which waits on a peer. A viewer whose partner
// was offline sat on a blank screen forever. The count moved here, where it is a
// plain localDb read.
test('cycle:status carries the partner count without touching any base', async () => {
  const { engine, call } = driver()
  await call('init', {})
  const s0 = await call('cycle:status', {})
  assert.equal(s0.hasBase, false)
  assert.equal(s0.partners, 0, 'a fresh install has no partners -> the UI shows onboarding')

  // The membership rows partner:join leaves behind, seeded directly. Crucially
  // NO base is mounted for either, which is the whole point: the boot decision
  // must not depend on a base being open, replicated or reachable.
  await engine.localDb.put('groups:joined:aaa', { groupId: 'aaa', groupKey: 'k1', kind: 'shared-in' })
  await engine.localDb.put('groups:joined:bbb', { groupId: 'bbb', groupKey: 'k2', kind: 'shared-in' })

  const s1 = await call('cycle:status', {})
  assert.equal(s1.partners, 2, 'viewer -> the UI boots straight into the partner list')
  assert.equal(s1.hasBase, false, 'a viewer with shares still has no private base of its own')
  await engine.close()
})

test('cycle:status counts only shared-in groups, not the private base', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const s = await call('cycle:status', {})
  assert.equal(s.hasBase, true)
  assert.equal(s.partners, 0, 'a private base of your own is not a partner share')
  await engine.close()
})

test('share:revoke tombstone is not overwritten by profile:set or day:set', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const { groupId } = await call('share:create', { scope: 'phase' })
  await joined(engine, groupId)
  await call('share:revoke', { groupId })
  await call('profile:set', { displayName: 'Updated Name' })
  await call('day:set', { date: todayIso(), flow: 'medium' })
  const base = engine.bases.get(groupId)
  await base.update()
  const meta = (await base.view.get('share:meta'))?.value
  assert.equal(meta?.revoked, true, 'revoked tombstone stays intact')
  await engine.close()
})

test('writeProjection refreshes phase:current.updatedAt on a new day even when phase and dayOfCycle match', async () => {
  const { signValue } = require('@peerloom/core/records')
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const { groupId } = await call('share:create', { scope: 'phase' })
  const base = engine.bases.get(groupId)
  await base.update()
  const before = (await base.view.get('phase:current'))?.value
  // Backdate phase:current to 28 days ago with identical phase and dayOfCycle.
  const oldTs = Date.now() - 28 * 86400_000
  const stale = signValue({ phase: before.phase, dayOfCycle: before.dayOfCycle, pubkey: before.pubkey, updatedAt: oldTs }, engine.identity.secretKey)
  await engine.append(groupId, { type: 'put', key: 'phase:current', value: stale })
  await base.update()
  // Trigger refreshShares via a day edit that keeps phase/dayOfCycle unchanged.
  await call('day:set', { date: addDays(todayIso(), -2), notes: 'ping' })
  await base.update()
  const after = (await base.view.get('phase:current'))?.value
  assert.ok(after.updatedAt > oldTs, 'phase:current.updatedAt was refreshed to today')
  await engine.close()
})

test('a late period is sent as the plain day count and date, without fertile dates', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  for (const back of [89, 61, 33]) { const start = addDays(todayIso(), -back); await call('period:log', { start, end: addDays(start, 4) }) }
  const { groupId } = await call('share:create', { scope: 'fertility' })
  const base = engine.bases.get(groupId)
  await base.update()
  const phase = (await base.view.get('phase:current')).value
  const predict = (await base.view.get('predict:current')).value
  assert.equal(phase.dayOfCycle, 34)
  assert.equal(phase.phase, 'luteal')
  assert.equal(predict.nextPeriodStart, addDays(todayIso(), -5))
  assert.equal(predict.fertileStart, null)
  assert.equal(predict.fertileEnd, null)
  assert.equal(predict.ovulationEst, null)
  await engine.close()
})

// --- what a share sends, and how it ends --------------------------------------

const live = (rows) => Object.entries(rows).filter(([k, v]) => k.startsWith('summary:') && !v.blank).map(([, v]) => v.date).sort()
// Two periods of 28 days apart, the last one started `back` days ago.
async function history (call, back) {
  for (const b of [back + 28, back]) { const start = addDays(todayIso(), -b); await call('period:log', { start, end: addDays(start, 4) }) }
}

test('a phase share never names the fertile phase; the wider ones do', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  for (const [back, name] of [[11, 'follicular'], [13, 'follicular'], [15, 'luteal']]) {
    await history(call, back)
    const phase = await call('share:create', { scope: 'phase' })
    const fertility = await call('share:create', { scope: 'fertility' })
    assert.equal((await sharedRows(engine, fertility.groupId))['phase:current'].phase, 'fertile', 'day ' + (back + 1))
    const rows = await sharedRows(engine, phase.groupId)
    assert.equal(rows['phase:current'].phase, name, 'day ' + (back + 1))
    assert.equal(rows['predict:current'].fertileStart ?? null, null)
    assert.equal(rows['phase:current'].tz, -new Date().getTimezoneOffset() || 0)
    for (const p of await call('period:getAll', {})) await call('period:delete', { start: p.start })
    for (const d of await call('day:getAll', {})) await call('day:delete', { date: d.date })
  }
  await engine.close()
})

test('on birth control no fertile days are sent, and they come back when it is off', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  await history(call, 13)
  const { groupId } = await call('share:create', { scope: 'full' })
  assert.ok((await sharedRows(engine, groupId))['predict:current'].fertileStart)
  await call('prefs:set', { birthControl: true })
  let rows = await sharedRows(engine, groupId)
  assert.equal(rows['phase:current'].phase, 'follicular')
  for (const f of ['fertileStart', 'fertileEnd', 'ovulationEst']) assert.equal(rows['predict:current'][f], null)
  assert.ok(rows['predict:current'].nextPeriodStart)
  await call('prefs:set', { birthControl: false })
  rows = await sharedRows(engine, groupId)
  assert.equal(rows['phase:current'].phase, 'fertile')
  assert.ok(rows['predict:current'].fertileStart)
  await engine.close()
})

test('pregnancy mode sends "Paused" and nothing else, and leaving it sends the cycle again', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  await history(call, 13)
  await call('day:set', { date: todayIso(), symptoms: ['cramps'], notes: 'Hi' })
  const { groupId } = await call('share:create', { scope: 'full', notes: true })
  assert.ok(live(await sharedRows(engine, groupId)).length)
  await call('prefs:set', { goal: 'pregnant', pregnancy: { lmp: addDays(todayIso(), -40) } })
  let rows = await sharedRows(engine, groupId)
  assert.equal(rows['phase:current'].phase, 'Paused')
  assert.equal(rows['phase:current'].dayOfCycle, null)
  assert.equal(rows['predict:current'].nextPeriodStart, null)
  assert.deepEqual(live(rows), [])
  assert.doesNotMatch(JSON.stringify(rows), /pregnan|"note":/i)
  assert.equal((await call('share:list', {}))[0].paused, true)
  await call('day:set', { date: todayIso(), notes: 'Still not sent' }) // an edit does not wake it
  assert.deepEqual(live(await sharedRows(engine, groupId)), [])
  // Nor does a backup from before it.
  await call('import:data', { data: { app: 'pearpetal', version: 1, days: [], periods: [], prefs: { goal: 'track', avgCycleLength: 30 } } })
  assert.equal((await call('prefs:get', {})).avgCycleLength, 30)
  assert.equal((await sharedRows(engine, groupId))['phase:current'].phase, 'Paused')
  await call('prefs:set', { avgCycleLength: 28 })
  await call('prefs:set', { goal: 'track', pregnancy: null })
  rows = await sharedRows(engine, groupId)
  assert.equal(rows['phase:current'].phase, 'fertile')
  assert.ok(live(rows).includes(todayIso()))
  await engine.close()
})

test('days older than three weeks leave a full share', async () => {
  const { signValue } = require('@peerloom/core/records')
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const { groupId } = await call('share:create', { scope: 'full' })
  // Sent when it was recent.
  const old = addDays(todayIso(), -30); const edge = addDays(todayIso(), -21)
  await call('day:set', { date: edge, symptoms: ['cramps'] })
  const value = signValue({ date: old, flow: true, symptomTags: ['cramps'], note: 'Old', pubkey: engine.identity.publicKey.toString('hex'), updatedAt: Date.now() - 30 * 86400000 }, engine.identity.secretKey)
  await engine.append(groupId, { type: 'put', key: 'summary:' + old.replace(/-/g, ''), value })
  assert.deepEqual(live(await sharedRows(engine, groupId)), [old, edge])
  await call('day:set', { date: todayIso(), symptoms: ['fatigue'] })
  const rows = await sharedRows(engine, groupId)
  assert.deepEqual(live(rows), [edge, todayIso()])
  assert.equal(rows['summary:' + old.replace(/-/g, '')].note, undefined)
  await engine.close()
})

test('ending a share nobody joined removes it at once', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const { groupId } = await call('share:create', { scope: 'full' })
  const r = await call('share:revoke', { groupId })
  assert.equal(r.removed, true)
  assert.deepEqual(await call('share:list', {}), [])
  assert.equal(engine.bases.get(groupId), undefined)
  await engine.close()
})

test('an ended share holds nothing but the ending, takes nobody in, and goes after 30 days', async () => {
  const { mintAddWriter } = require('../src/admission')
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  await history(call, 13)
  await call('day:set', { date: todayIso(), symptoms: ['cramps'], notes: 'Hi' })
  const { groupId } = await call('share:create', { scope: 'full', notes: true })
  await joined(engine, groupId)
  const mint = () => mintAddWriter('ab'.repeat(32), { base: engine.bases.get(groupId), groupId, identity: engine.identity })
  assert.ok(await mint())
  await call('share:revoke', { groupId })
  const rows = await sharedRows(engine, groupId)
  assert.equal(rows['share:meta'].revoked, true)
  assert.equal(rows['phase:current'].phase, 'No longer shared')
  assert.equal(rows['phase:current'].dayOfCycle, null)
  assert.equal(rows['predict:current'].nextPeriodStart, null)
  assert.equal(rows['predict:current'].fertileStart ?? null, null)
  assert.deepEqual(live(rows), [])
  assert.equal(await mint(), null)
  assert.equal((await call('share:list', {})).length, 1, 'waits for the partner')

  const key = 'groups:joined:' + groupId
  const rec = (await engine.localDb.get(key)).value
  await engine.localDb.put(key, { ...rec, revokedAt: Date.now() - 31 * 86400000 })
  for (let i = 0; i < 100 && (await call('share:list', {})).length; i++) await new Promise((resolve) => setTimeout(resolve, 100))
  assert.deepEqual(await call('share:list', {}), [])
  await engine.close()
})

test('a share can be made again without the notes, and says who needs the new link', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  await call('day:set', { date: todayIso(), notes: 'Private after all' })
  const old = await call('share:create', { scope: 'full', notes: true })
  await joined(engine, old.groupId, 'Sam')
  const made = await call('share:remake', { groupId: old.groupId, notes: false })
  assert.notEqual(made.inviteKey, old.inviteKey)
  const list = await call('share:list', {})
  const now = list.find((s) => s.groupId === made.groupId)
  assert.equal(now.notes, false)
  assert.equal(now.scope, 'full')
  assert.deepEqual(now.replaces, { names: ['Sam'], makerGone: false })
  assert.equal(list.find((s) => s.groupId === old.groupId).revoked, true)
  assert.doesNotMatch(JSON.stringify(await sharedRows(engine, made.groupId)), /Private after all/)
  await engine.close()
})

test('partner:join rejects invalid share codes in plain words', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const made = await call('share:create', { scope: 'phase' })
  for (const bad of ['not-a-code', made.inviteKey.slice(0, 20), 'eyJhIjoxfQ', Buffer.from('null').toString('base64url')]) {
    await assert.rejects(() => call('partner:join', { inviteKey: bad }), /This share code is not valid\. Ask your partner for a new one\./)
  }
  await engine.close()
})

test('a share with no period logged sends no phase name instead of follicular', async () => {
  const { engine, call } = driver()
  await call('init', {})
  await call('cycle:create', {})
  const { groupId } = await call('share:create', { scope: 'phase' })
  const rows = await sharedRows(engine, groupId)
  assert.equal(rows['phase:current'].phase, null)
  assert.equal(rows['phase:current'].dayOfCycle, null)
  assert.equal(rows['predict:current'] ?? null, null)
  await engine.close()
})
