// Importing a backup: files from the released version open, nothing on the phone is
// replaced without an answer, and new passwords have a minimum length. The files
// named 1.0.14 were made with that version.
const test = require('node:test')
const { before } = require('node:test')
const assert = require('node:assert/strict')
const EventEmitter = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Corestore = require('corestore')
const { createGroupEngine } = require('@peerloom/core/engine')
const { applyPetalOp } = require('../src/petalWire')
const petalMethods = require('../src/petalMethods')
const { _setDeviceLinkEnabledForTest } = require('../src/deviceLink')

before(() => _setDeviceLinkEnabledForTest(false))

const old = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', `backup-1.0.14-${name}.json`), 'utf8'))

async function phone (t) {
  const responses = []
  const read = new EventEmitter()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pearpetal-imp-'))
  const engine = createGroupEngine({
    appId: 'pearpetal',
    corestore: new Corestore(dir),
    createSwarm: () => {
      const ee = new EventEmitter()
      ee.join = () => ({ flushed: async () => {} }); ee.leave = () => {}; ee.destroy = async () => {}
      return ee
    },
    applyOps: applyPetalOp,
    methods: petalMethods,
  })
  engine.start({ read, write: (buf) => responses.push(JSON.parse(buf.toString())) })
  t.after(async () => { try { await engine.close() } catch {} fs.rmSync(dir, { recursive: true, force: true }) })
  let nextId = 1
  const call = async (method, args = {}) => {
    const id = nextId++
    read.emit('data', Buffer.from(JSON.stringify({ id, method, args }) + '\n'))
    for (let i = 0; i < 800; i++) {
      const r = responses.find((x) => x.id === id)
      if (r) { if (r.error) throw new Error(r.error); return r.result }
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    throw new Error('timed out: ' + method)
  }
  await call('init')
  return call
}
// What the person sees of a log, without who wrote it and when.
const log = async (call) => { const { exportedAt, ...rest } = await call('export:data'); return rest }

test('backups from 1.0.14 open: without a password, with one character, and with spaces around it', async (t) => {
  const want = old('plain')
  for (const [name, passwords] of [['plain', [undefined]], ['short', ['1', ' 1', '1 ']], ['spaces', ['two words', '  two words ', 'two words ']]]) {
    for (const password of passwords) {
      const call = await phone(t)
      const r = await call('import:data', { data: old(name), password })
      assert.equal(r.ok, true, `${name}, "${password}"`)
      const { exportedAt, ...rest } = want
      assert.deepEqual(await log(call), rest)
    }
  }
})

test('a password with a space inside still has to match', async (t) => {
  const call = await phone(t)
  await assert.rejects(call('import:data', { data: old('spaces'), password: 'twowords' }), /wrong password/)
  await assert.rejects(call('import:data', { data: old('short'), password: ' ' }), /wrong password/)
})

test('a new password needs 8 characters, and spaces at the ends do not count', async (t) => {
  const call = await phone(t)
  await call('import:data', { data: old('plain') })
  for (const password of ['1', '1234567', '  1234567  ', '        ']) await assert.rejects(call('export:data', { password }), /password too short/)
  const file = await call('export:data', { password: ' 12345678 ' })
  assert.ok(file.enc)
  const other = await phone(t)
  assert.equal((await other('import:data', { data: file, password: '12345678' })).ok, true)
  assert.equal((await call('export:data', { password: '' })).enc, undefined, 'no password is still allowed')
})

test('importing the same backup twice changes nothing and asks nothing', async (t) => {
  const call = await phone(t)
  await call('import:data', { data: old('plain') })
  const before = await call('day:getAll')
  const r = await call('import:data', { data: old('plain') })
  assert.deepEqual(r, { ok: true, days: 0, periods: 0, settings: 0, profile: false, clash: null })
  assert.deepEqual(await call('day:getAll'), before, 'not even the time stamps')
})

test('where the backup and the phone differ nothing is written before the answer', async (t) => {
  const setup = async () => {
    const call = await phone(t)
    await call('import:data', { data: old('plain') })
    await call('day:set', { date: '2026-08-02', flow: 'light', symptoms: [], mood: [], notes: 'Newer note', bbt: null })
    await call('day:set', { date: '2026-10-01', mood: ['tired'] })
    await call('day:delete', { date: '2026-08-14' })
    await call('period:set', { start: '2026-08-29', end: '2026-09-04' })
    await call('prefs:set', { avgCycleLength: 27 })
    await call('profile:set', { displayName: 'Ada L.' })
    return call
  }
  const day = (l, date) => l.days.find((d) => d.date === date)

  const ask = await setup()
  const before = await log(ask)
  assert.deepEqual(await ask('import:data', { data: old('plain') }), { ok: false, clashes: { days: 1, periods: 1, settings: 1, name: true, picture: false } })
  assert.deepEqual(await log(ask), before)

  // Keep mine: only what is missing here comes in.
  assert.deepEqual(await ask('import:data', { data: old('plain'), clash: 'mine' }), { ok: true, days: 1, periods: 0, settings: 0, profile: false, clash: 'mine' })
  const mine = await log(ask)
  assert.deepEqual(day(mine, '2026-08-14'), day(old('plain'), '2026-08-14'), 'the removed day is back')
  assert.deepEqual({ ...mine, days: mine.days.filter((d) => d.date !== '2026-08-14') }, before)

  // Use the backup: the dates in it are as they were, the rest of the log stays.
  const theirs = await setup()
  assert.deepEqual(await theirs('import:data', { data: old('plain'), clash: 'backup' }), { ok: true, days: 2, periods: 1, settings: 1, profile: true, clash: 'backup' })
  const after = await log(theirs)
  assert.deepEqual(day(after, '2026-10-01'), { date: '2026-10-01', mood: ['tired'] })
  const { exportedAt, ...file } = old('plain')
  assert.deepEqual({ ...after, days: after.days.filter((d) => d.date !== '2026-10-01') }, file)
})

test('settings that are off on the phone are filled, settings that are on are asked about', async (t) => {
  const call = await phone(t)
  await call('prefs:set', { conditions: ['thyroid'], birthControl: true })
  const data = { app: 'pearpetal', version: 1, days: [], prefs: { conditions: [], birthControl: false, goal: 'conceive' } }
  assert.equal((await call('import:data', { data })).clashes.settings, 2)
  await call('import:data', { data, clash: 'mine' })
  const p = await call('prefs:get')
  assert.deepEqual([p.conditions, p.birthControl, p.goal], [['thyroid'], true, 'conceive'])
})

test('a picture on the phone is not replaced without asking', async (t) => {
  const call = await phone(t)
  await call('profile:set', { avatar: 'data:image/png;base64,AAAA' })
  assert.equal((await call('import:data', { data: old('plain') })).clashes.picture, true)
})

test('a file with too many entries or an unusual password setting is refused', async (t) => {
  const call = await phone(t)
  const days = Array.from({ length: 20001 }, () => ({ date: '2026-08-01', flow: 'light' }))
  await assert.rejects(call('import:data', { data: { app: 'pearpetal', version: 1, days } }), /backup too large/)
  for (const change of [{ memlimit: 2 ** 32 }, { opslimit: 1000 }]) {
    const data = old('short'); Object.assign(data.enc, change)
    await assert.rejects(call('import:data', { data, password: '1' }), /unsupported backup format/)
  }
})
