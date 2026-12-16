import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runInNewContext } from 'node:vm'
import { ProjectStore, workerKey } from '../lib/store.js'
import { Actions } from '../lib/actions.js'
import { Driver } from '../lib/driver.js'
import { wakeText } from '../lib/protocol.js'
import { hubWakeText } from '../lib/hub.js'
import { snapshot } from '../lib/http.js'

const CATALOG = { default: { provider: 'ds', model: 'flash' }, groups: [
  { id: 'ds', name: 'DeepSeek', models: [
    { id: 'flash', name: 'V4.1-Flash', reasoning: { efforts: [{ id: 'low', name: '快速' }, { id: 'high', name: '深入' }], defaultEffort: 'low' } },
    { id: 'pro', name: 'V4-Pro', reasoning: { efforts: [{ id: 'high', name: '深入' }, { id: 'max', name: '最大' }], defaultEffort: 'high' } }] },
  { id: 'anthropic', name: 'Anthropic', models: [{ id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }] }] }

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'mira-task-model-'))
  const store = new ProjectStore(root, { warn() {} }); store.load()
  const stub = { deliver() {}, status: () => 'idle', childrenOf: () => [], memberModel: () => null, async modelCatalog() { return CATALOG } }
  const actions = new Actions(store, stub)
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { projectId } = actions.createProject({ name: '试玩' })
  const project = store.get(projectId)
  const open = title => actions.openThread(project, { title, brief: '走一遍', assignee: '工程师' }).threadId
  return { root, store, actions, project, projectId, open }
}

test('a current DSH reads the catalog from modelController, not the removed session-controller method', async t => {
  const f = fixture(t)
  let asked = 0
  const driver = new Driver({
    logger: { warn() {} },
    get(name) { return name === 'modelController' ? { async catalog() { asked++; return CATALOG } } : undefined },
  }, f.store, c => c, { installModelSelection: () => () => {} })
  assert.deepEqual(await driver.modelCatalog(), CATALOG)
  assert.equal(asked, 1)
})

test('a failing modelController falls back to the older SessionController catalog', async t => {
  const f = fixture(t)
  const driver = new Driver({
    logger: { warn() {} },
    get(name) { return name === 'modelController' ? { async catalog() { throw new Error('settings controller unavailable') } } : undefined },
  }, f.store, c => c, { installModelSelection: () => () => {} })
  let asked = 0
  driver.controller = { async modelCatalog() { asked++; return CATALOG } }
  assert.deepEqual(await driver.modelCatalog(), CATALOG)
  assert.equal(asked, 1)
})

test('a task picks its own model from DSH\'s list; going back to default clears it, and the pick survives a restart', async t => {
  const f = fixture(t), threadId = f.open('写简介')
  const thread = () => f.project.threads.get(threadId)
  assert.equal(thread().modelSelection, null)
  const before = f.project.events.length
  assert.deepEqual((await f.actions.setTaskModel({ projectId: f.projectId, threadId, provider: 'anthropic', model: 'claude-opus-5-5' })).modelSelection, { provider: 'anthropic', model: 'claude-opus-5-5', reasoningEffort: null })
  const event = f.project.events.at(-1)
  assert.equal(f.project.events.length, before + 1)
  assert.equal(event.type, 'thread.model')
  assert.equal(event.to, undefined, 'picking a model wakes nobody')
  assert.deepEqual(thread().modelSelection, { provider: 'anthropic', model: 'claude-opus-5-5', reasoningEffort: null })
  // The same pick again is no new event.
  assert.equal((await f.actions.setTaskModel({ projectId: f.projectId, threadId, provider: 'anthropic', model: 'claude-opus-5-5' })).unchanged, true)
  assert.equal(f.project.events.length, before + 1)
  const replay = new ProjectStore(f.root, { warn() {} }); replay.load()
  assert.deepEqual(replay.get(f.projectId).threads.get(threadId).modelSelection, { provider: 'anthropic', model: 'claude-opus-5-5', reasoningEffort: null })
  await f.actions.setTaskModel({ projectId: f.projectId, threadId, model: 'default' })
  assert.equal(thread().modelSelection, null)
})

