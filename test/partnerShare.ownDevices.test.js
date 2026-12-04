// Partner shares follow the person's linked devices
// (proposals/2026-12-04-partner-shares-follow-your-devices.md, Part 1).
//
// Each phone is its own process (test/fixtures/petalPeer.js) on a local DHT
// testnet, with device-link on: A and B are one person's linked phones, P is
// the partner. Only plain method results are compared.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const createTestnet = require('@hyperswarm/testnet')
const { startPeer, waitFor } = require('./fixtures/peerProcess')

const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString().slice(0, 10)
const DAY = 86400000

async function setup (t, names, envFor = () => ({})) {
  const testnet = await createTestnet(3)
  const bootstrap = JSON.stringify(testnet.bootstrap)
  const dirs = []
  const peers = {}
  for (const n of names) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pearpetal-own-' + n + '-'))
    dirs.push(dir)
    peers[n] = startPeer(n, { PETAL_DIR: dir, PETAL_BOOTSTRAP: bootstrap, PETAL_REPROJECT_MS: '500', ...envFor(n) })
  }
  t.after(async () => {
    await Promise.all(Object.values(peers).map((p) => p.stop().catch(() => {})))
    await testnet.destroy().catch(() => {})
    for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
  })
  for (const n of names) await peers[n].call('init', {})
  return peers
}

// A tracks a cycle and links B to it.
async function linkPair (A, B) {
  await A.call('cycle:create', {})
  const inv = await A.call('link:invite')
  await B.call('link:join', { inviteKey: inv.inviteKey }, 120000)
  await waitFor('B is linked', async () => (await B.call('cycle:status')).hasBase === true)
}

const shareOf = async (peer, groupId) => (await peer.call('share:list')).find((s) => s.groupId === groupId) || null

test('a share made on one phone is listed on the other, a day logged there reaches the partner, and ending it there ends it everywhere', async (t) => {
  const { A, B, P } = await setup(t, ['A', 'B', 'P'])
  await linkPair(A, B)
  await A.call('period:log', { start: iso(6 * DAY) })
  const share = await A.call('share:create', { scope: 'full' })
  const groupId = share.groupId

  await P.call('partner:join', { inviteKey: share.inviteKey })
  await waitFor('the partner sees the phase', async () => !!(await P.call('partner:view', { groupId })).phase)

  // B lists the share, read only.
  await waitFor('B lists the share', async () => !!(await shareOf(B, groupId)))
  const onB = await shareOf(B, groupId)
  assert.equal(onB.madeHere, false)
  assert.equal(onB.scope, 'full')
  assert.equal((await shareOf(A, groupId)).madeHere, true)
  await assert.rejects(B.call('share:setNotes', { groupId, notes: true }), /made on your other device/)

  // A day logged on B reaches the partner, sent by A.
  const date = iso(DAY)
  await B.call('day:set', { date, symptoms: ['cramps'] })
  await waitFor('the partner sees the day logged on B', async () => {
    const v = await P.call('partner:view', { groupId })
    return v.summary.some((d) => d.date === date && d.symptomTags.includes('cramps'))
  }, 90000)

  // B ends the share. A writes the tombstone; every device and the partner see it.
  const r = await B.call('share:revoke', { groupId })
  assert.equal(r.revoked, true)
  assert.equal(r.pending, true)
  await waitFor('the partner sees it ended', async () => (await P.call('partner:view', { groupId })).revoked === true, 90000)
  await waitFor('A shows it ended', async () => { const s = await shareOf(A, groupId); return s && s.revoked && s.endedForThem })
  await waitFor('B shows it ended for them', async () => { const s = await shareOf(B, groupId); return s && s.revoked && s.endedForThem })

  // Removing it on B removes it on A, and it does not come back.
  await B.call('share:remove', { groupId })
  await waitFor('A no longer has it', async () => !(await shareOf(A, groupId)))
  assert.equal(await shareOf(B, groupId), null)
  await A.call('day:set', { date: iso(0), symptoms: ['fatigue'] })
  await new Promise((resolve) => setTimeout(resolve, 3000))
  assert.equal(await shareOf(A, groupId), null)
  assert.equal(await shareOf(B, groupId), null)
})

