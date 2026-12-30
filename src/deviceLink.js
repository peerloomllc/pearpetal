// PearPetal <-> @peerloom/device-link wiring (the private base + own-device
// linking + mnemonic identity). Built per proposals/2026-07-12-adopt-device-link.md.
//
// SLICE 1 (this file): the integration layer only - a localDb-backed keystore
// adapter, and a flag-gated factory that constructs + starts the device-link
// engine on the SHARED runtime (the same Corestore + Hyperswarm + localDb the
// @peerloom/core group engine already owns, reached through the method context's
// ctx.store / ctx.swarm / ctx.localDb, added in peerloom-core PR #15).
//
// It is DORMANT until DEVICE_LINK_ENABLED flips: nothing in the shipped app
// calls getDeviceLink() yet, so cycle:create / link:join stay on the core-group
// private base. SLICE 2 flips the flag and reroutes those methods (QR-first
// linking per DECISIONS 2026-07-12), adds the export/import migration, the
// recovery-phrase UI, and gates the flip on the B->A hardware check.
//
// Identity model (proposal decision #2 = coexist): core's per-device keypair
// keeps signing day:/period:/device: rows exactly as today (verifyValue still
// gates them); the device-link mnemonic is purely the recovery + device-pairing
// anchor for the personal base.

const b4a = require('b4a')
const { createDeviceLink } = require('@peerloom/device-link/personal')
const { verifyValue } = require('@peerloom/core/records')
const { rowApplyDecision } = require('./petalWire')
const shareRows = require('./shareRows')
const deviceNotice = require('./deviceNotice')

// PearPetal's own device-pair channel + link scheme (per-app, per the proposal's
// decision to keep pairing ids app-scoped). The pair URL device-link mints is
// `pearpetal://pair?...`, rendered as a QR to link a second device (DECISIONS
// 2026-07-12). protocol/id must match on both of a user's devices (they do -
// same app build).
const PAIR_CHANNEL = {
  protocol: 'pearpetal/device-link/1',
  id: b4a.from('pearpetal-device-link-v1'),
  linkScheme: 'pearpetal',
}

// Master switch for the whole device-link path. FLIPPED ON 2026-07-12 after the
// personal-base linking passed the hardware gate (B->A direction + iOS runtime,
// proposal decision #6) on TCL + Pixel + iPhone. The private base + own-device
// linking now run on @peerloom/device-link; existing installs migrate their
// legacy core-group log on first launch. Kept a mutable so tests can still toggle
// it via _setDeviceLinkEnabledForTest.
let _enabled = true
function isDeviceLinkEnabled () { return _enabled }
function _setDeviceLinkEnabledForTest (v) { _enabled = !!v }

// The mnemonic lives device-local in localDb, NEVER in any Autobase and NEVER in
// a backup (matches PearPetal's "no secrets in export" rule). This is the whole
// keystore surface device-link needs.
const MNEMONIC_KEY = 'deviceLink:mnemonic'
function makeKeystore (localDb) {
  return {
    hasMnemonic: async () => !!((await localDb.get(MNEMONIC_KEY).catch(() => null))?.value?.mnemonic),
    getMnemonic: async () => (await localDb.get(MNEMONIC_KEY).catch(() => null))?.value?.mnemonic ?? null,
    setMnemonic: async (m) => { await localDb.put(MNEMONIC_KEY, { mnemonic: m, createdAt: Date.now() }) },
  }
}

// The app record types the personal-base apply accepts + mirrors. The device
// roster is handled natively by device-link (deviceMeta / listLinkedDevices), so
// only the date-keyed cycle rows are registered here. validate is the cheap
// signature gate; the fuller LWW / no-resurrection decision runs in the mirror.
function makeRecords () {
  return {
    day: { validate: (v) => verifyValue(v) },
    period: { validate: (v) => verifyValue(v) },
    // The owner's device-local settings (cycle lengths, goal, flower, conditions,
    // birth control) synced across their OWN devices. Unsigned - personal base is
    // writer-bounded to the owner. Never projected to partners (that path is
    // separate, in petalMethods).
    ownerPrefs: {},
    // Partner shares this person made or follows, so every linked device opens
    // them (src/shareRows.js, proposals/2026-12-04-partner-shares-follow-your-
    // devices.md). Signed like day rows. An older build has no entry for these
    // types, and device-link skips a type it does not know.
    shareOut: { validate: (v) => verifyValue(v) },
    shareIn: { validate: (v) => verifyValue(v) },
  }
}

