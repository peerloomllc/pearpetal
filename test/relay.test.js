// The blind-relay client policy (proposal 2026-07-23-blind-relay).
//
// What matters here is the ORDER of the gates: a user who turned the relay off,
// or a build with no relay key, must never relay regardless of what the NAT is
// doing; and a punchable peer must never be relayed even when the relay is on.

const test = require('node:test')
const assert = require('node:assert/strict')
const relay = require('../src/relay')

const KEY = relay.RELAY_PUBLIC_KEY

test('the baked relay key decodes to a 32-byte public key', () => {
  assert.equal(typeof relay.RELAY_PUBLIC_KEY_Z, 'string')
  assert.ok(KEY, 'a relay key is baked into this build')
  assert.equal(KEY.length, 32)
})

test('direct-first: no relay until the punch has actually failed', () => {
  const on = { useRelay: true, relayKey: KEY }
  // The normal case - a first attempt at a peer we have not failed to punch.
  assert.equal(relay.relayThroughFor({ force: false, randomized: false, ...on }), null)
  // Hyperswarm sets force after HOLEPUNCH_ABORTED / DOUBLE_RANDOMIZED_NATS /
  // REMOTE_NOT_HOLEPUNCHABLE. Only then do we offer the relay.
  assert.equal(relay.relayThroughFor({ force: true, randomized: false, ...on }), KEY)
})

test('a double-randomized NAT relays from the first attempt', () => {
  // It can never punch, so waiting for a failure just costs ~10s per peer.
  const k = relay.relayThroughFor({ force: false, randomized: true, useRelay: true, relayKey: KEY })
  assert.equal(k, KEY)
})

test('the privacy toggle wins over every NAT condition', () => {
  for (const force of [true, false]) {
    for (const randomized of [true, false]) {
      const k = relay.relayThroughFor({ force, randomized, useRelay: false, relayKey: KEY })
      assert.equal(k, null, `useRelay:false must never relay (force=${force} randomized=${randomized})`)
    }
  }
})

test('no baked key -> never relays, even forced with the toggle on', () => {
  assert.equal(relay.relayThroughFor({ force: true, randomized: true, useRelay: true, relayKey: null }), null)
})

// --- the in-memory cache the synchronous relayThrough hook reads -----------

test('the cache fails safe: not hydrated means do not relay', async () => {
  relay._resetUseRelay()
  assert.equal(relay.useRelayCached(), null)
  // This is the state during the first moments after the swarm is built. The
  // policy must read it as "no", not as the default "yes".
  assert.equal(relay.relayThroughFor({
    force: true, randomized: false, useRelay: relay.useRelayCached() === true, relayKey: KEY
  }), null)
})

test('hydrate: an absent record is the default ON, an explicit false is off', async () => {
  const db = (value) => ({ get: async () => (value === undefined ? null : { value }) })

  relay._resetUseRelay()
  assert.equal(await relay.hydrateUseRelay(db(undefined)), true) // never set -> on
  assert.equal(relay.useRelayCached(), true)

  relay._resetUseRelay()
  assert.equal(await relay.hydrateUseRelay(db({ useRelay: false })), false)
  assert.equal(relay.useRelayCached(), false)

  relay._resetUseRelay()
  assert.equal(await relay.hydrateUseRelay(db({ useRelay: true })), true)
})

test('hydrate: a store read that throws falls back to the default ON', async () => {
  relay._resetUseRelay()
  const bad = { get: async () => { throw new Error('store is busy') } }
  assert.equal(await relay.hydrateUseRelay(bad), true)
})

test('setUseRelay updates the cache live, no reconnect needed', () => {
  relay._resetUseRelay()
  relay.setUseRelay(false)
  assert.equal(relay.useRelayCached(), false)
  relay.setUseRelay(true)
  assert.equal(relay.useRelayCached(), true)
})

// --- the client-side counters ---------------------------------------------
//
// hyperdht's own `stats.relaying` only moves on the ACCEPTING side, so a phone
// that escalated and was rescued by the relay reads 0 there. These counters are
// the missing half, and the off-LAN hardware gate depends on them.