test('ending and remaking a share on the phone that did not make it moves the updates to that phone', async (t) => {
  const { A, B, P } = await setup(t, ['A', 'B', 'P'])
  await linkPair(A, B)
  await A.call('period:log', { start: iso(6 * DAY) })
  const old = await A.call('share:create', { scope: 'full', notes: true })
  await P.call('partner:join', { inviteKey: old.inviteKey })
  await waitFor('the partner sees the phase', async () => !!(await P.call('partner:view', { groupId: old.groupId })).phase)
  await waitFor('B lists the share', async () => !!(await shareOf(B, old.groupId)))

  // A phone that made the share cannot remake it.
  await assert.rejects(A.call('share:remake', { groupId: old.groupId }), /made on this device/)

  const made = await B.call('share:remake', { groupId: old.groupId })
  assert.equal(made.ended, old.groupId)
  assert.equal(made.scope, 'full')
  assert.equal(made.notes, true)
  assert.notEqual(made.groupId, old.groupId)
  assert.equal(typeof made.inviteKey, 'string')

  // B made the new share; A lists it as made on the other phone.
  const onB = await shareOf(B, made.groupId)
  assert.equal(onB.madeHere, true)
  assert.equal(onB.scope, 'full')
  assert.equal(onB.notes, true)
  assert.equal((await shareOf(B, old.groupId)).revoked, true)
  await waitFor('A lists the new share', async () => !!(await shareOf(A, made.groupId)))
  assert.equal((await shareOf(A, made.groupId)).madeHere, false)

  // The old share ends for the partner (A writes the tombstone, as for any end).
  await waitFor('the partner sees the old share ended', async () => (await P.call('partner:view', { groupId: old.groupId })).revoked === true, 90000)

  // With A gone, B alone sends a day it logs to the partner on the new link.
  await A.stop()
  await P.call('partner:join', { inviteKey: made.inviteKey })
  const date = iso(DAY)
  await B.call('day:set', { date, symptoms: ['cramps'] })
  await waitFor('the partner sees the day B logged on the new share', async () => {
    const v = await P.call('partner:view', { groupId: made.groupId })
    return v.summary.some((d) => d.date === date && d.symptomTags.includes('cramps'))
  }, 90000)
})

test('a share followed on one of the partner\'s phones opens on the other, and leaving on one leaves on both', async (t) => {
  const { A, P, P2 } = await setup(t, ['A', 'P', 'P2'])
  await A.call('cycle:create', {})
  await A.call('profile:set', { displayName: 'Owner' })
  await A.call('period:log', { start: iso(6 * DAY) })
  const share = await A.call('share:create', { scope: 'phase' })
  const groupId = share.groupId

  await linkPair(P, P2)
  await P.call('profile:set', { displayName: 'Partner' })
  await P.call('partner:join', { inviteKey: share.inviteKey })
  await waitFor('P sees the phase', async () => !!(await P.call('partner:view', { groupId })).phase)
  await waitFor('A sees P joined', async () => ((await shareOf(A, groupId))?.joiners || []).length === 1)

  await waitFor('P2 lists the share', async () => (await P2.call('partner:list')).some((p) => p.groupId === groupId))
  await waitFor('P2 sees the phase', async () => !!(await P2.call('partner:view', { groupId })).phase, 90000)
  assert.equal((await P2.call('partner:view', { groupId })).ownerName, 'Owner')

  // Only the phone that joined names itself: the owner still sees one person.
  await new Promise((resolve) => setTimeout(resolve, 3000))
  const joiners = (await shareOf(A, groupId)).joiners
  assert.equal(joiners.length, 1)
  assert.equal(joiners[0].name, 'Partner')

  await P2.call('partner:leave', { groupId })
  assert.equal((await P2.call('partner:list')).length, 0)
  await waitFor('P left too', async () => (await P.call('partner:list')).length === 0)
})

test('with an unencrypted private log, shares stay on the phone that made them', async (t) => {
  const { A, B } = await setup(t, ['A', 'B'], (n) => (n === 'A' ? { PETAL_UNENCRYPTED: '1' } : {}))
  await linkPair(A, B)
  await A.call('period:log', { start: iso(6 * DAY) })
  const share = await A.call('share:create', { scope: 'phase' })
  // A day logged on A after the share reaches B, so B has caught up with A.
  const date = iso(DAY)
  await A.call('day:set', { date, symptoms: ['cramps'] })
  await waitFor('B has the later day', async () => !!(await B.call('day:get', { date })), 90000)
  await new Promise((resolve) => setTimeout(resolve, 2000))
  const before = (await A.call('privateLog:status')).state
  const onB = await B.call('share:list')
  const after = (await A.call('privateLog:status')).state
  assert.equal(before, 'unencrypted')
  assert.equal(after, 'unencrypted')
  assert.deepEqual(onB, [])
  assert.equal((await A.call('share:list')).length, 1)
  assert.equal((await A.call('share:list'))[0].groupId, share.groupId)
})
