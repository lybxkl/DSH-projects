import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProjectStore } from '../lib/store.js'
import { Actions } from '../lib/actions.js'
import { ensureHub, HUB_ID, HubActions } from '../lib/hub.js'
import { createHubTools } from '../lib/hub-tools.js'
import { PersonalMira } from '../lib/personal.js'

let client
runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
  window: { __ModuleLoader__: { load(definition) { client = definition.factory(() => ({})) } } },
})

const CATALOG = { default: { provider: 'ds', model: 'flash' }, groups: [
  { id: 'ds', name: 'DeepSeek', models: [
    { id: 'flash', name: 'V4.1-Flash', reasoning: { efforts: [{ id: 'low', name: '快速' }, { id: 'high', name: '深入' }], defaultEffort: 'low' } },
    { id: 'pro', name: 'V4-Pro', reasoning: { efforts: [{ id: 'high', name: '深入' }, { id: 'max', name: '最大' }], defaultEffort: 'high' } }] },
  { id: 'anthropic', name: 'Anthropic', models: [{ id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }] }] }

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'mira-model-effort-')); t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ProjectStore(root, { warn() {} }); store.load()
  const hubStore = new ProjectStore(join(root, '_hub'), { warn() {} }); hubStore.load(); ensureHub(hubStore)
  const driver = { deliver() {}, status: () => 'idle', memberModel: () => null, turnOf: () => undefined, catalog: CATALOG, async modelCatalog() { return CATALOG } }
  const actions = new Actions(store, driver)
  const personal = new PersonalMira(hubStore, driver, store, actions)
  const { projectId: a } = actions.createProject({ name: '项目甲' })
  const { projectId: b } = actions.createProject({ name: '项目乙' })
  const projectA = store.get(a), projectB = store.get(b)
  return { root, store, hubStore, driver, actions, personal, a, b, projectA, projectB }
}

const member = (project, id) => project.members.find(m => m.id === id)

test('the page reads efforts from the catalog and never treats model default as a pending switch', () => {
  const groups = CATALOG.groups
  assert.deepEqual(client.modelEfforts(groups, { provider: 'ds', model: 'flash' }).map(e => e.id), ['low', 'high'])
  assert.equal(client.effortTag(groups, { provider: 'ds', model: 'flash', reasoningEffort: 'high' }), '（深入）')
  assert.equal(client.effortTag(groups, { provider: 'ds', model: 'flash', reasoningEffort: null }), '')
  assert.equal(client.modelKey({ provider: 'ds', model: 'flash', reasoningEffort: 'high' }), JSON.stringify({ provider: 'ds', model: 'flash' }))
  assert.equal(client.samePick({ provider: 'ds', model: 'flash', reasoningEffort: null }, { provider: 'ds', model: 'flash', reasoningEffort: 'low' }), true)
  assert.equal(client.samePick({ provider: 'ds', model: 'flash', reasoningEffort: 'high' }, { provider: 'ds', model: 'flash', reasoningEffort: 'low' }), false)
  assert.equal(client.modelListed(groups, { provider: 'ds', model: 'flash' }), true)
  assert.equal(client.modelListed(groups, { provider: 'ds', model: 'removed' }), false)
  assert.equal(client.modelListed(groups, null), false)
  assert.equal(client.sameStoredSelection({ provider: 'ds', model: 'flash' }, { provider: 'ds', model: 'flash' }), true)
  assert.equal(client.sameStoredSelection({ provider: 'ds', model: 'flash', reasoningEffort: null }, { provider: 'ds', model: 'flash' }), false)
  assert.equal(client.sameStoredSelection(null, null), true)
})

test('one assistant can be given a model and an effort; the model default is explicit and wrong efforts are refused', async t => {
  const f = setup(t)
  await f.personal.setModel({ provider: 'ds', model: 'pro', reasoningEffort: 'max' })
  assert.deepEqual(member(f.hubStore.get(HUB_ID), 'mira').modelSelection, { provider: 'ds', model: 'pro', reasoningEffort: 'max' })
  assert.equal((await f.personal.setModel({ provider: 'ds', model: 'pro', reasoningEffort: 'max' })).unchanged, true)
  await f.personal.setModel({ provider: 'ds', model: 'pro', reasoningEffort: null })
  assert.deepEqual(member(f.hubStore.get(HUB_ID), 'mira').modelSelection, { provider: 'ds', model: 'pro', reasoningEffort: null })
  await assert.rejects(f.personal.setModel({ provider: 'ds', model: 'pro', reasoningEffort: 'low' }), /没有「low」这一档/)
  await assert.rejects(f.personal.setModel({ provider: 'ds', model: 'missing' }), /模型不可用/)
  // A project assistant goes through the same check, and the page's model list carries the efforts.
  await f.personal.setModel({ projectId: f.a, member: 'coordinator', provider: 'ds', model: 'pro', reasoningEffort: 'high' })
  assert.deepEqual(member(f.projectA, 'coordinator').modelSelection, { provider: 'ds', model: 'pro', reasoningEffort: 'high' })
  const listed = await f.personal.models()
  assert.deepEqual(listed.groups.find(g => g.id === 'ds').models.find(m => m.id === 'flash').reasoning.efforts.map(e => e.id), ['low', 'high'])
})

