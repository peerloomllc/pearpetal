// A newly linked device must get the WHOLE cycle history (device-link 0.2.0,
// DECISIONS 2026-11-29). Before 0.2.0 Autobase fast-forwarded a device that was
// 16 or more entries behind, skipped apply for those entries, and the mirror
// (fed only from apply) never saw them: PearPetal's shape left a new phone with
// 65 of 152 rows. 0.2.0 opens personal bases with fastForward: false and adds
// republishRecordsOnce, which PearPetal runs once with every type it mirrors.
//
// Uses PearPetal's own record registry, mirror and listRecords, with signed
// day/period rows, on two real peers over a local DHT testnet.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const b4a = require('b4a')
const Corestore = require('corestore')
const Hyperbee = require('hyperbee')
const Hypercore = require('hypercore')
const Hyperswarm = require('hyperswarm')
const createTestnet = require('@hyperswarm/testnet')
const Autobase = require('autobase')
const { createDeviceLink } = require('@peerloom/device-link/personal')
const { generateKeypair } = require('@peerloom/core/identity')
const { signValue } = require('@peerloom/core/records')
const { makeKeystore, makeRecords, makeMirror, listRecords, REPUBLISH_TYPES, republishOnce } = require('../src/deviceLink')

// device-link must use this same Autobase copy, or the patch below counts nothing.
assert.equal(require.resolve('autobase', { paths: [path.dirname(require.resolve('@peerloom/device-link/personal'))] }), require.resolve('autobase'))
assert.equal(require('autobase/package.json').version, '7.28.1', 'autobase pinned to 7.28.1')

// Count fast-forwards per base.
const forwarded = new Map()
const origFF = Autobase.prototype._applyFastForward
Autobase.prototype._applyFastForward = function (...args) {
  const k = this.key ? b4a.toString(this.key, 'hex') : '?'
  forwarded.set(k, (forwarded.get(k) || 0) + 1)
  return origFF.apply(this, args)
}
const ffCount = (dl) => forwarded.get(b4a.toString(dl.personalBase.key, 'hex')) || 0

const _tmpDirs = []
test.after(() => { for (const d of _tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} } })

async function peer (bootstrap) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pearpetal-link-'))
  _tmpDirs.push(dir)
  const store = new Corestore(path.join(dir, 'store')); await store.ready()
  const swarm = new Hyperswarm({ bootstrap })
  swarm.on('connection', (conn) => store.replicate(conn))
  const localDb = new Hyperbee(new Hypercore(path.join(dir, 'db')), { keyEncoding: 'utf-8', valueEncoding: 'json' })
  await localDb.ready()
  return { store, swarm, localDb }
}
async function closePeer (p) {
  await p.swarm.destroy().catch(() => {})
  await p.localDb.close().catch(() => {})
  await p.store.close().catch(() => {})
}

// The same pieces getDeviceLink wires, on a runtime of our own (getDeviceLink is a
// one-per-worklet singleton, so two peers in one process cannot both use it).
function makeDl (p) {
  return createDeviceLink({
    store: p.store,
    swarm: p.swarm,
    localDb: p.localDb,
    keystore: makeKeystore(p.localDb),
    records: makeRecords(),
    mirror: makeMirror(p.localDb),
    listRecords: () => listRecords(p.localDb),
    platform: '',
  })
}

async function waitFor (fn, ms = 30000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    try { if (await fn()) return true } catch {}
    await new Promise((r) => setTimeout(r, 100))
  }
  return false
}

async function pair (dlA, dlB) {
  const link = await dlA.startPairing()
  let timer
  const timeout = new Promise((_, r) => { timer = setTimeout(() => r(new Error('pair timeout')), 25000) })
  const res = await Promise.race([
    dlB.consumePairLink({ topic: link.topicHex, handshake: link.handshakeHex, identity: link.identityHex, expiresMs: link.expiresAt }),
    timeout,
  ]).finally(() => clearTimeout(timer))
  assert.equal(res.ok, true, 'pairing resolved')
  assert.equal(await waitFor(() => dlB.personalBase && dlB.personalBase.writable), true, 'B writable')
}

