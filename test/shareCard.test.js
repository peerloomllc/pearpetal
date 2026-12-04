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