test('Mira\'s bulk tool cites the owner\'s words and records what it did', async t => {
  const f = setup(t)
  const hubActions = new HubActions(f.hubStore, f.driver, f.store, f.actions)
  const tools = createHubTools({ defineTool: d => d, hubStore: f.hubStore, hubDriver: f.driver, hubActions, projects: f.store, projectDriver: f.driver, personal: f.personal })
  const tool = tools.find(t => t.definition.name === 'hub_set_all_models').definition
  f.hubStore.append(HUB_ID, { type: 'session.bound', key: 'mira', sessionId: 's-hub', assignee: 'mira' })
  const { messageId } = f.personal.post({ text: '套餐到期了，把所有助理换成 Flash 低强度', requestId: 'bulk-tool-001' })
  const result = JSON.parse(await tool.execute({ provider: 'ds', model: 'flash', reasoning_effort: 'low', user_message_id: messageId }, { agent: { id: 's-hub' } }))
  assert.equal(result.ok, true)
  assert.deepEqual(result.selection, { provider: 'ds', model: 'flash', reasoningEffort: 'low' })
  const wrote = [...f.hubStore.get(HUB_ID).events, ...f.store.get(f.a).events, ...f.store.get(f.b).events].filter(e => e.type === 'member.model')
  assert.ok(wrote.length > 0)
  for (const event of wrote) {
    assert.equal(event.by.kind, 'assistant')
    assert.equal(event.sourceMessageId, messageId)
  }
  const action = f.personal.snapshot().actions.at(-1)
  assert.equal(action.kind, 'model')
  assert.match(action.text, /把所有助理换成了 V4.1-Flash（快速）/)
  assert.equal(f.hubStore.get(HUB_ID).events.filter(e => e.type === 'tool.called' && e.tool === 'hub_set_all_models' && e.ok).length, 1)
})

test('one switch sets every assistant to the same model and effort, skips external runners, and can clear task picks', async t => {
  const f = setup(t)
  const executor = f.actions.executorOf(f.projectA)
  const { threadId } = f.actions.openThread(f.projectA, { title: '做一件事', brief: '走一遍', assignee: executor.name })
  await f.actions.setTaskModel({ projectId: f.a, threadId, provider: 'ds', model: 'pro', reasoningEffort: 'high' })
  f.store.append(f.b, { type: 'member.added', member: { id: 'claude-worker', kind: 'assistant', role: 'worker', name: '外部执行者', persona: '', modelSelection: null, runtimeSelection: { provider: 'claude', deviceId: 'local' }, active: true } })
  await f.personal.setModel({ provider: 'ds', model: 'flash', reasoningEffort: 'low' })
  const hubBefore = f.hubStore.get(HUB_ID).events.length, aBefore = f.projectA.events.length, bBefore = f.projectB.events.length
  const result = await f.personal.setAllModels({ provider: 'ds', model: 'flash', reasoningEffort: 'low', includeTasks: true })
  assert.equal(result.ok, true)
  assert.deepEqual(result.selection, { provider: 'ds', model: 'flash', reasoningEffort: 'low' })
  assert.equal(result.assistants.total, 13)
  assert.equal(result.assistants.updated, 11)
  assert.equal(result.assistants.unchanged, 1)
  assert.equal(result.assistants.skipped.length, 1)
  assert.equal(result.assistants.skipped[0].name, '外部执行者')
  assert.equal(result.tasks.cleared, 1)
  // Every write this switch makes carries the caller: Mira's tool cites the owner's message; the page is the owner.
  const bulkEvents = [...f.hubStore.get(HUB_ID).events.slice(hubBefore), ...f.projectA.events.slice(aBefore), ...f.projectB.events.slice(bBefore)]
    .filter(e => e.type === 'member.model' || e.type === 'thread.model')
  assert.ok(bulkEvents.length > 0)
  for (const event of bulkEvents) {
    assert.equal(event.by.kind, 'human')
    assert.equal(event.sourceMessageId, undefined)
  }
  const wanted = { provider: 'ds', model: 'flash', reasoningEffort: 'low' }
  for (const project of [f.projectA, f.projectB]) for (const assistant of project.members.filter(m => m.kind === 'assistant' && m.active !== false && m.id !== 'claude-worker')) assert.deepEqual(assistant.modelSelection, wanted, assistant.name)
  assert.deepEqual(member(f.projectA, executor.id).modelSelection, wanted)
  // A task opened after the switch creates an executor on the project assistant's model, not on DSH's old default.
  const fresh = f.actions.openThread(f.projectB, { title: '新任务', brief: '做一件事' })
  assert.deepEqual(member(f.projectB, f.projectB.threads.get(fresh.threadId).assignee).modelSelection, wanted)
  assert.equal(member(f.projectB, 'claude-worker').modelSelection, null, 'an external runner keeps its own model')
  assert.equal(f.projectA.threads.get(threadId).modelSelection, null, 'the task follows its executor again')
  // It is all on disk: a fresh store sees the same models and the cleared task.
  const replay = new ProjectStore(f.root, { warn() {} }); replay.load()
  const replayHub = new ProjectStore(join(f.root, '_hub'), { warn() {} }); replayHub.load()
  assert.deepEqual(member(replayHub.get(HUB_ID), 'mira').modelSelection, wanted)
  assert.deepEqual(member(replay.get(f.a), 'coordinator').modelSelection, wanted)
  assert.equal(replay.get(f.a).threads.get(threadId).modelSelection, null)
  // A bad model or effort changes nothing at all.
  const beforeA = f.projectA.events.length, beforeHub = f.hubStore.get(HUB_ID).events.length
  await assert.rejects(f.personal.setAllModels({ provider: 'ds', model: 'flash', reasoningEffort: 'max' }), /没有「max」这一档/)
  await assert.rejects(f.personal.setAllModels({ provider: 'ds', model: 'missing' }), /模型不可用/)
  assert.equal(f.projectA.events.length, beforeA)
  assert.equal(f.hubStore.get(HUB_ID).events.length, beforeHub)
})

