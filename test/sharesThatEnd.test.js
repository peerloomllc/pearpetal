// Removing a linked phone, ending a share and links for one person, with every
// phone in a process of its own on a local DHT testnet (test/fixtures/petalPeer.js).

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const createTestnet = require('@hyperswarm/testnet')
const { startPeer, waitFor } = require('./fixtures/peerProcess')

const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString().slice(0, 10)
const DAY = 86400000
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Returns { peers, up(name, env) }: up starts a phone, again after peers[name].stop().
async function setup (t, names, envFor = () => ({})) {
  const testnet = await createTestnet(3)
  const dirs = {}
  const peers = {}
  t.after(async () => {
    await Promise.all(Object.values(peers).map((p) => p.stop().catch(() => {})))
    await testnet.destroy().catch(() => {})
    for (const d of Object.values(dirs)) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
  })
  const up = async (n, env = envFor(n)) => {
    dirs[n] = dirs[n] || fs.mkdtempSync(path.join(os.tmpdir(), 'pearpetal-end-' + n + '-'))
    peers[n] = startPeer(n, { PETAL_DIR: dirs[n], PETAL_BOOTSTRAP: JSON.stringify(testnet.bootstrap), PETAL_REPROJECT_MS: '300', ...env })
    await peers[n].call('init', {})
    return peers[n]
  }
  for (const n of names) await up(n)
  return { peers, up }
}

async function link (A, B) {
  const inv = await A.call('link:invite')
  await B.call('link:join', { inviteKey: inv.inviteKey }, 120000)
  await waitFor('linked', async () => (await B.call('cycle:status')).hasBase === true)
}
const shares = (peer) => peer.call('share:list')
const shareOf = async (peer, groupId) => (await shares(peer)).find((s) => s.groupId === groupId) || null
const view = (peer, groupId) => peer.call('partner:view', { groupId })
const note = async (peer, date) => (await peer.call('day:get', { date }))?.notes
// The partner's screen keeps reading, which is also what sends their name.
const listed = (owner, partner, groupId, name) => waitFor('the partner is listed', async () => {
  await view(partner, groupId)
  const j = (await shareOf(owner, groupId))?.joiners[0]
  return !!j && (!name || j.name === name)
})
const selfKey = async (peer) => (await peer.call('device:getAll')).find((d) => d.self).pubkey

// Three linked phones, a partner on a full share with notes, all in step.
async function family (t, envFor) {
  const w = await setup(t, ['A', 'B', 'C', 'P'], envFor)
  const { A, B, C, P } = w.peers
  await A.call('cycle:create', {})
  await link(A, B)
  await link(A, C)
  await A.call('period:log', { start: iso(6 * DAY) })
  await P.call('profile:set', { displayName: 'Sam' })
  const share = await A.call('share:create', { scope: 'full', notes: true })
  await P.call('partner:join', { inviteKey: share.inviteKey })
  await listed(A, P, share.groupId, 'Sam')
  await waitFor('C has the share', async () => !!(await shareOf(C, share.groupId)))
  await waitFor('B has the share', async () => !!(await shareOf(B, share.groupId)))
  await waitFor('A lists three phones', async () => (await A.call('device:getAll')).length === 3)
  return { ...w, share }
}

