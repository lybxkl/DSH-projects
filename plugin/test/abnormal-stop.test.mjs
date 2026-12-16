import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runInNewContext } from 'node:vm'
import { ProjectStore, workerKey, COORDINATOR, MIRA } from '../lib/store.js'
import { Actions } from '../lib/actions.js'
import { Driver } from '../lib/driver.js'
import { ensureHub, HUB_ID } from '../lib/hub.js'
import { snapshot } from '../lib/http.js'
import { observeTurnEvent, activeStops, normalizeStopError } from '../lib/anomaly.js'

const quiet = { warn() {} }
const session = (id, provider = 'ds', model = 'flash') => ({ id, requestHeader: () => ({ config: { provider, model } }) })
const failedTurn = (message, { code = 'SERVER', status } = {}, turn = 3) => ({ type: 'turn/end', data: { turn, reason: { kind: 'error', error: { message, ...(code ? { code } : {}), ...(status !== undefined ? { status } : {}) } } } })
const ended = (kind, turn = 4) => ({ type: 'turn/end', data: { turn, reason: { kind } } })
const started = turn => ({ type: 'turn/start', data: { turn } })

function stubDriver(overrides = {}) {
  return { queuedItems: () => [], status: () => 'idle', childrenOf: () => [], descendantsOf: () => [], modelOf: () => null, memberModel: () => null, deliver() {},
    external: { available: () => ({}), modelMenus: () => ({}), provider: () => 'dsh' }, ...overrides }
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'mira-abnormal-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ProjectStore(root, quiet)
  store.load()
  const actions = new Actions(store, stubDriver())
  const { projectId } = actions.createProject({ name: '异常提醒' })
  const project = store.get(projectId)
  const { threadId } = actions.openThread(project, { title: '写一份报告', brief: '做完交付', cite_message_ids: [] })
  const taskKey = workerKey(threadId)
  const assignee = project.threads.get(threadId).assignee
  const bind = (key, sessionId) => store.append(projectId, { type: 'session.bound', key, sessionId, assignee })
  bind(COORDINATOR, 'coord-1')
  bind(taskKey, 'task-1')
  const hubStore = new ProjectStore(join(root, '_hub'), quiet)
  hubStore.load()
  ensureHub(hubStore)
  const hub = hubStore.get(HUB_ID)
  hubStore.append(HUB_ID, { type: 'session.bound', key: MIRA, sessionId: 'mira-1', assignee: MIRA })
  const read = (current = store) => snapshot(current, stubDriver(), current === store ? projectId : undefined, hubStore, undefined, new Map(), {})
  return { root, store, actions, projectId, project, threadId, taskKey, assignee, bind, hubStore, hub, read }
}

test('a model request failure is saved on the project log, survives a reload, and marks the project and its recent task', t => {
  const f = fixture(t)
  const before = f.read()
  const projectUpdatedAt = f.project.updatedAt
  assert.equal(before.projects.find(p => p.id === f.projectId).abnormal, null)
  assert.equal(before.personalAbnormal, null)
  observeTurnEvent(f.store, session('task-1', 'volcengine', 'flash'), failedTurn('429 quota exceeded', { code: 'RATE_LIMIT', status: 429 }), quiet)
  const held = f.project.abnormal.get(f.taskKey)
  assert.equal(held.sessionId, 'task-1')
  assert.equal(held.source, 'model')
  assert.equal(held.error.code, 'RATE_LIMIT')
  assert.equal(held.error.status, 429)
  assert.deepEqual(held.model, { provider: 'volcengine', model: 'flash' })
  assert.equal(held.turn, 3)
  // The failed task moves up in 最近 instead of hiding below older successes; the project order itself stays put.
  assert.equal(f.project.threads.get(f.threadId).updatedAt, held.at)
  assert.equal(f.project.updatedAt, projectUpdatedAt)
  const view = f.read()
  const summary = view.projects.find(p => p.id === f.projectId)
  assert.equal(summary.abnormal.count, 1)
  assert.equal(summary.abnormal.error.message, '429 quota exceeded')
  assert.equal(summary.abnormal.error.code, 'RATE_LIMIT')
  assert.equal(summary.abnormal.error.status, 429)
  assert.equal(summary.threads.find(t => t.id === f.threadId).abnormal.error.message, '429 quota exceeded')
  assert.equal(view.project.threads.find(t => t.id === f.threadId).abnormal.error.message, '429 quota exceeded')
  assert.equal(view.project.coordinator.abnormal, null)
  // The page reads the same alert after a fresh Host process replays events.jsonl.
  const reloaded = new ProjectStore(f.root, quiet)
  reloaded.load()
  const restarted = snapshot(reloaded, stubDriver(), f.projectId, f.hubStore, undefined, new Map(), {})
  assert.equal(restarted.projects.find(p => p.id === f.projectId).abnormal.error.message, '429 quota exceeded')
  assert.equal(restarted.project.threads.find(t => t.id === f.threadId).abnormal.error.message, '429 quota exceeded')
})