test('a new executor does not inherit a coordinator model that is no longer in the catalog', async t => {
  const f = setup(t)
  f.store.append(f.a, { type: 'member.model', memberId: 'coordinator', modelSelection: { provider: 'gone', model: 'gone', reasoningEffort: 'max' } })
  const executor = f.actions.executorOf(f.store.get(f.a))
  assert.equal(executor.modelSelection, null)
})

test('a stale model left on an external runner does not block project settings, and that runner cannot be given a DSH model', async t => {
  const f = setup(t)
  f.store.append(f.a, { type: 'member.added', member: { id: 'claude-worker', kind: 'assistant', role: 'worker', name: '外部执行者', persona: '', modelSelection: { provider: 'gone', model: 'gone', reasoningEffort: 'max' }, runtimeSelection: { provider: 'claude', deviceId: 'local' }, active: true } })
  const project = f.store.get(f.a)
  const members = project.members.filter(m => m.kind === "assistant" && m.active !== false).map(m => ({ id: m.id, name: m.name, role: m.role, persona: m.persona ?? "", modelSelection: m.modelSelection ?? null, runtimeSelection: m.runtimeSelection ?? null }))
  await f.actions.configureProject({ projectId: f.a, expectedRevision: project.configRevision ?? 0, name: project.name, instructions: project.instructions, members })
  assert.ok(f.store.get(f.a).configRevision > 0)
  await assert.rejects(f.personal.setModel({ projectId: f.a, member: 'claude-worker', provider: 'ds', model: 'flash' }), /由它自己配置/)
})
test('a removed model left untouched does not block saving another project change, but changing it still validates', async t => {
  const f = setup(t)
  f.store.append(f.a, { type: 'member.model', memberId: 'coordinator', modelSelection: { provider: 'gone', model: 'gone', reasoningEffort: 'max' } })
  const project = f.store.get(f.a)
  const assistants = () => project.members.filter(m => m.kind === 'assistant' && m.active !== false).map(m => ({ id: m.id, name: m.name, role: m.role, persona: m.persona ?? '', modelSelection: m.modelSelection ?? null, runtimeSelection: m.runtimeSelection ?? null }))
  // The owner changes the engineer's model while the coordinator still carries a pick whose provider left DSH.
  const next = assistants().map(m => m.id === 'engineer' ? { ...m, modelSelection: { provider: 'ds', model: 'flash' } } : m)
  await f.actions.configureProject({ projectId: f.a, expectedRevision: project.configRevision ?? 0, name: project.name, instructions: '换了执行者的模型', members: next })
  const saved = f.store.get(f.a)
  assert.equal(saved.instructions, '换了执行者的模型')
  assert.deepEqual(member(saved, 'coordinator').modelSelection, { provider: 'gone', model: 'gone', reasoningEffort: 'max' })
  assert.deepEqual(member(saved, 'engineer').modelSelection, { provider: 'ds', model: 'flash' })
  // Changing the stale pick itself must fail with the normal unavailable-model error; nothing is written.
  const before = saved.seq
  await assert.rejects(f.actions.configureProject({ projectId: f.a, expectedRevision: saved.configRevision ?? 0, name: saved.name, instructions: '改了失效的模型', members: assistants().map(m => m.id === 'coordinator' ? { ...m, modelSelection: { provider: 'gone2', model: 'gone2' } } : m) }), /模型不可用/)
  assert.equal(f.store.get(f.a).seq, before)
  // Clearing the stale pick is a change and is allowed: it means "follow DSH's default".
  await f.actions.configureProject({ projectId: f.a, expectedRevision: saved.configRevision ?? 0, name: saved.name, instructions: '清掉失效模型', members: assistants().map(m => m.id === 'coordinator' ? { ...m, modelSelection: null } : m) })
  assert.equal(member(f.store.get(f.a), 'coordinator').modelSelection, null)
})

