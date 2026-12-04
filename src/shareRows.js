// Partner shares in the personal base (proposals/2026-12-04-partner-shares-
// follow-your-devices.md, Part 1). Pure: the row shapes and the mirror's
// decision. src/shareSync.js writes and acts on them.
//
//   shareOut:{groupId}  a share this person made (owner side)
//   shareIn:{groupId}   a share this person follows (partner side)
//
// Rows are signed with the core identity of the device that wrote them, like
// day: rows. Newest updatedAt wins (ties to the higher sig). `removed` (shareOut)
// and `left` (shareIn) are for good: once a device holds one, no later row for
// that groupId is taken, so a stale live row can never reopen a share. A
// removed or left row carries no keys.

const { FUTURE_TS_TOLERANCE_MS } = require('./petalWire')

const SHARE_OUT = 'shareOut'
const SHARE_IN = 'shareIn'
const TYPES = [SHARE_OUT, SHARE_IN]

const KEY_FIELDS = ['groupId', 'groupKey', 'encryptionKey', 'bootstrap', 'name']
const OUT_FIELDS = [...KEY_FIELDS, 'scope', 'notes', 'seeder', 'createdAt', 'createdBy', 'revoked', 'revokedAt']
const IN_FIELDS = [...KEY_FIELDS, 'joinedAt', 'joinedBy']

function rowKey (type, groupId) { return type + ':' + groupId }
function rowRange (type) { return { gt: type + ':', lt: type + ':~' } }

// Has this row ended the share for good?
function isGone (type, row) {
  if (!row) return false
  return type === SHARE_OUT ? row.removed === true : row.left === true
}

// The row content (unsigned) for a membership record, picking only the fields
// the type carries. `extra` overrides.
function rowFromRecord (type, rec, extra = {}) {
  const out = {}
  for (const f of (type === SHARE_OUT ? OUT_FIELDS : IN_FIELDS)) if (rec[f] !== undefined) out[f] = rec[f]
  Object.assign(out, extra)
  return out
}

// The content of a row that ends the share: no keys left on it.
function goneRow (type, groupId, at = Date.now()) {
  return type === SHARE_OUT
    ? { groupId, removed: true, removedAt: at }
    : { groupId, left: true, leftAt: at }
}

// Has a live row the keys a device needs to open the base?
function hasKeys (row) {
  return !!(row && typeof row.groupKey === 'string' && typeof row.encryptionKey === 'string' && typeof row.bootstrap === 'string')
}

// The mirror's decision for one incoming row. The signature is checked by the
// record's validate before this runs.
function shareRowDecision (type, key, incoming, existing, now = Date.now()) {
  if (!TYPES.includes(type)) return 'reject'
  if (!incoming || typeof incoming !== 'object') return 'reject'
  if (typeof incoming.groupId !== 'string' || !incoming.groupId || incoming.groupId.length > 128) return 'reject'
  if (key !== rowKey(type, incoming.groupId)) return 'reject'
  if (typeof incoming.pubkey !== 'string' || typeof incoming.updatedAt !== 'number') return 'reject'
  if (incoming.updatedAt > now + FUTURE_TS_TOLERANCE_MS) return 'reject'
  if (!isGone(type, incoming) && !hasKeys(incoming)) return 'reject'
  if (existing) {
    if (isGone(type, existing)) return 'reject'
    // An ending always wins over a live row, whatever the clocks say.
    if (isGone(type, incoming)) return 'accept'
    if (typeof existing.updatedAt === 'number') {
      if (incoming.updatedAt < existing.updatedAt) return 'reject'
      if (incoming.updatedAt === existing.updatedAt && String(incoming.sig) <= String(existing.sig)) return 'reject'
    }
  }
  return 'accept'
}

module.exports = {
  SHARE_OUT, SHARE_IN, TYPES,
  rowKey, rowRange, isGone, rowFromRecord, goneRow, hasKeys, shareRowDecision,
}