test('a later turn start or a normal turn end clears the alert; cancellation and other endings are not failures', t => {
  const f = fixture(t)
  observeTurnEvent(f.store, session('task-1'), failedTurn('first failure'), quiet)
  assert.equal(f.project.abnormal.size, 1)
  observeTurnEvent(f.store, session('task-1'), started(4), quiet)
  assert.equal(f.project.abnormal.size, 0, 'a restarted turn is no longer stopped')
  assert.equal(f.read().projects.find(p => p.id === f.projectId).abnormal, null)
  observeTurnEvent(f.store, session('task-1'), failedTurn('second failure'), quiet)
  assert.equal(f.project.abnormal.size, 1)
  observeTurnEvent(f.store, session('task-1'), ended('completed', 5), quiet)
  assert.equal(f.project.abnormal.size, 0, 'a completed turn after a missed start also clears it')
  for (const kind of ['completed', 'aborted', 'blocked', 'interrupted', 'max-tokens', 'forked']) {
    observeTurnEvent(f.store, session('task-1'), ended(kind), quiet)
    assert.equal(f.project.abnormal.size, 0, kind + ' is not an abnormal stop')
  }
  // The driver still records its own turn.ended after a DSH error; it must not wipe the model-turn alert.
  observeTurnEvent(f.store, session('task-1'), failedTurn('still down'), quiet)
  f.store.append(f.projectId, { type: 'turn.ended', key: f.taskKey, sessionId: 'task-1', silent: false, nudged: true })
  assert.equal(f.project.abnormal.get(f.taskKey).error.message, 'still down')
  // Explicit recovery event from another session id does not clear this session's alert.
  f.store.append(f.projectId, { type: 'turn.recovered', key: f.taskKey, sessionId: 'someone-else' })
  assert.equal(f.project.abnormal.size, 1)
})

test('a project assistant stop marks the project without marking a task; a replaced Session takes no old alert', t => {
  const f = fixture(t)
  observeTurnEvent(f.store, session('coord-1'), failedTurn('no adapter registered for provider "opencode"', { code: 'NO_ADAPTER' }), quiet)
  const view = f.read()
  const summary = view.projects.find(p => p.id === f.projectId)
  assert.equal(summary.abnormal.count, 1)
  assert.equal(summary.abnormal.error.code, 'NO_ADAPTER')
  assert.equal(summary.threads.find(t => t.id === f.threadId).abnormal, null)
  assert.equal(view.project.coordinator.abnormal.error.message, 'no adapter registered for provider "opencode"')
  assert.equal(view.project.threads.find(t => t.id === f.threadId).abnormal, null)
  observeTurnEvent(f.store, session('coord-1'), started(5), quiet)
  // A task failure is then replaced by a new binding: the warning belongs to the old Session, not the new one.
  observeTurnEvent(f.store, session('task-1'), failedTurn('old task failed'), quiet)
  assert.ok(f.project.abnormal.has(f.taskKey))
  f.bind(f.taskKey, 'task-2')
  assert.equal(f.project.abnormal.has(f.taskKey), false)
  observeTurnEvent(f.store, session('task-1'), failedTurn('late error from the retired Session'), quiet)
  assert.equal(f.project.abnormal.has(f.taskKey), false)
  observeTurnEvent(f.store, session('task-2'), failedTurn('new task failed'), quiet)
  assert.equal(f.project.abnormal.get(f.taskKey).sessionId, 'task-2')
})