// Mirror sink: device-link calls this from the personal-base apply for each
// accepted record. We fold it into the device-local view (localDb) under the
// same day:/period: keys the UI reads, reusing PearPetal's existing
// last-writer-wins + no-resurrection decision so convergence is identical to the
// core-group path. A null value is a delete (device-link uses tombstone puts, so
// this is belt-and-suspenders).
function makeMirror (localDb) {
  return async (type, key, value) => {
    // The owner's person-profile (name + avatar) synced across their OWN devices
    // via device-link's built-in identityProfile record, so a freshly linked
    // device adopts the primary's identity instead of its own. LWW by updatedAt;
    // the avatar blob replicates over the shared corestore (fetched on demand).
    if (type === 'identityProfile') {
      if (!value) return
      const cur = (await localDb.get('profile').catch(() => null))?.value
      if (!cur || (value.updatedAt || 0) >= (cur.updatedAt || 0)) await localDb.put('profile', value).catch(() => {})
      return
    }
    // Owner settings synced across own devices (LWW by updatedAt).
    if (type === 'ownerPrefs') {
      if (!value) return
      const cur = (await localDb.get('prefs').catch(() => null))?.value
      if (!cur || (value.updatedAt || 0) >= (cur.updatedAt || 0)) await localDb.put('prefs', value).catch(() => {})
      return
    }
    if (shareRows.TYPES.includes(type)) {
      if (!value) return // never deleted: an ending is a row
      const existing = (await localDb.get(key).catch(() => null))?.value
      if (shareRows.shareRowDecision(type, key, value, existing) === 'accept') await localDb.put(key, value).catch(() => {})
      return
    }
    if (value == null) { await localDb.del(key).catch(() => {}); return }
    const existing = (await localDb.get(key).catch(() => null))?.value
    if (rowApplyDecision(key, value, existing) === 'accept') await localDb.put(key, value).catch(() => {})
  }
}

// Every personal-base record this device holds, as device-link record ops.
async function listRecords (localDb) {
  const out = []
  for (const type of ['day', 'period', ...shareRows.TYPES]) {
    for await (const { key, value } of localDb.createReadStream({ gt: type + ':', lt: type + ':~' })) {
      if (value) out.push({ type, key, value })
    }
  }
  const profile = (await localDb.get('profile').catch(() => null))?.value
  if (profile) out.push({ type: 'identityProfile', key: 'identityProfile', value: profile })
  const prefs = (await localDb.get('prefs').catch(() => null))?.value
  if (prefs) out.push({ type: 'ownerPrefs', key: 'ownerPrefs', value: prefs })
  return out
}

// The record types this device appends again, once, after the device-link 0.2.0
// update (DECISIONS 2026-11-29). Before 0.2.0 a newly linked device could
// fast-forward past most of the log and never mirror those rows. A republish is
// safe only for types whose mirror keeps the newest value: day and period go
// through rowApplyDecision (newest updatedAt wins, ties go to the higher sig, and
// a delete is a tombstone row that is listed and republished like any other), and
// identityProfile and ownerPrefs are newest-updatedAt-wins in makeMirror. So a
// republished row only wins on a device that holds an older copy or none, and an
// old live row cannot undo a newer delete. That is every type listRecords returns.
const REPUBLISH_TYPES = ['day', 'period', 'identityProfile', 'ownerPrefs', ...shareRows.TYPES]

// Fire and forget: never throws, never blocks start. device-link remembers in
// localDb that it ran for this base, so later starts return { already: true }.
function republishOnce (dl) {
  try {
    if (!dl || typeof dl.republishRecordsOnce !== 'function') return Promise.resolve(null)
    return Promise.resolve(dl.republishRecordsOnce({ types: REPUBLISH_TYPES }))
      .then((r) => { try { require('./trace').mark('dl:republish', r || {}) } catch {} return r })
      .catch((e) => { try { require('./trace').mark('dl:republish failed', { err: e && e.message }) } catch {} return null })
  } catch { return Promise.resolve(null) }
}

// Lazily construct + start one device-link engine for this worklet, sharing the
// group engine's runtime. Cached, so repeated calls (once per method dispatch)
// return the same instance. The caller gates on DEVICE_LINK_ENABLED; this
// factory itself is flag-agnostic so tests can drive it directly.
// Called with the method context whenever the personal base changes and once
// after it starts (src/shareSync.js mounts shares and re-sends the projection).
let _onPersonalUpdated = null
function onPersonalUpdated (fn) { _onPersonalUpdated = fn }
function firePersonalUpdated (ctx) { try { if (_onPersonalUpdated) _onPersonalUpdated(ctx) } catch {} }

// Tests only: found a personal base without encryption, the shape a user who has
// not moved onto an encrypted base yet still has.
let _encryptNewBases = true
function _setEncryptNewBasesForTest (v) { _encryptNewBases = !!v }

// This phone's name for the question on the other one, from the shell with link:join.
let _phoneName = ''
function setPhoneName (name) { _phoneName = typeof name === 'string' ? name : '' }

