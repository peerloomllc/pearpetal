// PearPetal IPC method table. Each handler is (args, ctx) where ctx is the
// engine's method context: { identity, append, bases, createGroup, joinGroup,
// localDb, emit, ... }. Handlers sign their writes with the device identity and
// append { type:'put', ... } ops; the engine's applyOps (applyPetalOp) does the
// merge. Reads pull from the linearized Hyperbee view.
//
// Slice 1 scope (scaffold + private base + own-device linking): the PRIVATE base
// only. A device either creates its private base (cycle:create) or links to an
// existing one on another of the owner's devices (link:join). Partner sharing
// (the separate consent-scoped SHARED base) is a later slice.

const { signValue } = require('@peerloom/core/records')
const { defaultEncodeInvite } = require('@peerloom/core/engine')
const { topicForKey } = require('@peerloom/core/swarm')
const b4a = require('b4a')
const sodium = require('sodium-universal')

const { deviceKey, dayKey, periodKey, phaseKey, predictKey, summaryKey, memberKey, DEVICE_RANGE, DAY_RANGE, PERIOD_RANGE, SUMMARY_RANGE, MEMBER_RANGE } = require('./petalWire')
const { projectionFromRows, pregnancyProjection, cycleStarts, bleeds, bleedEnd, median, addDays, diffDays, todayIso, FLOW_VALUES, BLEEDING_FLOWS, DEFAULT_PERIOD_LEN, MIN_CYCLE_LEN, MAX_CYCLE_LEN } = require('./prediction')
const { notificationEvents } = require('./notifications')
const { planImport } = require('./healthImport')
const { parseHealthFile } = require('./healthFiles')
const { TONES: NOTE_TONES, DEFAULT_TONE: DEFAULT_NOTE_TONE } = require('./petalNotes')
const { isDeviceLinkEnabled, getDeviceLink, currentDeviceLink } = require('./deviceLink')
const shareSync = require('./shareSync')
const { SHARE_OUT, SHARE_IN } = require('./shareRows')
const ps = require('./privateStore')
const relay = require('./relay')
const { freshPartnerPhase, isoOfMs, ownerDate } = require('./partnerFresh')
const seeders = require('./seeders')
const shareInvites = require('./shareInvites')
const APP_LABEL = 'PearPetal' // sent at seeder pairing only when the person chooses (seeder:pair)

// Consent scopes (see DECISIONS.md 2026-07-06). Each governs which projection
// fields the OWNER writes to a shared base; the partner structurally never
// receives more than this because the owner never writes it.
const SCOPES = new Set(['phase', 'fertility', 'full'])
// The ONLY symptom tags projected into a `full`-scope summary. Coarse and
// non-clinical; the auditable redaction boundary. Notes / BBT / intimacy and any
// off-list tag are never projected.
const SUMMARY_TAGS = new Set(['cramps', 'headache', 'fatigue', 'bloating', 'tender-breasts', 'nausea', 'backache', 'acne', 'mood-low', 'mood-irritable', 'energy-high', 'libido-high'])
const SUMMARY_WINDOW_DAYS = 21 // how many recent days a `full` share projects
// Petal-dial species (device-local display pref; must stay in sync with
// src/ui/flowers.js). Never crosses the wire.
const FLOWERS = new Set(['rose', 'sakura', 'lotus', 'poppy', 'dahlia'])
// Tracked health conditions (device-local; widen prediction uncertainty + tailor
// copy). Never cross the wire. Must stay in sync with the UI list.
const CONDITIONS = new Set(['pcos', 'endometriosis', 'irregular', 'thyroid'])

function pubkeyHex (ctx) { return b4a.toString(ctx.identity.publicKey, 'hex') }

// --- avatars (content blob store, not inline) -------------------------------
// A profile / share:meta row carries only a tiny { avatarBlob:{key,id},
// avatarHash, avatarType } pointer; the bytes live in the core blob store, which
// replicates to a partner over the shared base (the blob core is in the same
// corestore that store.replicate serves - no core change). Resolved back to a
// data URL for the UI, cached by content hash so a poll does not refetch. Hard
// cap bounds replication + storage (proposal 2026-07-08 open-Q3). Stills are
// downscaled to ~256px in the UI (tiny); animated GIF/WebP are kept RAW so the
// animation survives, so the cap is sized for them (matches PearList's 2MB).
const AVATAR_MAX_BYTES = 2 * 1024 * 1024
const avatarCache = new Map()   // contentHash -> data URL
const avatarPending = new Set()  // contentHash currently being fetched

function blobHash (buf) { const out = b4a.alloc(32); sodium.crypto_generichash(out, buf); return b4a.toString(out, 'hex') }

// --- optional password-encrypted backups (proposal 2026-07-10) ---------------
// Seal an export payload under a password: Argon2id (interactive limits) derives
// a secretbox key from the password + a random salt; XSalsa20-Poly1305 encrypts
// the JSON under a random nonce. All KDF params + salt/nonce travel in the file
// so it is self-describing (a later cost bump still decrypts old files). No
// identity/secret key is ever placed in a backup - this protects only the same
// user-entered payload the plaintext export already carries.
function encryptBackup (payload, password) {
  const pw = b4a.from(String(password), 'utf8')
  const salt = b4a.alloc(sodium.crypto_pwhash_SALTBYTES)
  sodium.randombytes_buf(salt)
  const opslimit = sodium.crypto_pwhash_OPSLIMIT_INTERACTIVE
  const memlimit = sodium.crypto_pwhash_MEMLIMIT_INTERACTIVE
  const key = b4a.alloc(sodium.crypto_secretbox_KEYBYTES)
  sodium.crypto_pwhash(key, pw, salt, opslimit, memlimit, sodium.crypto_pwhash_ALG_ARGON2ID13)
  const msg = b4a.from(JSON.stringify(payload), 'utf8')
  const nonce = b4a.alloc(sodium.crypto_secretbox_NONCEBYTES)
  sodium.randombytes_buf(nonce)
  const ct = b4a.alloc(msg.length + sodium.crypto_secretbox_MACBYTES)
  sodium.crypto_secretbox_easy(ct, msg, nonce, key)
  return {
    app: 'pearpetal',
    version: 1,
    enc: {
      kdf: 'argon2id',
      opslimit,
      memlimit,
      salt: b4a.toString(salt, 'base64'),
      nonce: b4a.toString(nonce, 'base64'),
      cipher: 'xsalsa20poly1305',
      ct: b4a.toString(ct, 'base64'),
    },
  }
}

// New backups need this many characters. Older backups open with any password.
const MIN_BACKUP_PASSWORD = 8
// More than anybody can log: every day of 40 years is about 15,000.
const MAX_BACKUP_ENTRIES = 20000

// Open a wrapper produced by encryptBackup. A failed MAC (wrong password OR a
// tampered file) throws 'wrong password'; decryption completes before any DB
// write in import:data, so a bad password never leaves a partial import.
// Saving always left out spaces at the start and end, so those never matter here.
function decryptBackup (wrapper, password) {
  const e = wrapper && wrapper.enc
  if (!e || e.kdf !== 'argon2id' || e.cipher !== 'xsalsa20poly1305') throw new Error('unsupported backup format')
  let salt, nonce, ct
  try {
    salt = b4a.from(String(e.salt), 'base64')
    nonce = b4a.from(String(e.nonce), 'base64')
    ct = b4a.from(String(e.ct), 'base64')
  } catch { throw new Error('corrupt backup') }
  if (salt.length !== sodium.crypto_pwhash_SALTBYTES || nonce.length !== sodium.crypto_secretbox_NONCEBYTES || ct.length < sodium.crypto_secretbox_MACBYTES) throw new Error('corrupt backup')
  const opslimit = Number.isFinite(e.opslimit) ? e.opslimit : sodium.crypto_pwhash_OPSLIMIT_INTERACTIVE
  const memlimit = Number.isFinite(e.memlimit) ? e.memlimit : sodium.crypto_pwhash_MEMLIMIT_INTERACTIVE
  // Every version saved with these limits, so a file never needs more.
  if (opslimit > sodium.crypto_pwhash_OPSLIMIT_INTERACTIVE || memlimit > sodium.crypto_pwhash_MEMLIMIT_INTERACTIVE) throw new Error('unsupported backup format')
  const key = b4a.alloc(sodium.crypto_secretbox_KEYBYTES)
  const msg = b4a.alloc(ct.length - sodium.crypto_secretbox_MACBYTES)
  const typed = String(password)
  const opened = [...new Set([typed.trim(), typed])].filter(Boolean).some((pw) => {
    sodium.crypto_pwhash(key, b4a.from(pw, 'utf8'), salt, opslimit, memlimit, sodium.crypto_pwhash_ALG_ARGON2ID13)
    return sodium.crypto_secretbox_open_easy(msg, ct, nonce, key)
  })
  if (!opened) throw new Error('wrong password')
  try { return JSON.parse(b4a.toString(msg, 'utf8')) } catch { throw new Error('corrupt backup') }
}
function parseDataUrl (s) {
  const m = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(String(s))
  if (!m) return null
  return { mime: m[1] || 'application/octet-stream', base64: !!m[2], data: m[3] }
}
// Await the bytes (own blob is local -> fast; a partner's replicates on demand).
async function resolveAvatarAwait (ctx, row) {
  if (row?.avatar) return row.avatar // legacy inline data URL
  if (row?.avatarBlob && row?.avatarHash) {
    if (avatarCache.has(row.avatarHash)) return avatarCache.get(row.avatarHash)
    const bytes = await ctx.blobs.get(row.avatarBlob)
    if (!bytes) return null
    const url = `data:${row.avatarType || 'image/png'};base64,${b4a.toString(bytes, 'base64')}`
    avatarCache.set(row.avatarHash, url)
    return url
  }
  return null
}
// Non-blocking: cached data URL or null, kicking off a background fetch so a
// partner's avatar "pops in" on the next poll instead of stalling a list load.
function resolveAvatarCached (ctx, row) {
  if (row?.avatar) return row.avatar
  if (row?.avatarBlob && row?.avatarHash) {
    if (avatarCache.has(row.avatarHash)) return avatarCache.get(row.avatarHash)
    if (!avatarPending.has(row.avatarHash)) {
      avatarPending.add(row.avatarHash)
      resolveAvatarAwait(ctx, row).catch(() => {}).finally(() => avatarPending.delete(row.avatarHash))
    }
    return null
  }
  return null
}

// Stamp authorship + a fresh updatedAt, then sign. Every write records the
// CURRENT editor as pubkey (proves who made this edit); createdBy is preserved
// by the caller spreading the existing row.
function signRow (ctx, value) {
  return signValue({ ...value, pubkey: pubkeyHex(ctx), updatedAt: Date.now() }, ctx.identity.secretKey)
}

async function putRow (ctx, groupId, key, value) {
  await ctx.append(groupId, { type: 'put', key, value: signRow(ctx, value) })
}
const putRowSigned = putRow

// Why a group's base is not open, when the engine recorded one.
function unmountedReason (ctx, groupId) {
  try { return ctx.engine?.unmounted?.get(groupId) || null } catch { return null }
}

function viewFor (ctx, groupId) {
  const base = ctx.bases.get(groupId)
  if (!base) throw new Error('unknown group: ' + groupId)
  return base
}

// Reading a partner's shared cycle must never wait on their phone. base.update()
// takes in whatever has replicated, and it blocks when the linearizer wants a
// block that has not arrived - which for a viewer usually just means the other
// person's phone is not nearby and awake. That is the normal state of a two-phone
// app, not an error, so bound the wait and read whatever we already hold: a cycle
// from yesterday beats a spinner, and the fresh version lands on the next
// group:updated anyway. Resolves rather than rejects on the bound, so the read
// falls through to the stored view.
const PARTNER_UPDATE_MS = 5000
async function updateOrCarryOn (base, ms = PARTNER_UPDATE_MS) {
  let timer = null
  try {
    await Promise.race([
      base.update(),
      new Promise((resolve) => { timer = setTimeout(resolve, ms) }),
    ])
  } catch {} finally { if (timer) clearTimeout(timer) }
}

// Linearize before reading so a mutate sees the latest committed state.
async function readRow (base, key) {
  await base.update()
  const node = await base.view.get(key)
  return node?.value ?? null
}

// A device can now belong to several bases: exactly one PRIVATE base (kind
// 'private'), zero or more SHARED-OUT bases it created to share its projection
// with a partner ('shared-out'), and zero or more SHARED-IN bases it joined to
// VIEW a partner's projection ('shared-in'). Untagged records are legacy
// slice-1 private bases.
async function allMemberships (ctx) {
  const out = []
  for await (const { value } of ctx.localDb.createReadStream({ gt: 'groups:joined:', lt: 'groups:joined:~' })) {
    if (value && value.groupId) out.push(value)
  }
  return out
}
async function privateMembership (ctx) {
  const all = await allMemberships(ctx)
  return all.find((m) => m.kind === 'private') || all.find((m) => !m.kind) || null
}
async function membershipsByKind (ctx, kind) {
  return (await allMemberships(ctx)).filter((m) => m.kind === kind)
}

async function privateGroupId (ctx) {
  const m = await privateMembership(ctx)
  if (!m) throw new Error('no cycle on this device yet')
  return m.groupId
}

function reencodeInvite (m) {
  return defaultEncodeInvite({
    groupId: m.groupId, groupKey: m.groupKey, encryptionKey: m.encryptionKey,
    bootstrap: m.bootstrap, name: m.name,
  })
}

// Tag a membership with its base kind ('private' | 'shared-out' | 'shared-in')
// so the several bases a device belongs to stay distinguishable.
async function tagKind (ctx, groupId, kind) {
  const rec = (await ctx.localDb.get('groups:joined:' + groupId))?.value
  if (rec && rec.kind !== kind) await ctx.localDb.put('groups:joined:' + groupId, { ...rec, kind })
}

// Publish this device's roster row (device:{pubkey}) to the private base so the
// owner's other devices can show a friendly device list. No-op until writable
// (a freshly linked device becomes writable once admitted); the UI retries.
async function publishDevice (ctx, onlyGroupId) {
  const prof = (await ctx.localDb.get('deviceProfile'))?.value
  const value = { label: (prof?.label && String(prof.label).slice(0, 64)) || 'This device' }
  const key = deviceKey(pubkeyHex(ctx))
  let published = false
  for (const [groupId, base] of ctx.bases) {
    if (onlyGroupId && groupId !== onlyGroupId) continue
    if (!base.writable) continue
    try { await putRow(ctx, groupId, key, value); published = true } catch {}
  }
  return published
}

// ── PRIVATE-base seam (proposal 2026-07-12-adopt-device-link, SLICE 2b) ──────
// Every private-base access below goes through these wrappers so the whole
// private base can be served either by the legacy @peerloom/core group (flag
// OFF, unchanged) or by @peerloom/device-link's personal base (flag ON, via
// ./privateStore). Partner sharing (shared-out/shared-in bases) is unaffected -
// it always stays on core, so its viewFor/putRow/readRow calls are untouched.

// Does this device have a private base (cycle) yet?
async function privHas (ctx) {
  if (isDeviceLinkEnabled()) return ps.exists(ctx)
  return !!(await privateMembership(ctx))
}
async function requirePrivate (ctx) {
  if (!(await privHas(ctx))) throw new Error('no cycle on this device yet')
}
// Create the private base. Returns { groupId?, inviteKey? } - the device-link
// path has no group invite (linking is QR pairing via link:invite), so those are
// null there.
async function enablePrivate (ctx) {
  if (isDeviceLinkEnabled()) { await ps.enable(ctx); await seedOwnerState(ctx); return { groupId: null, inviteKey: null } }
  const r = await ctx.createGroup({ name: 'PearPetal' })
  await tagKind(ctx, r.groupId, 'private')
  await publishDevice(ctx, r.groupId)
  return { groupId: r.groupId, inviteKey: r.inviteKey }
}
// Sign + write one private-base row (RAW value; signed by the core identity in
// both paths per the coexist decision).
async function privPut (ctx, key, value) {
  if (isDeviceLinkEnabled()) { await ps.put(ctx, key, value); return }
  await putRow(ctx, await privateGroupId(ctx), key, value)
}
// Write many private-base rows, [key, value] each.
async function privPutAll (ctx, rows) {
  if (isDeviceLinkEnabled()) { await ps.putAll(ctx, rows); return }
  for (const [key, value] of rows) await privPut(ctx, key, value)
}
// Read one private-base row (linearized/flushed first).
async function privReadRow (ctx, key) {
  if (isDeviceLinkEnabled()) return ps.readRow(ctx, key)
  return readRow(viewFor(ctx, await privateGroupId(ctx)), key)
}
// Collect all rows in a private-base range (DAY_RANGE / PERIOD_RANGE), flushing
// first. Returns an array of raw values (callers filter tombstones).
async function privRows (ctx, range) {
  const out = []
  if (isDeviceLinkEnabled()) {
    await ps.update(ctx)
    for await (const { value } of ps.createReadStream(ctx, range)) out.push(value)
    return out
  }
  const base = viewFor(ctx, await privateGroupId(ctx))
  await base.update()
  for await (const { value } of base.view.createReadStream(range)) out.push(value)
  return out
}
// Publish this device's roster row. The device-link path keeps the roster as
// native deviceMeta (auto-seeded), so there is nothing to publish there.
async function privPublishDevice (ctx, onlyGroupId) {
  if (isDeviceLinkEnabled()) return true
  return publishDevice(ctx, onlyGroupId)
}