test('a model that is not in DSH\'s list, or no model at all, is refused and changes nothing', async t => {
  const f = fixture(t), threadId = f.open('写简介')
  const before = f.project.events.length
  await assert.rejects(f.actions.setTaskModel({ projectId: f.projectId, threadId, provider: 'anthropic', model: 'claude-made-up' }), /模型不可用/)
  await assert.rejects(f.actions.setTaskModel({ projectId: f.projectId, threadId, provider: 'nope', model: 'flash' }), /模型不可用/)
  await assert.rejects(f.actions.setTaskModel({ projectId: f.projectId, threadId, provider: '', model: '' }), /要选一个模型/)
  await assert.rejects(f.actions.setTaskModel({ projectId: f.projectId, threadId: 't_missing', provider: 'ds', model: 'pro' }), /没有这个任务/)
  assert.equal(f.project.events.length, before)
  assert.equal(f.project.threads.get(threadId).modelSelection, null)
})

test('a task can name an effort; a wrong one is refused and changes nothing', async t => {
  const f = fixture(t), threadId = f.open('写简介')
  const before = f.project.events.length
  assert.deepEqual((await f.actions.setTaskModel({ projectId: f.projectId, threadId, provider: 'ds', model: 'flash', reasoningEffort: 'high' })).modelSelection,
    { provider: 'ds', model: 'flash', reasoningEffort: 'high' })
  assert.equal(f.project.events.length, before + 1)
  assert.equal((await f.actions.setTaskModel({ projectId: f.projectId, threadId, provider: 'ds', model: 'flash', reasoningEffort: 'high' })).unchanged, true)
  assert.equal(f.project.events.length, before + 1)
  await assert.rejects(f.actions.setTaskModel({ projectId: f.projectId, threadId, provider: 'ds', model: 'flash', reasoningEffort: 'max' }), /没有「max」这一档/)
  await assert.rejects(f.actions.setTaskModel({ projectId: f.projectId, threadId, provider: 'anthropic', model: 'claude-opus-5-5', reasoningEffort: 'high' }), /不支持设置思考强度/)
  assert.equal(f.project.events.length, before + 1)
  const replay = new ProjectStore(f.root, { warn() {} });replay.load()
  assert.deepEqual(replay.get(f.projectId).threads.get(threadId).modelSelection, { provider: 'ds', model: 'flash', reasoningEffort: 'high' })
  // The model's own default is written out as null, which is different from an old selection that never named one.
  await f.actions.setTaskModel({ projectId: f.projectId, threadId, provider: 'ds', model: 'flash', reasoningEffort: null })
  assert.deepEqual(thread(f, threadId).modelSelection, { provider: 'ds', model: 'flash', reasoningEffort: null })
})

function thread(f, id = f.threadId) { return f.project.threads.get(id) }

test('an effort set on the member or task is applied; model default drops it, and the owner\'s own effort is never overwritten', async t => {
  const f = fixture(t), threadId = f.open('写简介'), executor = f.project.threads.get(threadId).assignee
  f.store.append(f.projectId, { type: 'member.model', memberId: executor, modelSelection: { provider: 'ds', model: 'flash', reasoningEffort: 'high' } })
  f.store.append(f.projectId, { type: 'session.bound', key: workerKey(threadId), sessionId: 's-4', assignee: executor })
  const state = { current: undefined, selected: [] }
  const agent = { id: 's-4', ctx: { on: () => () => {}, systemPrompt: { section() {} } }, session: { requestHeader: () => undefined },
    model: { select: value => { state.selected.push(value); state.current = { ...value } }, current: () => state.current } }
  const driver = new Driver({ logger: { warn() {} } }, f.store, c => c, { installModelSelection: () => () => {} })
  driver.registerScoped(agent)
  assert.deepEqual(state.selected, [{ provider: 'ds', model: 'flash', reasoningEffort: 'high' }])
  // The owner changes only the effort in the conversation: an explicit setting is not written back over it.
  state.current = { provider: 'ds', model: 'flash', reasoningEffort: 'low' }
  assert.equal(driver.applyConfiguredModel(agent), null)
  assert.equal(state.selected.length, 1)
  assert.equal(state.current.reasoningEffort, 'low')
  // A new setting that names the model default is a new instruction: the Session drops the effort.
  f.store.append(f.projectId, { type: 'member.model', memberId: executor, modelSelection: { provider: 'ds', model: 'flash', reasoningEffort: null } })
  assert.deepEqual(driver.applyConfiguredModel(agent), { provider: 'ds', model: 'flash' })
  assert.deepEqual(state.selected.at(-1), { provider: 'ds', model: 'flash' })
  // From then on the owner's effort pick is left alone again.
  state.current = { provider: 'ds', model: 'flash', reasoningEffort: 'low' }
  assert.equal(driver.applyConfiguredModel(agent), null)
  assert.equal(state.selected.length, 2)
})

