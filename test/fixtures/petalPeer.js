// One PearPetal "phone" in its own node process: the shipped engine wiring
// (src/bare.js) with the method table, device-link on, driven over stdin and
// stdout as JSON lines, exactly like the BareKit IPC. A process of its own
// because device-link is one instance per worklet (src/deviceLink.js).
//
// env:
//   PETAL_DIR          storage directory
//   PETAL_BOOTSTRAP    JSON list of { host, port } (a testnet); unset = real DHT
//   PETAL_UNENCRYPTED  '1' = found an unencrypted personal base (old installs)
//   PETAL_REPROJECT_MS re-send delay after a personal base change

const Corestore = require('corestore')
const Hyperswarm = require('hyperswarm')
const { createGroupEngine } = require('@peerloom/core/engine')
const { applyPetalOp } = require('../../src/petalWire')
const petalMethods = require('../../src/petalMethods')
const { mintAddWriter, authorizeWriter } = require('../../src/admission')
const deviceLink = require('../../src/deviceLink')

if (process.env.PETAL_UNENCRYPTED === '1' && deviceLink._setEncryptNewBasesForTest) deviceLink._setEncryptNewBasesForTest(false)
try {
  const ss = require('../../src/shareSync')
  if (process.env.PETAL_REPROJECT_MS && ss._setReprojectDelayForTest) ss._setReprojectDelayForTest(Number(process.env.PETAL_REPROJECT_MS))
} catch {} // not on builds before shareSync existed

const bootstrap = process.env.PETAL_BOOTSTRAP ? JSON.parse(process.env.PETAL_BOOTSTRAP) : undefined
const engine = createGroupEngine({
  appId: 'pearpetal',
  corestore: new Corestore(process.env.PETAL_DIR),
  createSwarm: ({ keyPair }) => new Hyperswarm({ keyPair, ...(bootstrap ? { bootstrap } : {}) }),
  applyOps: applyPetalOp,
  methods: petalMethods,
  mintAddWriter,
  authorizeWriter,
  retentionKeepRecent: 512,
})
engine.start({ read: process.stdin, write: (buf) => process.stdout.write(buf) })

async function shutdown () {
  try { await engine.close() } catch {}
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.stdin.on('end', shutdown)
