// The device-link-backed implementation of PearPetal's PRIVATE base operations
// (proposals/2026-07-12-adopt-device-link.md, SLICE 2). It exposes exactly the
// operations petalMethods.js performs against the private base today, so SLICE 2b
// can thread the method table through it with a flag branch:
//
//   if (DEVICE_LINK_ENABLED) return dlStore.X(ctx, ...)   // this module
//   else <existing core-group logic>                       // unchanged
//
// Only the PRIVATE base moves to device-link; partner sharing stays on
// @peerloom/core. Identity model = coexist: rows are still signed with the core
// per-device key (signValue below), exactly as the core-group path; the mnemonic
// device-link derives is only the recovery + pairing anchor.
//
// Data model mapping:
//   day:{yyyymmdd} / period:{yyyymmdd}  -> appended to the personal base as
//       { op:'put', type, key, value } records; device-link's apply validates the
//       signature and mirrors each accepted row into localDb (the read surface),
//       reusing PearPetal's own LWW decision. NOTE the op SHAPE differs from the
//       core-group path ({type:'put',...}) - device-link keys put/del off `op.op`
//       and the record type off `op.type`.
//   device:{pubkey}                     -> NOT stored here; the roster is
//       device-link's native deviceMeta (listLinkedDevices / setDeviceNickname).

const b4a = require('b4a')
const { signValue } = require('@peerloom/core/records')
const { getDeviceLink, currentDeviceLink, setPhoneName, noteName, makeKeystore, republishOnce } = require('./deviceLink')
const deviceNotice = require('./deviceNotice')

function pubkeyHex (ctx) { return b4a.toString(ctx.identity.publicKey, 'hex') }

// Stamp authorship + a fresh updatedAt, then sign - identical to petalMethods'
// signRow, so a device-link-path row is byte-compatible with the apply gate.
function signRow (ctx, value, updatedAt = Date.now()) {
  return signValue({ ...value, pubkey: pubkeyHex(ctx), updatedAt }, ctx.identity.secretKey)
}

// Which device-link record type a private-base key appends as. Only the
// date-keyed cycle rows go through the record path.
function typeForKey (key) {
  if (typeof key === 'string' && key.startsWith('day:')) return 'day'
  if (typeof key === 'string' && key.startsWith('period:')) return 'period'
  return null
}

// Parse a `pearpetal://pair?topic=..&handshake=..&identity=..&expires=..&v=2` URL (as
// minted by device-link's startPairing) into the shape consumePairLink wants.
// Manual query parse - no global URL/URLSearchParams dependency in the Bare
// runtime. Accepts a bare query string or a full URL.
function parsePairUrl (url) {
  const q = String(url == null ? '' : url).split('?')[1] || String(url || '')
  const p = {}
  for (const kv of q.split('&')) {
    const i = kv.indexOf('=')
    if (i < 0) continue
    p[decodeURIComponent(kv.slice(0, i))] = decodeURIComponent(kv.slice(i + 1))
  }
  return { topic: p.topic, handshake: p.handshake, identity: p.identity, expiresMs: Number(p.expires), ...(p.v ? { v: Number(p.v) } : {}) }
}

// --- lifecycle -------------------------------------------------------------

// Does this device have a personal base yet? (getDeviceLink starts the engine,
// which opens the base if personalMeta:bootstrap was persisted.)
async function exists (ctx) {
  const dl = await getDeviceLink(ctx)
  return dl.isEnabled
}

// Start tracking: mint the personal base (idempotent - device-link's enable()
// no-ops if personalMeta:bootstrap already exists).
async function enable (ctx) {
  const dl = await getDeviceLink(ctx)
  return dl.enable()
}

// --- own-device linking (QR-first, DECISIONS 2026-07-12) -------------------

// Mint a pair link for another of the owner's devices to scan. Returns the URL
// (rendered as a QR by the UI) + expiry.
async function linkInvite (ctx) {
  const dl = await getDeviceLink(ctx)
  if (!dl.isEnabled) throw new Error('start tracking on this device first')
  const p = await dl.startPairing()
  return { inviteKey: p.url, url: p.url, expiresAt: p.expiresAt }
}

// Link THIS (fresh) device by consuming a scanned pair URL. Resolves once paired
// (this device is a writer on the founder's personal base). Refuses if this
// device already has its own cycle, to avoid a split identity.
// The other phone asks first, so this can take until the code runs out. `phoneName` is
// shown there. Returns { cancelled: true } when the person cancels here.
async function linkJoin (ctx, inviteKey, phoneName) {
  const dl = await getDeviceLink(ctx)
  if (dl.isEnabled) throw new Error('this device is already tracking a cycle')
  const link = parsePairUrl(inviteKey)
  if (!link.topic || !link.handshake || !link.identity) throw new Error('invalid pair link')
  setPhoneName(phoneName)
  if (phoneName) await noteName(ctx.localDb, phoneName)
  await deviceNotice.joining(ctx.localDb)
  try {
    await dl.consumePairLink(link)
    await deviceNotice.joined(ctx.localDb)
  } catch (e) {
    await deviceNotice.notJoined(ctx.localDb)
    if (e && e.code === 'stopped') return { cancelled: true }
    if (/expired/.test(e?.message)) throw new Error('That code ran out. Show a new one on your other device, under Your devices.')
    throw e
  } finally {
    ctx.emit('pairingNumber', { number: null })
  }
  return { writable: !!(dl.personalBase && dl.personalBase.writable) }
}

