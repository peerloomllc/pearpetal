// Partner shares follow the person's linked devices
// (proposals/2026-12-04-partner-shares-follow-your-devices.md, Part 1).
//
// Every share a device makes or follows is written to the personal base as a
// shareOut: or shareIn: row (src/shareRows.js), only while that base is
// encrypted. sync() then makes each device match the rows:
//   - a live row this device has not opened: join the base, read only. The
//     membership is marked `linked`, so this device never writes the
//     projection, share:meta or a member row for it.
//   - a removed (shareOut) or left (shareIn) row: close the base here.
//   - a shareOut row ended on another device: the device that made the share
//     writes the share:meta tombstone, the others mark it ended.
//   - a share this device has with no row yet (made before this change, or
//     before the base was encrypted): write the row.
// The device that made a share also sends the projection again when the
// personal base changes (a day logged on another device), debounced.

const b4a = require('b4a')
const { defaultEncodeInvite } = require('@peerloom/core/engine')
const { isDeviceLinkEnabled, currentDeviceLink, onPersonalUpdated } = require('./deviceLink')
const ps = require('./privateStore')
const rows = require('./shareRows')
const trace = require('./trace')

const { SHARE_OUT, SHARE_IN } = rows
const SYNC_DELAY_MS = 300
let reprojectDelayMs = 10_000
function _setReprojectDelayForTest (ms) { reprojectDelayMs = ms }

let hooks = { refreshShares: async () => {}, revokeShareMeta: async () => {}, onEnded: () => {}, onPersonal: () => {} }
function configure (h) { hooks = { ...hooks, ...h } }

const pubkeyHex = (ctx) => b4a.toString(ctx.identity.publicKey, 'hex')
const mark = (name, extra) => { try { trace.mark(name, extra) } catch {} }

// One state per runtime (keyed by localDb, so tests can run several).
const states = new WeakMap()
function stateFor (ctx) {
  let st = states.get(ctx.localDb)
  if (!st) { st = { ctx, timer: null, reproject: null, running: null, again: false }; states.set(ctx.localDb, st) }
  st.ctx = ctx
  return st
}

async function getRec (ctx, groupId) {
  return (await ctx.localDb.get('groups:joined:' + groupId).catch(() => null))?.value || null
}
async function putRec (ctx, groupId, rec) { await ctx.localDb.put('groups:joined:' + groupId, rec) }
async function getRow (ctx, type, groupId) {
  return (await ctx.localDb.get(rows.rowKey(type, groupId)).catch(() => null))?.value || null
}
async function listRows (ctx, type) {
  const out = []
  for await (const { value } of ctx.localDb.createReadStream(rows.rowRange(type))) if (value && value.groupId) out.push(value)
  return out
}
async function allRecs (ctx) {
  const out = []
  for await (const { value } of ctx.localDb.createReadStream({ gt: 'groups:joined:', lt: 'groups:joined:~' })) if (value && value.groupId) out.push(value)
  return out
}

function inviteFor (r) {
  return defaultEncodeInvite({ groupId: r.groupId, groupKey: r.groupKey, encryptionKey: r.encryptionKey, bootstrap: r.bootstrap, name: r.name || '' })
}

// --- writing rows ------------------------------------------------------------

// Write this device's view of a share it made or follows. Returns the signed
// row or null (no encrypted base, not writable, or the share already ended).
async function writeRow (ctx, type, rec, extra = {}) {
  if (!isDeviceLinkEnabled() || !rec || !rec.groupId) return null
  if (rows.isGone(type, await getRow(ctx, type, rec.groupId))) return null
  const me = pubkeyHex(ctx)
  const base = type === SHARE_OUT
    ? { createdBy: rec.createdBy || me, createdAt: rec.createdAt || rec.joinedAt || Date.now(), scope: rec.scope || 'phase', notes: !!rec.notes, seeder: !!rec.seeder, revoked: !!rec.revoked, ...(rec.revokedAt ? { revokedAt: rec.revokedAt } : {}) }
    : { joinedBy: rec.joinedBy || me, joinedAt: rec.joinedAt || Date.now() }
  const value = rows.rowFromRecord(type, { ...rec, ...base }, extra)
  try {
    const signed = await ps.putShareRow(ctx, type, rows.rowKey(type, rec.groupId), value)
    if (signed) mark('share:row', { type, gid: rec.groupId.slice(0, 8) })
    return signed
  } catch { return null }
}