test('decideRelay counts the direct path, the escalation and the suppression', () => {
  relay._resetStats()
  const on = { useRelay: true, relayKey: KEY }

  relay.decideRelay({ force: false, randomized: false, ...on }) // normal dial
  relay.decideRelay({ force: false, randomized: false, ...on })
  assert.deepEqual(relay.relayStats(), { dials: 2, direct: 2, offered: 0, suppressed: 0 })

  relay.decideRelay({ force: true, randomized: false, ...on }) // punch failed -> escalate
  assert.deepEqual(relay.relayStats(), { dials: 3, direct: 2, offered: 1, suppressed: 0 })

  // Needed but switched off. This is the counter that explains a connection
  // that never lands: it says "your toggle is why", not "the network is why".
  relay.decideRelay({ force: true, randomized: false, useRelay: false, relayKey: KEY })
  assert.deepEqual(relay.relayStats(), { dials: 4, direct: 2, offered: 1, suppressed: 1 })

  // A build with no key counts as suppressed too - we would have relayed.
  relay.decideRelay({ force: true, randomized: false, useRelay: true, relayKey: null })
  assert.deepEqual(relay.relayStats(), { dials: 5, direct: 2, offered: 1, suppressed: 2 })
})

test('decideRelay returns exactly what the pure policy returns', () => {
  relay._resetStats()
  const cases = [
    { force: false, randomized: false, useRelay: true, relayKey: KEY },
    { force: true, randomized: false, useRelay: true, relayKey: KEY },
    { force: false, randomized: true, useRelay: true, relayKey: KEY },
    { force: true, randomized: true, useRelay: false, relayKey: KEY },
    { force: true, randomized: false, useRelay: true, relayKey: null },
  ]
  for (const c of cases) assert.deepEqual(relay.decideRelay(c), relay.relayThroughFor(c))
})

test('a randomized NAT counts as an escalation, not as a direct attempt', () => {
  relay._resetStats()
  relay.decideRelay({ force: false, randomized: true, useRelay: true, relayKey: KEY })
  const s = relay.relayStats()
  assert.equal(s.offered, 1)
  assert.equal(s.direct, 0) // it never had a direct attempt to count
})

test('relayStats hands back a copy, so a caller cannot corrupt the counters', () => {
  relay._resetStats()
  const snap = relay.relayStats()
  snap.offered = 999
  assert.equal(relay.relayStats().offered, 0)
})

test('createRelaySwarm hands Hyperswarm a direct-first function, not a bare key', async () => {
  // Build the swarm the way the worklet does, then interrogate the policy
  // Hyperswarm stored. Constructing a real Hyperswarm stands up a DHT node, so
  // destroy it again immediately - this asserts the wiring, not the network.
  relay._resetUseRelay()
  const localDb = { get: async () => ({ value: { useRelay: true } }) }
  const swarm = relay.createRelaySwarm({ keyPair: require('hyperdht').keyPair(), localDb })
  try {
    assert.equal(typeof swarm.relayThrough, 'function')
    // Hydration is kicked off by createRelaySwarm; let it land.
    for (let i = 0; i < 50 && relay.useRelayCached() !== true; i++) await new Promise(r => setTimeout(r, 10))
    assert.equal(relay.useRelayCached(), true)
    assert.equal(swarm.relayThrough(false, swarm), null) // direct first
    assert.deepEqual(swarm.relayThrough(true, swarm), KEY) // escalate on failure
  } finally {
    await swarm.destroy()
  }
})

// --- which failed dials switch a peer to the relay --------------------------
//
// hyperdht ends a direct dial in many more ways than the three codes Hyperswarm
// counts. PearList users on mobile data never synced because of it (2026-10-15,
// 2026-12-04). Any dial that errors before it opened now switches that peer,
// except failures where the other phone was never reached.

const EventEmitter = require('node:events')
const PEER = Buffer.alloc(32, 7)

function fakeDht () {
  const calls = []
  const dht = new EventEmitter()
  dht.randomized = false
  dht.connect = (key, opts) => { const s = new EventEmitter(); calls.push({ opts, s }); return s }
  return { dht, calls }
}

function freshState () {
  relay._resetUseRelay()
  relay._resetStats()
  relay._resetFailures()
  relay.setUseRelay(true)
}