// Publish this owner's device-local state (profile name+avatar, and prefs -
// cycle lengths / goal / flower / conditions / birth control) onto the personal
// base so it replicates to devices they later link. Values carry their own
// updatedAt so re-seeding is idempotent under LWW (safe on a linked device too).
// Returns whether anything was published (i.e. the base was writable).
async function seedOwnerState (ctx) {
  if (!isDeviceLinkEnabled()) return false
  let did = false
  const prof = (await ctx.localDb.get('profile').catch(() => null))?.value
  if (prof && (prof.displayName || prof.avatarBlob)) { if (await ps.putProfile(ctx, prof).catch(() => false)) did = true }
  const prefs = (await ctx.localDb.get('prefs').catch(() => null))?.value
  if (prefs && Object.keys(prefs).length) { if (await ps.putPrefs(ctx, prefs).catch(() => false)) did = true }
  return did
}

// One-time-per-worklet boot seed: an EXISTING primary (personal base created
// before owner-state sync existed) never seeded its profile/prefs. Publish them
// once the base is writable. Idempotent (LWW), so harmless if it also runs on a
// linked device.
let _ownerSeeded = false
async function maybeSeedOwnerState (ctx) {
  if (!isDeviceLinkEnabled() || _ownerSeeded || !ctx || !ctx.store) return
  if (await seedOwnerState(ctx).catch(() => false)) _ownerSeeded = true
}
function _resetOwnerSeedForTest () { _ownerSeeded = false }

// What stays of an entry that was removed: its date and the flag.
function removedDay (date) { return { date, deleted: true } }
function removedPeriod (start) { return { start, deleted: true } }

// Bring markers written by an older version into the removedDay / removedPeriod
// form. Each keeps its old time plus 1 ms, so it replaces the old marker and still
// loses to an entry logged again later on another device. Once per app start,
// because a linked phone that has not updated yet can still send old ones.
const MARKER_FIELDS = new Set(['date', 'start', 'deleted', 'pubkey', 'updatedAt', 'sig'])
let _cleaning = null
function _resetCleanForTest () { _cleaning = null }
function cleanRemovedRows (ctx) {
  if (!isDeviceLinkEnabled() || !ctx || !ctx.store) return Promise.resolve()
  if (!_cleaning) {
    _cleaning = (async () => {
      const dl = await getDeviceLink(ctx)
      if (!dl.personalBase || !dl.isWritable()) return false
      for (const v of [...await privRows(ctx, DAY_RANGE), ...await privRows(ctx, PERIOD_RANGE)]) {
        if (!v || !v.deleted || Object.keys(v).every((k) => MARKER_FIELDS.has(k))) continue
        const nd = normDate(v.date || v.start)
        if (!nd) continue
        await ps.put(ctx, v.date ? dayKey(nd.key) : periodKey(nd.key), v.date ? removedDay(nd.iso) : removedPeriod(nd.iso), v.updatedAt + 1)
      }
      return true
    })().catch(() => false).then((done) => { if (!done) _cleaning = null })
  }
  return _cleaning
}

// ── legacy -> personal migration (proposal decision #3, SLICE 3) ─────────────
// One-time, on the first method call after the device-link flag is on: if this
// device still has a legacy @peerloom/core-group private base but no personal
// base yet, copy its day/period log into a freshly-minted personal base and mark
// it done. Idempotent via a localDb marker. The legacy base is LEFT in place as a
// rollback snapshot (the flag can be turned back off and the old base is intact).
// prefs / profile / notifications / donation live in localDb and are
// path-independent, so only the base-resident cycle rows move; the device roster
// regenerates from device-link deviceMeta as devices re-link (hard-cut, #4).
let _migrationChecked = false
let _migrationPromise = null
function _resetMigrationForTest () { _migrationChecked = false; _migrationPromise = null }

async function migrateIfNeeded (ctx) {
  if (_migrationChecked || !isDeviceLinkEnabled() || !ctx || !ctx.store) return
  if (_migrationPromise) return _migrationPromise
  _migrationPromise = (async () => {
    try {
      if ((await ctx.localDb.get('deviceLink:migrated').catch(() => null))?.value) { _migrationChecked = true; return }
      // Check locally instead of ps.exists(ctx) -> dl.start(), so cycle:status
      // never blocks on Autobase.ready() at boot.
      const boot = (await ctx.localDb.get('personalMeta:bootstrap').catch(() => null))?.value
      if (boot) {
        await ctx.localDb.put('deviceLink:migrated', { at: Date.now(), from: null })
        _migrationChecked = true
        return
      }
      const legacy = await privateMembership(ctx)
      if (!legacy) {
        await ctx.localDb.put('deviceLink:migrated', { at: Date.now(), from: null })
        _migrationChecked = true
        return
      }
      const base = ctx.bases.get(legacy.groupId)
      if (!base) return // legacy base not mounted yet; retry next call
      await base.update()
      const days = []; const periods = []
      for await (const { value } of base.view.createReadStream(DAY_RANGE)) if (value) days.push(value)
      for await (const { value } of base.view.createReadStream(PERIOD_RANGE)) if (value) periods.push(value)
      await ps.enable(ctx)
      for (const v of days) {
        const nd = normDate(v.date); if (!nd) continue
        if (v.deleted) { await ps.put(ctx, dayKey(nd.key), removedDay(nd.iso)); continue }
        const val = { date: nd.iso, createdBy: v.createdBy || pubkeyHex(ctx), createdAt: v.createdAt || Date.now(), deleted: false }
        if (v.flow !== undefined) val.flow = v.flow
        if (Array.isArray(v.symptoms)) val.symptoms = v.symptoms
        if (Array.isArray(v.mood)) val.mood = v.mood
        if (typeof v.notes === 'string') val.notes = v.notes
        if (typeof v.bbt === 'number') val.bbt = v.bbt
        await ps.put(ctx, dayKey(nd.key), val)
      }
      for (const v of periods) {
        const ns = normDate(v.start); if (!ns) continue
        if (v.deleted) { await ps.put(ctx, periodKey(ns.key), removedPeriod(ns.iso)); continue }
        await ps.put(ctx, periodKey(ns.key), { start: ns.iso, end: v.end ?? null, createdBy: v.createdBy || pubkeyHex(ctx), createdAt: v.createdAt || Date.now(), deleted: false })
      }
      await ctx.localDb.put('deviceLink:migrated', { at: Date.now(), from: legacy.groupId, days: days.length, periods: periods.length })
      _migrationChecked = true
      await seedOwnerState(ctx) // publish this device's existing profile onto the personal base
    } catch {
      // transient failure - let a later call retry
    } finally {
      _migrationPromise = null
    }
  })()
  return _migrationPromise
}

// Validate/normalize a 'YYYY-MM-DD' date to { iso, key(yyyymmdd) }. Fixed-width
// key so lexicographic view scans return chronological order.
function normDate (s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''))
  if (!m) return null
  const [, y, mo, d] = m
  const dt = new Date(Number(y), Number(mo) - 1, Number(d))
  if (dt.getFullYear() !== Number(y) || dt.getMonth() !== Number(mo) - 1 || dt.getDate() !== Number(d)) return null
  return { iso: `${y}-${mo}-${d}`, key: `${y}${mo}${d}` }
}

// --- projection -------------------------------------------------------------
// Is this date a cycle start that exists only because those days are marked as
// bleeding, with no period row behind it? Uses the projection's own derivation.
async function isInferredStart (ctx, startIso) {
  const days = (await privRows(ctx, DAY_RANGE)).filter((v) => v && !v.deleted)
  const rows = (await privRows(ctx, PERIOD_RANGE)).filter((v) => v && !v.deleted)
  return cycleStarts(days, rows).includes(startIso)
}

// How far a period fill ever reaches, shared by period:log and period:delete so
// the one clears exactly what the other stamped.
const MAX_PERIOD_SPAN = 15
async function periodSpanEnd (ctx, startIso, endIso) {
  if (endIso) return endIso
  const prefs = await getPrefs(ctx)
  const periodLen = Math.max(2, Math.min(10, Number(prefs.avgPeriodLength) || DEFAULT_PERIOD_LEN))
  return addDays(startIso, periodLen - 1)
}

// Clear the FLOW on every day across a period span, leaving symptoms, mood, notes
// and BBT in place - those are observations that still happened, and only the
// bleeding is being retracted. Returns how many days changed.
async function clearFlowAcross (ctx, startIso, endIso) {
  const last = await periodSpanEnd(ctx, startIso, endIso)
  let cleared = 0
  let d = startIso
  for (let i = 0; i < MAX_PERIOD_SPAN && d <= last; i++) {
    const nd = normDate(d)
    const row = await privReadRow(ctx, dayKey(nd.key))
    if (row && !row.deleted && FLOW_VALUES.has(row.flow)) {
      await privPut(ctx, dayKey(nd.key), { ...row, flow: null })
      cleared++
    }
    d = addDays(d, 1)
  }
  return cleared
}

// Read the PRIVATE base's day/period log and derive the shared-base projection
// (phase + predicted dates) via the pure prediction module.
async function getPrefs (ctx) {
  return (await ctx.localDb.get('prefs'))?.value || {}
}

// Device-local notification prefs with defaults. Opt-in: `enabled` defaults
// false (nothing fires until the user turns it on at onboarding or in Settings).
// The two v1 categories default on once enabled.
async function getNotifPrefs (ctx) {
  const n = (await ctx.localDb.get('notifications'))?.value || {}
  return {
    enabled: !!n.enabled,
    discreet: !!n.discreet,
    period: n.period !== false,
    fertility: n.fertility !== false,
    // The daily flower note is opt-in ON TOP of the master switch (default off),
    // so turning reminders on never silently starts a daily push.
    dailyNote: !!n.dailyNote,
    noteTone: NOTE_TONES.includes(n.noteTone) ? n.noteTone : DEFAULT_NOTE_TONE,
    time: typeof n.time === 'string' && /^\d{2}:\d{2}$/.test(n.time) ? n.time : '09:00',
  }
}

// Device-local network policy. `useRelay` defaults ON (opt-OUT, unlike
// notifications) so the app connects on networks that cannot hole-punch without
// the user having to know what a hole-punch is. `relayConfigured` tells the UI
// whether this build even has a relay key, so it can hide the row rather than
// offer a toggle that does nothing.
async function getNetworkPrefs (ctx) {
  const n = (await ctx.localDb.get(relay.NETWORK_KEY))?.value || {}
  return {
    useRelay: n.useRelay !== false,
    relayConfigured: !!relay.RELAY_PUBLIC_KEY,
    relayKey: relay.RELAY_PUBLIC_KEY_Z || null,
    updatedAt: n.updatedAt || 0,
  }
}

// The owner's device-local profile (name + avatar pointer). Distinct from
// `deviceProfile` (which names this DEVICE for the roster) - this names the
// PERSON. Never replicated except via the owner-written share:meta projection.
// The single whitelist for user prefs. `prefs:set` and `import:data` both go
// through it, because they used to carry SEPARATE lists and the lists drifted:
// import's goal list was missing 'pregnant' and it knew nothing about conditions,
// birthControl or pregnancy, so restoring a backup silently switched pregnancy
// mode off and dropped the health context the projection is widened by. Anything
// added here is accepted by both paths, by construction.
//
// `patch` is a partial: a key that is absent is left alone, so this merges rather
// than replaces. Returns the next prefs object; it does not write.
const GOALS = new Set(['track', 'conceive', 'avoid', 'pregnant'])
const isIsoDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)
function applyPrefsPatch (cur, patch = {}) {
  const next = { ...cur }
  const has = (k) => Object.prototype.hasOwnProperty.call(patch, k)
  const num = (v, lo, hi) => (v === null ? null : (Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : undefined))
  if (has('avgCycleLength')) { const v = num(patch.avgCycleLength, MIN_CYCLE_LEN, MAX_CYCLE_LEN); if (v !== undefined) next.avgCycleLength = v }
  if (has('avgPeriodLength')) { const v = num(patch.avgPeriodLength, 2, 10); if (v !== undefined) next.avgPeriodLength = v }
  if (has('lutealLength')) { const v = num(patch.lutealLength, 9, 18); if (v !== undefined) next.lutealLength = v }
  if (has('goal') && GOALS.has(patch.goal)) next.goal = patch.goal
  if (has('flower') && FLOWERS.has(patch.flower)) next.flower = patch.flower
  // Health conditions (deduped, whitelisted) + hormonal-birth-control flag.
  if (has('conditions') && Array.isArray(patch.conditions)) next.conditions = [...new Set(patch.conditions.filter((c) => CONDITIONS.has(c)))]
  if (has('birthControl')) next.birthControl = !!patch.birthControl
  // Pregnancy dates (device-local; never projected to a partner). null clears.
  if (has('pregnancy')) {
    const pg = patch.pregnancy
    if (pg === null) delete next.pregnancy
    else if (pg && typeof pg === 'object') {
      const clean = {}
      if (isIsoDate(pg.lmp)) clean.lmp = pg.lmp
      if (isIsoDate(pg.dueDate)) clean.dueDate = pg.dueDate
      if (clean.lmp || clean.dueDate) next.pregnancy = clean
    }
  }
  next.updatedAt = Date.now()
  return next
}

// Every pref a backup carries. Same list both ways, so a field added to
// applyPrefsPatch and to this array survives a round trip.
const BACKUP_PREFS = ['avgCycleLength', 'avgPeriodLength', 'lutealLength', 'goal', 'flower', 'conditions', 'birthControl', 'pregnancy']

// What a day says, for comparing a backup with the log.
const dayContent = (v) => JSON.stringify([v.flow || null, [...(v.symptoms || [])].sort(), [...(v.mood || [])].sort(), v.notes || '', typeof v.bbt === 'number' ? v.bbt : null])
const EMPTY_DAY = dayContent({})

async function getProfile (ctx) {
  return (await ctx.localDb.get('profile'))?.value || {}
}
// Store a profile patch: name and/or avatar. Shared by `profile:set` and
// `import:data`, so a restore goes through exactly the validation an edit does
// (including the avatar size cap and the content-hash dedupe). Semantics match
// profile:set - a key that is absent is preserved, an avatar of null clears it.
// Returns true if anything was stored.
async function applyProfile (ctx, patch = {}) {
  const existing = await getProfile(ctx)
  const profile = { ...existing, updatedAt: Date.now() }
  let touched = false
  if (typeof patch.displayName === 'string') { profile.displayName = patch.displayName.trim().slice(0, 64); touched = true }
  if (Object.prototype.hasOwnProperty.call(patch, 'avatar')) {
    touched = true
    if (patch.avatar) {
      const parsed = parseDataUrl(patch.avatar)
      if (!parsed || !parsed.base64) throw new Error('avatar must be a base64 data URL')
      const bytes = b4a.from(parsed.data, 'base64')
      if (bytes.length > AVATAR_MAX_BYTES) throw new Error('That image is too large. Pick a smaller one.')
      const hash = blobHash(bytes)
      let ref = (await ctx.localDb.get('blobref:' + hash))?.value
      if (!ref) { const put = await ctx.blobs.put(bytes); ref = { key: put.key, id: put.id, type: parsed.mime }; await ctx.localDb.put('blobref:' + hash, ref) }
      profile.avatarBlob = { key: ref.key, id: ref.id }; profile.avatarHash = hash; profile.avatarType = ref.type
      avatarCache.set(hash, String(patch.avatar)) // warm cache with the exact bytes we were handed
    } else {
      delete profile.avatarBlob; delete profile.avatarHash; delete profile.avatarType; delete profile.avatar
    }
  }
  if (!touched) return false
  await ctx.localDb.put('profile', profile)
  if (isDeviceLinkEnabled()) await ps.putProfile(ctx, profile).catch(() => {}) // sync name/avatar to the owner's OWN devices
  return profile
}

// The identity fields the owner projects into share:meta. Shared on ALL scopes
// (identity is WHO is sharing, not cycle data - proposal 2026-07-08 open-Q2).
function profileMetaFields (prof) {
  const f = {}
  if (prof?.displayName) f.displayName = String(prof.displayName).slice(0, 64)
  if (prof?.avatarBlob && prof?.avatarHash) { f.avatarBlob = prof.avatarBlob; f.avatarHash = prof.avatarHash; f.avatarType = prof.avatarType || 'image/png' }
  return f
}
// Changes to one share, one at a time: share:meta is read, changed and written
// back, and an update must not land behind the row that ends the share.
const shareTurns = new Map()
function inTurn (groupId, fn) {
  const turn = (shareTurns.get(groupId) || Promise.resolve()).then(fn)
  const settled = turn.catch(() => {}).then(() => { if (shareTurns.get(groupId) === settled) shareTurns.delete(groupId) })
  shareTurns.set(groupId, settled)
  return turn
}

// Write share:meta as fn(current) returns it; null leaves it alone.
function changeMeta (ctx, groupId, fn) {
  return inTurn(groupId, async () => {
    const existing = await readRow(viewFor(ctx, groupId), 'share:meta')
    if (!existing) return
    const { pubkey, updatedAt, sig, ...cur } = existing
    const next = fn(cur)
    if (next) await putRow(ctx, groupId, 'share:meta', next)
  })
}