test('an alert stays with the binding that owns the Session: rebinding it to another project clears the old project marker', t => {
  const f = fixture(t)
  observeTurnEvent(f.store, session('coord-1'), failedTurn('coordinator hit the limit'), quiet)
  assert.ok(f.project.abnormal.has(COORDINATOR))
  const { projectId: otherId } = f.actions.createProject({ name: '另一个项目' })
  const other = f.store.get(otherId)
  // Both projects have a coordinator key; the same DSH Session must still have one owner.
  f.store.append(otherId, { type: 'session.bound', key: COORDINATOR, sessionId: 'coord-1', assignee: 'coordinator' })
  assert.equal(f.store.bySession('coord-1').projectId, otherId)
  assert.equal(f.project.abnormal.has(COORDINATOR), false)
  assert.equal(f.read().project.coordinator.abnormal, null)
  observeTurnEvent(f.store, session('coord-1'), failedTurn('now owned by the other project'), quiet)
  assert.equal(other.abnormal.get(COORDINATOR).error.message, 'now owned by the other project')
  assert.equal(f.project.abnormal.has(COORDINATOR), false, 'errors of the moved Session do not reappear on its old project')
  observeTurnEvent(f.store, session('coord-1'), started(9), quiet)
  assert.equal(other.abnormal.has(COORDINATOR), false)
})

test('several stopped sessions aggregate in the project, and recovering one leaves the others marked', async t => {
  const f = fixture(t)
  observeTurnEvent(f.store, session('task-1'), failedTurn('task limit'), quiet)
  await new Promise(resolve => setTimeout(resolve, 5))
  observeTurnEvent(f.store, session('coord-1'), failedTurn('coordinator limit'), quiet)
  let summary = f.read().projects.find(p => p.id === f.projectId)
  assert.equal(summary.abnormal.count, 2)
  assert.equal(summary.abnormal.error.message, 'coordinator limit', 'the newest stop is the headline')
  assert.equal(summary.threads.find(t => t.id === f.threadId).abnormal.error.message, 'task limit', 'each task keeps its own error')
  observeTurnEvent(f.store, session('task-1'), started(5), quiet)
  summary = f.read().projects.find(p => p.id === f.projectId)
  assert.equal(summary.abnormal.count, 1)
  assert.equal(summary.abnormal.error.message, 'coordinator limit')
  assert.equal(summary.threads.find(t => t.id === f.threadId).abnormal, null)
  observeTurnEvent(f.store, session('coord-1'), ended('completed', 6), quiet)
  assert.equal(f.read().projects.find(p => p.id === f.projectId).abnormal, null)
})

test('finished and archived tasks are not announced as stopped; reopening shows the still-recorded failure', t => {
  const f = fixture(t)
  observeTurnEvent(f.store, session('task-1'), failedTurn('task hit the quota'), quiet)
  f.store.append(f.projectId, { type: 'thread.updated', threadId: f.threadId, by: { kind: 'human', id: 'owner' }, patch: { state: 'done' } })
  let view = f.read()
  assert.equal(view.projects.find(p => p.id === f.projectId).abnormal, null)
  assert.equal(view.project.threads.find(t => t.id === f.threadId).abnormal, null)
  f.store.append(f.projectId, { type: 'thread.updated', threadId: f.threadId, by: { kind: 'human', id: 'owner' }, patch: { state: 'working' } })
  view = f.read()
  assert.equal(view.projects.find(p => p.id === f.projectId).abnormal.count, 1)
  assert.equal(view.project.threads.find(t => t.id === f.threadId).abnormal.error.message, 'task hit the quota')
  f.store.append(f.projectId, { type: 'thread.updated', threadId: f.threadId, by: { kind: 'human', id: 'owner' }, patch: { resolved: true } })
  assert.equal(f.read().projects.find(p => p.id === f.projectId).abnormal, null)
})

test('the personal assistant is marked on the state view from the hub store, and clears when its Session resumes', t => {
  const f = fixture(t)
  observeTurnEvent(f.hubStore, session('mira-1', 'ds', 'flash'), failedTurn('503 upstream reset', { code: 'SERVER', status: 503 }), quiet)
  assert.equal(f.hub.abnormal.get(MIRA).error.message, '503 upstream reset')
  const view = f.read()
  assert.equal(view.personalAbnormal.count, 1)
  assert.equal(view.personalAbnormal.error.message, '503 upstream reset')
  assert.equal(view.personalAbnormal.error.status, 503)
  assert.equal(view.projects.some(p => p.id === HUB_ID), false, 'the hub is not duplicated among projects')
  const hubReloaded = new ProjectStore(join(f.root, '_hub'), quiet)
  hubReloaded.load()
  const restarted = snapshot(f.store, stubDriver(), undefined, hubReloaded, undefined, new Map(), {})
  assert.equal(restarted.personalAbnormal.error.message, '503 upstream reset')
  observeTurnEvent(f.hubStore, session('mira-1'), started(8), quiet)
  assert.equal(f.read().personalAbnormal, null)
})