test('an explicit model default resets an effort the owner picked, even when an old selection never named one', async t => {
  const f = fixture(t), threadId = f.open('写简介'), executor = f.project.threads.get(threadId).assignee
  f.store.append(f.projectId, { type: 'member.model', memberId: executor, modelSelection: { provider: 'ds', model: 'flash' } })
  f.store.append(f.projectId, { type: 'session.bound', key: workerKey(threadId), sessionId: 's-5', assignee: executor })
  const state = { current: undefined, selected: [] }
  const agent = { id: 's-5', ctx: { on: () => () => {}, systemPrompt: { section() {} } }, session: { requestHeader: () => undefined },
    model: { select: value => { state.selected.push(value); state.current = { ...value } }, current: () => state.current } }
  const driver = new Driver({ logger: { warn() {} } }, f.store, c => c, { installModelSelection: () => () => {} })
  driver.registerScoped(agent)
  assert.deepEqual(state.selected, [{ provider: 'ds', model: 'flash' }])
  // The owner picks an effort by hand, then a new setting says "model default": the Session is asked for the model alone.
  state.current = { provider: 'ds', model: 'flash', reasoningEffort: 'high' }
  f.store.append(f.projectId, { type: 'member.model', memberId: executor, modelSelection: { provider: 'ds', model: 'flash', reasoningEffort: null } })
  assert.deepEqual(driver.applyConfiguredModel(agent), { provider: 'ds', model: 'flash' })
  assert.deepEqual(state.selected.at(-1), { provider: 'ds', model: 'flash' })
  assert.equal(state.current.reasoningEffort, undefined)
  // It is not written again on the next turn.
  assert.deepEqual(driver.applyConfiguredModel(agent), { provider: 'ds', model: 'flash' })
  assert.equal(state.selected.length, 2)
})

test('a task session runs on the task\'s own pick, ahead of its member\'s model; other tasks keep the member\'s', async t => {
  const f = fixture(t), first = f.open('写简介'), second = f.open('改标题')
  const executor = f.project.threads.get(first).assignee
  f.store.append(f.projectId, { type: 'member.model', memberId: executor, modelSelection: { provider: 'ds', model: 'pro' } })
  const selections = {}
  const driver = new Driver({ logger: { warn() {} } }, f.store, c => c, { installModelSelection: (ctx, value) => { selections[ctx.id] = value } })
  for (const [threadId, sessionId] of [[first, 's-1'], [second, 's-2']]) {
    f.store.append(f.projectId, { type: 'session.bound', key: workerKey(threadId), sessionId, assignee: executor })
    const agent = { id: sessionId, ctx: { on: () => () => {}, systemPrompt: { section() {} } }, session: { requestHeader: () => undefined } }
    driver.installModelSelection = (_ctx, value) => { selections[sessionId] = value }
    driver.registerScoped(agent)
  }
  assert.deepEqual(selections['s-1'].current, { provider: 'ds', model: 'pro' })
  await f.actions.setTaskModel({ projectId: f.projectId, threadId: first, provider: 'anthropic', model: 'claude-opus-5-5' })
  assert.deepEqual(selections['s-1'].current, { provider: 'anthropic', model: 'claude-opus-5-5' })
  assert.deepEqual(selections['s-2'].current, { provider: 'ds', model: 'pro' })
  await f.actions.setTaskModel({ projectId: f.projectId, threadId: first, model: 'default' })
  assert.deepEqual(selections['s-1'].current, { provider: 'ds', model: 'pro' })
})

