// Linking a phone: the old one asks first, both show the same number, and Cancel on
// either side shares nothing. Two processes over a private test network.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const createTestnet = require('@hyperswarm/testnet')
const { startPeer, waitFor } = require('./fixtures/peerProcess')

async function phones (t, names) {
  const testnet = await createTestnet(3)
  const dirs = []; const out = []
  t.after(async () => {
    await Promise.all(out.map((p) => p.stop().catch(() => {})))
    await testnet.destroy().catch(() => {})
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true })
  })
  for (const n of names) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pearpetal-ask-' + n + '-'))
    dirs.push(dir)
    const p = startPeer(n, { PETAL_DIR: dir, PETAL_BOOTSTRAP: JSON.stringify(testnet.bootstrap) })
    out.push(p)
    await p.call('init', {})
  }
  await out[0].call('cycle:create', {})
  return out
}

// B scans A's code. Resolves with A's question; `end` holds how link:join ended.
async function scan (A, B, inviteKey) {
  const end = { result: null, error: null }
  B.call('link:join', { inviteKey, phoneName: 'Pixel 9' }, 120000).then((r) => { end.result = r }, (e) => { end.error = e.message })
  let q = null
  await waitFor('A asks', async () => { q = (await A.call('link:status')).confirm; return !!q })
  return { q, end }
}
const linked = async (p) => (await p.call('cycle:status')).hasBase === true

test('Cancel on either phone shares nothing, then a new code links with the same number on both', { timeout: 120000 }, async (t) => {
  const [A, B] = await phones(t, ['a', 'b'])
  const first = (await A.call('link:invite')).inviteKey
  assert.equal((await A.call('link:status')).codeOpen, true)

  // Cancel on the new phone. The code still works.
  const one = await scan(A, B, first)
  await B.call('link:cancel')
  await waitFor('the join ends', async () => !!one.end.result)
  assert.deepEqual(one.end.result, { cancelled: true })
  await waitFor('the question goes away', async () => (await A.call('link:status')).confirm === null)

  // Cancel on the old phone. The code is closed.
  const two = await scan(A, B, first)
  assert.deepEqual(await A.call('link:answer', { id: two.q.id, yes: false }), { ok: true })
  await waitFor('the join fails', async () => !!two.end.error)
  assert.match(two.end.error, /did not link/)
  assert.equal(await linked(B), false)
  assert.ok((await A.call('device:getAll')).length < 2, 'no device was added')
  assert.equal((await A.call('link:status')).codeOpen, false)
  const second = (await A.call('link:invite')).inviteKey
  assert.notEqual(second, first)

  // Link.
  const three = await scan(A, B, second)
  assert.equal(three.q.name, 'Pixel 9')
  assert.match(three.q.number, /^\d{6}$/)
  assert.equal((await B.call('link:status')).number, three.q.number)
  assert.equal(await linked(B), false, 'nothing before the tap')
  await A.call('link:answer', { id: three.q.id, yes: true })
  await waitFor('linked', () => linked(B))
  await waitFor('both listed', async () => (await A.call('device:getAll')).length === 2)
  assert.deepEqual(await B.call('link:status'), { confirm: null, number: null, codeOpen: false })
})

test('a code from an older app is refused with what to do', { timeout: 60000 }, async (t) => {
  const [A, B] = await phones(t, ['a', 'b'])
  const old = (await A.call('link:invite')).inviteKey.replace('&v=2', '')
  await assert.rejects(B.call('link:join', { inviteKey: old }), /Update the app on your other device first/)
  const late = old.replace(/expires=\d+/, 'expires=1') + '&v=2'
  await assert.rejects(B.call('link:join', { inviteKey: late }), /That code ran out/)
})
