// Native ABI / key-map smoke test. Does not request permission, record audio,
// synthesize user input or connect to an Engine/ASR service.
const assert = require('node:assert/strict')
const path = require('node:path')
const keys = require(path.join(__dirname, '..', 'dist-electron', 'native', 'voice-key-state.node'))

assert.equal(typeof keys.allowed(), 'boolean')
const names = ['Space', ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`), ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789']
for (const name of names) {
  const code = keys.resolve(name)
  assert.ok(Number.isInteger(code) && code >= 0 && code <= 255, `Unresolved key: ${name}`)
  assert.equal(typeof keys.held(code, 0), 'boolean')
  assert.equal(typeof keys.held(code, 3), 'boolean')
  assert.equal(typeof keys.held(code, 9), 'boolean')
}
assert.equal(keys.resolve('Fn'), -1)
assert.equal(keys.resolve('Escape'), -1)
assert.equal(keys.resolve('Control+K'), -1)
assert.throws(() => keys.resolve({}))
assert.throws(() => keys.held(-1, 0))
assert.throws(() => keys.held(49, 16))
assert.throws(() => keys.held(0)) // stale three-preset ABI cannot be used
console.log(`Voice native smoke passed: ${process.platform}/${process.arch}, ${names.length} supported keys`)