let _dlPromise = null
let _dl = null // the started instance, for callers that must not start it
function getDeviceLink (ctx) {
  if (_dlPromise) return _dlPromise
  // Before init there is no store or swarm. Say so without caching anything: a
  // cached failure used to answer every later private read with the same error
  // for the life of the worklet (seen 2026-10-13, an app:foreground that reached
  // the worklet ahead of init on an iPhone cold start left the cycle screen empty).
  if (!ctx || !ctx.store || !ctx.swarm || !ctx.localDb) return Promise.reject(new Error('the engine is still starting'))
  let dl = null
  let closed = false
  const p = _dlPromise = (async () => {
    dl = createDeviceLink({
      store: ctx.store,
      swarm: ctx.swarm,
      localDb: ctx.localDb,
      keystore: makeKeystore(ctx.localDb),
      records: makeRecords(),
      mirror: makeMirror(ctx.localDb),
      // What a move onto an encrypted personal base copies across
      // (proposals/2026-10-12-encrypt-private-log.md): the same rows the mirror
      // keeps, read back from localDb.
      listRecords: () => listRecords(ctx.localDb),
      channel: PAIR_CHANNEL,
      platform: '',
      // In the roster row, so a removed device can be matched to the shares it made.
      appPubkey: () => b4a.toString(ctx.identity.publicKey, 'hex'),
      encryptNewBases: _encryptNewBases,
      // The old phone asks before it links, and both show the same number
      // (LinkConfirm in App.jsx).
      confirmLink: true,
      deviceName: () => _phoneName,
      onEvent: (event, data) => {
        try {
          ctx.emit(event, data)
          // Drive the UI's on-demand refresh when the personal base changes (a
          // replicated remote edit) or the linked-device roster changes.
          // A finished or failed link also closed the code, so the devices list hides it.
          if (event === 'personalUpdated' || event === 'linkedDevicesChanged' || event === 'paired' || event === 'pairingFailed') ctx.emit('group:updated', { personal: true })
          if (event === 'personalUpdated') firePersonalUpdated(ctx)
          if (event === 'linkedDevicesChanged' && dl) {
            keepName(dl, ctx.localDb).catch(() => {})
            deviceNotice.check(dl, ctx).catch(() => {})
          }
        } catch {}
      },
    })
    const trace = require('./trace')
    trace.mark('dl:start begin')
    await dl.start()
    trace.mark('dl:start end', { enabled: !!dl.isEnabled, encrypted: !!dl.isEncrypted })
    // The engine closed while this was starting: stop what start opened.
    if (closed) { try { await dl.stop() } catch {} throw new Error('the engine closed') }
    _dl = dl
    republishOnce(dl)
    keepName(dl, ctx.localDb).catch(() => {})
    deviceNotice.check(dl, ctx).catch(() => {})
    setTimeout(() => firePersonalUpdated(ctx), 0)
    return dl
  })()
  const engine = ctx.engine
  const origClose = engine && typeof engine.close === 'function' ? engine.close : null
  let wrappedClose = null
  if (origClose) {
    wrappedClose = async (...args) => {
      if (engine.close === wrappedClose) engine.close = origClose
      closed = true
      if (_dlPromise === p) { _dlPromise = null; _dl = null }
      if (dl) { try { await dl.stop() } catch {} }
      return origClose(...args)
    }
    engine.close = wrappedClose
  }
  // Never keep a failed start: clean up partial state and let the next call retry.
  p.catch((e) => {
    if (_dlPromise === p) _dlPromise = null
    if (engine && wrappedClose && engine.close === wrappedClose) engine.close = origClose
    if (dl && !closed) { try { dl.stop().catch(() => {}) } catch {} }
    try { require('./trace').mark('dl:start failed', { err: e && e.message }) } catch {}
  })
  return p
}

// A move to a new base starts the device list again without this phone's name, so
// the name is noted here and put back.
const NAME_KEY = 'local:deviceName'
async function keepName (dl, localDb) {
  const me = (await dl.listLinkedDevices()).find((d) => d.self)
  if (!me) return
  const saved = (await localDb.get(NAME_KEY).catch(() => null))?.value?.name
  if (!me.nickname) { if (saved) await dl.setDeviceNickname(saved) } else if (me.nickname !== saved) await localDb.put(NAME_KEY, { name: me.nickname })
}

// The name a new phone gives itself, put in its row as soon as it has one.
const noteName = (localDb, name) => localDb.put(NAME_KEY, { name: name.slice(0, 64) })

// Drop the cached instance (tests model a fresh worklet).
function _resetForTest () { _dlPromise = null; _dl = null }

// The device-link instance if it has started, else null. Never starts it
// (src/seeders.js reads the personal base from here on its own timer).
function currentDeviceLink () { return _dl }

module.exports = {
  isDeviceLinkEnabled,
  makeKeystore,
  makeRecords,
  makeMirror,
  listRecords,
  REPUBLISH_TYPES,
  republishOnce,
  getDeviceLink,
  currentDeviceLink,
  setPhoneName,
  noteName,
  onPersonalUpdated,
  _setEncryptNewBasesForTest,
  _resetForTest,
  _setDeviceLinkEnabledForTest,
}