// End a share for good on every device: a row with no keys.
async function writeGone (ctx, type, groupId) {
  if (!isDeviceLinkEnabled()) return null
  if (rows.isGone(type, await getRow(ctx, type, groupId))) return null
  try {
    const signed = await ps.putShareRow(ctx, type, rows.rowKey(type, groupId), rows.goneRow(type, groupId))
    if (signed) mark('share:row', { type, gid: groupId.slice(0, 8), gone: true })
    return signed
  } catch { return null }
}

// --- following the rows ------------------------------------------------------

async function closeShare (ctx, groupId) {
  await ctx.localDb.del('groups:joined:' + groupId).catch(() => {})
  await ctx.destroyGroup(groupId).catch(() => {})
  mark('share:close', { gid: groupId.slice(0, 8) })
  try { ctx.emit('group:updated', { groupId, share: 'closed' }) } catch {}
}

async function mountShare (ctx, type, row) {
  if (!rows.hasKeys(row)) return false
  let rec = await getRec(ctx, row.groupId)
  if (!rec) {
    try {
      // Own devices announce an owned share so the partner can fetch from this
      // one when the phone that made it is off. A followed share stays
      // client-only, as partner:join does.
      await ctx.joinGroup({ inviteKey: inviteFor(row), announce: type === SHARE_OUT })
    } catch (e) {
      mark('share:mount failed', { gid: row.groupId.slice(0, 8), err: e && e.message })
      return false
    }
    rec = await getRec(ctx, row.groupId) || { groupId: row.groupId }
  }
  const next = type === SHARE_OUT
    ? { ...rec, kind: 'shared-out', linked: true, ...(row.createdBy ? { createdBy: row.createdBy } : {}), scope: row.scope || 'phase', notes: !!row.notes, seeder: !!row.seeder, createdAt: row.createdAt || rec.joinedAt || Date.now(), revoked: !!row.revoked, ...(row.revokedAt ? { revokedAt: row.revokedAt } : {}) }
    : { ...rec, kind: 'shared-in', linked: true, ...(row.joinedBy ? { joinedBy: row.joinedBy } : {}), ...(row.joinedAt ? { joinedAt: row.joinedAt } : {}) }
  await putRec(ctx, row.groupId, next)
  mark('share:mount', { type, gid: row.groupId.slice(0, 8) })
  try { ctx.emit('group:updated', { groupId: row.groupId, share: 'mounted' }) } catch {}
  return true
}

