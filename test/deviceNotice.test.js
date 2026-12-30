// A linked phone is announced on every device until the person has seen it, by name.
// Three processes over a private test network.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const createTestnet = require('@hyperswarm/testnet')
const { startPeer, waitFor, linkPhones } = require('./fixtures/peerProcess')

test('a linked phone is new on the others until they have seen it, also after a removal', { timeout: 240000 }, async (t) => {
  const testnet = await createTestnet(3)
  const dirs = {}
  const up = {}
  t.after(async () => {
    await Promise.all(Object.values(up).map((p) => p.stop().catch(() => {})))
    await testnet.destroy().catch(() => {})
    for (const d of Object.values(dirs)) fs.rmSync(d, { recursive: true, force: true })
  })
  const start = async (n) => {
    dirs[n] ||= fs.mkdtempSync(path.join(os.tmpdir(), 'pearpetal-new-' + n + '-'))
    up[n] = startPeer(n, { PETAL_DIR: dirs[n], PETAL_BOOTSTRAP: JSON.stringify(testnet.bootstrap) })
    await up[n].call('init', {})
    return up[n]
  }
  const news = async (p) => (await p.call('device:new')).map((d) => d.name)
  const count = async (p) => (await p.call('device:getAll')).length

  const A = await start('Pixel')
  assert.deepEqual(await A.call('device:new'), [])
  await A.call('cycle:create', {})
  let B = await start('Tablet')
  await linkPhones(A, B)
  await waitFor('A hears of the tablet by name', async () => (await news(A))[0] === 'Tablet')
  await waitFor('B lists both', async () => await count(B) === 2)
  assert.deepEqual(await news(B), [], 'nothing on the phone that was linked')

  // B is away while a third phone is linked, and hears of it when it is back.
  await B.stop()
  const C = await start('Phone C')
  await linkPhones(A, C)
  await waitFor('A hears of C too', async () => (await news(A)).sort().join() === 'Phone C,Tablet')
  await waitFor('C lists all', async () => await count(C) === 3)
  assert.deepEqual(await news(C), [])

  // Seen on A only: the others still have to see it.
  const all = await A.call('device:new')
  await A.call('device:seen', { pubkeys: all.map((d) => d.pubkey) })
  assert.deepEqual(await news(A), [])
  // B's first ten minutes are over.
  B = await start('Tablet')
  await B.call('test:settled')
  await waitFor('B hears of C', async () => (await news(B)).join() === 'Phone C')
  await B.call('device:seen', { pubkeys: (await B.call('device:new')).map((d) => d.pubkey) })

  // Removing C moves the log to a new key. The two that stay are not new.
  const c = (await A.call('device:getAll')).find((d) => d.label === 'Phone C')
  await waitFor('every phone can follow a move', async () => (await A.call('device:remove', { pubkey: c.pubkey })).moved !== false)
  await waitFor('two left', async () => await count(A) === 2 && await count(B) === 2)
  await new Promise((r) => setTimeout(r, 2000))
  assert.deepEqual(await news(A), [])
  assert.deepEqual(await news(B), [])
})

test('a phone that updates knows the devices it already had', { timeout: 60000 }, async () => {
  const { newDevices, seen, KNOWN_KEY } = require('../src/deviceNotice')
  const db = new Map()
  const localDb = { get: async (k) => (db.has(k) ? { value: db.get(k) } : null), put: async (k, v) => { db.set(k, v) } }
  let list = [{ writerKey: 'me', self: true }, { writerKey: 'w1', nickname: 'Old phone' }]
  const dl = { listLinkedDevices: async () => list }
  assert.deepEqual(await newDevices(dl, localDb), [])
  // The old phone updates: the same writer key now comes with an app key. Then the log
  // moves, and only the app key is the same.
  list = [list[0], { ...list[1], appPubkey: 'app1' }]
  assert.deepEqual(await newDevices(dl, localDb), [])
  list = [{ writerKey: 'me2', self: true }, { writerKey: 'w1b', appPubkey: 'app1' }, { writerKey: 'w2', appPubkey: 'app2', nickname: 'New' }]
  assert.deepEqual((await newDevices(dl, localDb)).map((d) => d.nickname), ['New'])
  assert.deepEqual((await newDevices(dl, localDb)).length, 1, 'until it was seen')
  await seen(dl, localDb, ['w2'])
  assert.deepEqual(await newDevices(dl, localDb), [])
  assert.ok(db.get(KNOWN_KEY).keys.includes('app2'))

  // A phone that stays on the older version has no app key. After a move it is the
  // known one that is gone, and only one of them.
  db.clear()
  list = [{ writerKey: 'me', self: true }, { writerKey: 'w1' }, { writerKey: 'w2', appPubkey: 'app2' }]
  await newDevices(dl, localDb)
  list = [{ writerKey: 'me2', self: true }]
  assert.deepEqual(await newDevices(dl, localDb), [])
  list = [...list, { writerKey: 'w1b' }]
  assert.deepEqual(await newDevices(dl, localDb), [])
  list = [...list, { writerKey: 'w3' }]
  assert.deepEqual((await newDevices(dl, localDb)).map((d) => d.writerKey), ['w3'])
})
