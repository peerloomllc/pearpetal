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
//   PETAL_NEW_LINKS    '1' = share:create hands out links for one person
//   PETAL_OLD_CAPS     '1' = says it cannot follow a move after a removal, as before 1.0.12

const Corestore = require('corestore')
const Hyperswarm = require('hyperswarm')
const { createGroupEngine } = require('@peerloom/core/engine')
const { applyPetalOp } = require('../../src/petalWire')
const petalMethods = require('../../src/petalMethods')
const { mintAddWriter, authorizeWriter } = require('../../src/admission')
const deviceLink = require('../../src/deviceLink')
const { createRelaySwarm } = require('../../src/relay')

if (process.env.PETAL_UNENCRYPTED === '1' && deviceLink._setEncryptNewBasesForTest) deviceLink._setEncryptNewBasesForTest(false)
try {
  const ss = require('../../src/shareSync')
  if (process.env.PETAL_REPROJECT_MS && ss._setReprojectDelayForTest) ss._setReprojectDelayForTest(Number(process.env.PETAL_REPROJECT_MS))
} catch {} // not on builds before shareSync existed

if (process.env.PETAL_NEW_LINKS === '1') require('../../src/shareInvites')._setNewLinksForTest(true)
if (process.env.PETAL_OLD_CAPS === '1') {
  const meta = require('@peerloom/device-link/device-meta')
  const build = meta.buildDeviceMetaRow
  meta.buildDeviceMetaRow = (o) => build({ ...o, patch: { ...o.patch, caps: (o.patch.caps || []).filter((c) => c !== 'moveOnRemove1') } })
}

const bootstrap = process.env.PETAL_BOOTSTRAP ? JSON.parse(process.env.PETAL_BOOTSTRAP) : undefined
// Everything this phone holds of one share, for the tests.
let seeding = null
const testMethods = {
  'test:rows': async ({ groupId }, ctx) => {
    const base = ctx.bases.get(groupId)
    if (!base) return null
    const out = {}
    for await (const { key, value } of base.view.createReadStream()) out[key.toString()] = value
    return out
  },
  // The first ten minutes after this phone was linked are over (src/deviceNotice.js).
  'test:settled': async (_args, ctx) => {
    const { KNOWN_KEY } = require('../../src/deviceNotice')
    await ctx.localDb.put(KNOWN_KEY, { ...(await ctx.localDb.get(KNOWN_KEY)).value, until: 0 })
  },
  'test:startSeeder': async (_args, ctx) => {
    seeding = require('../../src/seeders').getSeeding(ctx.engine)
    seeding.start()
    return { ok: true }
  },
  'test:personalCore': async (_args, ctx) => {
    const dl = await deviceLink.getDeviceLink(ctx.engine)
    if (!dl?.personalBase) return null
    await dl.personalBase.update()
    return { key: dl.personalBase.key.toString('hex'), localKey: dl.personalBase.local.key.toString('hex'), length: dl.personalBase.local.length }
  },
}
const engine = createGroupEngine({
  appId: 'pearpetal',
  corestore: new Corestore(process.env.PETAL_DIR),
  createSwarm: ({ keyPair }) => bootstrap
    ? new Hyperswarm({ keyPair, bootstrap })
    : createRelaySwarm({ keyPair, localDb: engine.localDb }),
  applyOps: applyPetalOp,
  methods: { ...petalMethods, ...testMethods },
  mintAddWriter,
  authorizeWriter,
  retentionKeepRecent: 512,
})
engine.start({ read: process.stdin, write: (buf) => process.stdout.write(buf) })

async function shutdown () {
  if (seeding) { try { await seeding.close() } catch {} }
  try { await engine.close() } catch {}
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.stdin.on('end', shutdown)
