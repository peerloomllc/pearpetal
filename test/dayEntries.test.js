// Mood and temperature entered in the day window.
const test = require('node:test')
const { before, after } = require('node:test')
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

let dir, engine, call
before(async () => {
  _setDeviceLinkEnabledForTest(false)
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pearpetal-day-'))
  const responses = []
  const read = new EventEmitter()
  engine = createGroupEngine({
    appId: 'pearpetal',
    corestore: new Corestore(dir),
    createSwarm: () => Object.assign(new EventEmitter(), { join: () => ({ flushed: async () => {} }), leave () {}, destroy: async () => {} }),
    applyOps: applyPetalOp,
    methods: petalMethods,
  })
  engine.start({ read, write: (buf) => responses.push(JSON.parse(buf.toString())) })
  let nextId = 1
  call = async (method, args) => {
    const id = nextId++
    read.emit('data', Buffer.from(JSON.stringify({ id, method, args }) + '\n'))
    for (let i = 0; i < 400; i++) {
      const r = responses.find((x) => x.id === id)
      if (r) { if (r.error) throw new Error(r.error); return r.result }
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    throw new Error('timed out: ' + method)
  }
  await call('init', { dataDir: dir })
  await call('cycle:create', {})
})
after(async () => { try { await engine.close?.() } catch {} fs.rmSync(dir, { recursive: true, force: true }) })

const csv = (...rows) => ['date,temperature_c,flow', ...rows].join('\n')

test('a temperature typed over an imported one is kept by the next import', async () => {
  await call('health:importFile', { text: csv('2026-08-01,36.4,light', '2026-08-02,36.5,') })
  assert.equal((await call('day:get', { date: '2026-08-01' })).bbt, 36.4)
  await call('day:set', { date: '2026-08-01', bbt: 36.7 })
  const r = await call('health:importFile', { text: csv('2026-08-01,36.3,medium', '2026-08-02,36.6,') })
  const day = await call('day:get', { date: '2026-08-01' })
  assert.equal(day.bbt, 36.7) // typed
  assert.equal(day.flow, 'medium') // still the import's own, so it is refreshed
  assert.equal((await call('day:get', { date: '2026-08-02' })).bbt, 36.6)
  assert.equal(r.keptManual, 1)
})

test('mood and temperature can be set, changed and taken out again', async () => {
  await call('day:set', { date: '2026-08-05', mood: ['calm', 'happy'], bbt: 36.611 })
  await call('day:set', { date: '2026-08-05', flow: 'light' })
  let day = await call('day:get', { date: '2026-08-05' })
  assert.deepEqual([day.mood, day.bbt, day.flow], [['calm', 'happy'], 36.611, 'light'])
  await call('day:set', { date: '2026-08-05', mood: [], bbt: null })
  day = await call('day:get', { date: '2026-08-05' })
  assert.deepEqual([day.mood, day.bbt, day.flow], [[], null, 'light'])
})