const KP = generateKeypair()
const PUB = b4a.toString(KP.publicKey, 'hex')
let clock = Date.now() - 10 * 24 * 3600 * 1000
const sign = (v) => signValue({ ...v, pubkey: PUB, updatedAt: clock++ }, KP.secretKey)
const ymd = (i) => { const d = new Date(Date.UTC(2026, 0, 1) + i * 86400000); return d.toISOString().slice(0, 10).replace(/-/g, '') }

// About 200 days of history the way privateStore.put writes it: 170 day rows, 20
// of them rewritten and 10 deleted (tombstone puts), 12 periods (2 deleted), plus
// the profile and prefs. 220+ appends.
async function writeHistory (dl) {
  const put = (type, key, value) => dl.personalBase.append({ op: 'put', type, key, value })
  await put('identityProfile', 'identityProfile', { displayName: 'Sam', updatedAt: clock++ })
  await put('ownerPrefs', 'ownerPrefs', { avgCycleLength: 29, goal: 'track', updatedAt: clock++ })
  for (let i = 0; i < 170; i++) await put('day', 'day:' + ymd(i), sign({ date: ymd(i), flow: 'light', createdBy: PUB, createdAt: clock }))
  for (let i = 0; i < 20; i++) await put('day', 'day:' + ymd(i), sign({ date: ymd(i), flow: 'heavy', notes: 'edited', createdBy: PUB, createdAt: clock }))
  for (let i = 150; i < 160; i++) await put('day', 'day:' + ymd(i), sign({ date: ymd(i), createdBy: PUB, createdAt: clock, deleted: true }))
  for (let i = 0; i < 12; i++) await put('period', 'period:' + ymd(i * 28), sign({ start: ymd(i * 28), end: ymd(i * 28 + 4), createdBy: PUB, createdAt: clock }))
  for (let i = 10; i < 12; i++) await put('period', 'period:' + ymd(i * 28), sign({ start: ymd(i * 28), createdBy: PUB, createdAt: clock, deleted: true }))
  await put('ownerPrefs', 'ownerPrefs', { avgCycleLength: 30, goal: 'track', updatedAt: clock++ })
  await dl.personalBase.update()
}

async function snapshot (localDb) {
  const out = {}
  for (const r of await listRecords(localDb)) out[r.key] = r.value
  return out
}
// Same rows with the same values, whatever the key order.
const sameRows = (a, b) => {
  const ka = Object.keys(a).sort(); const kb = Object.keys(b).sort()
  return JSON.stringify(ka) === JSON.stringify(kb) && ka.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]))
}

