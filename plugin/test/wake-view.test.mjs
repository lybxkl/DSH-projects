import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProjectStore, COORDINATOR, MIRA, workerKey } from '../lib/store.js'
import { Actions } from '../lib/actions.js'
import { registerRoutes, WAKE_PATH, wakeItems } from '../lib/http.js'

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'mira-wake-view-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ProjectStore(join(root, 'data'), { warn() {} });store.load()
  const driver = { deliver() {}, readThrough: () => 0, queuedItems: () => [], editQueued() {}, removeQueued() {} }
  const actions = new Actions(store, driver)
  const { projectId } = actions.createProject({ name: '唤醒内容', instructions: '' })
  const { threadId } = actions.openThread(store.get(projectId), { title: '执行中', brief: '看唤醒内容', assignee: '工程师' })
  return { root, store, driver, actions, projectId, threadId, key: workerKey(threadId) }
}

function post(store, projectId, id, text, to, at, threadId = null) {
  return store.append(projectId, {
    type: 'message.posted', messageId: id, threadId, author: { kind: 'assistant', id: COORDINATOR },
    trust: 'relay', text, mentions: [], to, at,
  })
}

test('a wake opens to the items it actually announced, not what was already read', t => {
  const f = setup(t), base = Date.now() - 60_000
  const old = post(f.store, f.projectId, 'm_old', '早先读过的话', [COORDINATOR], base)
  f.store.append(f.projectId, { type: 'inbox.acked', key: COORDINATOR, cursor: old.seq, at: base + 100 })
  f.store.append(f.projectId, {
    type: 'relay.sent', relayId: 'r_new', from: { kind: 'assistant', id: 'engineer' },
    toThreadId: undefined, text: '这期先停手', cited: [], to: [COORDINATOR], at: base + 200,
  })
  const wakeAt = base + 300
  const result = wakeItems(f.store.get(f.projectId), { key: COORDINATOR, at: wakeAt })
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].kind, 'relay')
  assert.equal(result.items[0].who, '工程师')
  assert.equal(result.items[0].where, '项目对话')
  assert.equal(result.items[0].text, '这期先停手')
  assert.ok(!JSON.stringify(result.items).includes('早先读过的话'))
})

test('a task wake is scoped to that task and keeps edited or withdrawn state', async t => {
  const f = setup(t), base = Date.now() - 60_000
  const other = f.actions.openThread(f.store.get(f.projectId), { title: '另一个任务', brief: '不该出现', assignee: '工程师' })
  f.store.append(f.projectId, {
    type: 'relay.sent', relayId: 'r_task', from: { kind: 'assistant', id: COORDINATOR },
    toThreadId: f.threadId, text: '先做第一版', cited: [], to: [f.key], at: base + 100,
  })
  f.store.append(f.projectId, {
    type: 'relay.sent', relayId: 'r_other', from: { kind: 'assistant', id: COORDINATOR },
    toThreadId: other.threadId, text: '另一个任务的话', cited: [], to: [workerKey(other.threadId)], at: base + 200,
  })
  await f.actions.editRelay({ projectId: f.projectId, threadId: f.threadId, relayId: 'r_task', text: '先做第二版' })
  let result = wakeItems(f.store.get(f.projectId), { key: f.key, at: base + 300 })
  assert.deepEqual(result.items.map(item => item.text), ['先做第二版'])
  assert.equal(result.items[0].where, '转给任务「执行中」')
  assert.ok(result.items[0].editedAt > 0)
  await f.actions.removeRelay({ projectId: f.projectId, threadId: f.threadId, relayId: 'r_task' })
  result = wakeItems(f.store.get(f.projectId), { key: f.key, at: base + 300 })
  assert.equal(result.items.length, 1, 'a wake made before the withdrawal still lists what it announced')
  assert.equal(result.items[0].removed, true)
  assert.equal(result.items[0].text, '', 'the withdrawn body is not shown')
  assert.equal(wakeItems(f.store.get(f.projectId), { key: f.key, at: Date.now() + 1000 }).items.filter(item => item.kind === 'relay').length, 0, 'a later wake no longer includes the withdrawn relay')
})

test('a wake follows the current text of an edited message and drops one withdrawn before it was read', t => {
  const f = setup(t), base = Date.now() - 60_000
  const posted = post(f.store, f.projectId, 'm_changing', '原来的话', [COORDINATOR], base)
  f.store.append(f.projectId, { type: 'message.edited', messageId: 'm_changing', text: '改过的话', at: base + 10 })
  let result = wakeItems(f.store.get(f.projectId), { key: COORDINATOR, at: base + 20 })
  assert.deepEqual(result.items.map(item => [item.text, item.editedAt]), [['改过的话', base + 10]])
  f.store.append(f.projectId, { type: 'message.removed', messageId: 'm_changing', at: base + 30 })
  result = wakeItems(f.store.get(f.projectId), { key: COORDINATOR, at: base + 25 })
  assert.equal(result.items.length, 1, 'the wake that preceded the withdrawal still lists the item')
  assert.equal(result.items[0].removed, true)
  assert.equal(result.items[0].text, '')
  result = wakeItems(f.store.get(f.projectId), { key: COORDINATOR, at: base + 40 })
  assert.equal(result.items.length, 0, 'a wake made after the withdrawal does not include it')
  assert.equal(posted.seq > 0, true)
})

test('the owner route resolves a project by name and refuses a wake without a target', async t => {
  const f = setup(t), base = Date.now() - 60_000, routes = new Map()
  const dispose = registerRoutes({ connection: { fetch: { register(route) { routes.set(route.path, route);return () => {} } } } }, { store: f.store, driver: f.driver, actions: f.actions })
  t.after(dispose)
  post(f.store, f.projectId, 'm_chat', '群聊里的话', [COORDINATOR], base)
  const url = `http://localhost${WAKE_PATH}?project=${encodeURIComponent('唤醒内容')}&key=${COORDINATOR}&at=${base + 100}`
  const response = await routes.get(WAKE_PATH).fetch(new Request(url))
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.deepEqual(body.items.map(item => item.text), ['群聊里的话'])
  assert.equal(body.items[0].where, '项目对话')

  const missing = await routes.get(WAKE_PATH).fetch(new Request(`http://localhost${WAKE_PATH}?projectId=${f.projectId}&at=${base + 100}`))
  assert.equal(missing.status, 400)
  assert.match((await missing.json()).error, /不知道这次唤醒属于谁/)
  const undated = await routes.get(WAKE_PATH).fetch(new Request(`http://localhost${WAKE_PATH}?projectId=${f.projectId}&key=${COORDINATOR}`))
  assert.equal(undated.status, 400)
  assert.match((await undated.json()).error, /缺少唤醒时间/)
})

test('Mira\'s wake shows observable project events and skips her own words', t => {
  const f = setup(t), base = Date.now() - 60_000
  post(f.store, f.projectId, 'm_seen', '项目里发生的事', [MIRA], base)
  f.store.append(f.projectId, {
    type: 'message.posted', messageId: 'm_mira', threadId: null, author: { kind: 'assistant', id: MIRA },
    trust: 'relay', text: '她自己说的', mentions: [], to: [MIRA], at: base + 10,
  })
  f.store.append(f.projectId, { type: 'tool.called', key: COORDINATOR, tool: 'x', ok: true, at: base + 20 })
  const result = wakeItems(f.store.get(f.projectId), { key: MIRA, at: base + 30 })
  assert.deepEqual(result.items.map(item => item.text), ['项目里发生的事'])
})