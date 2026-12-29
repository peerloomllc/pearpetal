// The PeerLoom blind relay - PearPetal's client side of it (proposal
// 2026-07-23-blind-relay).
//
// Two phones on mobile networks often cannot hole-punch to each other. When the
// punch aborts, Hyperswarm can retry the SAME connection through a public relay
// node: a box both ends can reach outbound, which forwards the still-Noise-
// encrypted stream. The relay never holds a key to that session, so it carries
// ciphertext plus metadata (which two public keys are talking, and how many
// bytes) and never plaintext cycle data. Transient encrypted transit, never
// storage.
//
// The relay node itself already exists and is deployed - it is shared by the
// whole PeerLoom suite and was built + verified for PearTune (peartune
// proposals/2026-07-23-blind-relay.md). PearPetal adds no infrastructure here;
// it points at the same key.
//
// Direct is ALWAYS tried first. A peer switches to the relay only after a direct
// dial to it failed (see relayingDht below for which failures count), so a peer
// we can punch is never relayed. hyperdht also tears the relay down again if a
// direct path later appears (`confirmDirectUpgrade`).

const z32 = require('z32')

// The deployed PeerLoom relay's public key (z-base32). Its private seed lives
// only on the relay box. Set to null to build an app that can never relay.
const RELAY_PUBLIC_KEY_Z = 'qshao3eawtzecrt5p7buswr4meyyhw6q6b51qtxazd8wwfdp8uqy'

const RELAY_PUBLIC_KEY = RELAY_PUBLIC_KEY_Z ? z32.decode(RELAY_PUBLIC_KEY_Z) : null

// The localDb key holding this device's network policy. Device-local and never
// projected to a partner or synced to the owner's other devices: which relay a
// phone needs is a property of the network IT is on, not of the cycle log.
const NETWORK_KEY = 'network'

// The policy Hyperswarm calls on every outbound connect. Returns the relay key
// to route through, or null for a direct-only attempt.
//
//   force      - Hyperswarm set forceRelaying on this peer after the direct
//                punch aborted. This is what makes us direct-FIRST.
//   randomized - our own NAT is double-randomized, so a direct punch can never
//                land; relay from the first attempt (Hyperswarm's own default
//                gate is `force || swarm.dht.randomized`).
//   useRelay   - the user's privacy toggle. Off means pure peer-to-peer, and a
//                network that cannot punch simply will not connect.
//   relayKey   - the baked key, or null in a build with no relay configured.
//
// Order matters: the toggle and the is-a-relay-even-configured check gate first,
// so an opted-out user never relays no matter what their NAT is doing.
function relayThroughFor ({ force, randomized, useRelay, relayKey }) {
  if (!useRelay || !relayKey) return null
  return (force || randomized) ? relayKey : null
}

// --- the in-memory policy cache -------------------------------------------
//
// relayThrough is SYNCHRONOUS (Hyperswarm calls it inline per dial) but the
// user's choice lives in localDb, which is async. So the flag is cached here,
// hydrated once when the swarm is built and updated by `network:set`.
//
// `null` means NOT HYDRATED YET, and the policy treats that as "do not relay".
// Failing safe matters more than failing useful: relaying for someone who
// turned it off leaks metadata to us, whereas not relaying for the first few
// hundred milliseconds costs nothing - a relay only ever engages after a punch
// has already spent ~10s aborting.
let _useRelay = null

function setUseRelay (on) { _useRelay = on !== false }

// Exposed for the swarm policy and for tests. undefined/null => not hydrated.
function useRelayCached () { return _useRelay }

// Reset the cache. Tests only - a real worklet hydrates once and lives.
function _resetUseRelay () { _useRelay = null }

async function hydrateUseRelay (localDb) {
  try {
    const v = (await localDb.get(NETWORK_KEY))?.value
    _useRelay = v?.useRelay !== false // absent record => the default, ON
  } catch {
    _useRelay = true
  }
  return _useRelay
}