// Owner-write the share:meta claim (ownership + scope + identity) for ONE shared
// base. Owner-only is enforced by the apply rule (petalWire rowSharedDecision),
// so the added identity fields inherit that gate. createdAt is preserved across
// updates so the row keeps its original timestamp.
function writeShareMeta (ctx, groupId, scope, prof, notes, invites) {
  return inTurn(groupId, () => writeShareMetaNow(ctx, groupId, scope, prof, notes, invites))
}
async function writeShareMetaNow (ctx, groupId, scope, prof, notes, invites = null) {
  const rec = (await ctx.localDb.get('groups:joined:' + groupId).catch(() => null))?.value
  if (rec?.revoked) return
  let existing = null
  try { existing = await readRow(viewFor(ctx, groupId), 'share:meta') } catch {}
  if (existing?.revoked) return
  const seederKeys = await shareSeederKeys(ctx, groupId)
  await putRow(ctx, groupId, 'share:meta', {
    ownerPubkey: pubkeyHex(ctx), scope,
    // Only written when ON. Absent reads as off, which is what an app built
    // before this change writes and what every existing share already has.
    ...(notes ? { notes: true } : {}),
    // The seeders this share backs up to (proposals/2026-10-14-opt-in-seeder.md),
    // only when the owner turned the seeder on for it. Same rule as notes: absent
    // is off, and an older app keeps the field as it is and ignores it.
    ...(seederKeys.length ? { seeders: seederKeys } : {}),
    // The share's links (src/shareInvites.js). Absent on a share with an old link.
    ...(invites || existing?.invites ? { invites: invites || existing.invites } : {}),
    createdAt: existing?.createdAt || Date.now(),
    ...profileMetaFields(prof),
  })
}
// --- opt-in seeder (proposals/2026-10-14-opt-in-seeder.md, src/seeders.js) ---

// The seeder keys a share lists in share:meta: the owner's seeders, when the
// owner turned the seeder on for this share. Device-local choice, kept on the
// membership record (`seeder: true`).
async function shareSeederKeys (ctx, groupId) {
  const rec = (await ctx.localDb.get('groups:joined:' + groupId).catch(() => null))?.value
  if (!rec || !rec.seeder) return []
  return seeders.ownSeeders(ctx.localDb)
}

// Replace the owner's seeder list (ownerPrefs.seeders) and sync it to the owner's
// own devices like any other setting.
async function setOwnSeeders (ctx, keys) {
  const cur = await getPrefs(ctx)
  const next = { ...cur, seeders: seeders.cleanKeys(keys), updatedAt: Date.now() }
  if (!next.seeders.length) delete next.seeders
  await ctx.localDb.put('prefs', next)
  if (isDeviceLinkEnabled()) await ps.putPrefs(ctx, next).catch(() => {})
}

// Rewrite share:meta on every live share that has the seeder on, so a change to
// the owner's seeder list reaches those partners.
async function refreshSeederShares (ctx) {
  const prof = await getProfile(ctx)
  for (const m of await membershipsByKind(ctx, 'shared-out')) {
    if (m.revoked || !m.seeder || m.linked) continue
    const base = ctx.bases.get(m.groupId)
    if (!base || !base.writable) continue
    try { await writeShareMeta(ctx, m.groupId, m.scope || 'phase', prof, !!m.notes) } catch {}
  }
}

// The personal base's bootstrap key (hex), when device-link has one open.
async function personalBootstrap (ctx) {
  if (!isDeviceLinkEnabled()) return null
  try {
    const dl = await getDeviceLink(ctx)
    return dl.personalBase && dl.personalBase.key ? b4a.toString(dl.personalBase.key, 'hex') : null
  } catch { return null }
}

// Ask every seeder this device is paired with to drop one base after its 7-day
// wait. In the background: core's asker sends them one at a time.
async function dropEverywhere (ctx, bootstrap) {
  const s = seeders.getSeeding(ctx.engine)
  for (const p of await s.paired()) s.drop(p.seederKey, bootstrap).catch(() => {})
}

// Re-project the current profile into every shared-out base's share:meta so
// existing partners get an updated name/avatar. Only writable bases (the owner
// is the writer) are touched. Revoked shares are SKIPPED - rewriting their
// share:meta from the profile would drop the `revoked` tombstone and un-end them.
async function refreshShareMeta (ctx) {
  const prof = await getProfile(ctx)
  for (const m of await membershipsByKind(ctx, 'shared-out')) {
    if (m.revoked || m.linked) continue
    const base = ctx.bases.get(m.groupId)
    if (!base || !base.writable) continue
    try { await writeShareMeta(ctx, m.groupId, m.scope || 'phase', prof, !!m.notes) } catch {}
  }
}

// Mark a shared-out base's owner-signed share:meta as revoked (the "sharing
// ended" tombstone), preserving the existing owner/scope/identity fields. Owner-
// signed like every other share:meta write, so it inherits the owner-write-only
// apply gate; uses a distinct `revoked` field (NOT `deleted`, which would trip the
// apply resurrection guard). See proposals/2026-07-09-sharing-ended.md.
//
// The projection rows are emptied first, so whoever opens the share from now on
// finds only that it ended. An older partner app shows the phase text as it is.
function revokeShareMeta (ctx, groupId) {
  return inTurn(groupId, async () => {
    const base = viewFor(ctx, groupId)
    const existing = await readRow(base, 'share:meta')
    if (!existing) return false
    await emptyRows(base, { phase: 'No longer shared', dayOfCycle: null }, (key, value) => putIfChanged(ctx, groupId, key, value))
    if (existing.revoked) return true
    // Drop the prior signing fields so signRow re-stamps pubkey/updatedAt + a fresh
    // sig (fresh updatedAt makes LWW keep this over the last projection-era meta).
    const { pubkey, updatedAt, sig, ...keep } = existing
    await putRow(ctx, groupId, 'share:meta', { ...keep, revoked: true, revokedAt: Date.now() })
    return true
  })
}

// Take everything off a share except the phase row given.
async function emptyRows (base, phaseRow, put) {
  await put(phaseKey(), phaseRow)
  if (await base.view.get(predictKey())) await put(predictKey(), { nextPeriodStart: null })
  const dates = []
  for await (const { value } of base.view.createReadStream(SUMMARY_RANGE)) if (value && value.date && !value.blank) dates.push(value.date)
  for (const date of dates) await put(summaryKey(date.replace(/-/g, '')), { date, blank: true })
}

async function putIfChanged (ctx, groupId, key, value) {
  const existing = (await viewFor(ctx, groupId).view.get(key).catch(() => null))?.value
  if (!sameContent(existing, value)) await putRow(ctx, groupId, key, value)
}

// An ended share stays online only for the partner to see that it ended. It is
// removed once their phone has all of it, at once when nobody ever joined, and
// after 30 days in any case.
const ENDED_KEEP_MS = 30 * 86400000
const ENDED_CHECK_MS = 5000

// The connection keys of this person's own devices, kept from when they were last
// connected, so one that was removed since is not taken for the partner.
const OWN_PEERS_KEY = 'shares:ownPeers'
async function ownPeers (ctx) {
  const known = (await ctx.localDb.get(OWN_PEERS_KEY).catch(() => null))?.value || []
  const all = new Set([...known, ...ownRemoteKeys()])
  if (all.size > known.length) await ctx.localDb.put(OWN_PEERS_KEY, [...all])
  return all
}

// The phones that used a share while it ran: { connection key: has the ending }.
// A phone that only connects after the ending does not count as the partner.
const VIEWERS = 'shares:viewers:'
async function viewersOf (ctx, groupId) { return (await ctx.localDb.get(VIEWERS + groupId).catch(() => null))?.value || {} }
async function noteViewers (ctx, m) {
  const base = ctx.bases.get(m.groupId)
  if (!base || m.linked || m.revoked) return
  const keys = remoteKeys(base)
  if (!keys || !keys.size) return
  const skip = new Set([...await ownPeers(ctx), ...await seeders.ownSeeders(ctx.localDb).catch(() => [])])
  const known = await viewersOf(ctx, m.groupId)
  const fresh = [...keys].filter((k) => !skip.has(k) && !(k in known))
  if (fresh.length) await ctx.localDb.put(VIEWERS + m.groupId, { ...known, ...Object.fromEntries(fresh.map((k) => [k, false])) })
}

// Has nobody opened this share, as far as this phone knows? Someone let in shows as
// a member row or a used link, but the row can lag behind, so the phones seen on it
// and the number of writers count too. Our own other devices are writers without a row.
async function nobodyJoined (ctx, groupId, base) {
  const self = pubkeyHex(ctx)
  if (shareInvites.invitesOf((await base.view.get('share:meta'))?.value).some((i) => i.used)) return false
  for await (const { value } of base.view.createReadStream(MEMBER_RANGE)) if (value && value.pubkey !== self) return false
  if (Object.keys(await viewersOf(ctx, groupId)).length) return false
  const own = isDeviceLinkEnabled() ? (await ps.listDevices(ctx).catch(() => [])).length : 1
  return base.system.members <= Math.max(1, own)
}

// Has every phone that used this share fetched this device's part of it? They keep
// only the newest blocks (core's retention), so the last 512 count. When none was
// noted (a share from before this version), one phone that is not ours will do.
async function partnerHasAll (ctx, groupId, base) {
  const core = base.local
  const from = Math.max(0, core.length - 512)
  const has = new Set()
  for (const p of core.peers) {
    if (!p.remotePublicKey) continue
    const have = p.remoteContiguousLength
    let i = from
    while (i < core.length && (i < have || p.remoteBitfield.get(i))) i++
    if (i === core.length) has.add(b4a.toString(p.remotePublicKey, 'hex'))
  }
  const known = await viewersOf(ctx, groupId)
  if (!Object.keys(known).length) {
    const skip = new Set([...await ownPeers(ctx), ...await seeders.ownSeeders(ctx.localDb).catch(() => [])])
    return [...has].some((k) => !skip.has(k))
  }
  const next = Object.fromEntries(Object.entries(known).map(([k, done]) => [k, done || has.has(k)]))
  if (!sameContent(known, next)) await ctx.localDb.put(VIEWERS + groupId, next)
  return Object.values(next).every(Boolean)
}

// Returns how many ended shares made here still wait for the partner's phone. For
// one made on another device the row that device writes does the removing.
async function closeEnded (ctx) {
  let waiting = 0
  for (const m of await membershipsByKind(ctx, 'shared-out')) {
    if (!m.revoked) continue
    const base = ctx.bases.get(m.groupId)
    let done = Date.now() - (m.revokedAt || 0) > ENDED_KEEP_MS
    if (!done && !m.linked && !m.revokePending && base) {
      try {
        await revokeShareMeta(ctx, m.groupId) // also empties a share an older version ended
        done = await nobodyJoined(ctx, m.groupId, base) || await partnerHasAll(ctx, m.groupId, base)
      } catch {}
    }
    if (!done) { if (!m.linked) waiting++; continue }
    await methods['share:remove']({ groupId: m.groupId }, ctx)
    try { ctx.emit('group:updated', { groupId: m.groupId, share: 'closed' }) } catch {}
  }
  return waiting
}

// Removing a linked device, kept in localDb until it is done:
//   removal:{writerKey} -> { pubkey, label, moved, appPubkey, why, shares: [groupId] }
// First the log moves to a fresh base for the devices that stay, then each running
// partner share is ended and made again.
const REMOVAL = 'removal:'
async function removals (ctx) {
  const out = []
  for await (const { value } of ctx.localDb.createReadStream({ gt: REMOVAL, lt: REMOVAL + '~' })) if (value) out.push(value)
  return out
}

const REMOVAL_AGAIN_MS = 10000 // trying writes rows, and rows arriving start a try
const removalTried = new Map() // writerKey -> when the last try ended
let _finishing = null
function finishRemovals (ctx) {
  if (!_finishing) _finishing = finishRemovalsNow(ctx).finally(() => { _finishing = null })
  return _finishing
}
async function finishRemovalsNow (ctx) {
  const renewed = []
  for (let r of await removals(ctx)) {
    const save = (patch) => { r = { ...r, ...patch }; return ctx.localDb.put(REMOVAL + r.pubkey, r) }
    if (!r.moved) {
      // Asking again before the others are ready would only add rows.
      if (r.why === 'devices-not-ready' && (await ps.devicesNotReady(ctx)).length) continue
      if (Date.now() - (removalTried.get(r.pubkey) || 0) < REMOVAL_AGAIN_MS) continue
      const res = await ps.removeDevice(ctx, r.pubkey).finally(() => removalTried.set(r.pubkey, Date.now()))
      const live = (await membershipsByKind(ctx, 'shared-out')).filter((m) => !m.revoked).map((m) => m.groupId)
      await save({ moved: res.moved, why: res.why, appPubkey: res.appPubkey || r.appPubkey || null, shares: res.moved ? live : [] })
      if (!res.moved) continue
    }
    for (const groupId of [...r.shares]) {
      const m = (await membershipsByKind(ctx, 'shared-out')).find((x) => x.groupId === groupId)
      // An older app's row has no appPubkey; then it is known only when no other device is left.
      const makerGone = !!m?.linked && (r.appPubkey ? m.createdBy === r.appPubkey : (await ps.listDevices(ctx)).every((d) => d.self))
      if (m && !m.revoked) renewed.push(await methods['share:remake']({ groupId, makerGone }, ctx))
      await save({ shares: r.shares.filter((g) => g !== groupId) })
    }
    await ctx.localDb.del(REMOVAL + r.pubkey)
  }
  return renewed
}

// Look again while a share is ending: often at first, then every 20 seconds.
const endedWatch = new WeakSet() // engines being watched
function watchEnded (ctx) {
  if (!ctx.store || endedWatch.has(ctx.engine)) return
  endedWatch.add(ctx.engine)
  let n = 0
  const again = async () => {
    let waiting = 0
    try { waiting = await closeEnded(ctx) } catch {}
    if (!waiting) { endedWatch.delete(ctx.engine); return }
    const t = setTimeout(again, n++ < 12 ? ENDED_CHECK_MS : 20000)
    if (t.unref) t.unref()
  }
  again()
}

// A JOINER (viewer) self-publishes their display name into a shared-IN base's
// member:{ownPubkey} row, so the OWNER's Sharing screen can show who joined. Only
// when the base is writable (we were admitted as a writer); best-effort otherwise.
// Name only for now - the joiner avatar is a follow-up (proposal 2026-07-09).
// The content fields a member row carries. Everything else on a stored row is
// envelope that signRow stamps fresh every time (pubkey, updatedAt, signature),
// so comparing whole rows would never match.
const MEMBER_FIELDS = ['displayName']
function memberRowUnchanged (existing, val) {
  if (!existing) return false
  return MEMBER_FIELDS.every((k) => (existing[k] ?? null) === (val[k] ?? null))
}
async function publishMember (ctx, groupId) {
  const base = ctx.bases.get(groupId)
  if (!base || !base.writable) return false
  // A share opened here because another of this person's devices follows it:
  // only the device that joined names itself, so the owner sees one person.
  const rec = (await ctx.localDb.get('groups:joined:' + groupId).catch(() => null))?.value
  if (rec && rec.linked) return false
  const prof = await getProfile(ctx)
  const val = {}
  if (prof?.displayName) val.displayName = String(prof.displayName).slice(0, 64)
  // Only write when something actually changed. Re-appending an identical row is
  // not free: it changes the linearized view, the view change fires
  // group:updated, the partner screen answers group:updated by calling
  // partner:view, and partner:view lands back here. That loop appended to the
  // shared base about eight times a second for as long as the screen was open,
  // with nobody touching either phone - 888 rows in 45 seconds, none of which a
  // person asked for. Past 512 rows the retention sweep then started clearing
  // this device's own blocks, and the app never opened again (peerloom-core
  // 2026-09-09 fixes that half).
  const key = memberKey(pubkeyHex(ctx))
  const existing = (await base.view.get(key))?.value
  if (memberRowUnchanged(existing, val)) return false
  await putRow(ctx, groupId, key, val)
  return true
}
// Re-publish our member identity into every shared-in base (after a profile change,
// or opportunistically once a freshly-joined base has become writable).
async function refreshMemberIdentity (ctx) {
  let n = 0
  for (const m of await membershipsByKind(ctx, 'shared-in')) {
    try { if (await publishMember(ctx, m.groupId)) n++ } catch {}
  }
  return n
}

async function computeProjection (ctx) {
  const dayRows = (await privRows(ctx, DAY_RANGE)).filter((v) => v && !v.deleted)
  const periodRows = (await privRows(ctx, PERIOD_RANGE)).filter((v) => v && !v.deleted)
  const prefs = await getPrefs(ctx)
  return { proj: projectionFromRows(dayRows, periodRows, { prefs }), dayRows, paused: sharingPaused(prefs) }
}

// Pregnancy mode replaces the cycle predictions, so there is nothing true to send.
// The partner sees "Paused", never why.
function sharingPaused (prefs) { return prefs?.goal === 'pregnant' }

// Write the scope-appropriate projection into ONE shared-out base. Scope gates
// what is written (and therefore what the partner can ever replicate):
//   phase     -> phase:current + predict:current (nextPeriodStart only)
//   fertility -> + fertile window / ovulation estimate
//   full      -> + redacted per-day summary (whitelisted symptom tags)
// The day's written NOTE rides on that summary row, and only when this share's
// own `notes` switch is on - a separate consent from the scope, off by default.
// See proposals/2026-09-10-notes-on-a-full-share.md.
// The fields signRow stamps on every write. Two rows with the same content but
// a different envelope say the same thing.
const ENVELOPE = new Set(['pubkey', 'updatedAt', 'sig'])
function sameContent (existing, val) {
  if (!existing || existing.deleted) return false
  const a = Object.keys(existing).filter((k) => !ENVELOPE.has(k))
  const b = Object.keys(val)
  if (a.length !== b.length) return false
  return b.every((k) => JSON.stringify(existing[k]) === JSON.stringify(val[k]))
}