test('the configured model is recorded on the Session itself, so its first step runs on it; a task pick wins', async t => {
  const f = fixture(t), first = f.open('写简介'), second = f.open('改标题')
  const executor = f.project.threads.get(first).assignee
  f.store.append(f.projectId, { type: 'member.model', memberId: executor, modelSelection: { provider: 'ds', model: 'pro' } })
  const driver = new Driver({ logger: { warn() {} } }, f.store, c => c, { installModelSelection: () => () => {} })
  const open = (threadId, sessionId) => {
    f.store.append(f.projectId, { type: 'session.bound', key: workerKey(threadId), sessionId, assignee: executor })
    const selected = []
    const agent = { id: sessionId, ctx: { on: () => () => {}, systemPrompt: { section() {} } }, session: { requestHeader: () => undefined }, model: { select: value => selected.push(value) } }
    driver.registerScoped(agent)
    return { agent, selected }
  }
  const a = open(first, 's-1'), b = open(second, 's-2')
  assert.deepEqual(a.selected, [{ provider: 'ds', model: 'pro' }])
  assert.deepEqual(b.selected, [{ provider: 'ds', model: 'pro' }])
  // A later pick is recorded again on the live Session at its next turn; the task's own pick stays ahead of its
  // member's, and a task without one keeps the member's model.
  await f.actions.setTaskModel({ projectId: f.projectId, threadId: first, provider: 'anthropic', model: 'claude-opus-5-5' })
  assert.deepEqual(driver.applyConfiguredModel(a.agent), { provider: 'anthropic', model: 'claude-opus-5-5' })
  assert.deepEqual(a.selected.at(-1), { provider: 'anthropic', model: 'claude-opus-5-5' })
  assert.deepEqual(driver.applyConfiguredModel(b.agent), { provider: 'ds', model: 'pro' })
  // No model anywhere leaves the Session on its own; a host without the selection API is left alone, never crashed.
  await f.actions.setTaskModel({ projectId: f.projectId, threadId: first, model: 'default' })
  f.store.append(f.projectId, { type: 'member.model', memberId: executor, modelSelection: null })
  assert.equal(driver.applyConfiguredModel(a.agent), null)
  assert.equal(driver.applyConfiguredModel({ id: 's-1' }), null)
  assert.equal(driver.applyConfiguredModel({ id: 's-1', model: {} }), null)
})