async function syncOnce (ctx) {
  if (!isDeviceLinkEnabled() || !ctx || !ctx.store || !ctx.localDb) return
  // Never start device-link from here: only follow one that is running, so a
  // timer left over from a closed runtime cannot open a base on a closed store.
  const dl = currentDeviceLink()
  if (!dl || !dl.personalBase) return
  const st = states.get(ctx.localDb)
  if (st && st.dl && st.dl !== dl) return // this runtime's device-link is gone

  // Shares this person made.
  for (const row of await listRows(ctx, SHARE_OUT)) {
    const rec = await getRec(ctx, row.groupId)
    if (rows.isGone(SHARE_OUT, row)) {
      if (rec || ctx.bases.get(row.groupId)) await closeShare(ctx, row.groupId)
      continue
    }
    if (!rec) { await mountShare(ctx, SHARE_OUT, row); continue }
    if (rec.kind !== 'shared-out') continue
    if (rec.linked) {
      // Keep this device's copy of the settings in step with the row.
      const want = { scope: row.scope || 'phase', notes: !!row.notes, seeder: !!row.seeder, revoked: !!row.revoked }
      if (rec.scope !== want.scope || !!rec.notes !== want.notes || !!rec.seeder !== want.seeder || !!rec.revoked !== want.revoked) {
        await putRec(ctx, row.groupId, { ...rec, ...want, ...(row.revokedAt ? { revokedAt: row.revokedAt } : {}) })
        try { ctx.emit('group:updated', { groupId: row.groupId }) } catch {}
      }
    } else if (row.revoked && (!rec.revoked || rec.revokePending)) {
      // Ended on another device (or a prior tombstone write failed): this one
      // made the share, so it writes the tombstone the partner sees. Only mark
      // revoked once the tombstone write succeeds so transient failures retry.
      try {
        await hooks.revokeShareMeta(ctx, row.groupId)
        const next = { ...rec, revoked: true, revokedAt: row.revokedAt || rec.revokedAt || Date.now() }
        delete next.revokePending
        await putRec(ctx, row.groupId, next)
        hooks.onEnded(ctx)
        mark('share:ended elsewhere', { gid: row.groupId.slice(0, 8) })
        try { ctx.emit('group:updated', { groupId: row.groupId }) } catch {}
      } catch {}
    }
  }

  // Shares this person follows.
  for (const row of await listRows(ctx, SHARE_IN)) {
    const rec = await getRec(ctx, row.groupId)
    if (rows.isGone(SHARE_IN, row)) {
      // A device that joined again with the same link after leaving keeps it,
      // for itself only.
      if ((rec && !rec.rejoined) || (!rec && ctx.bases.get(row.groupId))) await closeShare(ctx, row.groupId)
      continue
    }
    if (!rec) await mountShare(ctx, SHARE_IN, row)
  }

  // Shares with no row yet: write one. Only this device's own ones; a linked
  // copy always came from a row.
  if (dl.isEncrypted && dl.personalBase.writable) {
    for (const rec of await allRecs(ctx)) {
      if (rec.linked || rec.rejoined) continue
      const type = rec.kind === 'shared-out' ? SHARE_OUT : rec.kind === 'shared-in' ? SHARE_IN : null
      if (!type || !rec.groupKey || !rec.encryptionKey || !rec.bootstrap) continue
      if (await getRow(ctx, type, rec.groupId)) continue
      await writeRow(ctx, type, rec)
    }
  }
}

function run (st) {
  if (st.running) { st.again = true; return st.running }
  st.running = (async () => {
    do {
      st.again = false
      try { await syncOnce(st.ctx) } catch (e) { mark('share:sync failed', { err: e && e.message }) }
    } while (st.again)
  })().finally(() => { st.running = null })
  return st.running
}

function kick (ctx, delay = SYNC_DELAY_MS) {
  if (!ctx || !ctx.localDb) return
  const st = stateFor(ctx)
  if (st.timer) clearTimeout(st.timer)
  st.timer = setTimeout(() => { st.timer = null; run(st) }, delay)
  if (st.timer.unref) st.timer.unref()
}

// Run sync now and wait for it (methods that need the rows applied first).
async function syncNow (ctx) { return run(stateFor(ctx)) }

// The personal base changed: follow the rows, and send the projection again
// in case the private log changed on another device. refreshShares writes
// only the shares made here and skips rows that are already the same.
function onPersonal (ctx) {
  const st = stateFor(ctx)
  st.dl = currentDeviceLink()
  kick(ctx)
  hooks.onPersonal(ctx)
  if (st.reproject) clearTimeout(st.reproject)
  st.reproject = setTimeout(() => {
    st.reproject = null
    // Only while the device-link that fired this is still the running one.
    if (!st.dl || currentDeviceLink() !== st.dl) return
    hooks.refreshShares(st.ctx).catch(() => {})
  }, reprojectDelayMs)
  if (st.reproject.unref) st.reproject.unref()
}

onPersonalUpdated(onPersonal)

module.exports = {
  configure, writeRow, writeGone, getRow, syncNow, kick, onPersonal,
  _setReprojectDelayForTest,
}