// --- what actually happened (the client-side counters) --------------------
//
// hyperdht keeps `dht.stats.relaying { attempts, successes, aborts }`, but ONLY
// increments it in lib/server.js - i.e. on the side ACCEPTING a connection that
// asked to be relayed. The side that ESCALATED gets no counter at all, so on a
// phone that dialled out and got rescued by the relay, `relaying` reads 0.
//
// That is the number we most need for the hardware gate ("did WE relay?"), so we
// count it here: the policy below is called on every outbound dial, and `force`
// is Hyperswarm telling us the direct punch already failed for that peer.
//
//   dials      - policy consulted (one per outbound connection attempt)
//   direct     - normal path, no relay offered, nothing had failed yet
//   offered    - we handed Hyperswarm the relay key. THE escalation counter.
//   suppressed - we would have relayed but did not, because the user opted out
//                or the build has no key. A non-zero value here alongside a
//                connection that never lands is the "your toggle is why" signal.
const stats = { dials: 0, direct: 0, offered: 0, suppressed: 0 }

function relayStats () { return { ...stats } }

function _resetStats () { stats.dials = 0; stats.direct = 0; stats.offered = 0; stats.suppressed = 0 }

// relayThroughFor stays pure (it is the thing worth unit-testing); this is the
// counting wrapper the live swarm actually calls.
function decideRelay ({ force, randomized, useRelay, relayKey }) {
  stats.dials++
  const key = relayThroughFor({ force, randomized, useRelay, relayKey })
  if (key) stats.offered++
  else if (force || randomized) stats.suppressed++
  else stats.direct++
  return key
}

// The `createSwarm` injection point @peerloom/core's engine already exposes.
// Core builds `new Hyperswarm({ keyPair })` by default; the ONLY thing added
// here is the relayThrough policy, so everything above the socket - pairing,
// replication, the private/shared base split - is byte-for-byte unchanged.
//
// The swarm's DHT is then wrapped by relayingDht, so the swarm's own dials switch
// a peer to the relay after any failed direct dial, not only after the three
// codes Hyperswarm counts. The server the swarm built before the wrap keeps the
// plain DHT, which is fine: only outbound dials pick a relay.
function createRelaySwarm ({ keyPair, localDb }) {
  const Hyperswarm = require('hyperswarm')
  // Hyperswarm can swap a working connection for a dead one; see src/hyperswarmDupPatch.js.
  require('./hyperswarmDupPatch').applyDupFix(Hyperswarm)
  if (localDb) hydrateUseRelay(localDb)
  const swarm = new Hyperswarm({
    keyPair,
    relayThrough: (force, swarm) => decideRelay({
      force,
      randomized: !!(swarm && swarm.dht && swarm.dht.randomized),
      useRelay: useRelayCached() === true,
      relayKey: RELAY_PUBLIC_KEY
    })
  })
  swarm.dht = relayingDht(swarm.dht)
  return swarm
}

// Outbound dials go through this wrapper: the swarm's own (createRelaySwarm
// above) and the seeder dials (src/seeders.js), which are raw DHT connects
// outside Hyperswarm. Direct goes first. Once a direct dial to a key has failed,
// later dials to that key go through the relay, within the same privacy toggle.
// A seeder on a home server is often reachable from a phone on the same network
// only through the relay.
//
// Hyperswarm alone only switches a peer to the relay after HOLEPUNCH_ABORTED,
// HOLEPUNCH_DOUBLE_RANDOMIZED_NATS or REMOTE_NOT_HOLEPUNCHABLE. hyperdht can end
// a direct dial in many other ways: HOLEPUNCH_PROBE_TIMEOUT when the phone has
// not worked out its NAT type yet, CANNOT_HOLEPUNCH, REMOTE_NOT_HOLEPUNCHING,
// REMOTE_ABORTED, a dht-rpc REQUEST_TIMEOUT in the middle of a probe round, a
// handshake that never finishes. After each of those Hyperswarm kept dialling
// direct forever, and two phones on mobile data never synced (PearList field
// reports 2026-10-15 and 2026-12-04). So ANY dial that errors before it opened
// switches that peer, except the failures below, where the other phone was never
// reached or nothing about the path is wrong, so a relay cannot help.
const NOT_A_PATH_FAILURE = new Set([
  'PEER_NOT_FOUND', 'PEER_CONNECTION_FAILED', 'SUSPENDED', 'NODE_DESTROYED',
  'DUPLICATE_CONNECTION', 'SERVER_INCOMPATIBLE', 'SERVER_ERROR',
  'KEYPAIR_ALREADY_USED', 'ALREADY_LISTENING'
])