let client
test('changing the model keeps the effort this conversation runs with; an effort-only pick is left alone', async t => {
  const f = fixture(t), threadId = f.open('写简介'), executor = f.project.threads.get(threadId).assignee
  f.store.append(f.projectId, { type: 'member.model', memberId: executor, modelSelection: { provider: 'ds', model: 'flash' } })
  f.store.append(f.projectId, { type: 'session.bound', key: workerKey(threadId), sessionId: 's-3', assignee: executor })
  const state = { current: { provider: 'ds', model: 'pro', reasoningEffort: 'high' }, selected: [] }
  const agent = { id: 's-3', ctx: { on: () => () => {}, systemPrompt: { section() {} } }, session: { requestHeader: () => undefined },
    model: { select: value => { state.selected.push(value); state.current = { ...value } }, current: () => state.current } }
  const driver = new Driver({ logger: { warn() {} } }, f.store, c => c, { installModelSelection: () => () => {} })
  driver.registerScoped(agent)
  assert.deepEqual(state.selected, [{ provider: 'ds', model: 'flash', reasoningEffort: 'high' }], 'the effort travels with the new model')
  // The owner changes only the effort: the plugin adopts it and leaves the Session alone.
  state.current = { provider: 'ds', model: 'flash', reasoningEffort: 'low' }
  assert.deepEqual(driver.applyConfiguredModel(agent), { provider: 'ds', model: 'flash', reasoningEffort: 'low' })
  assert.equal(state.selected.length, 1, 'the effort already runs there; nothing is written')
  assert.equal(state.current.reasoningEffort, 'low')
})
test('a model picked inside the conversation stays through later turns and restarts; a new setting applies again', async t => {
  const f = fixture(t), threadId = f.open('写简介'), executor = f.project.threads.get(threadId).assignee
  f.store.append(f.projectId, { type: 'member.model', memberId: executor, modelSelection: { provider: 'ds', model: 'pro' } })
  f.store.append(f.projectId, { type: 'session.bound', key: workerKey(threadId), sessionId: 's-1', assignee: executor })
  const state = { current: undefined, selected: [] }
  const agent = { id: 's-1', ctx: { on: () => () => {}, systemPrompt: { section() {} } }, session: { requestHeader: () => undefined },
    model: { select: value => { state.selected.push(value); state.current = { ...value } }, current: () => state.current } }
  const driver = new Driver({ logger: { warn() {} } }, f.store, c => c, { installModelSelection: () => () => {} })
  driver.registerScoped(agent)
  assert.deepEqual(state.selected, [{ provider: 'ds', model: 'pro' }], 'the first step runs on the configured model')
  // The owner changes the model inside this conversation; the host records it on the Session, not through the plugin.
  state.current = { provider: 'anthropic', model: 'claude-opus-5-5' }
  assert.equal(driver.applyConfiguredModel(agent), null)
  assert.deepEqual(state.current, { provider: 'anthropic', model: 'claude-opus-5-5' }, 'the pick is left alone')
  assert.equal(state.selected.length, 1, 'nothing is written over it')
  // The owner changes both the model and the effort; the old selection must not take the model back.
  state.current = { provider: 'anthropic', model: 'claude-opus-5-5', reasoningEffort: 'high' }
  assert.equal(driver.applyConfiguredModel(agent), null)
  assert.deepEqual(state.current, { provider: 'anthropic', model: 'claude-opus-5-5', reasoningEffort: 'high' })
  assert.equal(state.selected.length, 1)
  driver.applyConfiguredModel(agent)
  assert.deepEqual(state.current, { provider: 'anthropic', model: 'claude-opus-5-5', reasoningEffort: 'high' }, 'later turns keep it too')
  // After a restart the log still says which model the plugin had put there, so the pick is recognised again.
  const restarted = new Driver({ logger: { warn() {} } }, new ProjectStore(f.root, { warn() {} }), c => c, { installModelSelection: () => () => {} })
  restarted.store.load()
  assert.equal(restarted.applyConfiguredModel(agent), null)
  assert.deepEqual(state.current, { provider: 'anthropic', model: 'claude-opus-5-5', reasoningEffort: 'high' })
  // Changing the member's model is a new instruction: the conversation goes back to what the project says.
  f.store.append(f.projectId, { type: 'member.model', memberId: executor, modelSelection: { provider: 'ds', model: 'flash' } })
  const changed = new ProjectStore(f.root, { warn() {} })
  changed.load()
  const afterChange = new Driver({ logger: { warn() {} } }, changed, c => c, { installModelSelection: () => () => {} })
  assert.deepEqual(afterChange.applyConfiguredModel(agent), { provider: 'ds', model: 'flash', reasoningEffort: 'high' })
  assert.deepEqual(state.selected.at(-1), { provider: 'ds', model: 'flash', reasoningEffort: 'high' })
  assert.equal(state.selected.length, 2)
  // And from then on nothing is rewritten.
  assert.deepEqual(afterChange.applyConfiguredModel(agent), { provider: 'ds', model: 'flash', reasoningEffort: 'high' })
  assert.equal(state.selected.length, 2)
})
test('an old applied record that carries an inherited effort does not take back a model picked in the conversation', async t => {
  const f = fixture(t), threadId = f.open('写简介'), executor = f.project.threads.get(threadId).assignee
  f.store.append(f.projectId, { type: 'member.model', memberId: executor, modelSelection: { provider: 'ds', model: 'pro' } })
  f.store.append(f.projectId, { type: 'session.bound', key: workerKey(threadId), sessionId: 's-old', assignee: executor })
  f.store.append(f.projectId, { type: 'model.applied', key: workerKey(threadId), sessionId: 's-old', selection: { provider: 'ds', model: 'pro', reasoningEffort: 'low' } })
  const state = { current: { provider: 'anthropic', model: 'claude-opus-5-5', reasoningEffort: 'high' }, selected: [] }
  const agent = { id: 's-old', model: { select: value => { state.selected.push(value); state.current = { ...value } }, current: () => state.current } }
  const driver = new Driver({ logger: { warn() {} } }, f.store, c => c, { installModelSelection: () => () => {} })
  assert.equal(driver.applyConfiguredModel(agent), null)
  assert.equal(state.selected.length, 0)
  assert.deepEqual(state.current, { provider: 'anthropic', model: 'claude-opus-5-5', reasoningEffort: 'high' })
})
test('a legacy model change drops an inherited effort the new model does not offer', async t => {
  const f = fixture(t), threadId = f.open('写简介'), executor = f.project.threads.get(threadId).assignee
  f.store.append(f.projectId, { type: 'member.model', memberId: executor, modelSelection: { provider: 'ds', model: 'flash' } })
  f.store.append(f.projectId, { type: 'session.bound', key: workerKey(threadId), sessionId: 's-eff', assignee: executor })
  const state = { current: { provider: 'ds', model: 'pro', reasoningEffort: 'max' }, selected: [] }
  const agent = { id: 's-eff', model: { select: value => { state.selected.push(value); state.current = { ...value } }, current: () => state.current } }
  const driver = new Driver({ logger: { warn() {} } }, f.store, c => c, { installModelSelection: () => () => {} })
  driver.controller = { async modelCatalog() { return CATALOG } }
  await driver.modelCatalog()
  assert.deepEqual(driver.applyConfiguredModel(agent), { provider: 'ds', model: 'flash' })
  assert.deepEqual(state.selected, [{ provider: 'ds', model: 'flash' }])
})
test('a resumed session with no readable current selection still gets the configured model recorded', async t => {
  const f = fixture(t), threadId = f.open('写简介'), executor = f.project.threads.get(threadId).assignee
  f.store.append(f.projectId, { type: 'member.model', memberId: executor, modelSelection: { provider: 'ds', model: 'flash', reasoningEffort: 'high' } })
  f.store.append(f.projectId, { type: 'session.bound', key: workerKey(threadId), sessionId: 's-resume', assignee: executor })
  f.store.append(f.projectId, { type: 'model.applied', key: workerKey(threadId), sessionId: 's-resume', selection: { provider: 'ds', model: 'flash', reasoningEffort: 'high' } })
  const state = { current: undefined, selected: [] }
  const agent = { id: 's-resume', model: { select: value => { state.selected.push(value); state.current = { ...value } }, current: () => state.current } }
  const driver = new Driver({ logger: { warn() {} } }, f.store, c => c, { installModelSelection: () => () => {} })
  assert.deepEqual(driver.applyConfiguredModel(agent), { provider: 'ds', model: 'flash', reasoningEffort: 'high' })
  assert.deepEqual(state.selected, [{ provider: 'ds', model: 'flash', reasoningEffort: 'high' }])
})

