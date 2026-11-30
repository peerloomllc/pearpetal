// PearPetal Bare worklet entry. All the P2P plumbing lives in @peerloom/core;
// this wires PearPetal's private-base merge rules and its method table into the
// engine and starts the IPC loop. The RN shell sends { id, method, args } over
// BareKit IPC; init / group:create / group:join are engine builtins, the
// cycle:* / device:* / day:* / period:* methods come from petalMethods.

// Fix hypercore's crash after a flush before any core opens
// (see hypercoreSnapshotPatch.js).
require('./hypercoreSnapshotPatch').applySnapshotFlushFix(require('hypercore/lib/session-state'))

const { createGroupEngine } = require('@peerloom/core/engine')
const { applyPetalOp } = require('./petalWire')
const petalMethods = require('./petalMethods')
const { mintAddWriter, authorizeWriter } = require('./admission')

// Device-link (private base + mnemonic identity + own-device linking) wiring.
// Required here so it is part of the worklet bundle and its native deps resolve
// NOW, even though it stays DORMANT until DEVICE_LINK_ENABLED flips. SLICE 2
// reroutes cycle:create / link:join through it (QR-first, per DECISIONS
// 2026-07-12) and constructs it on the shared runtime. See src/deviceLink.js.
const { isDeviceLinkEnabled } = require('./deviceLink')
// The off-LAN backstop: the swarm may retry a failed hole-punch through the
// shared PeerLoom blind relay. See src/relay.js and
// proposals/2026-07-23-blind-relay.md.
const { createRelaySwarm } = require('./relay')
// The device-link-backed private store (SLICE 2). Required so it is in the
// worklet bundle; petalMethods routes its private-base calls through it when the
// flag is on. Inert while the flag is off.
require('./privateStore')
if (isDeviceLinkEnabled()) {
  // The method table (petalMethods) does the actual routing per-call; nothing
  // extra is needed at bring-up. Kept as a marker for the flip point.
}

const engine = createGroupEngine({
  appId: 'pearpetal',
  applyOps: applyPetalOp,
  methods: petalMethods,
  // Shared-base writer-admission gating (per-person shares Part B): only the
  // owner admits partners; a partner cannot admit a third party. Private-base
  // device linking is unaffected. See src/admission.js.
  mintAddWriter,
  authorizeWriter,
  // Same Hyperswarm core would have built, plus the direct-first relay policy.
  // The engine calls this during init, AFTER localDb is ready, so passing
  // `engine.localDb` here is safe and lets the policy hydrate the user's
  // privacy toggle without a second store handle.
  createSwarm: ({ keyPair }) => createRelaySwarm({ keyPair, localDb: engine.localDb }),
  // Auto-prune old already-applied blocks every 30 min, keeping a generous
  // recent buffer so small logs are untouched.
  retentionInterval: 30 * 60 * 1000,
  retentionKeepRecent: 512,
})

// Tee the IPC through src/trace.js so a stuck request shows up in a file we can
// pull off an iPhone. Only on a phone: tests and node drive the engine directly.
if (typeof BareKit !== 'undefined') {
  const trace = require('./trace')
  BareKit.IPC.on('data', (chunk) => { try { trace.onIn(chunk) } catch {} })
  engine.start({ read: BareKit.IPC, write: (buf) => { try { trace.onOut(buf) } catch {} return BareKit.IPC.write(buf) } })
} else {
  engine.start()
}

// bare-kit suspends this worklet when the app goes to the background and
// resumes it on return. Without telling the swarm, the DHT and its connections
// sat frozen and a phone took about 2 minutes after reopening to reach another
// one (measured in PearCare 2026-11-29: 127 s before, 29 s after, PR #36 there).
// Hyperswarm's suspend()/resume() closes connections cleanly and, on resume,
// refreshes the DHT and every topic. Chained so a quick background-then-front
// runs the suspend to the end before the resume.
if (typeof Bare !== 'undefined') {
  let swarmStep = Promise.resolve()
  const swarmLifecycle = (name, fn) => {
    swarmStep = swarmStep.then(async () => {
      const sw = engine.swarm
      if (!sw) return
      const t = Date.now()
      try { await fn(sw); console.warn('[swarm] ' + name + ' in ' + (Date.now() - t) + 'ms') } catch (e) { console.warn('[swarm] ' + name + ' failed: ' + ((e && e.message) || String(e))) }
    })
  }
  try {
    Bare.on('suspend', () => swarmLifecycle('suspend', (sw) => sw.suspend()))
    Bare.on('resume', () => swarmLifecycle('resume', (sw) => sw.resume()))
  } catch {}
}

// Opt-in seeder (src/seeders.js, proposals/2026-10-14-opt-in-seeder.md). Started
// once the engine has its swarm, which arrives with `init`. It stays idle until the
// owner pairs a seeder or a partner share lists one.
const seedingTimer = setInterval(() => {
  if (!engine.swarm || !engine.localDb) return
  clearInterval(seedingTimer)
  try { require('./seeders').getSeeding(engine).start() } catch {}
}, 1000)
