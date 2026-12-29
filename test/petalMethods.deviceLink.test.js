// Drives the REAL PearPetal method table with the device-link path turned ON
// (DEVICE_LINK_ENABLED via the test setter), so the private base is served by
// @peerloom/device-link's personal base instead of a @peerloom/core group. Proves
// the SLICE 2b threading end-to-end at the IPC level. Cross-device pairing is
// covered by device-link's own two-peer test; here it is one device.
//
// getDeviceLink is a per-worklet singleton, so each test uses ONE engine and
// resets the singleton + flag around itself.

const test = require('node:test')
const { after } = require('node:test')
const assert = require('node:assert/strict')
const EventEmitter = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Corestore = require('corestore')
const { createGroupEngine } = require('@peerloom/core/engine')
const { applyPetalOp } = require('../src/petalWire')
const petalMethods = require('../src/petalMethods')
const { _resetForTest, _setDeviceLinkEnabledForTest } = require('../src/deviceLink')

const _tmpDirs = []
function tmpStore () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pearpetal-dlm-'))
  _tmpDirs.push(dir)
  return new Corestore(dir)
}
after(() => {
  _setDeviceLinkEnabledForTest(false)
  for (const d of _tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
})

function fakeSwarm () {
  const ee = new EventEmitter()
  ee.join = () => ({ flushed: async () => {} })
  ee.leave = () => {}
  ee.destroy = async () => {}
  return ee
}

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
    for (let i = 0; i < 300; i++) {
      const r = responses.find((x) => x.id === id)
      if (r) { if (r.error) throw new Error(r.error); return r.result }
      await new Promise((res) => setTimeout(res, 10))
    }
    throw new Error('timed out: ' + method)
  }
  return { engine, call }
}

// Run one device-link-on scenario with clean singleton + flag lifecycle.
async function withDeviceLink (fn) {
  _resetForTest()
  _setDeviceLinkEnabledForTest(true)
  const d = driver()
  try {
    await d.call('init', {})
    await fn(d)
  } finally {
    await d.engine.close().catch(() => {})
    _setDeviceLinkEnabledForTest(false)
    _resetForTest()
  }
}

test('cycle:create mints a personal base; cycle:status flips to hasBase', async () => {
  await withDeviceLink(async ({ call }) => {
    const s0 = await call('cycle:status', {})
    assert.equal(s0.hasBase, false)
    const c = await call('cycle:create', {})
    assert.equal(c.created, true)
    const s1 = await call('cycle:status', {})
    assert.equal(s1.hasBase, true)
    // Idempotent.
    assert.equal((await call('cycle:create', {})).created, false)
  })
})

test('day:set -> day:get / day:getAll through the personal base + mirror', async () => {
  await withDeviceLink(async ({ call }) => {
    await call('cycle:create', {})
    await call('day:set', { date: '2026-07-10', flow: 'medium', symptoms: ['cramps'] })
    await call('day:set', { date: '2026-07-11', flow: 'light' })
    const got = await call('day:get', { date: '2026-07-10' })
    assert.equal(got.flow, 'medium')
    assert.deepEqual(got.symptoms, ['cramps'])
    const all = await call('day:getAll', {})
    assert.equal(all.length, 2)
    assert.equal(all[0].date, '2026-07-11') // newest first
    // Delete tombstones it out of reads.
    await call('day:delete', { date: '2026-07-11' })
    assert.equal(await call('day:get', { date: '2026-07-11' }), null)
    assert.equal((await call('day:getAll', {})).length, 1)
  })
})

test('period:log stamps flow across the span + records the span', async () => {
  await withDeviceLink(async ({ call }) => {
    await call('cycle:create', {})
    const r = await call('period:log', { start: '2026-07-01', end: '2026-07-03' })
    assert.equal(r.marked, 3)
    const periods = await call('period:getAll', {})
    assert.equal(periods.length, 1)
    assert.equal(periods[0].start, '2026-07-01')
    const days = await call('day:getAll', {})
    assert.equal(days.length, 3, 'three bleeding days stamped')
    assert.ok(days.every((d) => d.flow === 'medium'))
  })
})