test('saving an opened settings snapshot does not roll back a model changed elsewhere', async t => {
  const f = setup(t)
  const before = f.store.get(f.a)
  const snapshot = before.members.filter(m => m.kind === 'assistant' && m.active !== false).map(m => ({ id: m.id, name: m.name, role: m.role, persona: m.persona ?? '', modelSelection: m.modelSelection ?? null, runtimeSelection: m.runtimeSelection ?? null }))
  // Another page changes the coordinator while this settings page is still open.
  f.store.append(f.a, { type: 'member.model', memberId: 'coordinator', modelSelection: { provider: 'ds', model: 'pro', reasoningEffort: 'high' } })
  // The settings page submits its old snapshot, omitting the model it did not touch.
  const payload = snapshot.map(({ modelSelection, ...member }) => member)
  await f.actions.configureProject({ projectId: f.a, expectedRevision: before.configRevision ?? 0, name: before.name, instructions: '只改说明', members: payload })
  assert.deepEqual(member(f.store.get(f.a), 'coordinator').modelSelection, { provider: 'ds', model: 'pro', reasoningEffort: 'high' })
  assert.equal(f.store.get(f.a).instructions, '只改说明')
})

test('an unchanged stale selection saves even while the catalog itself is unavailable', async t => {
  const f = setup(t)
  f.store.append(f.a, { type: 'member.model', memberId: 'coordinator', modelSelection: { provider: 'gone', model: 'gone', reasoningEffort: 'max' } })
  const project = f.store.get(f.a)
  const assistants = project.members.filter(m => m.kind === 'assistant' && m.active !== false).map(m => ({ id: m.id, name: m.name, role: m.role, persona: m.persona ?? '', modelSelection: m.modelSelection ?? null, runtimeSelection: m.runtimeSelection ?? null }))
  f.driver.modelCatalog = async () => { throw new Error('catalog down') }
  await f.actions.configureProject({ projectId: f.a, expectedRevision: project.configRevision ?? 0, name: project.name, instructions: '目录不可用时也能保存其它设置', members: assistants })
  assert.equal(f.store.get(f.a).instructions, '目录不可用时也能保存其它设置')
  assert.deepEqual(member(f.store.get(f.a), 'coordinator').modelSelection, { provider: 'gone', model: 'gone', reasoningEffort: 'max' })
})

test('switching an external runner back to DSH validates the stale model it ignored while external', async t => {
  const f = setup(t)
  f.store.append(f.a, { type: 'member.added', member: { id: 'claude-worker', kind: 'assistant', role: 'worker', name: '外部执行者', persona: '', modelSelection: { provider: 'gone', model: 'gone' }, runtimeSelection: { provider: 'claude', deviceId: 'local' }, active: true } })
  const project = f.store.get(f.a)
  const assistants = () => project.members.filter(m => m.kind === 'assistant' && m.active !== false).map(m => ({ id: m.id, name: m.name, role: m.role, persona: m.persona ?? '', modelSelection: m.modelSelection ?? null, runtimeSelection: m.runtimeSelection ?? null }))
  const switched = assistants().map(m => m.id === 'claude-worker' ? { ...m, runtimeSelection: null } : m)
  await assert.rejects(f.actions.configureProject({ projectId: f.a, expectedRevision: project.configRevision ?? 0, name: project.name, instructions: '切回 DSH', members: switched }), /模型不可用/)
  assert.deepEqual(member(f.store.get(f.a), 'claude-worker').runtimeSelection, { provider: 'claude', deviceId: 'local' })
  // Clearing the ignored stale model is the explicit recovery; then the switch sticks.
  const cleared = assistants().map(m => m.id === 'claude-worker' ? { ...m, runtimeSelection: null, modelSelection: null } : m)
  await f.actions.configureProject({ projectId: f.a, expectedRevision: f.store.get(f.a).configRevision ?? 0, name: project.name, instructions: '切回 DSH', members: cleared })
  assert.equal(member(f.store.get(f.a), 'claude-worker').runtimeSelection, null)
})