test('a device linked to a long cycle history gets every day and period row, the profile and prefs, without a fast-forward', async (t) => {
  const testnet = await createTestnet(3)
  t.after(() => testnet.destroy())
  const A = await peer(testnet.bootstrap)
  const B = await peer(testnet.bootstrap)
  const dlA = makeDl(A); const dlB = makeDl(B)
  t.after(async () => { await dlA.stop().catch(() => {}); await dlB.stop().catch(() => {}); await closePeer(A); await closePeer(B) })
  await dlA.start(); await dlB.start()
  await dlA.enable()

  await writeHistory(dlA)
  const want = await snapshot(A.localDb)
  const dayKeys = Object.keys(want).filter((k) => k.startsWith('day:'))
  const periodKeys = Object.keys(want).filter((k) => k.startsWith('period:'))
  assert.equal(dayKeys.length, 170)
  assert.equal(periodKeys.length, 12)
  assert.equal(want.ownerPrefs.avgCycleLength, 30)
  assert.ok(dlA.personalBase.core.signedLength >= 16, 'enough signed entries to fast-forward: ' + dlA.personalBase.core.signedLength)

  // A updates to 0.2.0 and runs the one-time republish before the link, so the
  // log B replays holds every row twice. Tombstones go too.
  const r = await republishOnce(dlA)
  assert.equal(r.ok, true)
  assert.equal(r.republished, 184, '170 days + 12 periods + profile + prefs')
  await dlA.personalBase.update()
  assert.deepEqual(await snapshot(A.localDb), want, "the republish did not change A's rows")

  await pair(dlA, dlB)

  // One fresh write after linking, so we know B is caught up when it shows.
  await dlA.personalBase.append({ op: 'put', type: 'day', key: 'day:29990101', value: sign({ date: '29990101', flow: 'light', createdBy: PUB, createdAt: clock }) })
  assert.equal(await waitFor(async () => !!(await B.localDb.get('day:29990101').catch(() => null))), true, 'B is caught up with A')
  await new Promise((resolve) => setTimeout(resolve, 1000))
  want['day:29990101'] = (await A.localDb.get('day:29990101')).value

  const got = await snapshot(B.localDb)
  const missing = Object.keys(want).filter((k) => JSON.stringify(got[k]) !== JSON.stringify(want[k]))
  t.diagnostic(`B holds ${Object.keys(got).length}/${Object.keys(want).length}; missing or stale ${missing.length}; B fast-forwards ${ffCount(dlB)}`)
  assert.deepEqual(missing, [], 'B holds the newest value of every row A holds')
  assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort(), 'and nothing else')
  assert.equal(got.identityProfile.displayName, 'Sam')
  assert.equal(got.ownerPrefs.avgCycleLength, 30, 'the newer prefs won')
  assert.equal(got['day:' + ymd(155)].deleted, true, 'a deleted day stays deleted')
  assert.equal(got['day:' + ymd(3)].flow, 'heavy', 'a rewritten day has its newest value')
  assert.equal(ffCount(dlB), 0, 'B applied every entry instead of fast-forwarding')

  // B's own once-only republish runs after it is writable and changes nothing.
  const rb = await republishOnce(dlB)
  assert.equal(rb.ok, true)
  assert.equal(rb.republished, 185)
  assert.equal(await waitFor(async () => { await dlA.personalBase.update(); return sameRows(await snapshot(A.localDb), want) }), true, "B's republish did not change A's rows")
  assert.equal((await republishOnce(dlB)).already, true, 'it runs once per device and base')
})

test('republishOnce asks for exactly the types whose mirror keeps the newest value', async () => {
  assert.deepEqual(REPUBLISH_TYPES, ['day', 'period', 'identityProfile', 'ownerPrefs', 'shareOut', 'shareIn'])
  // They are every type listRecords returns and every type the app registers.
  assert.deepEqual([...REPUBLISH_TYPES].sort(), [...Object.keys(makeRecords()), 'identityProfile'].sort())
  let seen = null
  const r = await republishOnce({ republishRecordsOnce: async (opts) => { seen = opts; return { ok: true, republished: 3 } } })
  assert.deepEqual(seen, { types: REPUBLISH_TYPES })
  assert.deepEqual(r, { ok: true, republished: 3 })
})

test('republishOnce never throws: a rejection, a sync throw or an old device-link all resolve', async () => {
  assert.equal(await republishOnce({ republishRecordsOnce: async () => { throw new Error('boom') } }), null)
  assert.equal(await republishOnce({ republishRecordsOnce: () => { throw new Error('sync boom') } }), null)
  assert.equal(await republishOnce({}), null)
  assert.equal(await republishOnce(null), null)
})

test('a republished older row loses to a newer row or a newer delete in the mirror', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pearpetal-mirror-'))
  _tmpDirs.push(dir)
  const localDb = new Hyperbee(new Hypercore(dir), { keyEncoding: 'utf-8', valueEncoding: 'json' })
  await localDb.ready()
  t.after(() => localDb.close())
  const mirror = makeMirror(localDb)
  const old = sign({ date: '20260301', flow: 'light' })
  const tomb = sign({ date: '20260301', flow: 'light', deleted: true })
  await mirror('day', 'day:20260301', old)
  await mirror('day', 'day:20260301', tomb)
  await mirror('day', 'day:20260301', old) // republished by a device that never saw the delete
  assert.equal((await localDb.get('day:20260301')).value.deleted, true, 'no resurrection')
  await mirror('day', 'day:20260301', tomb) // the same row again is a no-op
  assert.equal((await localDb.get('day:20260301')).value.sig, tomb.sig)
  await mirror('ownerPrefs', 'ownerPrefs', { goal: 'new', updatedAt: 200 })
  await mirror('ownerPrefs', 'ownerPrefs', { goal: 'old', updatedAt: 100 })
  assert.equal((await localDb.get('prefs')).value.goal, 'new')
})
