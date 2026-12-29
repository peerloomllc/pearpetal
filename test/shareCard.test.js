// The share card's "updates go out from the other phone" line and the
// "End and remake on this phone" action show only for a live share made on
// another of this person's devices. Plain values only.

const test = require('node:test')
const assert = require('node:assert/strict')
const { shareCardExtras, UPDATES_LINE } = require('../src/ui/shareCard')

test('the line and the remake action appear only on a phone that did not make the share', () => {
  const elsewhere = shareCardExtras({ madeHere: false, revoked: false })
  assert.equal(elsewhere.updatesLine, UPDATES_LINE)
  assert.equal(elsewhere.updatesLine, 'Updates go out when your other phone is online.')
  assert.equal(elsewhere.canRemake, true)

  const here = shareCardExtras({ madeHere: true, revoked: false })
  assert.equal(here.updatesLine, null)
  assert.equal(here.canRemake, false)

  const ended = shareCardExtras({ madeHere: false, revoked: true })
  assert.equal(ended.updatesLine, null)
  assert.equal(ended.canRemake, false)
})

test('the card says who needs the new link, until someone joins', () => {
  const sendLine = (s) => shareCardExtras({ madeHere: true, ...s }).sendLine
  assert.equal(sendLine({ joiners: [] }), null)
  assert.equal(sendLine({ replaces: { names: ['Sam'] } }), 'Send Sam the new link.')
  assert.equal(sendLine({ replaces: { names: [null] } }), 'Send them the new link.')
  assert.match(sendLine({ replaces: { names: ['Sam'], makerGone: true } }), /ask them to remove it/)
  assert.equal(sendLine({ replaces: { names: [] } }), 'This link is new. The old one no longer works.')
  assert.equal(sendLine({ replaces: { names: ['Sam'] }, joiners: [{ name: 'Sam' }] }), null)
})

test('a link for one person can be replaced until it is used, on the phone that made it', () => {
  const at = (s) => shareCardExtras({ madeHere: true, ...s }, () => 'Mon')
  assert.deepEqual([at({ link: 'open' }).linkLine, at({ link: 'open' }).canNewLink], ['The link lets in one person, until Mon.', true])
  assert.equal(at({ link: 'ended' }).canNewLink, true)
  assert.deepEqual([at({ link: 'used' }).linkLine, at({ link: 'used' }).canNewLink], [null, false])
  assert.equal(at({ link: null }).linkLine, null)
  assert.equal(at({ link: 'elsewhere', madeHere: false }).canNewLink, false)
})