test('cycle:prediction becomes known after logging a period', async () => {
  await withDeviceLink(async ({ call }) => {
    await call('cycle:create', {})
    const before = await call('cycle:prediction', {})
    assert.equal(before.known, false)
    await call('period:log', { start: '2026-06-05', end: '2026-06-09' })
    await call('period:log', { start: '2026-07-03', end: '2026-07-07' })
    const after = await call('cycle:prediction', {})
    assert.equal(after.known, true, 'two logged periods yield a projection')
    assert.ok(after.phase)
  })
})

test('device roster comes from device-link deviceMeta', async () => {
  await withDeviceLink(async ({ call }) => {
    await call('cycle:create', {})
    await call('device:setLabel', { label: 'My phone' })
    const devices = await call('device:getAll', {})
    const self = devices.find((d) => d.self)
    assert.ok(self, 'own device present')
    assert.equal(self.label, 'My phone')
  })
})

test('link:invite mints a scannable pearpetal:// pair URL', async () => {
  await withDeviceLink(async ({ call }) => {
    await call('cycle:create', {})
    const inv = await call('link:invite', {})
    assert.match(inv.inviteKey, /^pearpetal:\/\/pair\?/)
  })
})

test('deviceLink:status reflects the flag (drives whether the UI shows the surfaces)', async () => {
  await withDeviceLink(async ({ call }) => {
    assert.equal((await call('deviceLink:status', {})).enabled, true)
  })
})

test('recovery:getPhrase returns the mnemonic once a personal base exists', async () => {
  await withDeviceLink(async ({ call }) => {
    const before = await call('recovery:getPhrase', {})
    assert.equal(before.available, false, 'no phrase before a cycle exists')
    await call('cycle:create', {})
    const after = await call('recovery:getPhrase', {})
    assert.equal(after.available, true)
    assert.equal(typeof after.phrase, 'string')
    assert.ok(after.phrase.trim().split(/\s+/).length >= 12, 'a multi-word recovery phrase')
  })
})

test('recovery:getPhrase is unavailable when the flag is off', async () => {
  _resetForTest(); _setDeviceLinkEnabledForTest(false)
  const { engine, call } = driver()
  try {
    await call('init', {})
    await call('cycle:create', {})
    assert.equal((await call('recovery:getPhrase', {})).available, false)
  } finally { await engine.close().catch(() => {}) }
})

test('export:data returns the days logged on the personal base', async () => {
  await withDeviceLink(async ({ call }) => {
    await call('cycle:create', {})
    await call('day:set', { date: '2026-07-10', flow: 'heavy', notes: 'hi' })
    const dump = await call('export:data', {})
    assert.equal(dump.app, 'pearpetal')
    assert.equal(dump.days.length, 1)
    assert.equal(dump.days[0].date, '2026-07-10')
    assert.equal(dump.days[0].flow, 'heavy')
  })
})

test('with the flag OFF, methods still use the core-group base (no regression)', async () => {
  _resetForTest(); _setDeviceLinkEnabledForTest(false)
  const { engine, call } = driver()
  try {
    await call('init', {})
    const c = await call('cycle:create', {})
    assert.ok(c.groupId, 'core-group path returns a groupId')
    assert.equal(c.created, true)
    await call('day:set', { date: '2026-07-10', flow: 'medium' })
    assert.equal((await call('day:get', { date: '2026-07-10' })).flow, 'medium')
  } finally {
    await engine.close().catch(() => {})
  }
})

// The device-link twin of the boot-path test in petalMethods.test.js. With the
// flag on, cycle:status answers `hasBase` from the `personalMeta:bootstrap` row
// rather than from ps.exists(), which would route through getDeviceLink ->
// dl.start() -> Autobase ready() and can wait on a peer. The whole UI is gated on
// this call, so it has to stay local.
test('cycle:status answers from the bootstrap row and carries the partner count', async () => {
  await withDeviceLink(async ({ call, engine }) => {
    const s0 = await call('cycle:status', {})
    assert.equal(s0.hasBase, false)
    assert.equal(s0.partners, 0)

    await call('cycle:create', {})
    const boot = await engine.localDb.get('personalMeta:bootstrap')
    assert.ok(boot && boot.value && boot.value.key, 'cycle:create wrote the bootstrap row')

    await engine.localDb.put('groups:joined:zzz', { groupId: 'zzz', groupKey: 'k3', kind: 'shared-in' })
    const s1 = await call('cycle:status', {})
    assert.equal(s1.hasBase, true, 'read straight off the row cycle:create just wrote')
    assert.equal(s1.partners, 1, 'an owner can also be viewing a partner')
  })
})