// The newest failed direct dial, for Settings -> Connection details, so a field
// report can say what actually happened instead of "it did not sync".
let lastFailure = null
// How many dials THIS phone sent through the relay.
let relayDials = 0
function lastDirectFailure () { return lastFailure }
function relayDialCount () { return relayDials }

// The wrappers made so far, so wrapping one again hands back the same one.
// The seeder code wraps `swarm.dht`, which is already a wrapper.
const wrappers = new WeakSet()

// `relayKey` is overridable for TESTS ONLY, so a test can relay through its own
// node on a local testnet.
function relayingDht (dht, { relayKey = RELAY_PUBLIC_KEY } = {}) {
  if (wrappers.has(dht)) return dht
  const b4a = require('b4a')
  const failed = new Set()
  // A failed dial is a fact about the network it happened on. After a network
  // change (mobile data to wifi, say) go direct first again, so two phones that
  // now share a wifi do not keep routing through the relay.
  if (typeof dht.on === 'function') dht.on('network-change', () => failed.clear())
  function connect (remotePublicKey, opts = {}) {
    const key = b4a.toString(remotePublicKey, 'hex')
    const force = failed.has(key)
    const policy = { force, randomized: !!dht.randomized, useRelay: useRelayCached() === true, relayKey }
    let relayThrough = opts.relayThrough || null
    if (!relayThrough) {
      if (!('relayThrough' in opts)) {
        // A seeder dial: nothing has decided yet, so decide and count it here.
        relayThrough = decideRelay(policy)
      } else if (force) {
        // A Hyperswarm dial. Its own policy already ran and counted this as a
        // direct dial, because Hyperswarm did not see the failure. Switch it.
        relayThrough = relayThroughFor(policy)
        if (relayThrough) { stats.direct = Math.max(0, stats.direct - 1); stats.offered++ }
      }
    }
    const viaRelay = !!relayThrough
    if (viaRelay) relayDials++
    const socket = dht.connect(remotePublicKey, relayThrough && relayThrough !== opts.relayThrough ? { ...opts, relayThrough } : opts)
    let opened = false
    socket.on('open', () => { opened = true })
    socket.on('error', (err) => {
      // A connection that opened and later dropped found its path. Only a dial
      // that never opened says anything about the route.
      if (opened || viaRelay) return
      const code = (err && err.code) || 'UNKNOWN'
      if (NOT_A_PATH_FAILURE.has(code)) return
      failed.add(key)
      lastFailure = { code, at: Date.now() }
    })
    return socket
  }
  const wrapper = new Proxy(dht, {
    get (target, prop) {
      if (prop === 'connect') return connect
      const v = Reflect.get(target, prop, target)
      return typeof v === 'function' ? v.bind(target) : v
    }
  })
  wrappers.add(wrapper)
  return wrapper
}

// Test-only: forget the last failure and the relayed-dial count.
function _resetFailures () { lastFailure = null; relayDials = 0 }

module.exports = {
  relayingDht,
  NOT_A_PATH_FAILURE,
  lastDirectFailure,
  relayDialCount,
  _resetFailures,
  RELAY_PUBLIC_KEY,
  RELAY_PUBLIC_KEY_Z,
  NETWORK_KEY,
  relayThroughFor,
  decideRelay,
  relayStats,
  setUseRelay,
  useRelayCached,
  hydrateUseRelay,
  createRelaySwarm,
  _resetUseRelay,
  _resetStats
}