function writeProjection (ctx, groupId, scope, data, shareNotes) {
  return inTurn(groupId, () => writeProjectionNow(ctx, groupId, scope, data, shareNotes))
}
async function writeProjectionNow (ctx, groupId, scope, { proj, dayRows, paused }, shareNotes) {
  // Re-sending is now triggered by every personal base change, so write only
  // what differs from what the base already holds (proposals/2026-12-04-
  // partner-shares-follow-your-devices.md, Part 1 item 6). Linearize first so
  // our own last write is in the view we compare against.
  const base = viewFor(ctx, groupId)
  await updateOrCarryOn(base, 2000)
  // Re-check revoke after awaiting update so a concurrent share:revoke is never
  // followed by fresh projection rows.
  const rec = (await ctx.localDb.get('groups:joined:' + groupId).catch(() => null))?.value
  if (rec?.revoked) return
  const meta = (await base.view.get('share:meta').catch(() => null))?.value
  if (meta?.revoked) return
  const today = todayIso()
  let skipped = 0
  const putRow = async (c, g, key, value) => {
    let existing = null
    try { existing = (await base.view.get(key))?.value } catch {}
    const stalePhase = key === phaseKey() && (!Number.isFinite(existing?.updatedAt) || isoOfMs(existing.updatedAt) !== today)
    if (!stalePhase && sameContent(existing, value)) { skipped++; return }
    await putRowSigned(c, g, key, value)
  }
  try {
    if (paused) await emptyRows(base, { phase: 'Paused', dayOfCycle: null, paused: true }, (key, value) => putRow(ctx, groupId, key, value))
    else await writeProjectionRows(ctx, groupId, scope, proj, dayRows, shareNotes, putRow)
  } finally {
    if (skipped) { try { require('./trace').mark('share:skip-same', { gid: groupId.slice(0, 8), n: skipped }) } catch {} }
  }
}

async function writeProjectionRows (ctx, groupId, scope, proj, dayRows, shareNotes, putRow) {
  // Fertile days are not part of a phase share, and on birth control they are
  // hidden on the owner's own screen too. The phase then goes from follicular to luteal.
  const noFertile = scope === 'phase' || proj.birthControl
  const phase = !proj.known ? null : (noFertile && proj.phase === 'fertile' ? (diffDays(todayIso(), proj.ovulationEst) >= 0 ? 'follicular' : 'luteal') : proj.phase)
  // `tz` (minutes ahead of UTC) lets the partner count days by the owner's clock.
  await putRow(ctx, groupId, phaseKey(), { phase, dayOfCycle: proj.dayOfCycle, tz: -new Date().getTimezoneOffset() })
  if (proj.known) {
    const predict = { nextPeriodStart: proj.nextPeriodStart }
    if (scope !== 'phase') {
      // Hidden on her own screen while a period is late, so not sent either.
      const hide = noFertile || proj.late
      predict.fertileStart = hide ? null : proj.fertileStart
      predict.fertileEnd = hide ? null : proj.fertileEnd
      predict.ovulationEst = hide ? null : proj.ovulationEst
    }
    await putRow(ctx, groupId, predictKey(), predict)
  }
  if (scope === 'full') {
    const cutoff = addDays(todayIso(), -SUMMARY_WINDOW_DAYS)
    const live = new Set()
    for (const d of dayRows) {
      if (diffDays(cutoff, d.date) < 0) continue // older than the window
      live.add(d.date)
      const tags = Array.isArray(d.symptoms) ? d.symptoms.filter((s) => SUMMARY_TAGS.has(s)) : []
      const row = { date: d.date, flow: !!d.flow, symptomTags: tags }
      // Switched off, the field is simply never written. Switching a share OFF
      // rewrites this whole window, so the rows a partner syncs after that carry
      // no note - forward-only, exactly like revocation.
      if (shareNotes && typeof d.notes === 'string' && d.notes) row.note = d.notes.slice(0, 2000)
      await putRow(ctx, groupId, summaryKey(d.date.replace(/-/g, '')), row)
    }
    // A day the owner DELETED must leave the partner's screen too. Nothing used
    // to take it off: this loop only ever wrote the days that still existed, so
    // the old summary row stayed on the shared base for good - and once notes can
    // ride on it, "remove this day" was leaving the note on someone else's phone.
    // Blanked rather than tombstoned, because the apply rule refuses later writes
    // to a tombstoned shared key and that date can be logged again tomorrow.
    // `blank` is filtered out by partner:view; an older partner build shows the
    // day with nothing on it, which is still better than showing what was removed.
    // A day that has left the window goes the same way.
    for (const stale of await staleSummaryDates(ctx, groupId, live)) {
      await putRow(ctx, groupId, summaryKey(stale.replace(/-/g, '')), { date: stale, blank: true })
    }
  }
}

// Dates that have a summary row on this shared base but no longer have a live day
// row inside the window (deleted, cleared or too old). Rows already blank are
// skipped, so a person who logs rarely does not re-append the same blanks on every save.
async function staleSummaryDates (ctx, groupId, live) {
  const out = []
  try {
    for await (const { value } of viewFor(ctx, groupId).view.createReadStream(SUMMARY_RANGE)) {
      const d = value && value.date
      if (!d || value.blank) continue
      if (!live.has(d)) out.push(d)
    }
  } catch {}
  return out
}

// Recompute the projection and push it to every shared-out base. Best-effort and
// scoped per base. Called after any private-log change so partners stay current.
async function refreshShares (ctx) {
  // Revoked shares are frozen at their last-synced projection - never push more.
  // Only the device that made a share writes its projection (Part 1). A share
  // opened from another device's row is `linked`.
  const shares = (await membershipsByKind(ctx, 'shared-out')).filter((m) => !m.revoked && !m.linked)
  if (!shares.length) return
  let projData
  try { projData = await computeProjection(ctx) } catch { return }
  let wrote = 0
  for (const m of shares) {
    const base = ctx.bases.get(m.groupId)
    if (!base || !base.writable) continue
    try { await writeProjection(ctx, m.groupId, m.scope || 'phase', projData, !!m.notes); wrote++ } catch {}
    await noteViewers(ctx, m).catch(() => {})
  }
  if (wrote > 0) { try { await ctx.localDb.put(SHARES_DAY_KEY, todayIso()) } catch {} }
}

// The day the projection was last written, device-local. The projection's day
// count and phase are computed for the day they are written, and nothing used to
// rewrite them until the owner next changed her log, so a partner sat days
// behind her (reported 2026-10-12). Re-sending once per day on open fixes the
// phase name too, which the partner cannot work out on a phase-only share.
const SHARES_DAY_KEY = 'shares:projectedDay'

let _dayRefresh = null
function refreshSharesIfNewDay (ctx) {
  // Opening the app fires several loads at once; one re-send is enough.
  if (!_dayRefresh) _dayRefresh = dayRefresh(ctx).finally(() => { _dayRefresh = null })
  return _dayRefresh
}
async function dayRefresh (ctx) {
  if (!ctx || !ctx.store) return false // before init: nothing to send yet
  let last = null
  try { last = (await ctx.localDb.get(SHARES_DAY_KEY))?.value || null } catch {}
  if (last === todayIso()) return false
  if (!(await privHas(ctx))) return false
  await refreshShares(ctx)
  return true
}

// Follow a partner's share this phone just joined.
async function followShare (ctx, groupId, prev) {
  await tagKind(ctx, groupId, 'shared-in')
  let rec = (await ctx.localDb.get('groups:joined:' + groupId))?.value
  if (rec && prev) {
    const merged = { ...rec }
    if (prev.linked) merged.linked = true
    if (prev.rejoined) merged.rejoined = true
    if (prev.joinedBy) merged.joinedBy = prev.joinedBy
    if (prev.joinedAt) merged.joinedAt = prev.joinedAt
    await ctx.localDb.put('groups:joined:' + groupId, merged)
    rec = merged
  }
  // Tell this person's other devices. Leaving is for good on every device, so
  // joining again after leaving keeps the share on this device only.
  if (rec && rec.linked) {
    // Already open here from another device's row; nothing to write.
  } else if (rec && (await shareSync.getRow(ctx, SHARE_IN, groupId))?.left) {
    await ctx.localDb.put('groups:joined:' + groupId, { ...rec, rejoined: true })
  } else if (rec) {
    await shareSync.writeRow(ctx, SHARE_IN, rec)
  }
  // Tell the owner who joined (best-effort; may be too early if we are not yet a
  // writer - partner:view + member:publish re-attempt once writable).
  if (!rec || !rec.linked) await publishMember(ctx, groupId).catch(() => {})
}

// Use a link for one person. The owner's phone answers it, so this can take until
// their app is open: wait a moment, then leave it running (also after a restart).
const LINK_WAIT_MS = 8000
const LINK_ERRORS = { INVITE_ENDED: 'This link has ended. Ask for a new one.', BAD_LINK: 'This link cannot be read. Ask for a new one.' }
async function joinByLink (ctx, link) {
  const { invites, joined } = await shareInvites.start(ctx)
  let id
  try {
    ({ id } = await invites.join(link, { name: (await getProfile(ctx))?.displayName || '', announce: false }))
  } catch (e) {
    if (e.code === 'ALREADY_IN') return { groupId: e.groupId }
    throw LINK_ERRORS[e.code] ? new Error(LINK_ERRORS[e.code]) : e
  }
  for (const end = Date.now() + LINK_WAIT_MS; Date.now() < end && !joined.has(id);) await new Promise((resolve) => setTimeout(resolve, 100))
  return joined.has(id) ? { groupId: joined.get(id) } : { groupId: null, waiting: id }
}

const MADE_ELSEWHERE = 'This share was made on your other device. Change it there.'

// The remote keys of everyone replicating a base, or null if a peer does not
// say who it is.
function remoteKeys (base) {
  if (!base) return new Set()
  const out = new Set()
  const cores = []
  const add = (c) => { if (c && c.peers) cores.push(c) }
  add(base.local)
  try { for (const w of base.activeWriters) if (w) add(w.core) } catch {}
  try { add(base.system && base.system.core) } catch {}
  try { add(base.view && base.view.core) } catch {}
  for (const c of cores) {
    for (const p of c.peers) {
      if (!p || !p.remotePublicKey) return null
      out.add(b4a.toString(p.remotePublicKey, 'hex'))
    }
  }
  return out
}

// The remote keys of this person's own devices that are connected now.
function ownRemoteKeys () {
  try {
    const dl = isDeviceLinkEnabled() ? currentDeviceLink() : null
    if (dl && dl.personalBase) return remoteKeys(dl.personalBase) || new Set()
  } catch {}
  return new Set()
}

// Is a partner (and not just another of this person's devices) replicating a
// shared-out base? Falls back to "any peer" when peers cannot be told apart.
function partnerConnected (ctx, base) {
  if (!baseHasPeer(base)) return false
  const keys = remoteKeys(base)
  if (!keys) return true
  const own = ownRemoteKeys()
  for (const k of keys) if (!own.has(k)) return true
  return false
}

// Whether any remote peer is replicating this base right now. A partner joins
// client-only, so for a shared-in base the only peer it can have is the owner,
// and for a shared-out base the only peers are partners.
function baseHasPeer (base) {
  if (!base) return false
  const cores = []
  const add = (c) => { if (c && typeof c.peers !== 'undefined') cores.push(c) }
  add(base.local)
  try { for (const w of base.activeWriters) if (w) add(w.core) } catch {}
  try { add(base.system && base.system.core) } catch {}
  try { add(base.view && base.view.core) } catch {}
  for (const c of cores) {
    try { if (c.peers && c.peers.length > 0) return true } catch {}
  }
  return false
}

// A foreground after this long away rebuilds every connection instead of
// trusting them. Same threshold and reasoning as PearCal (src/lib/swarmBounce.js):
// iOS freezes the process, the NAT mappings behind each holepunched path expire,
// and the sockets stay "open" while carrying nothing until their keep-alive
// gives up minutes later. Short trips (share sheet, control centre) keep theirs.
const SWARM_BOUNCE_MIN_BG_MS = 20000

async function bounceSwarm (swarm) {
  if (!swarm || typeof swarm.suspend !== 'function') return false
  try {
    await swarm.suspend()
    await swarm.resume()
    return true
  } catch {
    // Never leave the swarm parked: a suspend that lands and a resume that throws
    // would keep every share offline until the app restarts.
    try { if (swarm.suspended) await swarm.resume() } catch {}
    return false
  }
}

// Look the topics up again right now. A partner joins client-only, so it only
// finds the owner by looking, and Hyperswarm otherwise looks again only every
// ~10 minutes - opening the partner screen first meant a long wait.
function lookupNow (swarm) {
  if (!swarm || typeof swarm.topics !== 'function') return 0
  let n = 0
  for (const d of swarm.topics()) {
    try { d.refresh().catch(() => {}); n++ } catch {}
  }
  return n
}