// Side by side: each has its own testnet and folders.
test.describe('shares that end', { concurrency: 3 }, () => {

test('after removing a phone the others and the partner carry on, and it gets nothing new', async (t) => {
  const { peers, up, share } = await family(t)
  const { A, C, P } = peers
  const key = await selfKey(C)
  const names = async (peer) => (await peer.call('device:getAll')).map((d) => d.label).filter((l) => l.startsWith("Anna's ")).sort()
  await A.call('device:setLabel', { label: "Anna's phone" })
  await peers.B.call('device:setLabel', { label: "Anna's tablet" })
  await waitFor('A knows both names', async () => (await names(A)).length === 2)
  await peers.B.stop() // one of the phones that stay is off meanwhile
  const r = await A.call('device:remove', { pubkey: key })
  assert.equal(r.moved, true)
  assert.deepEqual(r.waitingFor, [])
  assert.equal(r.renewed.length, 1)
  assert.deepEqual(r.renewed[0].names, ['Sam'])
  assert.deepEqual(await A.call('device:unfinished'), [])

  const made = await shareOf(A, r.renewed[0].groupId)
  assert.equal(made.scope, 'full')
  assert.equal(made.notes, true)
  assert.deepEqual(made.replaces, { names: ['Sam'], makerGone: false })

  const date = iso(DAY)
  await A.call('day:set', { date, flow: 'light', notes: 'AFTER' })
  await P.call('partner:join', { inviteKey: r.renewed[0].inviteKey })
  await waitFor('the partner reads it on the new share', async () => (await view(P, made.groupId)).summary.some((d) => d.note === 'AFTER'))
  await waitFor('the partner sees the old share ended', async () => (await view(P, share.groupId)).revoked === true)
  const B = await up('B')
  await waitFor('the phone that was off reads it too', async () => (await note(B, date)) === 'AFTER')
  await waitFor('and has the new share', async () => !!(await shareOf(B, made.groupId)))
  for (const peer of [A, B]) await waitFor('both keep their names', async () => (await names(peer)).join() === "Anna's phone,Anna's tablet")

  await wait(3000)
  assert.notEqual(await note(C, date), 'AFTER')
  assert.equal(await shareOf(C, made.groupId), null)
  const seen = await C.call('test:rows', { groupId: share.groupId })
  assert.doesNotMatch(JSON.stringify(seen), /AFTER/)
  // The partner has the ending, so the old share leaves the list by itself.
  await waitFor('the old share is gone from A', async () => !(await shareOf(A, share.groupId)))
  await waitFor('and from B', async () => !(await shareOf(B, share.groupId)))
})

test('with an older phone among those that stay, the removal waits for its update and then finishes by itself', async (t) => {
  const { peers, up, share } = await family(t, (n) => (n === 'B' ? { PETAL_OLD_CAPS: '1' } : {}))
  const { A, C } = peers
  await peers.B.call('device:setLabel', { label: 'Old phone' })
  await waitFor('A knows its name', async () => (await A.call('device:getAll')).some((d) => d.label === 'Old phone'))
  await C.call('device:setLabel', { label: 'Lost phone' })
  await waitFor('A knows the name of C', async () => (await A.call('device:getAll')).some((d) => d.label === 'Lost phone'))
  const r = await A.call('device:remove', { pubkey: await selfKey(C) })
  assert.equal(r.moved, false)
  assert.deepEqual(r.waitingFor, ['Old phone'])
  assert.deepEqual(r.renewed, [])
  const left = await A.call('device:unfinished')
  assert.deepEqual(left.map((d) => [d.label, d.waitingFor]), [['Lost phone', ['Old phone']]])
  assert.equal((await shareOf(A, share.groupId)).revoked, false)
  await waitFor('C cannot write any more', async () => (await C.call('device:status')).removed === true)

  await peers.B.stop()
  const B = await up('B', {}) // updated
  await B.call('day:getAll') // the app opens on the log
  await waitFor('A finished the removal', async () => (await A.call('device:unfinished')).length === 0, 90000)
  await waitFor('the share was made again', async () => (await shares(A)).some((s) => !s.revoked && s.groupId !== share.groupId))
  const date = iso(DAY)
  await A.call('day:set', { date, notes: 'AFTER' })
  await waitFor('B reads it', async () => (await note(B, date)) === 'AFTER')
  await wait(2000)
  assert.notEqual(await note(C, date), 'AFTER')
})

test('a share made on the removed phone is made again on the one that stays', async (t) => {
  const { peers } = await setup(t, ['A', 'C', 'P'])
  const { A, C, P } = peers
  await A.call('cycle:create', {})
  await link(A, C)
  await A.call('period:log', { start: iso(6 * DAY) })
  const share = await C.call('share:create', { scope: 'phase' })
  await P.call('partner:join', { inviteKey: share.inviteKey })
  await waitFor('A has the share', async () => !!(await shareOf(A, share.groupId)))
  await waitFor('A lists both phones', async () => (await A.call('device:getAll')).length === 2)
  const date = iso(2 * DAY)
  await A.call('day:set', { date, notes: 'BEFORE' })
  const r = await A.call('device:remove', { pubkey: await selfKey(C) })
  assert.equal(r.moved, true)
  assert.equal((await A.call('share:list')).find((s) => !s.revoked).replaces.makerGone, true)
  const old = await shareOf(A, share.groupId)
  assert.equal(old.revoked, true)
  assert.equal(old.makerGone, true)
  assert.equal(await note(A, date), 'BEFORE') // alone on a fresh base, with the log in it
  await P.call('partner:join', { inviteKey: r.renewed[0].inviteKey })
  await waitFor('the partner sees the new share', async () => (await view(P, r.renewed[0].groupId)).phase?.dayOfCycle === 7)
})

test('an ended share leaves nothing but the ending, also for a partner who was away', async (t) => {
  const { peers, up } = await setup(t, ['A', 'P', 'Q'])
  const { A, P, Q } = peers
  await A.call('cycle:create', {})
  await A.call('period:log', { start: iso(6 * DAY) })
  await A.call('day:set', { date: iso(DAY), symptoms: ['cramps'], notes: 'NOTE' })
  const empty = async (peer, groupId) => {
    const v = await view(peer, groupId)
    assert.equal(v.revoked, true)
    assert.equal(v.phase.dayOfCycle, null)
    assert.equal(v.predict.nextPeriodStart, null)
    assert.deepEqual(v.summary, [])
    assert.doesNotMatch(JSON.stringify(await peer.call('test:rows', { groupId })), /NOTE|cramps/)
  }

  // Partner online.
  const one = await A.call('share:create', { scope: 'full', notes: true })
  await P.call('partner:join', { inviteKey: one.inviteKey })
  await waitFor('P reads the note', async () => (await view(P, one.groupId)).summary.some((d) => d.note === 'NOTE'))
  await listed(A, P, one.groupId)
  const r = await A.call('share:revoke', { groupId: one.groupId })
  assert.equal(r.revoked, true)
  await waitFor('P sees it ended', async () => (await view(P, one.groupId)).revoked)
  await empty(P, one.groupId)
  await waitFor('it leaves the list', async () => !(await shareOf(A, one.groupId)))

  // Partner away.
  const two = await A.call('share:create', { scope: 'full', notes: true })
  await P.call('partner:join', { inviteKey: two.inviteKey })
  await waitFor('P reads the note', async () => (await view(P, two.groupId)).summary.some((d) => d.note === 'NOTE'))
  await listed(A, P, two.groupId)
  await P.stop()
  await A.call('share:revoke', { groupId: two.groupId })
  // Someone new with the old link gets the ending only, and cannot stand in for P.
  await Q.call('partner:join', { inviteKey: two.inviteKey })
  await waitFor('Q sees it ended', async () => (await view(Q, two.groupId)).revoked)
  await empty(Q, two.groupId)
  await wait(7000)
  assert.equal((await shareOf(A, two.groupId))?.revoked, true, 'still waits for P')
  const again = await up('P')
  await waitFor('P sees it ended', async () => (await view(again, two.groupId)).revoked)
  await empty(again, two.groupId)
  await waitFor('it leaves the list', async () => !(await shareOf(A, two.groupId)))
})

test('a link for one person: lets one in, turns the next away, and can be replaced until it is used', async (t) => {
  const { peers, up } = await setup(t, ['A', 'P', 'Q'], (n) => (n === 'A' ? { PETAL_NEW_LINKS: '1' } : {}))
  let { A, P, Q } = peers
  await A.call('profile:set', { displayName: 'Anna' })
  await A.call('cycle:create', {})
  await A.call('period:log', { start: iso(6 * DAY) })
  const share = await A.call('share:create', { scope: 'phase' })
  assert.match(share.inviteKey, /^2\./)
  assert.equal((await shareOf(A, share.groupId)).link, 'open')

  // Replaced: the first link stops working.
  const second = await A.call('share:newLink', { groupId: share.groupId })
  assert.notEqual(second.inviteKey, share.inviteKey)
  assert.equal((await Q.call('partner:join', { inviteKey: share.inviteKey })).groupId, null)
  await waitFor('Q hears why', async () => (await Q.call('partner:pending'))[0]?.why === 'cancelled')
  await Q.call('partner:cancelJoin', { id: (await Q.call('partner:pending'))[0].id })

  // Used while the owner's phone is off: it waits, also over a restart on both sides.
  await A.stop()
  await P.call('profile:set', { displayName: 'Sam' })
  const r = await P.call('partner:join', { inviteKey: second.inviteKey })
  assert.equal(r.groupId, null)
  assert.equal((await P.call('partner:pending'))[0].name, 'Anna')
  assert.equal((await P.call('cycle:status')).partners, 1)
  await P.stop()
  P = await up('P')
  assert.equal((await P.call('cycle:status')).partners, 1)
  A = await up('A')
  await A.call('cycle:status')
  await waitFor('P is let in', async () => (await view(P, share.groupId)).phase?.dayOfCycle === 7, 90000)
  assert.deepEqual(await P.call('partner:pending'), [])
  await listed(A, P, share.groupId, 'Sam')
  const used = await shareOf(A, share.groupId)
  assert.equal(used.link, 'used')
  assert.equal(used.inviteKey, null)
  assert.equal(used.joiners.length, 1)
  await assert.rejects(A.call('share:newLink', { groupId: share.groupId }), /already uses this share/)

  // A second person is turned away and gets nothing.
  assert.equal((await Q.call('partner:join', { inviteKey: second.inviteKey })).groupId, null)
  await waitFor('Q is turned away', async () => (await Q.call('partner:pending'))[0]?.why === 'used')
  assert.deepEqual(await Q.call('partner:list'), [])

  // The one who is in can open it again, sees the changes and the ending.
  assert.equal((await P.call('partner:join', { inviteKey: second.inviteKey })).groupId, share.groupId)
  await A.call('share:revoke', { groupId: share.groupId })
  await waitFor('P sees it ended', async () => (await view(P, share.groupId)).revoked)
  await waitFor('it leaves the list', async () => !(await shareOf(A, share.groupId)))
})

test('a link that ran out says so, and one that cannot be read too', async (t) => {
  const { newInvite } = require('../src/shareInvites')
  const { peers } = await setup(t, ['P'])
  await assert.rejects(peers.P.call('partner:join', { inviteKey: newInvite({ bootstrap: 'ab'.repeat(32), lifeMs: -1000 }).link }), /has ended/)
  await assert.rejects(peers.P.call('partner:join', { inviteKey: '2.nonsense' }), /cannot be read/)
  assert.equal((await peers.P.call('cycle:status')).partners, 0)
})

})
