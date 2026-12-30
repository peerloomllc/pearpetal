// What the build settings promise: no phone backup and no move to a new phone takes
// PearPetal's data on Android.

const test = require('node:test')
const assert = require('node:assert/strict')
const { DATA_EXTRACTION_RULES, BACKUP_RULES } = require('../plugins/with-android-backup-exclusion')

test('Android: every kind of data is left out of cloud backup and of a phone-to-phone move', () => {
  const part = (name) => DATA_EXTRACTION_RULES.split(`<${name}>`)[1].split(`</${name}>`)[0]
  for (const rules of [part('cloud-backup'), part('device-transfer'), BACKUP_RULES]) {
    for (const d of ['root', 'file', 'database', 'sharedpref', 'external', 'device_root', 'device_file', 'device_database', 'device_sharedpref']) {
      assert.ok(rules.includes(`<exclude domain="${d}" path="." />`), d)
    }
    assert.doesNotMatch(rules, /<include/)
  }
})