test('a wake failure is abnormal too, but a completed round clears only wake failures not model-turn stops', t => {
  const f = fixture(t)
  f.store.append(f.projectId, { type: 'turn.failed', key: f.taskKey, error: 'could not start agent' })
  assert.equal(f.project.abnormal.get(f.taskKey).source, 'wake')
  assert.equal(f.read().projects.find(p => p.id === f.projectId).abnormal.error.message, 'could not start agent')
  f.store.append(f.projectId, { type: 'turn.ended', key: f.taskKey, sessionId: 'task-1', silent: false, nudged: false })
  assert.equal(f.project.abnormal.has(f.taskKey), false)
  observeTurnEvent(f.store, session('task-1'), failedTurn('model failed again'), quiet)
  f.store.append(f.projectId, { type: 'turn.ended', key: f.taskKey, sessionId: 'task-1', silent: false, nudged: false })
  assert.equal(f.project.abnormal.get(f.taskKey).source, 'model')
  assert.equal(f.read().projects.find(p => p.id === f.projectId).abnormal.error.message, 'model failed again')
})

test('a model switch that throws is recorded once and cleared by the next turn start', t => {
  const f = fixture(t)
  f.store.append(f.projectId, { type: 'thread.model', threadId: f.threadId, modelSelection: { provider: 'ds', model: 'pro' }, by: { kind: 'human', id: 'owner' } })
  const state = { current: undefined }
  const agent = { id: 'task-1', ctx: { on: () => () => {}, systemPrompt: { section() {} } }, session: { requestHeader: () => undefined },
    model: { current: () => state.current, select: () => { throw new Error('reasoning effort not supported by this model') } } }
  const logs = []
  const driver = new Driver({ logger: { warn: (...args) => logs.push(args) } }, f.store, c => c, { installModelSelection: () => () => {} })
  assert.equal(driver.applyConfiguredModel(agent), null, 'a failed switch leaves the Session on its current model')
  const held = f.project.abnormal.get(f.taskKey)
  assert.equal(held.source, 'model-switch')
  assert.equal(held.sessionId, 'task-1')
  assert.match(held.error.message, /reasoning effort not supported/)
  const events = f.project.events.filter(e => e.type === 'turn.abnormal').length
  assert.equal(events, 1)
  driver.applyConfiguredModel(agent)
  assert.equal(f.project.events.filter(e => e.type === 'turn.abnormal').length, 1, 'the same unresolved switch failure is not appended twice')
  assert.ok(logs.length >= 1)
  assert.equal(f.read().projects.find(p => p.id === f.projectId).abnormal.error.message, held.error.message)
  observeTurnEvent(f.store, session('task-1'), started(6), quiet)
  assert.equal(f.project.abnormal.has(f.taskKey), false)
})

test('stop errors are normalized, bounded and readable for strings, Errors and serialized LlmFailures', () => {
  assert.deepEqual(normalizeStopError({ message: '  bad\n gateway  ', code: 'SERVER', status: 502, requestId: 'secret' }), { message: 'bad gateway', code: 'SERVER', status: 502 })
  const error = new Error('outer message')
  error.failure = { message: 'quota exceeded', code: 'QUOTA', status: 429 }
  assert.deepEqual(normalizeStopError(error), { message: 'quota exceeded', code: 'QUOTA', status: 429 })
  assert.equal(normalizeStopError('plain failure').message, 'plain failure')
  assert.deepEqual(normalizeStopError(null), { message: '未知错误' })
  assert.equal(normalizeStopError({ message: 'x'.repeat(2000), code: 'C'.repeat(200) }).message.length, 600)
  assert.equal(normalizeStopError({ message: 'x'.repeat(2000), code: 'C'.repeat(200) }).code.length, 80)
})

test('the sidebar titles an abnormal stop with its real reason and keeps the count for aggregates', () => {
  let client
  runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load(definition) { client = definition.factory(() => ({})) } } },
    document: { baseURI: 'https://dsh.test/app/' }, URL,
  })
  assert.equal(client.abnormalTitle({ error: { message: '429 quota exceeded' } }), '异常停止：429 quota exceeded')
  assert.equal(client.abnormalTitle({ count: 3, error: { message: 'gateway down' } }), '3 个会话异常停止：gateway down')
  assert.equal(client.abnormalMessage({ error: {} }), '未知错误')
  assert.equal(client.abnormalTitle(null), '')
})
