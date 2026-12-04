// The mirror's decision for shareOut:/shareIn: rows (src/shareRows.js).

const test = require('node:test')
const assert = require('node:assert/strict')
const { shareRowDecision, rowFromRecord, goneRow, rowKey, isGone, SHARE_OUT, SHARE_IN } = require('../src/shareRows')

const G = 'a'.repeat(64)
const live = (over = {}) => ({ groupId: G, groupKey: 'k', encryptionKey: 'e', bootstrap: 'b', scope: 'phase', pubkey: 'p', updatedAt: 1000, sig: '11', ...over })

test('a live row with keys is taken; a row for another key or without keys is not', () => {
  assert.equal(shareRowDecision(SHARE_OUT, rowKey(SHARE_OUT, G), live(), undefined), 'accept')
  assert.equal(shareRowDecision(SHARE_OUT, rowKey(SHARE_OUT, 'b'.repeat(64)), live(), undefined), 'reject')
  assert.equal(shareRowDecision(SHARE_OUT, rowKey(SHARE_OUT, G), live({ groupKey: undefined }), undefined), 'reject')
  assert.equal(shareRowDecision('day', rowKey(SHARE_OUT, G), live(), undefined), 'reject')
  assert.equal(shareRowDecision(SHARE_OUT, rowKey(SHARE_OUT, G), live({ updatedAt: Date.now() + 3600000 }), undefined), 'reject')
})

test('newest wins between live rows', () => {
  const k = rowKey(SHARE_OUT, G)
  assert.equal(shareRowDecision(SHARE_OUT, k, live({ updatedAt: 2000 }), live()), 'accept')
  assert.equal(shareRowDecision(SHARE_OUT, k, live({ updatedAt: 500 }), live()), 'reject')
  assert.equal(shareRowDecision(SHARE_OUT, k, live({ sig: '22' }), live()), 'accept')
  assert.equal(shareRowDecision(SHARE_OUT, k, live({ sig: '00' }), live()), 'reject')
})

test('removed and left are for good, whatever the clocks say', () => {
  const k = rowKey(SHARE_OUT, G)
  const removed = { ...goneRow(SHARE_OUT, G, 10), pubkey: 'p', updatedAt: 10, sig: '00' }
  assert.equal(removed.groupKey, undefined, 'an ending carries no keys')
  assert.equal(shareRowDecision(SHARE_OUT, k, removed, live({ updatedAt: 5000 })), 'accept')
  assert.equal(shareRowDecision(SHARE_OUT, k, live({ updatedAt: Date.now() }), removed), 'reject')
  assert.equal(isGone(SHARE_OUT, removed), true)

  const ki = rowKey(SHARE_IN, G)
  const left = { ...goneRow(SHARE_IN, G, 10), pubkey: 'p', updatedAt: 10, sig: '00' }
  assert.equal(shareRowDecision(SHARE_IN, ki, left, live()), 'accept')
  assert.equal(shareRowDecision(SHARE_IN, ki, live({ updatedAt: Date.now() }), left), 'reject')
})

test('rowFromRecord keeps only the fields the type carries', () => {
  const rec = { groupId: G, groupKey: 'k', encryptionKey: 'e', bootstrap: 'b', name: 'n', kind: 'shared-out', linked: true, scope: 'full', notes: true, joinedAt: 5 }
  assert.deepEqual(Object.keys(rowFromRecord(SHARE_OUT, rec)).sort(), ['bootstrap', 'encryptionKey', 'groupId', 'groupKey', 'name', 'notes', 'scope'])
  assert.deepEqual(Object.keys(rowFromRecord(SHARE_IN, rec)).sort(), ['bootstrap', 'encryptionKey', 'groupId', 'groupKey', 'joinedAt', 'name'])
})
