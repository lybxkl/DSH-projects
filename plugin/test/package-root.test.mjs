import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

const root = new URL('../../', import.meta.url)
const read = path => JSON.parse(readFileSync(new URL(path, root), 'utf8'))
const rootPackage = read('package.json')
const localPackage = read('plugin/package.json')

test('the repository root is a loadable dsh package and keeps the local plugin link working', () => {
  assert.equal(rootPackage.name, localPackage.name)
  assert.equal(rootPackage.version, localPackage.version)
  assert.equal(rootPackage.type, localPackage.type)
  assert.deepEqual(rootPackage.peerDependencies, localPackage.peerDependencies)
  assert.deepEqual(rootPackage.dependencies, localPackage.dependencies)
  assert.deepEqual(rootPackage.engines, localPackage.engines)
  assert.deepEqual(rootPackage.dsh.client, localPackage.dsh.client)
  assert.equal(rootPackage.main, './plugin/lib/index.js')
  assert.equal(rootPackage.dsh.bundle.patch, './plugin/cordis.patch.yml')
  assert.ok(rootPackage.files.includes('plugin/lib'))
  assert.ok(rootPackage.files.includes('plugin/computer'))
  assert.ok(existsSync(new URL('plugin/computer/main.mjs', root)))
  assert.ok(rootPackage.files.includes('plugin/cordis.patch.yml'))
  assert.ok(existsSync(new URL(rootPackage.main, root)))
  assert.ok(existsSync(new URL(rootPackage.dsh.bundle.patch, root)))
  for (const [key, target] of Object.entries(localPackage.exports)) {
    assert.equal(rootPackage.exports[key], key === './package.json' ? './package.json' : target.replace(/^\.\//, './plugin/'), key)
    assert.ok(existsSync(new URL(rootPackage.exports[key], root)), key)
  }
})
