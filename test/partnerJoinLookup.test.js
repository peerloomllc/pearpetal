// After partner:join the partner looks the owner up again until they connect
// (lookAgainUntilConnected in src/petalMethods.js). Fake swarm and base, short
// delays. Only plain counts are compared.

const test = require('node:test')
const assert = require('node:assert/strict')
const b4a = require('b4a')
const { topicForKey } = require('@peerloom/core/swarm')
const petalMethods = require('../src/petalMethods')

const GROUP_KEY = 'ab'.repeat(32)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function fakeCtx () {
  const counts = { refreshes: 0, wrongTopic: 0 }
  const core = { peers: [] }
  const base = { local: core, activeWriters: [] }
  const topicHex = b4a.toString(topicForKey(GROUP_KEY), 'hex')
  const ctx = {
    bases: new Map([['g1', base]]),
    localDb: { get: async (k) => (k === 'groups:joined:g1' ? { value: { groupId: 'g1', groupKey: GROUP_KEY } } : null) },
    swarm: {
      status: (topic) => {
        if (b4a.toString(topic, 'hex') !== topicHex) { counts.wrongTopic++; return null }
        return { refresh: async () => { counts.refreshes++ } }
      },
    },
  }
  return { ctx, counts, connect: () => { core.peers.push({}) } }
}

test('looks again on each delay while the owner is not connected', async () => {
  const { ctx, counts } = fakeCtx()
  petalMethods._lookAgainUntilConnectedForTest(ctx, 'g1', [10, 10, 10])
  await sleep(150)
  assert.equal(counts.refreshes, 3)
  assert.equal(counts.wrongTopic, 0)
})

test('stops looking once the owner is connected', async () => {
  const { ctx, counts, connect } = fakeCtx()
  petalMethods._lookAgainUntilConnectedForTest(ctx, 'g1', [10, 40, 40, 40])
  await sleep(25)
  connect()
  await sleep(200)
  assert.equal(counts.refreshes, 1)
})

test('stops looking once the share is gone', async () => {
  const { ctx, counts } = fakeCtx()
  petalMethods._lookAgainUntilConnectedForTest(ctx, 'g1', [10, 40, 40])
  await sleep(25)
  ctx.bases.delete('g1')
  await sleep(150)
  assert.equal(counts.refreshes, 1)
})
