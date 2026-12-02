import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProjectStore, COORDINATOR, workerKey } from '../lib/store.js'
import { Actions } from '../lib/actions.js'
import { createTools } from '../lib/tools.js'
import { renderItem } from '../lib/protocol.js'

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'mira-relay-queue-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ProjectStore(join(root, 'data'), { warn() {} });store.load()
  const through = new Map()
  const driver = { deliver() {}, readThrough: (_projectId, key) => through.get(key) ?? 0, queuedItems: () => [], editQueued() {}, removeQueued() {} }
  const actions = new Actions(store, driver)
  const { projectId } = actions.createProject({ name: '排队转达', instructions: '' })
  const { threadId } = actions.openThread(store.get(projectId), { title: '执行中', brief: '排队测试', assignee: '工程师' })
  return { root, store, driver, through, actions, projectId, threadId, key: workerKey(threadId) }
}

function relay(f, id, text, toThreadId = f.threadId) {
  f.store.append(f.projectId, {
    type: 'relay.sent', relayId: id, from: { kind: 'assistant', id: COORDINATOR },
    toThreadId, text, cited: [], to: [workerKey(toThreadId)],
  })
  return f.store.get(f.projectId).events.at(-1)
}

test('a relay the task has not read is rewritten in its record and in the unread wake item', async t => {
  const f = setup(t)
  const event = relay(f, 'r1', '先停手')
  assert.deepEqual(f.store.unread(f.store.get(f.projectId), f.key).filter(item => item.type === 'relay.sent').map(item => item.relayId), ['r1'])
  await f.actions.editRelay({ projectId: f.projectId, threadId: f.threadId, relayId: 'r1', text: '改成暂停' })
  const thread = f.store.get(f.projectId).threads.get(f.threadId)
  assert.equal(thread.relays.find(item => item.id === 'r1').text, '改成暂停')
  assert.ok(thread.relays.find(item => item.id === 'r1').editedAt > 0)
  assert.equal(event.text, '改成暂停')
  const unread = f.store.unread(f.store.get(f.projectId), f.key).filter(item => item.type === 'relay.sent')
  assert.equal(unread.length, 1)
  assert.match(renderItem(f.store.get(f.projectId), unread[0]), /改成暂停/)
  assert.doesNotMatch(renderItem(f.store.get(f.projectId), unread[0]), /先停手/)
  const reloaded = new ProjectStore(join(f.root, 'data'), { warn() {} });reloaded.load()
  assert.equal(reloaded.get(f.projectId).threads.get(f.threadId).relays[0].text, '改成暂停')
})

test('withdrawing a relay drops it from the page and from every later wake, across a reload', async t => {
  const f = setup(t)
  const event = relay(f, 'r1', '先停手')
  await f.actions.removeRelay({ projectId: f.projectId, threadId: f.threadId, relayId: 'r1' })
  const project = f.store.get(f.projectId)
  assert.equal(project.threads.get(f.threadId).relays.length, 0)
  assert.equal(project.relayIndex.has('r1'), false)
  assert.equal(project.relayEvents.has('r1'), false)
  assert.equal(event.removed, true)
  assert.equal(renderItem(project, event), '')
  assert.equal(f.store.unread(project, f.key).some(item => item.type === 'relay.sent'), false)
  const reloaded = new ProjectStore(join(f.root, 'data'), { warn() {} });reloaded.load()
  assert.equal(reloaded.get(f.projectId).threads.get(f.threadId).relays.length, 0)
  assert.equal(renderItem(reloaded.get(f.projectId), reloaded.get(f.projectId).events.find(item => item.type === 'relay.sent')), '')
  assert.equal(reloaded.unread(reloaded.get(f.projectId), f.key).some(item => item.type === 'relay.sent'), false)
})

test('a relay the task has read can no longer be rewritten or withdrawn', async t => {
  const f = setup(t)
  const event = relay(f, 'r1', '先停手')
  f.through.set(f.key, event.seq)
  await assert.rejects(f.actions.editRelay({ projectId: f.projectId, threadId: f.threadId, relayId: 'r1', text: '改' }), /开始被读到/)
  await assert.rejects(f.actions.removeRelay({ projectId: f.projectId, threadId: f.threadId, relayId: 'r1' }), /开始被读到/)
})

test('the sender can change its own relay but not someone else’s', async t => {
  const f = setup(t)
  relay(f, 'r1', '先停手')
  await assert.rejects(f.actions.editRelay({ projectId: f.projectId, relayId: 'r1', text: '改', senderKey: 'w:someone-else' }), /只能改你自己/)
  await assert.rejects(f.actions.editRelay({ projectId: f.projectId, relayId: 'r1', text: '改', senderKey: 'mira' }), /只能改你自己/)
  await f.actions.editRelay({ projectId: f.projectId, relayId: 'r1', text: '协调员改写', senderKey: COORDINATOR })
  assert.equal(f.store.get(f.projectId).threads.get(f.threadId).relays[0].text, '协调员改写')
})

test('the sender can list its outgoing relays until the target reads them', async t => {
  const f = setup(t)
  const event = relay(f, 'r1', '先停手')
  const pending = f.actions.outboundRelays({ projectId: f.projectId, key: COORDINATOR })
  assert.deepEqual(pending.map(item => item.id), ['r1'])
  assert.equal(pending[0].threadId, f.threadId)
  f.through.set(f.key, event.seq)
  assert.deepEqual(f.actions.outboundRelays({ projectId: f.projectId, key: COORDINATOR }), [])
})

test('a relay belongs to its target thread; the owner cannot change it through another task', async t => {
  const f = setup(t)
  relay(f, 'r1', '先停手')
  const other = f.actions.openThread(f.store.get(f.projectId), { title: '另一个任务', brief: '测试', assignee: '工程师' })
  await assert.rejects(f.actions.editRelay({ projectId: f.projectId, threadId: other.threadId, relayId: 'r1', text: '改' }), /不属于这个任务/)
})

test('the sending assistant can list, rewrite and withdraw its queued relay through the tool', async t => {
  const f = setup(t)
  relay(f, 'r1', '先停手')
  f.store.append(f.projectId, { type: 'session.bound', key: COORDINATOR, sessionId: 's-coordinator', generation: 1 })
  const definition = createTools({ defineTool: d => d, store: f.store, driver: f.driver, actions: f.actions }).find(item => item.definition.name === 'queued_messages').definition
  const exec = { agent: { id: 's-coordinator' }, callId: 'relay-tool-1' }
  const listed = await definition.execute({ action: 'list' }, exec)
  assert.match(listed, /r1/)
  assert.match(listed, /"kind":"relay"/)
  await definition.execute({ action: 'edit', message_id: 'r1', text: '改排' }, exec)
  assert.equal(f.store.get(f.projectId).threads.get(f.threadId).relays[0].text, '改排')
  await definition.execute({ action: 'remove', message_id: 'r1' }, exec)
  assert.equal(f.store.get(f.projectId).threads.get(f.threadId).relays.length, 0)
  assert.equal(f.store.unread(f.store.get(f.projectId), f.key).some(item => item.type === 'relay.sent'), false)
})