const methods = {
  // --- identity -----------------------------------------------------------
  'identity:get': async (_args, ctx) => ({ pubkey: pubkeyHex(ctx) }),

  // Whether the device-link private-base path is active (drives whether the UI
  // shows the recovery-phrase + device-linking surfaces). False in production
  // until the flag flips, so those surfaces stay hidden.
  'deviceLink:status': async (_args, _ctx) => ({ enabled: isDeviceLinkEnabled() }),

  // --- cycle lifecycle + device linking ----------------------------------
  // Is this device already tracking a cycle (has a private base)?
  //
  // THE WHOLE UI IS GATED ON THIS CALL. App.jsx renders nothing at all until
  // cycle:status comes back (mode stays null, which is a bare background with no
  // nav), so anything that can block here blanks the app with no way out. Keep it
  // to LOCAL reads only:
  //  - `ps.exists` would route through getDeviceLink -> dl.start() -> Autobase
  //    ready(), which can wait on a peer. `personalMeta:bootstrap` is the same
  //    signal start() itself gates on and is a plain localDb row.
  //  - `partners` is counted here from localDb too, so the viewer boot path no
  //    longer needs partner:list (which does base.update() per shared base).
  // See the blank-screen post-mortem in DECISIONS.md.
  'cycle:status': async (_args, ctx) => {
    // A link still waiting to be let in counts, so a viewer's app opens on it.
    const partners = (await membershipsByKind(ctx, 'shared-in')).length + (await shareInvites.waitingCount(ctx))
    if (isDeviceLinkEnabled()) {
      // After a move onto an encrypted base the current one is recorded in
      // `personalMeta:current`, and deleting the old copy removes the bootstrap
      // row (proposals/2026-10-12-encrypt-private-log.md). Either means a cycle.
      const boot = (await ctx.localDb.get('personalMeta:bootstrap').catch(() => null))?.value
      const cur = (await ctx.localDb.get('personalMeta:current').catch(() => null))?.value
      return { hasBase: !!((boot && boot.key) || (cur && cur.key)), groupId: null, pubkey: pubkeyHex(ctx), partners }
    }
    const m = await privateMembership(ctx)
    return { hasBase: !!m, groupId: m?.groupId ?? null, pubkey: pubkeyHex(ctx), partners }
  },

  // The owner's own on-device projection (phase + predicted dates). Computed
  // from the private log, never written to any base. Returns { known:false }
  // when there is not enough history yet (the UI shows a "computing" hint).
  'cycle:prediction': async (_args, ctx) => {
    refreshSharesIfNewDay(ctx).catch(() => {}) // the first open of a day re-sends to partners
    const prefs = await getPrefs(ctx)
    const goal = prefs.goal || 'track'
    const pregnancy = pregnancyProjection(prefs, todayIso())
    if (!(await privHas(ctx))) return { known: false, phase: null, confidence: 'none', goal, pregnancy }
    try { const { proj } = await computeProjection(ctx); return { ...proj, goal, pregnancy } } catch { return { known: false, phase: null, confidence: 'none', goal, pregnancy } }
  },

  // --- prefs (device-local, feed prediction) ------------------------------
  'prefs:get': async (_args, ctx) => {
    const p = await getPrefs(ctx)
    return { avgCycleLength: p.avgCycleLength ?? null, avgPeriodLength: p.avgPeriodLength ?? null, lutealLength: p.lutealLength ?? null, goal: p.goal || 'track', flower: p.flower || 'rose', pregnancy: p.pregnancy || null, conditions: Array.isArray(p.conditions) ? p.conditions : [], birthControl: !!p.birthControl }
  },
  'prefs:set': async (args = {}, ctx) => {
    const next = applyPrefsPatch(await getPrefs(ctx), args)
    await ctx.localDb.put('prefs', next)
    if (isDeviceLinkEnabled()) await ps.putPrefs(ctx, next).catch(() => {}) // sync settings to the owner's OWN devices
    await refreshShares(ctx).catch(() => {}) // prefs change the projection partners see
    return { ok: true }
  },

  // --- notifications (device-local; OS-scheduled local reminders) ----------
  // Prefs live here (never cross the wire, like `prefs`); the RN shell reads
  // `notifications:schedule` and hands the events to expo-notifications. See
  // proposals/2026-07-09-notifications.md. Master `enabled` is the app-level
  // intent; the shell separately reflects the actual OS permission grant.
  'notifications:get': async (_args, ctx) => getNotifPrefs(ctx),
  'notifications:set': async (args = {}, ctx) => {
    const cur = await getNotifPrefs(ctx)
    const next = { ...cur }
    if ('enabled' in args) next.enabled = !!args.enabled
    if ('discreet' in args) next.discreet = !!args.discreet
    if ('period' in args) next.period = !!args.period
    if ('fertility' in args) next.fertility = !!args.fertility
    if ('dailyNote' in args) next.dailyNote = !!args.dailyNote
    if ('noteTone' in args && NOTE_TONES.includes(args.noteTone)) next.noteTone = args.noteTone
    if ('time' in args && typeof args.time === 'string' && /^\d{1,2}:\d{2}$/.test(args.time)) {
      const [h, m] = args.time.split(':').map(Number)
      if (h >= 0 && h <= 23 && m >= 0 && m <= 59) next.time = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
    }
    next.updatedAt = Date.now()
    await ctx.localDb.put('notifications', next)
    return next
  },
  // The concrete OS notifications to schedule now, computed from the on-device
  // projection + the notif prefs (goal-aware, confidence-gated, BC-suppressed,
  // discreet-vs-descriptive). Returns [] when off or the projection is not
  // trustworthy. The shell converts { dateIso, hour, minute } to a local instant.
  'notifications:schedule': async (_args, ctx) => {
    const notif = await getNotifPrefs(ctx)
    if (!notif.enabled) return { enabled: false, events: [] }
    const prefs = await getPrefs(ctx)
    const goal = prefs.goal || 'track'
    if (!(await privHas(ctx))) return { enabled: true, events: [] }
    try {
      const { proj, dayRows } = await computeProjection(ctx)
      // Days the user actually logged flow on. The dial calls those menstrual, so
      // the daily note has to as well - see bucketOn in petalNotes.
      const flowDays = new Set(dayRows.filter((d) => FLOW_VALUES.has(d.flow)).map((d) => d.date))
      return { enabled: true, events: notificationEvents(proj, { notif, goal, flower: prefs.flower, flowDays, today: todayIso() }) }
    } catch { return { enabled: true, events: [] } }
  },

  // --- network (device-local; the off-LAN relay privacy toggle) -----------
  // Whether this device may retry a FAILED hole-punch through the shared
  // PeerLoom blind relay. Device-local like `notifications`: never projected to
  // a partner and deliberately not synced to the owner's other devices, since
  // it describes the network this phone is on. Default ON so pairing and sync
  // just work; off means pure peer-to-peer. See src/relay.js.
  'network:get': async (_args, ctx) => getNetworkPrefs(ctx),
  'network:set': async (args = {}, ctx) => {
    const cur = await getNetworkPrefs(ctx)
    const next = { useRelay: 'useRelay' in args ? !!args.useRelay : cur.useRelay, updatedAt: Date.now() }
    await ctx.localDb.put(relay.NETWORK_KEY, next)
    // Update the in-memory cache the swarm's relayThrough hook reads, so the
    // change applies to the very next connect with no reconnect or restart.
    relay.setUseRelay(next.useRelay)
    return getNetworkPrefs(ctx)
  },

  // --- opt-in seeder (proposals/2026-10-14-opt-in-seeder.md) ---------------
  // The seeders this device is paired with plus any the owner's other devices
  // added (ownerPrefs.seeders). `inUse`: the private log backs up to it.
  'seeder:list': async (_args, ctx) => {
    const s = seeders.getSeeding(ctx.engine)
    const paired = new Map((await s.paired()).map((p) => [p.seederKey, p]))
    const own = await seeders.ownSeeders(ctx.localDb)
    const keys = [...new Set([...paired.keys(), ...own])]
    return keys.map((k) => ({ seederKey: k, paired: paired.has(k), pairedAt: paired.get(k)?.pairedAt || null, inUse: own.includes(k) }))
  },

  // Pair with a seeder from its link (no app label is sent), then back the private
  // log up to it on all of the owner's devices. Shares that have the seeder on
  // start using it too.
  // showName: send the app label so the seeder's dashboard lists the device as
  // PearPetal with its icon. The person chooses in the pairing warning (on by
  // default); off sends none ("Other devices").
  'seeder:pair': async ({ link, showName = false } = {}, ctx) => {
    if (typeof link !== 'string' || !link.trim()) throw new Error('Paste the link the seeder shows')
    const s = seeders.getSeeding(ctx.engine)
    s.start()
    const { seederKey } = await s.pair(link.trim(), { app: showName === true ? APP_LABEL : null })
    await setOwnSeeders(ctx, [...(await seeders.ownSeeders(ctx.localDb)), seederKey])
    await refreshSeederShares(ctx)
    s.sweep().catch(() => {})
    return { seederKey }
  },

  // Stop using a seeder: forget the pairing, take it off the owner's list (all
  // own devices stop backing up to it) and off every share, then ask it to drop
  // the private log and those shares after its 7-day wait. The drop requests go
  // in the background, one at a time.
  'seeder:stop': async ({ seederKey } = {}, ctx) => {
    if (typeof seederKey !== 'string' || !/^[0-9a-f]{64}$/.test(seederKey)) throw new Error('seederKey required')
    const s = seeders.getSeeding(ctx.engine)
    const wasPaired = (await s.paired()).some((p) => p.seederKey === seederKey)
    const bootstraps = []
    const personal = await personalBootstrap(ctx)
    if (personal) bootstraps.push(personal)
    for (const m of await membershipsByKind(ctx, 'shared-out')) {
      const base = ctx.bases.get(m.groupId)
      if (m.seeder && base) bootstraps.push(b4a.toString(base.key, 'hex'))
    }
    await setOwnSeeders(ctx, (await seeders.ownSeeders(ctx.localDb)).filter((k) => k !== seederKey))
    await refreshSeederShares(ctx)
    if (wasPaired) {
      for (const bootstrap of bootstraps) s.drop(seederKey, bootstrap).catch(() => {})
      await s.forget(seederKey)
    } else {
      s.sweep().catch(() => {})
    }
    return { stopped: true, dropping: wasPaired ? bootstraps.length : 0 }
  },

  // Turn the seeder on or off for ONE partner share (default off). On lists the
  // owner's seeders in share:meta so the partner fetches from them; off removes
  // them and asks the paired seeders to drop the share after the 7-day wait.
  'seeder:share:set': async ({ groupId, on } = {}, ctx) => {
    const m = (await membershipsByKind(ctx, 'shared-out')).find((x) => x.groupId === groupId)
    if (!m) throw new Error('share not found')
    if (m.revoked) throw new Error('this share has ended')
    if (m.linked) throw new Error(MADE_ELSEWHERE)
    const rec = (await ctx.localDb.get('groups:joined:' + groupId))?.value || {}
    await ctx.localDb.put('groups:joined:' + groupId, { ...rec, seeder: !!on })
    await shareSync.writeRow(ctx, SHARE_OUT, { ...rec, seeder: !!on })
    await writeShareMeta(ctx, groupId, m.scope || 'phase', await getProfile(ctx), !!m.notes)
    const base = ctx.bases.get(groupId)
    if (!on && base) await dropEverywhere(ctx, b4a.toString(base.key, 'hex'))
    seeders.getSeeding(ctx.engine).sweep().catch(() => {})
    return { groupId, seeder: !!on }
  },

  // How connections are actually being made on this device. Exists mainly so
  // "it connected" can be told apart from "it connected THROUGH THE RELAY" -
  // without this, the off-LAN hardware verification is unfalsifiable.
  //
  // The two relay numbers come from opposite ends of a connection and are NOT
  // interchangeable. `offered` is ours: how many times WE escalated a dial that
  // had already failed to punch. `relaying` is hyperdht's, and it only counts on
  // the ACCEPTING side (lib/server.js), so it stays 0 on a device that was
  // rescued by the relay and moves on the device that carried the other end.
  // Both are needed to see a relayed pairing whole.
  //
  // Process-lifetime counters, deliberately not persisted: they answer "what is
  // this session doing", and a stale count across restarts would mislead.
  'network:stats': async (_args, ctx) => {
    const swarm = ctx.swarm || null
    const dht = swarm?.dht || null
    const clone = (o) => (o ? JSON.parse(JSON.stringify(o)) : null)
    return {
      useRelay: relay.useRelayCached() === true,
      relayConfigured: !!relay.RELAY_PUBLIC_KEY,
      // Our own NAT is double-randomized, i.e. a direct punch can never work
      // and every connection relays from the first attempt.
      randomizedNat: !!dht?.randomized,
      policy: relay.relayStats(),
      // Dials this phone sent through the relay, and the newest direct dial that
      // failed ({ code, at }, or null). The code is what a field report needs.
      relayDials: relay.relayDialCount(),
      lastDirectFailure: relay.lastDirectFailure(),
      relaying: clone(dht?.stats?.relaying),
      punches: clone(dht?.stats?.punches),
      connections: swarm?.connections?.size ?? 0,
      connects: clone(swarm?.stats?.connects),
    }
  },

  // --- profile (device-local; name + avatar projected to partners) --------
  // Stored in localDb as { displayName, avatarBlob?, avatarHash?, avatarType?,
  // updatedAt }. Avatar bytes live in the content blob store (not inline); reads
  // resolve them back to a data URL. See proposals/2026-07-08-user-profile.md.
  'profile:get': async (_args, ctx) => {
    const p = await getProfile(ctx)
    const out = { displayName: p.displayName || '', updatedAt: p.updatedAt || 0 }
    const avatar = await resolveAvatarAwait(ctx, p) // own blob is local -> fast
    if (avatar) out.avatar = avatar
    return out
  },
  'profile:set': async (args = {}, ctx) => {
    const profile = (await applyProfile(ctx, args)) || (await getProfile(ctx))
    await refreshShareMeta(ctx).catch(() => {}) // push the new name/avatar to partners we share WITH
    await refreshMemberIdentity(ctx).catch(() => {}) // update our name on shares we JOINED
    const out = { displayName: profile.displayName || '', updatedAt: profile.updatedAt || 0 }
    const avatar = await resolveAvatarAwait(ctx, profile)
    if (avatar) out.avatar = avatar
    return out
  },

  // --- donation reminder (device-local) -----------------------------------
  // Suite pattern: nudge once after 2 weeks of use. Tracks first use + whether
  // shown. Never crosses the wire. The UI additionally gates this off on iOS
  // (App Store 3.1.1, no external donation links).
  'donation:status': async (_args, ctx) => {
    let row = (await ctx.localDb.get('donateReminder'))?.value
    if (!row) { row = { firstUseAt: Date.now(), shown: false }; await ctx.localDb.put('donateReminder', row) }
    const FOURTEEN_DAYS = 14 * 24 * 60 * 60 * 1000
    return { due: !row.shown && (Date.now() - row.firstUseAt >= FOURTEEN_DAYS), shown: !!row.shown, firstUseAt: row.firstUseAt }
  },
  'donation:dismiss': async (_args, ctx) => {
    const row = (await ctx.localDb.get('donateReminder'))?.value || { firstUseAt: Date.now() }
    row.shown = true
    await ctx.localDb.put('donateReminder', row)
    return { ok: true }
  },

  // --- export / import (device-local backup + migration) ------------------
  // Return the full cycle log as a plain JSON object. The shell writes this to a
  // local file the user saves themselves. No secrets (no identity/keys), no
  // internal fields - just the data the user entered. Never uploaded anywhere.
  'export:data': async ({ password } = {}, ctx) => {
    const pw = String(password ?? '').trim()
    if (password && pw.length < MIN_BACKUP_PASSWORD) throw new Error('password too short')
    const days = []; const periods = []
    if (await privHas(ctx)) {
      for (const v of await privRows(ctx, DAY_RANGE)) {
        if (!v || v.deleted) continue
        const d = { date: v.date }
        if (v.flow !== undefined) d.flow = v.flow
        if (Array.isArray(v.symptoms) && v.symptoms.length) d.symptoms = v.symptoms
        if (Array.isArray(v.mood) && v.mood.length) d.mood = v.mood
        if (v.notes) d.notes = v.notes
        if (typeof v.bbt === 'number') d.bbt = v.bbt
        days.push(d)
      }
      for (const v of await privRows(ctx, PERIOD_RANGE)) {
        if (!v || v.deleted) continue
        periods.push({ start: v.start, end: v.end ?? null })
      }
    }
    const p = await getPrefs(ctx)
    const prefs = {}
    for (const k of BACKUP_PREFS) if (p[k] != null) prefs[k] = p[k]
    // The profile travels too. It is what a partner sees, and a restore that drops
    // it leaves the person nameless to everyone they share with. The avatar goes as
    // a data URL rather than its blob reference: the bytes live in THIS device's
    // blob store, so the reference means nothing on the phone being restored onto.
    const prof = await getProfile(ctx)
    const profile = {}
    if (prof?.displayName) profile.displayName = prof.displayName
    const ownAvatar = await resolveAvatarAwait(ctx, prof).catch(() => null)
    if (ownAvatar) profile.avatar = ownAvatar
    const payload = { app: 'pearpetal', version: 1, exportedAt: Date.now(), days, periods, prefs, profile }
    // A non-empty password seals the payload; blank keeps the plaintext file.
    return pw ? encryptBackup(payload, pw) : payload
  },

  // Import a previously exported JSON object into this device's private base
  // (creating one if this device has none - the recovery case). Entries are
  // re-signed by this device. What is only in the backup is added, also a day or
  // period that was removed here. Where the backup and this phone differ, `clash`
  // says which one stays: 'mine' or 'backup'. Without it nothing is written and the
  // answer says what differs, so the screen can ask.
  'import:data': async ({ data, password, clash }, ctx) => {
    // Encrypted backups carry an `enc` wrapper; decrypt (password required) into
    // the same plaintext shape before the existing import logic runs. Decryption
    // happens before any write, so a wrong password never leaves a partial import.
    if (data && data.enc) {
      if (password == null || !String(password).length) throw new Error('password required')
      data = decryptBackup(data, password)
    }
    if (!data || data.app !== 'pearpetal' || !Array.isArray(data.days)) throw new Error('not a PearPetal export')
    const periods = Array.isArray(data.periods) ? data.periods : []
    if (data.days.length + periods.length > MAX_BACKUP_ENTRIES) throw new Error('backup too large')

    const has = await privHas(ctx)
    const here = async (range, dateOf) => new Map((has ? await privRows(ctx, range) : []).filter((v) => v && !v.deleted).map((v) => [dateOf(v), v]))
    const add = []; const differ = [] // rows to write: new here, and different from what is here
    const added = { days: 0, periods: 0 }; const differs = { days: 0, periods: 0 }
    const stamp = { createdBy: pubkeyHex(ctx), createdAt: Date.now(), deleted: false }

    const myDays = await here(DAY_RANGE, (v) => v.date)
    for (const [iso, d] of new Map(data.days.map((d) => [normDate(d && d.date)?.iso, d]))) {
      if (!iso) continue
      const val = { date: iso, ...stamp }
      if (d.flow === null || FLOW_VALUES.has(d.flow)) val.flow = d.flow ?? null
      if (Array.isArray(d.symptoms)) val.symptoms = d.symptoms.slice(0, 32).map((s) => String(s).slice(0, 40))
      if (Array.isArray(d.mood)) val.mood = d.mood.slice(0, 16).map((s) => String(s).slice(0, 40))
      if (typeof d.notes === 'string') val.notes = d.notes.slice(0, 2000)
      if (typeof d.bbt === 'number') val.bbt = d.bbt
      const theirs = dayContent(val); const mine = dayContent(myDays.get(iso) || {})
      if (theirs === EMPTY_DAY || theirs === mine) continue
      const isNew = mine === EMPTY_DAY
      ;(isNew ? add : differ).push([dayKey(normDate(iso).key), val]); (isNew ? added : differs).days++
    }

    const myPeriods = await here(PERIOD_RANGE, (v) => v.start)
    for (const [iso, p] of new Map(periods.map((p) => [normDate(p && p.start)?.iso, p]))) {
      if (!iso) continue
      const end = normDate(p.end)?.iso ?? null
      const mine = myPeriods.get(iso)
      if (mine && (mine.end ?? null) === end) continue
      ;(mine ? differ : add).push([periodKey(normDate(iso).key), { start: iso, end, ...stamp }]); (mine ? differs : added).periods++
    }

    // Same whitelist prefs:set uses, so nothing the app can set is dropped here.
    // Pregnancy mode stays on: leaving it starts sharing again, and that asks first.
    const cur = await getPrefs(ctx)
    const patch = {}
    for (const k of BACKUP_PREFS) {
      if (data.prefs?.[k] == null || (sharingPaused(cur) && (k === 'goal' || k === 'pregnancy'))) continue
      patch[k] = data.prefs[k]
    }
    const content = (v) => JSON.stringify(Array.isArray(v) ? [...v].sort() : v)
    const isSet = (v) => v != null && v !== false && !(Array.isArray(v) && !v.length)
    const next = applyPrefsPatch(cur, patch)
    for (const k of Object.keys(patch)) if (content(cur[k]) === content(next[k])) delete patch[k]
    const settingsDiffer = Object.keys(patch).filter((k) => isSet(cur[k]))

    const prof = await getProfile(ctx)
    const profile = {}; const profileDiffers = {}
    const name = typeof data.profile?.displayName === 'string' ? data.profile.displayName.trim().slice(0, 64) : ''
    if (name && name !== prof.displayName) (prof.displayName ? profileDiffers : profile).displayName = name
    const avatar = data.profile?.avatar
    const picture = avatar ? parseDataUrl(avatar) : null
    if (picture?.base64 && avatar !== prof.avatar && blobHash(b4a.from(picture.data, 'base64')) !== prof.avatarHash) {
      (prof.avatar || prof.avatarHash ? profileDiffers : profile).avatar = avatar
    }

    const clashes = { ...differs, settings: settingsDiffer.length, name: !!profileDiffers.displayName, picture: !!profileDiffers.avatar }
    const clashing = Object.values(clashes).some(Boolean)
    if (clashing && clash !== 'mine' && clash !== 'backup') return { ok: false, clashes }
    const useBackup = clash === 'backup'
    if (useBackup) Object.assign(profile, profileDiffers)
    else for (const k of settingsDiffer) delete patch[k]

    if (!has) await enablePrivate(ctx)
    await privPutAll(ctx, useBackup ? [...add, ...differ] : add)
    if (Object.keys(patch).length) {
      const saved = applyPrefsPatch(cur, patch)
      await ctx.localDb.put('prefs', saved)
      if (isDeviceLinkEnabled()) await ps.putPrefs(ctx, saved).catch(() => {})
    }
    const profileRestored = Object.keys(profile).length ? !!(await applyProfile(ctx, profile).catch(() => false)) : false
    await refreshShares(ctx).catch(() => {})
    await refreshShareMeta(ctx).catch(() => {})   // a restored name reaches partners
    await refreshMemberIdentity(ctx).catch(() => {})
    return {
      ok: true,
      days: added.days + (useBackup ? differs.days : 0),
      periods: added.periods + (useBackup ? differs.periods : 0),
      settings: Object.keys(patch).length,
      profile: profileRestored,
      clash: clashing ? clash : null,
    }
  },

  // Start tracking: create the private base (idempotent - returns the existing
  // one if this device already has a cycle). Own devices later link into it.
  'cycle:create': async (_args, ctx) => {
    if (isDeviceLinkEnabled()) {
      if (await ps.exists(ctx)) return { groupId: null, inviteKey: null, created: false }
      await ps.enable(ctx)
      await seedOwnerState(ctx)
      return { groupId: null, inviteKey: null, created: true }
    }
    const existing = await privateMembership(ctx)
    if (existing) return { groupId: existing.groupId, inviteKey: reencodeInvite(existing), created: false }
    const r = await enablePrivate(ctx)
    return { groupId: r.groupId, inviteKey: r.inviteKey, created: true }
  },

  // Mint a link/QR the UI shows to link another of the owner's devices. Core-group
  // path re-encodes the private base invite; device-link path mints a fresh
  // `pearpetal://pair?...` pair URL (QR-first, DECISIONS 2026-07-12).
  'link:invite': async (_args, ctx) => {
    if (isDeviceLinkEnabled()) { await requirePrivate(ctx); return ps.linkInvite(ctx) }
    const m = await privateMembership(ctx)
    if (!m) throw new Error('start tracking on this device first')
    return { inviteKey: reencodeInvite(m) }
  },

  // Link THIS (fresh) device to the cycle on another of the owner's devices.
  // Refuses if this device already has its own cycle, to avoid a split identity.
  // Resolves once the person tapped Link on the other phone.
  'link:join': async ({ inviteKey, phoneName }, ctx) => {
    if (typeof inviteKey !== 'string' || !inviteKey.trim()) throw new Error('inviteKey required')
    if (isDeviceLinkEnabled()) {
      if (await ps.exists(ctx)) throw new Error('this device is already tracking a cycle')
      return ps.linkJoin(ctx, inviteKey.trim(), phoneName)
    }
    if (await privateMembership(ctx)) throw new Error('this device is already tracking a cycle')
    const r = await ctx.joinGroup({ inviteKey: inviteKey.trim() })
    await tagKind(ctx, r.groupId, 'private')
    await publishDevice(ctx, r.groupId)
    return { groupId: r.groupId, writable: r.writable }
  },

  // The question on the old phone and the number on both (LinkConfirm in App.jsx).
  'link:answer': async ({ id, yes }, ctx) => ps.linkAnswer(ctx, id, yes === true),
  'link:cancel': async (_args, ctx) => { await ps.linkCancel(ctx); return { ok: true } },
  'link:status': async () => ps.linkStatus(),

  // --- device roster ------------------------------------------------------
  'device:setLabel': async ({ label }, ctx) => {
    if (typeof label !== 'string' || !label.trim()) throw new Error('label required')
    const clean = label.trim().slice(0, 64)
    if (isDeviceLinkEnabled()) { await ps.setDeviceLabel(ctx, clean); return { label: clean } }
    await ctx.localDb.put('deviceProfile', { label: clean, updatedAt: Date.now() })
    await publishDevice(ctx)
    return { label: clean }
  },

  // Retry publishing our roster row (call after link:join once writable).
  'device:publish': async (_args, ctx) => ({ published: await privPublishDevice(ctx) }),

  // Remove a linked device (device-link path only): see finishRemovals above.
  // Returns { moved, waitingFor: [names of devices with an older app], renewed: [shares made again] }.
  'device:remove': async ({ pubkey }, ctx) => {
    if (!isDeviceLinkEnabled()) throw new Error('device removal is only available with device-link')
    if (typeof pubkey !== 'string' || !pubkey) throw new Error('pubkey required')
    const label = (await ps.listDevices(ctx)).find((d) => d.pubkey === pubkey)?.label || 'Device'
    await ownPeers(ctx)
    await ctx.localDb.put(REMOVAL + pubkey, { pubkey, label, moved: false, why: null, shares: [] })
    if (_finishing) await _finishing.catch(() => {})
    let renewed
    try { renewed = await finishRemovals(ctx) } catch (e) {
      const left = (await removals(ctx)).find((r) => r.pubkey === pubkey)
      if (left && !left.moved) { await ctx.localDb.del(REMOVAL + pubkey); throw e }
      renewed = []
    }
    const left = (await removals(ctx)).find((r) => r.pubkey === pubkey)
    return { moved: !left || left.moved, waitingFor: left && !left.moved ? await ps.devicesNotReady(ctx) : [], renewed }
  },

  // Removed devices that can still read, because the log has not moved yet.
  'device:unfinished': async (_args, ctx) => {
    if (!isDeviceLinkEnabled()) return []
    const list = (await removals(ctx)).filter((r) => !r.moved)
    if (!list.length) return []
    const waitingFor = await ps.devicesNotReady(ctx)
    return list.map((r) => ({ pubkey: r.pubkey, label: r.label, waitingFor }))
  },

  // Moving the private log onto an encrypted base
  // (proposals/2026-10-12-encrypt-private-log.md). The move itself runs on its
  // own once every linked phone is updated; these are for Settings.
  'privateLog:status': async (_args, ctx) => {
    if (!isDeviceLinkEnabled() || !(await ps.exists(ctx))) return { state: 'none' }
    const dl = await getDeviceLink(ctx)
    return dl.moveStatus()
  },
  'privateLog:deleteOldCopy': async (_args, ctx) => {
    if (!isDeviceLinkEnabled()) throw new Error('nothing to delete')
    const dl = await getDeviceLink(ctx)
    return dl.deleteLegacyCopy()
  },

  // The device-link recovery phrase (SLIP-48 mnemonic), for the "save your
  // recovery phrase" UI. Only available on the device-link path with a personal
  // base; { available:false } otherwise (the UI then shows nothing). Anchor only
  // (decision #5): the phrase recovers identity + re-pairs; data recovery still
  // needs a backup file.
  'recovery:getPhrase': async (_args, ctx) => {
    if (!isDeviceLinkEnabled() || !(await ps.exists(ctx))) return { available: false, phrase: null }
    const phrase = await ps.getRecoveryPhrase(ctx)
    return { available: !!phrase, phrase: phrase || null }
  },

  // Whether there is a phrase, without giving it: the shell asks for the phone's
  // unlock before it passes on recovery:getPhrase.
  'recovery:available': async (_args, ctx) => ({ available: (await methods['recovery:getPhrase']({}, ctx)).available }),

  // Linked devices the person has not been told about, and that they have been.
  'device:new': async (_args, ctx) => (isDeviceLinkEnabled() && await ps.exists(ctx) ? ps.newDevices(ctx) : []),
  'device:seen': async ({ pubkeys }, ctx) => { await ps.devicesSeen(ctx, Array.isArray(pubkeys) ? pubkeys : []); return { ok: true } },

  // { removed }: this device was removed on another of the person's devices.
  'device:status': async (_args, ctx) => {
    if (!isDeviceLinkEnabled() || !(await ps.exists(ctx))) return { removed: false }
    return ps.deviceStatus(ctx)
  },

  'device:getAll': async (_args, ctx) => {
    if (isDeviceLinkEnabled()) return ps.listDevices(ctx)
    const base = viewFor(ctx, await privateGroupId(ctx))
    await base.update()
    const self = pubkeyHex(ctx)
    const out = []
    for await (const { value } of base.view.createReadStream(DEVICE_RANGE)) {
      if (value && value.pubkey) out.push({ pubkey: value.pubkey, label: value.label || 'Device', self: value.pubkey === self })
    }
    return out
  },

  // --- day log ------------------------------------------------------------
  // Upsert one day's entry. Any field omitted is left untouched; flow accepts a
  // FLOW_VALUES string or null (clear). symptoms/mood are string arrays; notes
  // is capped free text; bbt is a number or null.
  'day:set': async ({ date, flow, symptoms, mood, notes, bbt }, ctx) => {
    const nd = normDate(date)
    if (!nd) throw new Error('date must be YYYY-MM-DD')
    await requirePrivate(ctx)
    const existing = await privReadRow(ctx, dayKey(nd.key))
    const base0 = (existing && !existing.deleted) ? existing : { date: nd.iso, createdBy: pubkeyHex(ctx), createdAt: Date.now() }
    const patch = {}
    if (flow !== undefined) patch.flow = (flow === null) ? null : (FLOW_VALUES.has(flow) ? flow : (() => { throw new Error('invalid flow') })())
    if (symptoms !== undefined) patch.symptoms = Array.isArray(symptoms) ? symptoms.slice(0, 32).map((s) => String(s).slice(0, 40)) : []
    if (mood !== undefined) patch.mood = Array.isArray(mood) ? mood.slice(0, 16).map((s) => String(s).slice(0, 40)) : []
    if (notes !== undefined) patch.notes = notes ? String(notes).slice(0, 2000) : ''
    if (bbt !== undefined) patch.bbt = (bbt === null) ? null : (Number.isFinite(bbt) ? bbt : (() => { throw new Error('invalid bbt') })())
    const val = { ...base0, ...patch, deleted: false }
    // Entered by hand now, so a later import leaves it alone (healthImport isManual).
    if (val.sources) val.sources = Object.fromEntries(Object.entries(val.sources).filter(([field]) => !(field in patch)))
    await privPut(ctx, dayKey(nd.key), val)
    await refreshShares(ctx).catch(() => {}) // keep any partner projections current
    return { ok: true, date: nd.iso }
  },

  // --- Apple Health / Health Connect import ---------------------------------
  // The shell reads the platform (a native module, read authorization only) and
  // hands the samples here already normalised: ISO dates, BBT in Celsius, sorted
  // ascending. The merge rules live in src/healthImport.js and are pure - gaps
  // only, never overwriting what the user typed, provenance recorded per FIELD.
  // See proposals/2026-07-30-health-import.md.
  //
  // Nothing here writes back to the platform, and nothing touches a shared base:
  // a partner still only sees the consent-scoped projection, which is recomputed
  // from the private base and does not care where a row came from.
  // Parse a file the user exported from another health app, then merge it. The
  // shell reads the picked file and passes its TEXT; parsing is pure
  // (src/healthFiles.js) so every format is tested without a device or a picker.
  // Files are the PRIMARY import path - see DECISIONS.md 2026-07-30.
  'health:importFile': async ({ text, format } = {}, ctx) => {
    if (typeof text !== 'string' || !text.trim()) throw new Error('no file contents')
    const parsed = parseHealthFile(text, format ? { format } : {})
    if (!parsed.format) return { ok: false, reason: 'unrecognised' }
    if (!parsed.samples.length) return { ok: true, format: parsed.format, written: 0, added: 0, updated: 0, keptManual: 0, unchanged: 0, read: 0 }
    const res = await methods['health:import']({ samples: parsed.samples, source: 'file' }, ctx)
    return { ...res, format: parsed.format, read: parsed.samples.length }
  },

  'health:import': async ({ samples, source } = {}, ctx) => {
    if (!['healthkit', 'healthconnect', 'file'].includes(source)) throw new Error('source must be healthkit, healthconnect or file')
    await requirePrivate(ctx)
    const existing = {}
    for (const v of await privRows(ctx, DAY_RANGE)) if (v && !v.deleted) existing[v.date] = v
    const plan = planImport(existing, samples, { source, today: todayIso() })
    for (const w of plan.writes) {
      const nd = normDate(w.date)
      if (!nd) continue
      const row = await privReadRow(ctx, dayKey(nd.key))
      const base0 = (row && !row.deleted) ? row : { date: nd.iso, createdBy: pubkeyHex(ctx), createdAt: Date.now() }
      await privPut(ctx, dayKey(nd.key), {
        ...base0, ...w.patch,
        sources: { ...(base0.sources || {}), ...w.sources },
        deleted: false,
      })
    }
    if (plan.writes.length) await refreshShares(ctx).catch(() => {})
    // The written count is what the UI reports; the rest explains what was left
    // alone, so an import that changes nothing can say WHY.
    return {
      ok: true, source,
      written: plan.writes.length,
      added: plan.added, updated: plan.updated, keptManual: plan.keptManual,
      unchanged: plan.unchanged, invalid: plan.invalid, future: plan.future, overflow: plan.overflow,
    }
  },

  'day:get': async ({ date }, ctx) => {
    const nd = normDate(date)
    if (!nd) throw new Error('date must be YYYY-MM-DD')
    const row = await privReadRow(ctx, dayKey(nd.key))
    return (row && !row.deleted) ? row : null
  },

  // Newest first. Slice 1 returns all days; retention/paging is a later concern.
  'day:getAll': async (_args, ctx) => {
    const out = (await privRows(ctx, DAY_RANGE)).filter((v) => v && !v.deleted)
    out.sort((a, b) => String(b.date).localeCompare(String(a.date)))
    return out
  },

  'day:delete': async ({ date }, ctx) => {
    const nd = normDate(date)
    if (!nd) throw new Error('date must be YYYY-MM-DD')
    await requirePrivate(ctx)
    const existing = await privReadRow(ctx, dayKey(nd.key))
    if (!existing) throw new Error('day not found')
    await privPut(ctx, dayKey(nd.key), removedDay(nd.iso))
    await refreshShares(ctx).catch(() => {})
    return { ok: true }
  },

  // The cycles this log actually contains, and what they add up to.
  //
  // Derived from cycleStarts(), the SAME function the projection uses, so the
  // history screen and the dial can never tell a person two different stories
  // about how long her cycles are. The 15..60 day filter and the median are the
  // projection's too (projectionFromRows), for the same reason: a screen that
  // said "usually 31 days" while the dial predicted from 28 would be worse than
  // no screen.
  //
  // Nothing here is written anywhere. It is computed on demand from the log, like
  // every other prediction, and never crosses the wire.
  'cycle:history': async (_args, ctx) => {
    const dayRows = (await privRows(ctx, DAY_RANGE)).filter((v) => v && !v.deleted)
    const periodRows = (await privRows(ctx, PERIOD_RANGE)).filter((v) => v && !v.deleted)
    const starts = cycleStarts(dayRows, periodRows) // ascending
    const bleeding = new Set(dayRows.filter((d) => BLEEDING_FLOWS.has(d.flow)).map((d) => d.date))
    const runs = bleeds(dayRows)
    const explicitEnd = new Map(periodRows.filter((p) => p.end).map((p) => [p.start, p.end]))

    const cycles = []
    for (let i = 0; i < starts.length; i++) {
      const start = starts[i]
      const nextStart = starts[i + 1] || null
      // The last start has no cycle length yet: it is the one she is in.
      const length = nextStart ? diffDays(start, nextStart) : null
      // Period length: the explicit end when there is one, else the run of
      // bleeding days from the start.
      const end = explicitEnd.get(start) || bleedEnd(runs, start)
      cycles.push({
        start,
        nextStart,
        length,
        periodLength: bleeding.has(start) || explicitEnd.has(start) ? diffDays(start, end) + 1 : null,
        current: !nextStart,
      })
    }
    cycles.reverse() // newest first, which is the order the screen reads in

    // Same band the projection trusts. A 3-day or 90-day "cycle" is a logging
    // slip, and averaging it in would move the number the app predicts from.
    const usable = cycles.map((c) => c.length).filter((n) => n != null && n >= 15 && n <= 60)
    const periodLens = cycles.map((c) => c.periodLength).filter((n) => n != null && n >= 1 && n <= 15)
    const stats = {
      cycles: cycles.length,
      completed: cycles.filter((c) => c.length != null).length,
      usable: usable.length,
      medianLength: usable.length ? median(usable) : null,
      shortest: usable.length ? Math.min(...usable) : null,
      longest: usable.length ? Math.max(...usable) : null,
      // How much they vary. The projection calls high confidence at a spread of
      // 4 days or less over 3+ cycles, so the screen uses the same threshold
      // rather than inventing its own idea of "regular".
      variation: usable.length >= 2 ? Math.max(...usable) - Math.min(...usable) : null,
      regular: usable.length >= 3 && (Math.max(...usable) - Math.min(...usable)) <= 4,
      medianPeriodLength: periodLens.length ? median(periodLens) : null,
    }
    // What the DIAL actually predicts from, which is not always the same number.
    // projectionFromRows clamps the cycle length to 21..60 before using it, so a
    // shorter median is raised. Both numbers are true and they mean
    // different things - her cycles really did run that long, and the app will not
    // project that far from thin evidence - so the screen shows hers and says when
    // the prediction is capped, rather than quietly showing one and implying the
    // other.
    stats.predictsFrom = stats.medianLength == null ? null : Math.max(MIN_CYCLE_LEN, Math.min(MAX_CYCLE_LEN, stats.medianLength))
    return { cycles, stats }
  },

  // Erase everything this phone holds. Irreversible, and there is no account and
  // no server, so nothing can bring it back but a backup file.
  //
  // ORDER MATTERS. The device-local database is cleared FIRST and the files are
  // deleted afterwards (by the shell), because the database is what the app reads
  // on boot: identity, memberships, prefs, the recovery mnemonic. Clear that and
  // the app is a fresh install even if the file delete then fails half way. The
  // other order would leave a phone that still thinks it has a cycle and can no
  // longer open it.
  //
  // The engine is closed at the end so the shell can delete the store directory
  // without RocksDB writing back into it. The worklet is finished after this: the
  // shell shows a terminal screen and the person reopens the app.
  'data:erase': async (_args, ctx) => {
    let groups = 0
    for (const m of await allMemberships(ctx)) {
      // Leaves the swarm topic and closes the base as well as forgetting it.
      await ctx.destroyGroup(m.groupId).catch(() => {})
      groups++
    }
    // Every device-local key, not a list of the ones we remember writing. A
    // hand-maintained list is how a forgotten key survives an erase, and on this
    // app a survivor could be the cycle prefs or the recovery mnemonic.
    const keys = []
    try { for await (const { key } of ctx.localDb.createReadStream()) keys.push(key) } catch {}
    for (const k of keys) await ctx.localDb.del(k).catch(() => {})
    // Anything cached in this process, so nothing can be served from memory
    // between the erase and the restart.
    avatarCache.clear(); avatarPending.clear()
    _resetOwnerSeedForTest(); _resetMigrationForTest(); _resetCleanForTest()
    await ctx.engine.close().catch(() => {})
    return { ok: true, groups, keys: keys.length }
  },

  // --- period spans (explicit start/end markers) --------------------------

  // Remove a period that did not happen, or was logged on the wrong date.
  //
  // The span row alone is not enough. `cycleStarts()` derives a start from EITHER
  // a period row or a run of bleeding days, and period:log stamps a medium flow
  // across the span, so deleting only the row leaves the inferred start behind and
  // the prediction unchanged - which is the whole reason someone is deleting it.
  // So the flow on those days is cleared too, and only the flow: symptoms, mood,
  // notes and BBT are separate observations that still happened. Pass
  // keepDays: true to leave the day rows alone.
  //
  // The span cleared matches what period:log fills: start..end, and for a span
  // with no end, start..start+avgPeriodLength-1, both capped at MAX_PERIOD_SPAN.
  'period:delete': async ({ start, keepDays }, ctx) => {
    const ns = normDate(start)
    if (!ns) throw new Error('start must be YYYY-MM-DD')
    await requirePrivate(ctx)
    const existing = await privReadRow(ctx, periodKey(ns.key))
    const live = existing && !existing.deleted
    // An INFERRED start has no row to tombstone: it exists only because those days
    // are marked as bleeding, so clearing them IS the removal. Refusing here would
    // leave exactly the starts a person most wants to correct untouchable.
    if (!live && !(await isInferredStart(ctx, ns.iso))) throw new Error('period not found')
    if (live) await privPut(ctx, periodKey(ns.key), removedPeriod(ns.iso))
    let cleared = 0
    if (!keepDays && live) cleared = await clearFlowAcross(ctx, ns.iso, existing.end)
    // Clearing the first day of an inferred run is not enough on its own: the day
    // after it then becomes the start. Walk the whole run.
    if (!keepDays && !live) {
      const end = bleedEnd(bleeds((await privRows(ctx, DAY_RANGE)).filter((v) => v && !v.deleted)), ns.iso)
      let d = ns.iso
      for (let i = 0; i < MAX_PERIOD_SPAN; i++) {
        const nd = normDate(d)
        const row = await privReadRow(ctx, dayKey(nd.key))
        if (row && !row.deleted && FLOW_VALUES.has(row.flow)) {
          await privPut(ctx, dayKey(nd.key), { ...row, flow: null })
          cleared++
        } else if (d > end) break
        d = addDays(d, 1)
      }
    }
    await refreshShares(ctx).catch(() => {})
    return { ok: true, cleared }
  },

  'period:set': async ({ start, end }, ctx) => {
    const ns = normDate(start)
    if (!ns) throw new Error('start must be YYYY-MM-DD')
    let endIso = null
    if (end !== undefined && end !== null) {
      const ne = normDate(end)
      if (!ne) throw new Error('end must be YYYY-MM-DD')
      endIso = ne.iso
    }
    await requirePrivate(ctx)
    const existing = await privReadRow(ctx, periodKey(ns.key))
    const base0 = (existing && !existing.deleted) ? existing : { start: ns.iso, createdBy: pubkeyHex(ctx), createdAt: Date.now() }
    await privPut(ctx, periodKey(ns.key), { ...base0, start: ns.iso, end: endIso, deleted: false })
    await refreshShares(ctx).catch(() => {})
    return { ok: true }
  },

  // Log a period the way the rest of the app understands one: as a span of
  // bleeding days. The calendar and dial key off logged flow (an explicit
  // period-span row alone anchors prediction but paints no days), so this stamps a
  // default 'medium' flow across start..(end||today) AND records the span row. It
  // never clobbers a day that already has a flow, so per-day intensities the user
  // picked are preserved; the span is capped so a bad range can't write forever, and
  // an ONGOING period fills no further than the user's own average period length.
  // `from` moves a period that was logged on the wrong start date. The row is
  // keyed BY its start, so without this an edited start writes a second row and
  // leaves the first one anchoring the cycle exactly as before. The old span is
  // retracted flow and all, then the new one is stamped, so the days end up
  // consistent with the corrected dates - at the cost of any per-day intensity
  // inside the old span, which goes back to medium. The UI says so before saving.
  'period:log': async ({ start, end, from, today: todayArg }, ctx) => {
    const ns = normDate(start)
    if (!ns) throw new Error('start must be YYYY-MM-DD')
    // The caller may state which day it is for them, and the UI does. Both sides
    // read the device clock and now agree, so this is a belt and braces against a
    // worklet that comes up without the phone's timezone: the screen is the side
    // that definitely knows what day the person thinks it is, and being wrong here
    // rejects a real period as "in the future".
    const today = (todayArg && normDate(todayArg)?.iso) || todayIso()
    if (ns.iso > today) throw new Error('start is in the future')
    const ongoing = (end === undefined || end === null || end === '')
    let endIso = ns.iso
    if (!ongoing) {
      const ne = normDate(end); if (!ne) throw new Error('end must be YYYY-MM-DD')
      endIso = ne.iso
      if (endIso < ns.iso) throw new Error('end is before start')
    } else if (today > ns.iso) {
      // Ongoing: bleed through today, but no further than a period actually lasts.
      // "When did your last period start?" at onboarding is a HISTORICAL anchor, not
      // a claim of still bleeding - answering "10 days ago" used to stamp 11 straight
      // days of medium flow and leave the dial reading "Menstrual - day 11" (found on
      // the emulator 2026-07-30). The span row still records end:null, so the end
      // stays honestly unknown and the user can log the extra days if a bleed really
      // does run long.
      const prefs = await getPrefs(ctx)
      const periodLen = Math.max(2, Math.min(10, Number(prefs.avgPeriodLength) || DEFAULT_PERIOD_LEN))
      const capped = addDays(ns.iso, periodLen - 1)
      endIso = today < capped ? today : capped
    }
    await requirePrivate(ctx)
    // Moving an existing period: retract the old span first, so the start it
    // anchored stops counting as a cycle start.
    const nf = from ? normDate(from) : null
    if (nf && nf.iso !== ns.iso) {
      const oldRow = await privReadRow(ctx, periodKey(nf.key))
      if (oldRow && !oldRow.deleted) {
        await privPut(ctx, periodKey(nf.key), removedPeriod(nf.iso))
        await clearFlowAcross(ctx, nf.iso, oldRow.end)
      }
    }
    // Record the explicit span (start anchors the cycle; end marks its length).
    const existingP = await privReadRow(ctx, periodKey(ns.key))
    const p0 = (existingP && !existingP.deleted) ? existingP : { start: ns.iso, createdBy: pubkeyHex(ctx), createdAt: Date.now() }
    await privPut(ctx, periodKey(ns.key), { ...p0, start: ns.iso, end: ongoing ? null : endIso, deleted: false })
    // Stamp bleeding flow across the span (capped), preserving existing flow days.
    const MAX_SPAN = 15
    let marked = 0; let d = ns.iso
    for (let i = 0; i < MAX_SPAN && d <= endIso && d <= today; i++) {
      const nd = normDate(d)
      const existing = await privReadRow(ctx, dayKey(nd.key))
      const hasFlow = existing && !existing.deleted && FLOW_VALUES.has(existing.flow)
      if (!hasFlow) {
        const base0 = (existing && !existing.deleted) ? existing : { date: nd.iso, createdBy: pubkeyHex(ctx), createdAt: Date.now() }
        await privPut(ctx, dayKey(nd.key), { ...base0, flow: 'medium', deleted: false })
        marked++
      }
      d = addDays(d, 1)
    }
    await refreshShares(ctx).catch(() => {})
    return { ok: true, start: ns.iso, end: endIso, marked }
  },

  // Every cycle start, explicit or not.
  //
  // A period row is only one of the two ways a cycle start comes about:
  // cycleStarts() ALSO reads a run of bleeding days, so somebody who logs flow day
  // by day on the calendar has starts anchoring their predictions with no period
  // row behind them. Returning only the rows made this list claim "no periods
  // logged yet" on a phone with a full log and a live prediction on the screen
  // behind it - it showed none of what it said it showed. Inferred starts come
  // back flagged, and the UI says which is which.
  'period:getAll': async (_args, ctx) => {
    const rows = (await privRows(ctx, PERIOD_RANGE)).filter((v) => v && !v.deleted)
    const days = (await privRows(ctx, DAY_RANGE)).filter((v) => v && !v.deleted)
    const explicit = new Set(rows.map((r) => r.start))
    const runs = bleeds(days)
    const out = rows.map((r) => ({ ...r, inferred: false }))
    // The same derivation the projection runs, so this list and the prediction
    // cannot disagree about what counts as a start.
    for (const start of cycleStarts(days, rows)) {
      if (explicit.has(start)) continue
      // How far the bleeding actually runs, so the row can show a real span.
      const end = bleedEnd(runs, start)
      // `end` is always set for an inferred run, including a one-day one. A null end
      // means ONGOING on an explicit row, and a single logged bleeding day is not
      // an ongoing period - it read "Jul 16 - ongoing" on the TCL.
      out.push({ start, end, inferred: true })
    }
    out.sort((a, b) => String(b.start).localeCompare(String(a.start)))
    return out
  },

  // --- partner sharing: OWNER side ---------------------------------------
  // Create a new shared base for a partner at a chosen consent scope, seed it
  // with share:meta + the current projection, and return the share invite. The
  // invite grants ONLY this shared base - never the private base or its key.
  'share:create': async ({ scope, notes }, ctx) => {
    if (!SCOPES.has(scope)) throw new Error('scope must be phase, fertility, or full')
    // The notes switch is a Full-scope thing only. Silently accepting it on a
    // narrower scope would leave the record claiming a consent the projection
    // never acts on, which is the kind of disagreement this app cannot afford.
    if (notes && scope !== 'full') throw new Error('notes can only be shared on a full share')
    if (!(await privHas(ctx))) throw new Error('start tracking on this device first')
    const r = await ctx.createGroup({ name: 'PearPetal share' })
    const rec = (await ctx.localDb.get('groups:joined:' + r.groupId))?.value || {}
    const prof = await getProfile(ctx)
    const link = shareInvites.newLinksOn() ? shareInvites.newInvite({ bootstrap: r.bootstrap, name: prof?.displayName || '' }) : null
    await ctx.localDb.put('groups:joined:' + r.groupId, { ...rec, kind: 'shared-out', scope, notes: !!notes, ...(link ? { link } : {}) })
    // Claim ownership of the shared base (owner-write-only enforcement keys off
    // this) + project the owner's identity (name/avatar) so the partner sees a
    // name, not "A partner".
    await writeShareMeta(ctx, r.groupId, scope, prof, !!notes, link && [{ id: link.id, expiresAt: link.expiresAt }])
    if (link) await shareInvites.refresh(ctx)
    await writeProjection(ctx, r.groupId, scope, await computeProjection(ctx), !!notes)
    // Tell this person's other devices (encrypted personal base only).
    await shareSync.writeRow(ctx, SHARE_OUT, (await ctx.localDb.get('groups:joined:' + r.groupId))?.value)
    return { groupId: r.groupId, inviteKey: link ? link.link : r.inviteKey, scope, notes: !!notes }
  },

  // A new link for a share nobody has joined yet. The link before it stops working.
  'share:newLink': async ({ groupId }, ctx) => {
    const m = (await membershipsByKind(ctx, 'shared-out')).find((x) => x.groupId === groupId)
    if (!m) throw new Error('share not found')
    if (m.revoked) throw new Error('this share has ended')
    if (m.linked) throw new Error(MADE_ELSEWHERE)
    const prof = await getProfile(ctx)
    const link = shareInvites.newInvite({ bootstrap: m.bootstrap, name: prof?.displayName || '' })
    let ok = false
    await changeMeta(ctx, groupId, (meta) => {
      const all = shareInvites.invitesOf(meta)
      if (!all.length || all.some((i) => i.used)) return null
      ok = true
      return { ...meta, invites: [...all.map((i) => ({ ...i, cancelled: true })), { id: link.id, expiresAt: link.expiresAt }].slice(-5) }
    })
    if (!ok) throw new Error('Someone already uses this share. Create another one for the next person.')
    const rec = (await ctx.localDb.get('groups:joined:' + groupId))?.value || m
    await ctx.localDb.put('groups:joined:' + groupId, { ...rec, link })
    await shareInvites.refresh(ctx)
    return { groupId, inviteKey: link.link }
  },

  // Turn the written notes on or off for ONE share that already exists. The only
  // method that edits a live share's consent (scope itself is still fixed at
  // creation), so it is deliberately narrow: one share, one boolean, owner only.
  //
  // Turning it ON re-projects the whole window, so the notes on the last
  // SUMMARY_WINDOW_DAYS days go with it - the days the partner can already see
  // fill in rather than starting blank. The UI says that before it happens.
  // Turning it OFF rewrites the same window without the note field, so a partner
  // who syncs after the change no longer has them; one who never syncs again
  // keeps what their device already replicated. Forward-only, like revocation.
  'share:setNotes': async ({ groupId, notes }, ctx) => {
    const m = (await membershipsByKind(ctx, 'shared-out')).find((x) => x.groupId === groupId)
    if (!m) throw new Error('share not found')
    if (m.revoked) throw new Error('this share has ended')
    if ((m.scope || 'phase') !== 'full') throw new Error('notes can only be shared on a full share')
    if (m.linked) throw new Error(MADE_ELSEWHERE)
    const on = !!notes
    const rec = (await ctx.localDb.get('groups:joined:' + groupId))?.value || {}
    await ctx.localDb.put('groups:joined:' + groupId, { ...rec, notes: on })
    await writeShareMeta(ctx, groupId, m.scope, await getProfile(ctx), on)
    await writeProjection(ctx, groupId, m.scope, await computeProjection(ctx), on)
    await shareSync.writeRow(ctx, SHARE_OUT, (await ctx.localDb.get('groups:joined:' + groupId))?.value)
    return { groupId, notes: on }
  },

  // Which days' notes a partner can read, so the owner's own screens can mark
  // them. Owner-only and device-local: nothing here is written anywhere.
  //
  // Two sources, unioned. The days writeProjection will send (a note, inside the
  // window, while any live share has notes on), read from the private log so the
  // mark does not lag the projection. And any note already sitting on a live
  // shared base, which covers a day that has since aged out of the window: the
  // row was never rewritten, so the partner still has it.
  //
  // `windowStart` lets the day editor say whether a note typed now would be sent.
  'share:notedDates': async (_args, ctx) => {
    const live = (await membershipsByKind(ctx, 'shared-out')).filter((m) => !m.revoked && (m.scope || 'phase') === 'full')
    const windowStart = addDays(todayIso(), -SUMMARY_WINDOW_DAYS)
    const notesOn = live.some((m) => m.notes)
    const dates = new Set()
    if (notesOn) {
      for (const d of (await privRows(ctx, DAY_RANGE))) {
        if (d && !d.deleted && typeof d.notes === 'string' && d.notes && diffDays(windowStart, d.date) >= 0) dates.add(d.date)
      }
    }
    for (const m of live) {
      try {
        for await (const { value } of viewFor(ctx, m.groupId).view.createReadStream(SUMMARY_RANGE)) {
          if (value && !value.blank && value.note && value.date) dates.add(value.date)
        }
      } catch {}
    }
    return { notesOn, windowStart, dates: [...dates].sort() }
  },

  'share:list': async (_args, ctx) => {
    const self = pubkeyHex(ctx)
    const paused = sharingPaused(await getPrefs(ctx))
    const out = []
    for (const m of await membershipsByKind(ctx, 'shared-out')) {
      // Who has joined this share? Read the base's member:{pubkey} rows (self-signed
      // by each joiner); skip our own. Names are self-attested until the core
      // addWriter gating (proposal 2026-07-09 Part B) lands.
      const joiners = []
      const base = ctx.bases.get(m.groupId)
      let metaRevoked = false
      let invites = m.link ? [m.link] : []
      await noteViewers(ctx, m).catch(() => {})
      if (base) {
        try {
          await updateOrCarryOn(base)
          const meta = (await base.view.get('share:meta'))?.value
          metaRevoked = !!meta?.revoked
          invites = shareInvites.invitesOf(meta)
          for await (const { value } of base.view.createReadStream(MEMBER_RANGE)) {
            if (value && value.pubkey && value.pubkey !== self && !value.deleted) {
              joiners.push({ pubkey: value.pubkey, name: value.displayName || null })
            }
          }
          // Let in by a link, before their own row has arrived.
          for (const { used } of invites) if (used && !joiners.some((j) => j.pubkey === used.identity)) joiners.push({ pubkey: used.identity, name: used.name || null })
        } catch {}
      }
      // madeHere: false for a share made on another of this person's devices
      // (Part 1: read only here). endedForThem: the partner can see it ended,
      // which for such a share waits for the device that made it.
      // A link for one person: shown until it is used or has ended, and only on the
      // phone that made it. `link` says which: 'open', 'used', 'ended' or 'elsewhere'.
      let inviteKey = reencodeInvite(m)
      let link = null
      if (invites.length) {
        const open = m.link && invites.find((i) => i.id === m.link.id && !i.cancelled && i.expiresAt > Date.now())
        link = invites.some((i) => i.used) ? 'used' : m.linked ? 'elsewhere' : open ? 'open' : 'ended'
        inviteKey = link === 'open' ? m.link.link : null
      }
      out.push({ groupId: m.groupId, scope: m.scope || 'phase', notes: !!m.notes, seeder: !!m.seeder, inviteKey, link, linkEndsAt: link === 'open' ? m.link.expiresAt : null, paused, replaces: m.replaces || null, makerGone: !!m.makerGone, createdAt: m.createdAt || m.joinedAt || 0, joiners, revoked: !!m.revoked, revokedAt: m.revokedAt || null, madeHere: !m.linked, endedForThem: metaRevoked })
    }
    out.sort((a, b) => a.createdAt - b.createdAt)
    return out
  },

  // Is a partner CURRENTLY connected to this shared base? True as soon as a remote
  // peer is replicating the base's cores (i.e. they scanned + reached us) - the
  // earliest, most reliable "connected" signal, well ahead of the joiner's identity
  // row replicating back (which is subject to the known joiner->owner sync lag). Used
  // by the share-QR sheet to auto-dismiss on connection. A shared-out base only ever
  // has PARTNERS as peers (own devices live on the private base), so any peer = a
  // partner connected.
  // Another of this person's devices can open the share too (it announces it so
  // the partner can fetch from it), so a peer that is also on the personal base
  // is one of their own devices, not the partner.
  'share:connected': async ({ groupId }, ctx) => ({ connected: partnerConnected(ctx, ctx.bases.get(groupId)) }),

  // Revoke a share (SOFT-CLOSE): write the "sharing ended" tombstone into the
  // owner-signed share:meta and flag the membership revoked so we stop projecting
  // to it, but KEEP the base + swarm alive so the tombstone still reaches a partner
  // who was offline at revoke time (it replicates whenever they next reconnect).
  // Forward-only: it cannot unsend the projection blocks the partner already has (a
  // P2P invariant). "Remove permanently" (share:remove) is the hard teardown. See
  // proposals/2026-07-09-sharing-ended.md. It is also emptied, and removed once the
  // partner has seen it or when nobody ever joined (closeEnded): `removed` says so.
  'share:revoke': async ({ groupId }, ctx) => {
    // Idempotent: a double-fire or a group:updated-triggered reload racing the tap
    // is success, not an error.
    const m = (await membershipsByKind(ctx, 'shared-out')).find((x) => x.groupId === groupId)
    if (!m) return { ok: true, already: true }
    if (m.revoked && !m.revokePending) return { ok: true, already: true }
    // Made on another device: only that one may write the tombstone. Mark the
    // row ended; that device writes it when the row reaches it.
    let revokePending = false
    if (!m.linked) {
      await noteViewers(ctx, m).catch(() => {})
      try { await revokeShareMeta(ctx, groupId) } catch { revokePending = true }
    }
    const rec = (await ctx.localDb.get('groups:joined:' + groupId))?.value || m
    const next = { ...rec, revoked: true, revokedAt: rec.revokedAt || Date.now() }
    if (revokePending) next.revokePending = true
    else delete next.revokePending
    await ctx.localDb.put('groups:joined:' + groupId, next)
    const row = await shareSync.writeRow(ctx, SHARE_OUT, next)
    if (!m.linked) await closeEnded(ctx).catch(() => {})
    watchEnded(ctx)
    const removed = !(await ctx.localDb.get('groups:joined:' + groupId))
    return { ok: true, revoked: true, removed, pending: !!m.linked || revokePending, sentToOtherDevices: !!row }
  },

  // End a share and make a new one here with the same settings (or `notes` as
  // given). The partner needs the new link. Used for a share made on another of this
  // person's devices, after removing a device, and to start again without the notes
  // sent before. The new share is made first, so a failure leaves the old one running.
  // `replaces` names who had the old one, so the card can say who needs the link.
  'share:remake': async ({ groupId, notes, makerGone = false }, ctx) => {
    const m = (await methods['share:list']({}, ctx)).find((x) => x.groupId === groupId)
    if (!m) throw new Error('share not found')
    if (m.revoked) throw new Error('this share has ended')
    const made = await methods['share:create']({ scope: m.scope, notes: m.scope === 'full' && !!(notes ?? m.notes) }, ctx)
    const names = m.joiners.length ? m.joiners.map((j) => j.name) : m.replaces?.names || []
    const rec = (await ctx.localDb.get('groups:joined:' + made.groupId))?.value
    await ctx.localDb.put('groups:joined:' + made.groupId, { ...rec, seeder: m.seeder, replaces: { names, makerGone: !!makerGone } })
    if (m.seeder) await methods['seeder:share:set']({ groupId: made.groupId, on: true }, ctx).catch(() => {})
    await methods['share:revoke']({ groupId }, ctx)
    if (makerGone) {
      const old = (await ctx.localDb.get('groups:joined:' + groupId))?.value
      if (old) await ctx.localDb.put('groups:joined:' + groupId, { ...old, makerGone: true })
    }
    return { ...made, ended: groupId, names }
  },

  // Remove a share PERMANENTLY: stop announcing/serving that base and forget it
  // locally (the pre-soft-close revoke behaviour). Use after a share has ended to
  // clean up the lingering base - accepts that a partner who never reconnected will
  // not have received the tombstone.
  'share:remove': async ({ groupId }, ctx) => {
    const m = (await membershipsByKind(ctx, 'shared-out')).find((x) => x.groupId === groupId)
    if (!m) return { ok: true, already: true }
    // Gone on every device: a row with no keys, which no later row can undo.
    await shareSync.writeGone(ctx, SHARE_OUT, groupId)
    const removed = ctx.bases.get(groupId)
    if (m.seeder && removed) await dropEverywhere(ctx, b4a.toString(removed.key, 'hex')).catch(() => {})
    await ctx.localDb.del('groups:joined:' + groupId).catch(() => {})
    await ctx.localDb.del(VIEWERS + groupId).catch(() => {})
    await ctx.destroyGroup(groupId).catch(() => {})
    return { ok: true }
  },

  // --- partner sharing: VIEWER side --------------------------------------
  // Join a partner's shared base from their share invite to VIEW their scoped
  // projection. Read-only: this device never writes cycle rows to it (and the
  // owner-write-only apply rule would reject them anyway).
  'partner:join': async ({ inviteKey }, ctx) => {
    if (typeof inviteKey !== 'string' || !inviteKey.trim()) throw new Error('inviteKey required')
    // A partner is a pure VIEWER of the owner's shared base - it only ever connects
    // to the owner, so join CLIENT-ONLY (announce:false). This avoids every viewer
    // redundantly announcing the owner's topic, cutting the per-device topic pile-up
    // that degrades pairing as bases accumulate (proposal 2026-07-09-swarm-topic-accumulation).
    // Device linking (link:join) keeps the default announce:true (own devices stay
    // mutually discoverable).
    const key = inviteKey.trim()
    if (shareInvites.isNewLink(key)) return joinByLink(ctx, key)
    let p
    try { p = JSON.parse(b4a.toString(b4a.from(key.replace(/-/g, '+').replace(/_/g, '/'), 'base64'), 'utf8')) } catch {}
    if (!p || typeof p !== 'object' || !['groupId', 'groupKey', 'encryptionKey', 'bootstrap'].every((k) => typeof p[k] === 'string' && p[k])) {
      throw new Error('This share code is not valid. Ask your partner for a new one.')
    }
    const before = new Map((await membershipsByKind(ctx, 'shared-in')).map((x) => [x.groupId, x]))
    const r = await ctx.joinGroup({ inviteKey: key, announce: false })
    await followShare(ctx, r.groupId, before.get(r.groupId))
    // core's joinGroup looks the owner up again until connected (peerloom-core #28)
    return { groupId: r.groupId }
  },

  // Links this phone is waiting to be let in with: [{ id, name, expiresAt, why }].
  // `why` is the owner's phone's answer so far ('used', 'cancelled', 'ended', ...).
  'partner:pending': async (_args, ctx) => shareInvites.pending(ctx),
  'partner:cancelJoin': async ({ id }, ctx) => {
    const { invites } = await shareInvites.start(ctx)
    await invites.cancel(id)
    return { ok: true }
  },

  // Re-publish this viewer's member identity into every shared-in base. The UI
  // calls this on group:updated / when opening a partner view, so a join that was
  // not yet writable at partner:join time still reaches the owner once it is.
  'member:publish': async (_args, ctx) => ({ published: await refreshMemberIdentity(ctx) }),

  'partner:list': async (_args, ctx) => {
    const out = []
    for (const m of await membershipsByKind(ctx, 'shared-in')) {
      const base = ctx.bases.get(m.groupId)
      let meta = null
      if (base) { try { await updateOrCarryOn(base); meta = (await base.view.get('share:meta'))?.value } catch {} }
      // A shared cycle whose base did not open is a real state a person can be
      // in, not a missing row: say so, so the UI can offer to reconnect instead
      // of showing an empty card or failing later with 'unknown group'.
      out.push({ groupId: m.groupId, available: !!base, unavailableReason: base ? null : (unmountedReason(ctx, m.groupId) || 'this shared cycle could not be opened'), ownerPubkey: meta?.ownerPubkey || null, ownerName: meta?.displayName || null, ownerAvatar: resolveAvatarCached(ctx, meta), scope: meta?.scope || null, joinedAt: m.joinedAt || 0, revoked: !!meta?.revoked, revokedAt: meta?.revokedAt || null })
    }
    out.sort((a, b) => a.joinedAt - b.joinedAt)
    return out
  },

  // Read the scoped projection a partner has shared with us.
  'partner:view': async ({ groupId }, ctx) => {
    const m = (await membershipsByKind(ctx, 'shared-in')).find((x) => x.groupId === groupId)
    if (!m) throw new Error('partner share not found')
    // Opportunistically (re)publish our identity now that we are likely writable, so
    // the owner sees who joined. Non-blocking - never gate the view on it, and it
    // no-ops unless the name actually changed (see publishMember).
    publishMember(ctx, groupId).catch(() => {})
    const base = ctx.bases.get(groupId)
    if (!base) {
      const e = new Error(unmountedReason(ctx, groupId) || 'this shared cycle could not be opened')
      e.repairable = true
      throw e
    }
    await updateOrCarryOn(base)
    const meta = (await base.view.get('share:meta'))?.value || null
    const stored = (await base.view.get(phaseKey()))?.value || null
    const storedPredict = (await base.view.get(predictKey()))?.value || null
    // Bring the owner's day count up to today (see src/partnerFresh.js). A revoked
    // share is shown frozen as it was, so it is left alone.
    const today = ownerDate(Date.now(), stored)
    const { phase, predict } = meta?.revoked ? { phase: stored, predict: storedPredict } : freshPartnerPhase(stored, storedPredict, today)
    const oldest = addDays(today, -SUMMARY_WINDOW_DAYS)
    const summary = []
    for await (const { value } of base.view.createReadStream(SUMMARY_RANGE)) if (value && !value.blank && value.date >= oldest) summary.push(value)
    summary.sort((a, b) => String(b.date).localeCompare(String(a.date)))
    // Non-blocking: never gate the name/phase on the avatar blob fetch (it can
    // take seconds to replicate). Returns the cached avatar or null + kicks off a
    // background fetch; ownerHasAvatar tells the UI to keep polling until it lands.
    const ownerAvatar = resolveAvatarCached(ctx, meta)
    const ownerHasAvatar = !!(meta?.avatarBlob || meta?.avatar)
    return { scope: meta?.scope || null, notes: !!meta?.notes, ownerPubkey: meta?.ownerPubkey || null, ownerName: meta?.displayName || null, ownerAvatar, ownerHasAvatar, phase, predict, summary, today, paused: !!stored?.paused, revoked: !!meta?.revoked, revokedAt: meta?.revokedAt || null, asOf: stored?.updatedAt || null, connected: baseHasPeer(base) }
  },

  // --- connections -----------------------------------------------------------

  // The shell calls this on every return to the foreground. After a long enough
  // trip away, rebuild the connections (see SWARM_BOUNCE_MIN_BG_MS); after a short
  // one, just look again. Either way, re-send to partners if the day changed.
  'app:foreground': async ({ bgMs = 0, platform = null } = {}, ctx) => {
    // iOS reports the app active at launch, often before init has run. There is
    // nothing to reconnect yet, and touching the private log here broke it for
    // the whole session (see getDeviceLink in src/deviceLink.js).
    if (!ctx.store) return { bounced: false, early: true }
    const swarm = ctx.swarm
    const away = Number(bgMs) || 0
    let bounced = false
    // Android does not freeze the worklet the way iOS does, so its connections
    // usually survive; rebuild there only once they are visibly all gone. An iPhone
    // closes and reopens them itself around a trip away (src/iosSleep.js).
    const conns = swarm?.connections?.size ?? 0
    if (away >= SWARM_BOUNCE_MIN_BG_MS && platform !== 'ios' && !(platform === 'android' && conns > 0)) bounced = await bounceSwarm(swarm)
    else lookupNow(swarm)
    refreshSharesIfNewDay(ctx).catch(() => {})
    return { bounced }
  },

  // "Check for updates" on the partner screen, and its quiet retry while nothing
  // is connected. `rebuild` tears the connections down and dials again (the
  // button); without it this only looks the topics up again (the retry).
  'sync:now': async ({ rebuild = false } = {}, ctx) => {
    if (rebuild) await bounceSwarm(ctx.swarm)
    else lookupNow(ctx.swarm)
    return { ok: true }
  },

  // Rebuild a shared cycle whose base will not open. Nothing of the person's own
  // lives in a shared-in base - it is a read-only copy of their partner's
  // projection - so throwing the local copy away and re-syncing costs nothing but
  // the download, and needs no new invite from the partner: everything the invite
  // carried is still in the membership record. See @peerloom/core `namespace`.
  'partner:repair': async ({ groupId }, ctx) => {
    const m = (await membershipsByKind(ctx, 'shared-in')).find((x) => x.groupId === groupId)
    if (!m) throw new Error('partner share not found')
    const attempt = Number(String(m.namespace || '').split(':r')[1] || 0) + 1
    await ctx.destroyGroup(groupId).catch(() => {})
    const r = await ctx.joinGroup({ inviteKey: reencodeInvite(m), announce: false, namespace: groupId + ':r' + attempt })
    await tagKind(ctx, r.groupId, 'shared-in')
    const rec = (await ctx.localDb.get('groups:joined:' + r.groupId))?.value
    if (rec) {
      const merged = { ...rec }
      if (m.linked) merged.linked = true
      if (m.rejoined) merged.rejoined = true
      if (m.joinedBy) merged.joinedBy = m.joinedBy
      if (m.joinedAt) merged.joinedAt = m.joinedAt
      await ctx.localDb.put('groups:joined:' + r.groupId, merged)
    }
    if (!m.linked) await publishMember(ctx, r.groupId).catch(() => {})
    // core's joinGroup looks the owner up again until connected (peerloom-core #28)
    return { groupId: r.groupId, attempt }
  },

  'partner:leave': async ({ groupId }, ctx) => {
    const rec = (await ctx.localDb.get('groups:joined:' + groupId).catch(() => null))?.value
    if (rec && !rec.rejoined) await shareSync.writeGone(ctx, SHARE_IN, groupId)
    await ctx.localDb.del('groups:joined:' + groupId).catch(() => {})
    await ctx.destroyGroup(groupId).catch(() => {})
    return { ok: true }
  },
}