// The person's answer to `pairingConfirm`. No closes the code, so the devices list
// fetches a new one.
async function linkAnswer (ctx, id, yes) {
  const dl = await getDeviceLink(ctx)
  const ok = await dl.answerPairing(id, yes)
  ctx.emit('group:updated', { personal: true })
  return { ok }
}

// Cancel on the new phone.
async function linkCancel (ctx) {
  const dl = await getDeviceLink(ctx)
  if (dl.getPairingStatus().role === 'secondary') dl.cancelPairing()
}

// What LinkConfirm shows when the page was loaded again: the open question (old
// phone) or the number (new phone). codeOpen: a code made here still works.
function linkStatus () {
  const dl = currentDeviceLink()
  const { confirm = null, number = null, role = null } = dl ? dl.getPairingStatus() : {}
  return { confirm, number, codeOpen: role === 'primary' }
}

// --- reads / writes --------------------------------------------------------

// Flush the personal base's apply (so the mirror reflects the latest appends)
// before a read - the analog of core's `base.update()`.
async function update (ctx) {
  const dl = await getDeviceLink(ctx)
  if (dl.personalBase) await dl.personalBase.update()
}

// Sign + append one private-base row (day/period). Value is RAW (signed here),
// matching petalMethods' putRow. Returns the signed row.
async function put (ctx, key, value, updatedAt) {
  const type = typeForKey(key)
  if (!type) throw new Error('privateStore.put: unsupported key ' + key)
  const dl = await getDeviceLink(ctx)
  // A removed device can no longer write; say so instead of dropping the save.
  if (!dl.isWritable() && (await deviceStatus(ctx)).removed) throw new Error(REMOVED_MESSAGE)
  const signed = signRow(ctx, value, updatedAt)
  await dl.personalBase.append({ op: 'put', type, key, value: signed })
  return signed
}

// Write many rows ([key, value]), in groups: one append per row takes minutes for a
// log of many years. The rows are the same as put() writes.
const PUT_GROUP = 100
async function putAll (ctx, rows) {
  const dl = await getDeviceLink(ctx)
  if (!dl.isWritable() && (await deviceStatus(ctx)).removed) throw new Error(REMOVED_MESSAGE)
  for (let i = 0; i < rows.length; i += PUT_GROUP) {
    await dl.personalBase.append(rows.slice(i, i + PUT_GROUP).map(([key, value]) => ({ op: 'put', type: typeForKey(key), key, value: signRow(ctx, value) })))
  }
}

// Read one mirrored row (caller has already update()'d if it needs freshness).
async function getRow (ctx, key) {
  return (await ctx.localDb.get(key).catch(() => null))?.value ?? null
}

// update() + read, matching petalMethods' readRow(base, key).
async function readRow (ctx, key) {
  await update(ctx)
  return getRow(ctx, key)
}

// Range scan over the mirrored rows (DAY_RANGE / PERIOD_RANGE). Same async
// iterable shape as base.view.createReadStream. Caller update()s first.
function createReadStream (ctx, range) {
  return ctx.localDb.createReadStream(range)
}

// --- device roster (device-link native deviceMeta) ------------------------

// Map device-link's linked-device roster to the { pubkey, label, self } shape the
// UI's device:getAll returns (writerKey stands in for pubkey; nickname for label).
async function listDevices (ctx) {
  const dl = await getDeviceLink(ctx)
  const rows = await dl.listLinkedDevices()
  return rows.map((r) => ({ pubkey: r.writerKey, label: r.nickname || 'Device', named: !!r.nickname, self: !!r.self }))
}

// Was this device removed from the person's own devices on another device?
// device-link revokes a removed device's writer key, so it stops being writable.
// A device that is still linking is not writable yet either, so "removed" needs
// it to have been writable once (noted here the first time it is).
const EVER_WRITABLE = 'local:everWritable'
async function deviceStatus (ctx) {
  const dl = await getDeviceLink(ctx)
  if (!dl.personalBase) return { removed: false }
  if (dl.isWritable()) {
    if (!(await ctx.localDb.get(EVER_WRITABLE).catch(() => null))) await ctx.localDb.put(EVER_WRITABLE, { at: Date.now() })
    return { removed: false }
  }
  return { removed: !!(await ctx.localDb.get(EVER_WRITABLE).catch(() => null)) }
}