test('a session that ran on another model before the setting existed still gets the configured one', async t => {
  const f = fixture(t), threadId = f.open('写简介'), executor = f.project.threads.get(threadId).assignee
  f.store.append(f.projectId, { type: 'member.model', memberId: executor, modelSelection: { provider: 'ds', model: 'pro' } })
  f.store.append(f.projectId, { type: 'session.bound', key: workerKey(threadId), sessionId: 's-2', assignee: executor })
  const selected = []
  const agent = { id: 's-2', ctx: { on: () => () => {}, systemPrompt: { section() {} } }, session: { requestHeader: () => undefined },
    model: { select: value => selected.push(value), current: () => ({ provider: 'ds', model: 'flash' }) } }
  const driver = new Driver({ logger: { warn() {} } }, f.store, c => c, { installModelSelection: () => () => {} })
  driver.registerScoped(agent)
  assert.deepEqual(selected, [{ provider: 'ds', model: 'pro' }], 'an unknown old selection is not mistaken for a choice')
  // That record keeps a later owner pick safe here too.
  const after = { id: 's-2', model: { select: value => selected.push(value), current: () => ({ provider: 'anthropic', model: 'claude-opus-5-5' }) } }
  assert.equal(driver.applyConfiguredModel(after), null)
  assert.equal(selected.length, 1)
})
runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
  window: { __ModuleLoader__: { load(definition) { client = definition.factory(() => ({})) } } },
})

test('a wake notice reads as one line for people: why, and what it counted, never the instructions', t => {
  const f = fixture(t), threadId = f.open('整理 hub 数据与记忆机制')
  const thread = f.project.threads.get(threadId)
  const opened = f.project.events.find(e => e.type === 'thread.opened' && e.threadId === threadId)
  const spawn = client.readWake(wakeText(f.project, workerKey(threadId), [opened], 'spawn'))
  assert.equal(spawn.title, '收到新任务')
  assert.equal(spawn.detail, '「整理 hub 数据与记忆机制」')
  assert.equal(spawn.icon, 'tasks')
  for (const word of ['inbox_read', '本轮', '<mira-wake']) assert.ok(!spawn.detail.includes(word), word)
  f.actions.ownerPost({ projectId: f.projectId, threadId, text: '再加一段' })
  const posted = f.project.events.findLast(e => e.type === 'message.posted')
  const message = client.readWake(wakeText(f.project, workerKey(threadId), [posted], 'message'))
  assert.equal(message.title, '有新消息')
  assert.equal(message.detail, `「${thread.title}」 你的消息`)
  // Mira's personal assistant and the morning request.
  assert.deepEqual({ ...client.readWake('<mira-wake project="总管" reason="conversation" unread="1">\n新动态 1 条：个人对话 1。现在是 9 点。\n先hub_inbox_read，再按问题hub_search。本轮必须以一次平台工具调用收尾。\n</mira-wake>') },
    { reason: 'conversation', title: '你发来消息', detail: '个人对话 1', icon: 'reply', project: '总管', request: '', owner: 1, said: '' })
  assert.equal(client.readWake('<mira-wake project="p" reason="owner" unread="0" request="morning">\n项目里有 0 条新动态：无。\n</mira-wake>').title, '早上整理')
  // An unknown reason still reads as something; anything that is not a Mira notice is left to the generic line.
  assert.equal(client.readWake('<mira-wake reason="later">\n</mira-wake>').title, '有新动态')
  assert.equal(client.readWake('please continue'), null)
  assert.equal(client.readWake(''), null)
})