// --- what a removed entry leaves behind --------------------------------------
const { signValue } = require('@peerloom/core/records')
const { currentDeviceLink } = require('../src/deviceLink')
const b4a = require('b4a')
const ENVELOPE = ['pubkey', 'sig', 'updatedAt']
const contentOf = (row) => Object.fromEntries(Object.entries(row).filter(([k]) => !ENVELOPE.includes(k)))
const stored = async (engine, key) => (await engine.localDb.get(key))?.value

test('a removed day or period leaves only its date and the flag', async () => {
  await withDeviceLink(async ({ engine, call }) => {
    await call('cycle:create', {})
    await call('day:set', { date: '2026-07-20', flow: 'light', symptoms: ['cramps'], mood: ['low'], notes: 'private words', bbt: 36.5 })
    await call('day:delete', { date: '2026-07-20' })
    await call('day:getAll', {})
    assert.deepEqual(contentOf(await stored(engine, 'day:20260720')), { date: '2026-07-20', deleted: true })

    await call('period:log', { start: '2026-07-01', end: '2026-07-03' })
    await call('period:delete', { start: '2026-07-01' })
    await call('period:getAll', {})
    assert.deepEqual(contentOf(await stored(engine, 'period:20260701')), { start: '2026-07-01', deleted: true })

    await call('period:log', { start: '2026-06-01', end: '2026-06-03' })
    await call('period:log', { start: '2026-06-02', end: '2026-06-04', from: '2026-06-01' })
    await call('period:getAll', {})
    assert.deepEqual(contentOf(await stored(engine, 'period:20260601')), { start: '2026-06-01', deleted: true })

    await call('day:set', { date: '2026-07-20', flow: 'heavy' })
    const again = await call('day:get', { date: '2026-07-20' })
    assert.equal(again.flow, 'heavy')
    assert.equal(again.notes, undefined)
  })
})

test('markers from an older version take the new form, and never win over a later entry', async () => {
  await withDeviceLink(async ({ engine, call }) => {
    await call('cycle:create', {})
    await call('day:getAll', {})
    const pubkey = b4a.toString(engine.identity.publicKey, 'hex')
    const at = Date.now() - 60000
    const append = (key, value, updatedAt) => currentDeviceLink().personalBase.append({
      op: 'put', type: key.split(':')[0], key, value: signValue({ ...value, pubkey, updatedAt }, engine.identity.secretKey),
    })
    const oldDay = { date: '2026-07-21', flow: 'light', notes: 'private words', createdBy: pubkey, createdAt: at, deleted: true }
    await append('day:20260721', oldDay, at)
    await append('period:20260710', { start: '2026-07-10', end: '2026-07-12', createdBy: pubkey, createdAt: at, deleted: true }, at)
    petalMethods._resetCleanForTest() // the next app start

    let day
    for (let i = 0; i < 100; i++) {
      await call('day:getAll', {})
      day = await stored(engine, 'day:20260721')
      if (day?.updatedAt === at + 1 && (await stored(engine, 'period:20260710'))?.updatedAt === at + 1) break
      await new Promise((res) => setTimeout(res, 20))
    }
    assert.deepEqual(contentOf(day), { date: '2026-07-21', deleted: true })
    assert.equal(day.updatedAt, at + 1)
    assert.deepEqual(contentOf(await stored(engine, 'period:20260710')), { start: '2026-07-10', deleted: true })

    // Logged again on another phone after the removal, arriving after the clean-up.
    await append('day:20260721', { date: '2026-07-21', flow: 'heavy', deleted: false }, at + 1000)
    assert.equal((await call('day:get', { date: '2026-07-21' })).flow, 'heavy')
  })
})
