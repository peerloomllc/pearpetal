// A phone linked by deep link can be left on the welcome screen: the link swaps
// in a fresh WebView, so the page that ran link:join is gone before its reply.
// The open page re-boots on the worklet's `paired` event instead. Plain values.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { rebootAfterPaired } = require('../src/ui/pairedReboot')

test('the new phone re-boots on paired unless it already shows a cycle', () => {
  assert.equal(rebootAfterPaired('onboard', { role: 'secondary' }), true)
  assert.equal(rebootAfterPaired(null, { role: 'secondary' }), true)
  assert.equal(rebootAfterPaired('viewer', { role: 'secondary' }), true)
  assert.equal(rebootAfterPaired('error', { role: 'secondary' }), true)
  assert.equal(rebootAfterPaired('onboard', undefined), true)
  assert.equal(rebootAfterPaired('owner', { role: 'secondary' }), false)
})

test('the phone that showed the code does not re-boot', () => {
  assert.equal(rebootAfterPaired('owner', { role: 'primary' }), false)
  assert.equal(rebootAfterPaired('onboard', { role: 'primary' }), false)
})

test('the app listens for paired and uses the rule', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/ui/App.jsx'), 'utf8')
  assert.equal(/on\('paired',[^\n]*rebootAfterPaired\(mode, data\)[^\n]*boot\(\)/.test(src), true)
})
