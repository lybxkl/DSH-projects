import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Driver } from '../lib/driver.js'
import { ProjectStore } from '../lib/store.js'
import { Actions } from '../lib/actions.js'
import { createTools } from '../lib/tools.js'

const user = (id, text = id) => ({ id, source: { kind: 'user' }, content: [{ type: 'text', text }] })
const wake = id => ({ id, source: { kind: 'mira-projects' }, content: [{ type: 'text', text: id }] })
const imageUser = (id, text = id) => ({ id, source: { kind: 'user' }, content: [{ type: 'text', text }, { type: 'image' }] })

function queuedAgent(messages) {
  return {
    id: 's1', status: 'idle',
    inbox: {
      nextTurn: messages, nextStep: [],
      replace(id, next) { const at = this.nextTurn.findIndex(item => item.id === id);if (at < 0) return false;this.nextTurn[at] = next;return true },
      remove(id) { const at = this.nextTurn.findIndex(item => item.id === id);if (at < 0) return false;this.nextTurn.splice(at, 1);return true },
    },
  }
}

function setup(t, messages) {
  const root = mkdtempSync(join(tmpdir(), 'mira-queue-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ProjectStore(join(root, 'data'), { warn() {} });store.load()
  const projectId = store.createProject({ name: '排队', instructions: '' }).projectId
  const agent = queuedAgent(messages)
  const ctx = { agents: { get: id => id === 's1' ? agent : undefined }, logger: { warn() {} }, get: () => undefined }
  const driver = new Driver(ctx, store, content => ({ content }))
  driver.deliver = () => {} // the queue tests do not run wakes
  const actions = new Actions(store, driver)
  const opened = actions.openThread(store.get(projectId), { title: '执行中', brief: '排队测试', assignee: '工程师' })
  store.append(projectId, { type: 'session.bound', key: 'w:' + opened.threadId, sessionId: 's1', assignee: 'engineer', generation: 1 })
  return { root, store, projectId, threadId: opened.threadId, agent, driver, actions, ctx }
}

test('queuedItems lists only the owner messages still waiting, and marks media as not editable', t => {
  const f = setup(t, [user('a', '先停手'), wake('w'), imageUser('b', '配图')])
  assert.deepEqual(f.driver.queuedItems(f.projectId, 'w:' + f.threadId), [
    { id: 'a', text: '先停手', editable: true },
    { id: 'b', text: '配图', editable: false },
  ])
  assert.equal(f.driver.queued(f.projectId, 'w:' + f.threadId), 2)
})

test('editing a queued message changes its words in place and keeps its identity and source', t => {
  const f = setup(t, [user('a', '旧话')])
  assert.deepEqual(f.driver.editQueued(f.projectId, 'w:' + f.threadId, 'a', '新话'), { id: 'a', text: '新话' })
  assert.equal(f.agent.inbox.nextTurn[0].id, 'a')
  assert.deepEqual(f.agent.inbox.nextTurn[0].source, { kind: 'user' })
  assert.deepEqual(f.agent.inbox.nextTurn[0].content, [{ type: 'text', text: '新话' }])
  assert.equal(f.driver.queuedItems(f.projectId, 'w:' + f.threadId)[0].text, '新话')
})

test('a message with images is listed but cannot be edited, and a started message cannot be changed or removed', t => {
  const f = setup(t, [imageUser('a', '配图')])
  assert.throws(() => f.driver.editQueued(f.projectId, 'w:' + f.threadId, 'a', '只留文字'), /非文本内容/)
  f.agent.inbox.nextTurn = []
  assert.throws(() => f.driver.editQueued(f.projectId, 'w:' + f.threadId, 'a', '改'), /已经开始执行/)
  assert.throws(() => f.driver.removeQueued(f.projectId, 'w:' + f.threadId, 'a'), /已经开始执行/)
})

test('removing queued words drops them before DSH reads them', t => {
  const f = setup(t, [user('a', '不要了'), user('b', '另一条')])
  assert.deepEqual(f.driver.removeQueued(f.projectId, 'w:' + f.threadId, 'a'), { id: 'a' })
  assert.deepEqual(f.agent.inbox.nextTurn.map(item => item.id), ['b'])
})

test('removing a queued message retires the uploads DSH staged for its prompt', t => {
  const f = setup(t, [
    { id: 'a', source: { kind: 'user', rpcId: 'rpc-1' }, content: [{ type: 'text', text: '带图' }] },
    user('b', '没带文件'),
  ])
  const retired = []
  f.ctx.fileUploads = { retirePrompt: (agent, rpcId) => retired.push([agent.id, rpcId]) }
  f.driver.removeQueued(f.projectId, 'w:' + f.threadId, 'a')
  assert.deepEqual(retired, [['s1', 'rpc-1']])
  f.driver.removeQueued(f.projectId, 'w:' + f.threadId, 'b')
  assert.deepEqual(retired, [['s1', 'rpc-1']], 'a prompt without uploads retires nothing')
})

test('a failed upload cleanup does not undo the removal', t => {
  const f = setup(t, [{ id: 'a', source: { kind: 'user', rpcId: 'rpc-1' }, content: [{ type: 'text', text: '带图' }] }])
  f.ctx.fileUploads = { retirePrompt() { throw new Error('upload store gone') } }
  assert.doesNotThrow(() => f.driver.removeQueued(f.projectId, 'w:' + f.threadId, 'a'))
  assert.deepEqual(f.agent.inbox.nextTurn, [])
})

test('another runtime’s queue is not ours to read, edit or remove', t => {
  const f = setup(t, [user('a', '外部会话')])
  f.store.append(f.projectId, { type: 'session.bound', key: 'w:' + f.threadId, sessionId: 's1', runtime: 'codex', generation: 2 })
  assert.deepEqual(f.driver.queuedItems(f.projectId, 'w:' + f.threadId), [])
  assert.throws(() => f.driver.editQueued(f.projectId, 'w:' + f.threadId, 'a', '改'), /不是由 DSH 在跑/)
  assert.throws(() => f.driver.removeQueued(f.projectId, 'w:' + f.threadId, 'a'), /不是由 DSH 在跑/)
})

test('a task another runner took over no longer offers the old DSH queue', async t => {
  const f = setup(t, [user('a', '旧排队')])
  f.driver.external = { provider: (project, key) => key.startsWith('w:') ? project.threads.get(key.slice(2))?.runner ?? 'dsh' : 'dsh' }
  f.store.append(f.projectId, { type: 'thread.runner', threadId: f.threadId, provider: 'claude', from: 'dsh' })
  assert.deepEqual(f.driver.queuedItems(f.projectId, 'w:' + f.threadId), [])
  await assert.rejects(f.actions.editQueued({ projectId: f.projectId, threadId: f.threadId, messageId: 'a', text: '改' }), /不是由 DSH 在跑/)
})

test('editing and deleting a queued message keep the task record in step, across a reload', async t => {
  const f = setup(t, [user('n1', '原话')])
  const mirrored = f.actions.mirrorNativeMessage({ projectId: f.projectId, threadId: f.threadId, text: '原话', nativeId: 'n1' })
  await f.actions.editQueued({ projectId: f.projectId, threadId: f.threadId, messageId: 'n1', text: '改后' })
  const project = f.store.get(f.projectId), message = project.messages.get(mirrored.messageId)
  assert.equal(message.text, '改后')
  assert.ok(message.editedAt > 0)
  const loaded = new ProjectStore(join(f.root, 'data'), { warn() {} });loaded.load()
  assert.equal(loaded.get(f.projectId).messages.get(mirrored.messageId).text, '改后')
  await f.actions.removeQueued({ projectId: f.projectId, threadId: f.threadId, messageId: 'n1' })
  assert.equal(f.store.get(f.projectId).messages.has(mirrored.messageId), false)
  assert.equal(f.store.get(f.projectId).threads.get(f.threadId).messageIds.includes(mirrored.messageId), false)
  const after = new ProjectStore(join(f.root, 'data'), { warn() {} });after.load()
  assert.equal(after.get(f.projectId).messages.has(mirrored.messageId), false)
})

test('the project conversation queue uses the same edit and delete, and leaves the chat record clean', async t => {
  const root = mkdtempSync(join(tmpdir(), 'mira-queue-chat-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ProjectStore(join(root, 'data'), { warn() {} });store.load()
  const projectId = store.createProject({ name: '群聊', instructions: '' }).projectId
  const agent = queuedAgent([user('c1', '旧话')])
  const driver = new Driver({ agents: { get: id => id === 's1' ? agent : undefined }, logger: { warn() {} }, get: () => undefined }, store, content => ({ content }))
  driver.deliver = () => {}
  const actions = new Actions(store, driver)
  store.append(projectId, { type: 'session.bound', key: 'coordinator', sessionId: 's1', generation: 1 })
  const mirrored = actions.mirrorNativeChat({ projectId, text: '旧话', nativeId: 'c1' })
  await actions.editQueued({ projectId, messageId: 'c1', text: '新话' })
  assert.equal(store.get(projectId).messages.get(mirrored.messageId).text, '新话')
  await actions.removeQueued({ projectId, messageId: 'c1' })
  assert.equal(store.get(projectId).messages.has(mirrored.messageId), false)
  assert.equal(store.get(projectId).chat.includes(mirrored.messageId), false)
  const reloaded = new ProjectStore(join(root, 'data'), { warn() {} });reloaded.load()
  assert.equal(reloaded.get(projectId).messages.has(mirrored.messageId), false)
  assert.equal(reloaded.get(projectId).chat.includes(mirrored.messageId), false)
})

test('an edit made in DSH’s own queue reaches the record only when the words differ', t => {
  const f = setup(t, [user('n1', '原话')])
  const mirrored = f.actions.mirrorNativeMessage({ projectId: f.projectId, threadId: f.threadId, text: '原话', nativeId: 'n1' })
  assert.equal(f.actions.recordNativeEdit({ projectId: f.projectId, threadId: f.threadId, nativeId: 'n1', text: '原话' }), false)
  assert.equal(f.actions.recordNativeEdit({ projectId: f.projectId, threadId: f.threadId, nativeId: 'n1', text: '外面改的' }), true)
  assert.equal(f.store.get(f.projectId).messages.get(mirrored.messageId).text, '外面改的')
})

test('the executor can list, rewrite and withdraw its own queued words through a tool', async t => {
  const f = setup(t, [user('t1', '先停'), wake('w')])
  const definition = createTools({ defineTool: d => d, store: f.store, driver: f.driver, actions: f.actions }).find(item => item.definition.name === 'queued_messages').definition
  const exec = { agent: { id: 's1' }, callId: 'queue-tool-1' }
  const listed = await definition.execute({ action: 'list' }, exec)
  assert.match(listed, /t1/)
  assert.doesNotMatch(listed, /"w"/)
  await definition.execute({ action: 'edit', message_id: 't1', text: '改成：先做第一期' }, exec)
  assert.equal(f.agent.inbox.nextTurn[0].content[0].text, '改成：先做第一期')
  await definition.execute({ action: 'remove', message_id: 't1' }, exec)
  assert.deepEqual(f.agent.inbox.nextTurn.map(item => item.id), ['w'])
  await assert.rejects(definition.execute({ action: 'remove', message_id: 't1' }, exec), /不在队列里/)
  const withoutQueue = createTools({ defineTool: d => d, store: f.store, driver: {}, actions: {} })
  assert.equal(withoutQueue.some(item => item.definition.name === 'queued_messages'), false, 'a runtime without a live inbox does not offer the tool')
})