test('relayingDht: any failed direct dial switches that peer to the relay', () => {
  for (const code of ['HOLEPUNCH_ABORTED', 'HOLEPUNCH_PROBE_TIMEOUT', 'CANNOT_HOLEPUNCH', 'REMOTE_NOT_HOLEPUNCHING', 'REMOTE_ABORTED', 'REQUEST_TIMEOUT', 'HANDSHAKE_UNFINISHED', undefined]) {
    freshState()
    const { dht, calls } = fakeDht()
    const w = relay.relayingDht(dht)
    w.connect(PEER, {})
    assert.deepEqual(calls[0].opts, {}, 'direct first')
    calls[0].s.emit('error', Object.assign(new Error('x'), code ? { code } : {}))
    w.connect(PEER, {})
    assert.deepEqual(calls[1].opts, { relayThrough: KEY }, String(code))
    assert.equal(relay.lastDirectFailure().code, code || 'UNKNOWN')
    assert.equal(typeof relay.lastDirectFailure().at, 'number')
    assert.equal(relay.relayDialCount(), 1)
  }
})

test('relayingDht: a peer that was never reached does not switch', () => {
  for (const code of relay.NOT_A_PATH_FAILURE) {
    freshState()
    const { dht, calls } = fakeDht()
    const w = relay.relayingDht(dht)
    w.connect(PEER, {})
    calls[0].s.emit('error', Object.assign(new Error('x'), { code }))
    w.connect(PEER, {})
    assert.deepEqual(calls[1].opts, {}, code)
    assert.equal(relay.lastDirectFailure(), null)
    assert.equal(relay.relayDialCount(), 0)
  }
})

test('relayingDht: a dial that opened and then errored does not switch', () => {
  freshState()
  const { dht, calls } = fakeDht()
  const w = relay.relayingDht(dht)
  w.connect(PEER, {})
  calls[0].s.emit('open')
  calls[0].s.emit('error', Object.assign(new Error('x'), { code: 'ETIMEDOUT' }))
  w.connect(PEER, {})
  assert.deepEqual(calls[1].opts, {}, 'opened, then dropped: the path was fine')
  assert.equal(relay.lastDirectFailure(), null)
})

test('relayingDht: the toggle still wins, and a network change goes direct again', () => {
  freshState()
  const { dht, calls } = fakeDht()
  const w = relay.relayingDht(dht)
  w.connect(PEER, {})
  calls[0].s.emit('error', Object.assign(new Error('x'), { code: 'CANNOT_HOLEPUNCH' }))
  relay.setUseRelay(false)
  w.connect(PEER, {})
  assert.deepEqual(calls[1].opts, {}, 'opted out: never relays')
  relay.setUseRelay(true)
  dht.emit('network-change')
  w.connect(PEER, {})
  assert.deepEqual(calls[2].opts, {}, 'new network: direct first again')
})

test('relayingDht: a Hyperswarm dial that passed relayThrough null is switched once, and counted once', () => {
  freshState()
  const { dht, calls } = fakeDht()
  const w = relay.relayingDht(dht)
  // Hyperswarm runs its own policy (decideRelay) and passes the result in.
  const hyperswarmDial = () => {
    const r = relay.decideRelay({ force: false, randomized: false, useRelay: true, relayKey: KEY })
    return w.connect(PEER, { keyPair: 'kp', relayThrough: r })
  }
  hyperswarmDial()
  assert.deepEqual(calls[0].opts, { keyPair: 'kp', relayThrough: null })
  calls[0].s.emit('error', Object.assign(new Error('x'), { code: 'HOLEPUNCH_PROBE_TIMEOUT' }))
  hyperswarmDial()
  assert.deepEqual(calls[1].opts, { keyPair: 'kp', relayThrough: KEY })
  assert.deepEqual(relay.relayStats(), { dials: 2, direct: 1, offered: 1, suppressed: 0 })
  assert.equal(relay.relayDialCount(), 1)
})

test('relayingDht: wrapping a wrapper hands back the same one', () => {
  const { dht } = fakeDht()
  const w = relay.relayingDht(dht)
  assert.equal(relay.relayingDht(w), w)
  assert.notEqual(relay.relayingDht(dht), w, 'a plain DHT still gets its own')
})

test('createRelaySwarm wraps the swarm DHT, and the seeder code reuses that wrapper', async () => {
  relay._resetUseRelay()
  const swarm = relay.createRelaySwarm({ keyPair: require('hyperdht').keyPair(), localDb: null })
  try {
    assert.equal(relay.relayingDht(swarm.dht), swarm.dht)
  } finally {
    await swarm.destroy()
  }
})