// Linked devices the person has not been told about yet (src/deviceNotice.js).
async function newDevices (ctx) {
  return (await deviceNotice.newDevices(await getDeviceLink(ctx), ctx.localDb)).map((d) => ({ pubkey: d.writerKey, name: d.nickname || null }))
}
async function devicesSeen (ctx, pubkeys) { await deviceNotice.seen(await getDeviceLink(ctx), ctx.localDb, pubkeys) }

async function setDeviceLabel (ctx, label) {
  const dl = await getDeviceLink(ctx)
  await dl.setDeviceNickname(String(label).slice(0, 64))
}

// --- recovery phrase (SLICE 4) --------------------------------------------

// The device-link mnemonic (SLIP-48 recovery phrase). Anchor only (decision #5):
// it recovers identity + re-pairs devices; recovering the cycle log itself still
// needs a backup file. Read straight from the keystore.
async function getRecoveryPhrase (ctx) {
  return makeKeystore(ctx.localDb).getMnemonic()
}

// --- owner profile sync across own devices (SLICE 4b) ---------------------

// Publish the owner's person-profile (name + avatar pointer) onto the personal
// base as device-link's built-in identityProfile record, so it replicates to the
// owner's other devices (mirror folds it into their localDb `profile`, LWW). Not
// signed - the personal base is already writer-bounded to the owner's own devices.
// No-op (returns false) until a writable personal base exists.
async function putProfile (ctx, value) {
  const dl = await getDeviceLink(ctx)
  if (!dl.personalBase || !dl.personalBase.writable) return false
  await dl.personalBase.append({ op: 'put', type: 'identityProfile', key: 'identityProfile', value })
  return true
}

// Publish the owner's device-local settings (prefs) onto the personal base so they
// sync across own devices. Value carries updatedAt for LWW. No-op until writable.
async function putPrefs (ctx, value) {
  const dl = await getDeviceLink(ctx)
  if (!dl.personalBase || !dl.personalBase.writable) return false
  await dl.personalBase.append({ op: 'put', type: 'ownerPrefs', key: 'ownerPrefs', value })
  return true
}

// --- partner share rows (src/shareRows.js) ---------------------------------

// Share rows hold share keys, so they go only into an encrypted personal base
// (proposals/2026-12-04-partner-shares-follow-your-devices.md, decision 3).
async function canWriteShareRows (ctx) {
  const dl = await getDeviceLink(ctx)
  return !!(dl.personalBase && dl.isEncrypted && dl.personalBase.writable)
}

// Sign + append one share row. Returns the signed row, or null when this
// device may not write share rows (unencrypted base, not writable).
async function putShareRow (ctx, type, key, value) {
  if (!(await canWriteShareRows(ctx))) return null
  const dl = await getDeviceLink(ctx)
  const signed = signRow(ctx, value)
  await dl.personalBase.append({ op: 'put', type, key, value: signed })
  return signed
}

// Remove a linked device: it can no longer write, and the devices that stay move to
// a fresh base it cannot open. Returns { appPubkey, moved, why }. `why` says why the
// move did not happen, 'devices-not-ready' when one that stays has an older app.
async function removeDevice (ctx, writerKey) {
  const dl = await getDeviceLink(ctx)
  const r = await dl.removeDevice(writerKey, { move: true })
  if (r.self) throw new Error('This is the device you are using.')
  if (!r.revoked && !r.hidden) throw new Error('Could not remove that device. Try again.')
  // Alone on a fresh base, which starts empty: put the log in it now.
  if (r.rotated?.rotated && !r.rotated.moved) await republishOnce(dl)
  return { appPubkey: r.appPubkey || null, moved: !!r.rotated?.rotated, why: r.rotated?.why || null }
}

// The names of other devices whose app is too old to follow a move (before 1.0.12).
async function devicesNotReady (ctx) {
  const rows = await (await getDeviceLink(ctx)).listLinkedDevices()
  return rows.filter((d) => !d.self && !(d.sealKey && Array.isArray(d.caps) && d.caps.includes('moveOnRemove1'))).map((d) => d.nickname || 'Device')
}

const REMOVED_MESSAGE = 'This device was removed from your PearPetal on another device, so it cannot save anything. Use your other device.'

module.exports = {
  deviceStatus,
  REMOVED_MESSAGE,
  typeForKey,
  parsePairUrl,
  exists,
  enable,
  linkInvite,
  linkJoin,
  linkAnswer,
  linkCancel,
  linkStatus,
  update,
  put,
  putAll,
  getRow,
  readRow,
  createReadStream,
  listDevices,
  newDevices,
  devicesSeen,
  setDeviceLabel,
  getRecoveryPhrase,
  putProfile,
  putPrefs,
  removeDevice,
  devicesNotReady,
  canWriteShareRows,
  putShareRow,
}
