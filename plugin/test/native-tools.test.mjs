import test from 'node:test'
import assert from 'node:assert/strict'
import { deniedNativeTools, nativeToolNames, presentNativeTools } from '../lib/native-tools.js'

test('an older host still gets a native presentation, and one without either API is left alone', () => {
  let presented
  const agent = { ctx: { tools: { presentAs(value) { presented = value } } } }
  assert.equal(presentNativeTools(agent), true)
  assert.equal(presented, 'native')
  assert.equal(presentNativeTools({ ctx: { tools: {} } }), false)
  assert.deepEqual(nativeToolNames({ ctx: { tools: { getAll() { throw new Error('no root') } } } }), [])
  assert.deepEqual(nativeToolNames({ ctx: { tools: { schemas() { return [{ name: 'bash' }, { name: 'read' }] } } } }), ['bash', 'read'])
})

test('a failed root installation still falls back to the old native presentation', () => {
  let presented = 0
  const agent = { ctx: { logger: { warn() {} }, tools: { setRoot() { throw new Error('root failed') }, presentAs(value) { presented += value === 'native' ? 1 : 0 } } } }
  assert.equal(presentNativeTools(agent, {}), true)
  assert.equal(presented, 1)
})

test('a current host installs one NativeToolRegistry root in the Agent scope', () => {
  let selectedRoot
  class NativeToolRegistry { constructor() { this.kind = 'native' } }
  const agent = { ctx: { tools: { setRoot(root) { selectedRoot = root } } } }
  assert.equal(presentNativeTools(agent, { NativeToolRegistry }), true)
  assert.equal(selectedRoot.kind, 'native')
  // The same scope is never given a second root; the existing selection is reported as in place.
  assert.equal(presentNativeTools(agent, { NativeToolRegistry }), true)
  const blocked = { ctx: { tools: { setRoot() { throw new Error('Only one root tool registry may be installed in each scope') } }, logger: { warn() {} } } }
  assert.equal(presentNativeTools(blocked, { NativeToolRegistry }), false)
})

test('the deny list keeps the tools a container is explicitly allowed to use', () => {
  const agent = { ctx: { tools: { getAll() { return [{ name: 'bash' }, { name: 'read' }, { name: 'run_code' }, { name: 'post_message' }] } } } }
  assert.deepEqual(deniedNativeTools(agent), ['bash', 'read', 'post_message'])
  assert.deepEqual(deniedNativeTools(agent, ['bash', 'read']), ['post_message'])
})

test('the visible tool list is read from the Agent scope, not the unscoped fallback', () => {
  let asked
  const agent = { ctx: { tools: { getAll(scope) { asked = scope; return [{ name: 'bash' }, { name: 'read' }, {}] } } } }
  assert.deepEqual(nativeToolNames(agent), ['bash', 'read'])
  assert.equal(asked, agent)
})