// Once per app start: answer open links, finish what a closed app left halfway.
const sharesStarted = new WeakSet()
function startShares (ctx) {
  if (!ctx || !ctx.store || sharesStarted.has(ctx.engine)) return
  sharesStarted.add(ctx.engine)
  shareInvites.start(ctx).catch(() => {})
  watchEnded(ctx)
  finishRemovals(ctx).catch(() => {})
}

shareSync.configure({
  refreshShares,
  revokeShareMeta,
  onEnded: watchEnded,
  onPersonal: (ctx) => { ownPeers(ctx).catch(() => {}); finishRemovals(ctx).catch(() => {}) },
})
shareInvites.configure({
  changeMeta,
  joined: async (ctx, { groupId }) => { await followShare(ctx, groupId, null) },
})

// Run the one-time legacy->personal migration before the first private-base
// access. migrateIfNeeded is a cheap no-op after the first call (and instant when
// the flag is off), so wrapping every handler is free and needs no post-init hook
// (which onEvent would otherwise cost us its IPC event forwarding).
// maybeSeedOwnerState is deliberately NOT awaited. It is a best-effort publish of
// this device's profile/prefs onto the personal base, nothing reads its result
// back in the same call, and it routes through getDeviceLink -> dl.start(), which
// opens an Autobase and can wait on a peer. Awaiting it put that wait in front of
// EVERY method including cycle:status, which the whole UI is gated on - one stall
// there and the app is a blank screen forever. migrateIfNeeded stays awaited: it
// moves the cycle log, so a read must not run before it finishes.
const wrapped = {}
for (const name of Object.keys(methods)) {
  const fn = methods[name]
  if (name === 'data:erase') {
    wrapped[name] = fn
  } else {
    wrapped[name] = (args, ctx) => migrateIfNeeded(ctx).then(() => {
      maybeSeedOwnerState(ctx).catch(() => {})
      cleanRemovedRows(ctx)
      startShares(ctx)
      return fn(args, ctx)
    })
  }
}
wrapped._resetMigrationForTest = _resetMigrationForTest
wrapped._resetCleanForTest = _resetCleanForTest

module.exports = wrapped