test('a task is named by the model it is known to run on: its own pick first, never DSH\'s default standing in for an unseen session', () => {
  const name = (member, thread) => client.executorOf({ members: [member] }, { assignee: 'executor', ...thread }).name
  const executor = model => ({ id: 'executor', kind: 'assistant', role: 'worker', name: '执行者', model })
  // Only DSH's default is known (the session has not been seen since a restart): say DSH, not the default's name.
  assert.equal(name(executor({ provider: 'anthropic', model: 'claude-opus-5-5', source: 'default' }), {}), 'DSH')
  // The task's own pick, or what its session was seen running, wins over the member's.
  assert.equal(name(executor({ provider: 'ds', model: 'deepseek-flash', source: 'session' }), { modelSelection: { provider: 'anthropic', model: 'claude-opus-5-5' } }), 'Claude Opus 5.5')
  assert.equal(name(executor({ provider: 'anthropic', model: 'claude-opus-5-5', source: 'default' }), { model: { provider: 'ds', model: 'deepseek-flash' } }), 'DeepSeek Flash')
  // A model the member was seen running still names it, as before.
  assert.equal(name(executor({ provider: 'ds', model: 'deepseek-flash', source: 'session' }), {}), 'DeepSeek Flash')
})

test('the task list and the task card report a session\'s model only once it has been seen, plus the task\'s own pick', async t => {
  const f = fixture(t), threadId = f.open('写简介')
  const seen = new Map()
  const driver = { status: () => 'idle', childrenOf: () => [], memberModel: () => null, modelOf: id => seen.has(id) ? { ...seen.get(id), source: 'session' } : { provider: 'anthropic', model: 'claude-opus-5-5', source: 'default' } }
  const view = () => { const s = snapshot(f.store, driver, f.projectId); return [s.projects[0].threads.find(x => x.id === threadId), s.project.threads.find(x => x.id === threadId)] }
  for (const row of view()) assert.equal(row.model, null, 'no session yet')
  f.store.append(f.projectId, { type: 'session.bound', key: workerKey(threadId), sessionId: 's-1', assignee: f.project.threads.get(threadId).assignee })
  for (const row of view()) assert.equal(row.model, null, 'a session not seen since the restart is not given the default')
  seen.set('s-1', { provider: 'ds', model: 'flash' })
  for (const row of view()) assert.equal(JSON.stringify(row.model), JSON.stringify({ provider: 'ds', model: 'flash' }))
  await f.actions.setTaskModel({ projectId: f.projectId, threadId, provider: 'anthropic', model: 'claude-opus-5-5' })
  for (const row of view()) assert.equal(JSON.stringify(row.modelSelection), JSON.stringify({ provider: 'anthropic', model: 'claude-opus-5-5', reasoningEffort: null }))
})

