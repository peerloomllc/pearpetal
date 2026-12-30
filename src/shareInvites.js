// Partner links that let in one person, for a day, on @peerloom/core/invites.
//
// A share keeps its invites in share:meta, in an extra field an older app stores
// and ignores: invites: [{ id, expiresAt, cancelled?, used?: { identity, writerKey, name, at } }].
// Only the phone that made the share may write there, so only that phone answers.
// The link itself stays on that phone (membership record, `link`).
//
// Every version from here on can open such a link. NEW_LINKS decides whether
// share:create hands them out: one version later, so partners have had time to
// update.

const { createInvites, newInvite, readInvite } = require('@peerloom/core/invites')
const { mintAddWriter } = require('./admission')

const NEW_LINKS = false
let newLinks = NEW_LINKS
function newLinksOn () { return newLinks }
function _setNewLinksForTest (v) { newLinks = v == null ? NEW_LINKS : !!v }

const isNewLink = (link) => typeof link === 'string' && link.startsWith('2.')
const invitesOf = (meta) => (Array.isArray(meta?.invites) ? meta.invites.filter((i) => i && typeof i.id === 'string') : [])

// Set by petalMethods: changeMeta(ctx, groupId, fn) changes share:meta one at a
// time, joined(ctx, { id, groupId }) runs once a link has let this phone in.
let hooks = { changeMeta: async () => {}, joined: async () => {} }
function configure (h) { hooks = { ...hooks, ...h } }

async function metaOf (ctx, groupId) {
  const base = ctx.bases.get(groupId)
  return base ? (await base.view.get('share:meta').catch(() => null))?.value || null : null
}

async function active (ctx) {
  const out = []
  for await (const { value } of ctx.localDb.createReadStream({ gt: 'groups:joined:', lt: 'groups:joined:~' })) {
    if (!value || value.kind !== 'shared-out' || value.linked) continue
    for (const i of invitesOf(await metaOf(ctx, value.groupId))) out.push({ id: i.id, groupId: value.groupId, expiresAt: i.expiresAt })
  }
  return out
}

async function lookup (ctx, groupId, id) {
  const meta = await metaOf(ctx, groupId)
  const i = invitesOf(meta).find((x) => x.id === id)
  if (!i) return null
  return { expiresAt: i.expiresAt, cancelled: !!(i.cancelled || meta.revoked), used: i.used || null, role: 'partner' }
}

async function admit (ctx, groupId, id, { identity, writerKey, name }) {
  await hooks.changeMeta(ctx, groupId, (meta) => {
    const i = invitesOf(meta).find((x) => x.id === id)
    if (!i || i.used || i.cancelled || meta.revoked) return null
    const used = { identity, writerKey, at: Date.now(), ...(name ? { name: name.slice(0, 64) } : {}) }
    return { ...meta, invites: invitesOf(meta).map((x) => (x.id === id ? { ...x, used } : x)) }
  })
  const now = await lookup(ctx, groupId, id)
  if (!now || !now.used || now.used.writerKey !== writerKey) return
  const op = await mintAddWriter(writerKey, { base: ctx.bases.get(groupId), groupId, identity: ctx.identity })
  if (op) await ctx.append(groupId, op)
}

const instances = new WeakMap() // engine -> { invites, started, joined: Map(id -> groupId) }

// The invites of this runtime, started on first use after init.
function start (ctx) {
  const engine = ctx.engine
  let it = instances.get(engine)
  if (it) return it.started.then(() => it)
  const joined = new Map()
  const emit = (data) => { try { ctx.emit('group:updated', data) } catch {} }
  const invites = createInvites({
    ctx,
    active: () => active(ctx),
    lookup: (groupId, id) => lookup(ctx, groupId, id),
    admit: (groupId, id, claim) => admit(ctx, groupId, id, claim),
    onJoined: ({ id, groupId }) => {
      hooks.joined(ctx, { id, groupId }).catch(() => {}).then(() => { joined.set(id, groupId); emit({ groupId, share: 'joined' }) })
    },
    onProgress: () => emit({ share: 'waiting' }),
  })
  it = { invites, joined, started: invites.start() }
  instances.set(engine, it)
  const close = engine.close
  engine.close = async (...args) => {
    engine.close = close
    invites.close()
    instances.delete(engine)
    return close(...args)
  }
  it.started.catch(() => { if (instances.get(engine) === it) instances.delete(engine) })
  return it.started.then(() => it)
}

// Answer the invites that are open now (after making or cancelling one).
async function refresh (ctx) { return (await start(ctx)).invites.refresh() }

// Links this phone is waiting to be let in with.
async function pending (ctx) { return (await start(ctx)).invites.pending() }

// How many, read straight from storage: cycle:status asks this and must not wait.
async function waitingCount (ctx) {
  let n = 0
  for await (const _ of ctx.localDb.createReadStream({ gt: 'invites:joining:', lt: 'invites:joining:~' })) n++ // eslint-disable-line no-unused-vars
  return n
}

module.exports = {
  waitingCount, newLinksOn, _setNewLinksForTest, isNewLink, invitesOf, configure,
  newInvite, readInvite, start, refresh, pending,
}
