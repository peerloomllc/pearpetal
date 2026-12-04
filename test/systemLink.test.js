// A link opened while the app runs must not make expo-router navigate: every
// route only redirects home, and that remount drops the running page and the
// call it was waiting on. Plain values only.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { routeForSystemLink } = require('../src/shell/systemLink')

const LINK = 'https://peerloomllc.com/petal/link#pearpetal://pair?topic=aa'
const JOIN = 'pear://pearpetal/join#abc'

test('a warm link does not navigate', () => {
  assert.equal(routeForSystemLink(LINK, false), null)
  assert.equal(routeForSystemLink(JOIN, false), null)
  assert.equal(routeForSystemLink('pear://pearpetal/screenshot/3', false), null)
  assert.equal(routeForSystemLink('https://peerloomllc.com/petal/other', false), null)
})

test('a cold link is left as it is', () => {
  assert.equal(routeForSystemLink(LINK, true), LINK)
  assert.equal(routeForSystemLink(JOIN, true), JOIN)
})

test('expo-router picks the rule up from app/+native-intent.tsx', () => {
  const file = path.join(__dirname, '../app/+native-intent.tsx')
  assert.equal(fs.existsSync(file), true)
  const src = fs.readFileSync(file, 'utf8')
  assert.equal(/export function redirectSystemPath[^\n]*\n[^\n]*routeForSystemLink\(path, initial\)/.test(src), true)
})