test('a wake shows the owner\'s own words: the last messages it counts, the page\'s prefix dropped, their typed words kept', () => {
  const human = (id, at, text, typed) => ({ id, at, text, typed, author: { kind: 'human', id: 'owner' } })
  const list = [human('m1', 1000, '早上的话'), { id: 'a1', at: 1500, text: '助理的回复', author: { kind: 'assistant', id: 'mira' } },
    human('m2', 2000, '（我正在看「写简介」（试玩））现在到哪了？', '现在到哪了？'), human('m3', 3000, '（我正在看「试玩」项目）帮我验收'), { ...human('m3n', 2500, '在会话里直接打的字'), native: true }, human('m4', 90_000, '后来的话')]
  assert.deepEqual(client.wakeMessages(list, 3000, 2).map(m => m.text), ['现在到哪了？', '帮我验收'])
  assert.deepEqual(client.wakeMessages(list, 3000, 1).map(m => m.id), ['m3'], 'never a message from after the wake')
  assert.deepEqual(client.wakeMessages(list, 3000, 3).map(m => m.text), ['早上的话', '现在到哪了？', '帮我验收'], 'only the owner\'s messages, never the assistant\'s reply')
  assert.equal(client.wakeMessages(list, 3000, 0).length, 0)
  assert.equal(client.wakeMessages(undefined, 3000, 2).length, 0)
  // What a wake counts: the assistant's "个人对话 N", a task's lines flagged as the owner's.
  assert.equal(client.readWake('<mira-wake project="总管" reason="conversation" unread="2" request="evening">\n新动态 2 条：个人对话 1，整理请求 1。现在是 18 点。\n</mira-wake>').owner, 1)
  assert.equal(client.readWake('<mira-wake project="总管" reason="conversation" unread="2" request="evening">\n</mira-wake>').request, 'evening')
  assert.equal(client.readWake('<mira-wake project="试玩" reason="message" unread="3">\n- 线程「写简介」：2 条（用户）\n- 群聊：1 条（转达）\n</mira-wake>').owner, 2)
  // 2026-11-23: a relay notice says who sent it in the owner's words, never 群聊 or 转达.
  const relayed = client.readWake('<mira-wake project="试玩" reason="relay" unread="1">\n- 群聊：1 条（转达）\n</mira-wake>')
  assert.deepEqual([relayed.title, relayed.detail], ['收到消息', '项目助理 传话'])
  assert.equal(client.readWake('<mira-wake project="试玩" reason="relay" unread="1">\n- 线程「写简介」：1 条（转达）\n</mira-wake>').detail, '「写简介」 传话')
  assert.equal(client.readWake('<mira-wake project="试玩" reason="message" unread="1">\n- 群聊：1 条（用户）\n</mira-wake>').detail, '项目对话 你的消息')
})

test('a wake names the owner\'s own messages by id, so the page shows exactly those words and never a guess', t => {
  const f = fixture(t), threadId = f.open('写简介')
  const texts = list => [...list].map(m => m.text)
  f.actions.ownerPost({ projectId: f.projectId, threadId, text: '标题再短一点' })
  const posted = f.project.events.findLast(e => e.type === 'message.posted')
  const wake = client.readWake(wakeText(f.project, workerKey(threadId), [posted], 'message'))
  assert.equal(wake.said, posted.messageId)
  const timeline = [{ kind: 'message', id: 'old', at: 1, text: '更早的话', author: { kind: 'human' } }, { kind: 'message', id: posted.messageId, at: posted.at, text: '标题再短一点', author: { kind: 'human' } }]
  assert.deepEqual(texts(client.wakeMessages(timeline, Date.now(), 1, wake.said)), ['标题再短一点'])
  // The assistant's notice names them too; an assistant message or a system request is never named.
  const hubWake = hubWakeText({ projects: new Map() }, 'mira', [{ type: 'message.posted', messageId: 'm_ball', author: { kind: 'human' } }, { type: 'message.posted', messageId: 'm_bot', author: { kind: 'assistant' } }, { type: 'mira.requested', reason: 'evening' }], 'conversation')
  assert.equal(client.readWake(hubWake).said, 'm_ball')
  // Named ids win over time; without ids only the ten minutes before the wake count, so an old message is never picked.
  const human = (id, at, text) => ({ id, at, text, author: { kind: 'human' } })
  const list = [human('a', 0, '很早以前'), human('b', 30 * 60e3, '刚才'), human('c', 31 * 60e3, '刚刚')]
  assert.deepEqual(texts(client.wakeMessages(list, 31 * 60e3, 1, 'b')), ['刚才'])
  assert.deepEqual(texts(client.wakeMessages(list, 50 * 60e3, 2)), [], 'nothing within ten minutes: show nothing rather than guess')
  assert.deepEqual(texts(client.wakeMessages(list, 31 * 60e3, 3)), ['刚才', '刚刚'])
  assert.deepEqual(texts(client.wakeMessages(list, 31 * 60e3, 1, 'zzz')), [], 'an id that is gone shows nothing')
})

test('a wake brought by words typed straight into the session is recognised, so it is not shown twice', () => {
  const m = (id, at, native) => ({ id, at, text: 'x', native, author: { kind: 'human' } })
  const list = [m('n1', 60e3, true), m('b1', 120e3, false)]
  assert.equal(client.typedInSession(list, 70e3, 'n1'), true)
  assert.equal(client.typedInSession(list, 130e3, 'n1,b1'), false, 'one message from the ball means there is something to show')
  assert.equal(client.typedInSession(list, 130e3, 'gone'), false, 'an id that is gone is not assumed to be on screen')
  assert.equal(client.typedInSession(list, 70e3), true, 'without ids: a typed message within ten minutes before')
  assert.equal(client.typedInSession(list, 60e3 + 11 * 60e3), false)
})
