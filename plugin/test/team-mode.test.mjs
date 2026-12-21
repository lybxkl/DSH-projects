import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { ProjectStore, workerKey } from '../lib/store.js'
import { Actions } from '../lib/actions.js'
import { Driver } from '../lib/driver.js'
import { ensureHub, HUB_ID, HubActions, hubRolePrompt } from '../lib/hub.js'
import { createHubTools } from '../lib/hub-tools.js'
import { PersonalMira, restrictPersonalAgent } from '../lib/personal.js'
import { normalizeMembers } from '../lib/members.js'
import { snapshot, registerRoutes, ACTION_PATH } from '../lib/http.js'
import { wakeText } from '../lib/protocol.js'

let client
runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
  window: { __ModuleLoader__: { load(definition) { client = definition.factory(() => ({})) } } },
})

const CATALOG = { default: { provider: 'ds', model: 'flash' }, groups: [{ id: 'ds', name: 'DeepSeek', models: [{ id: 'flash', name: 'V4.1-Flash' }] }] }

function fixture(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mira-team-mode-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ProjectStore(root, { warn() {} }); store.load()
  const hubStore = new ProjectStore(join(root, '_hub'), { warn() {} }); hubStore.load(); ensureHub(hubStore)
  const calls = [], warnings = []
  const service = options.service === false ? undefined : {
    state: new Map(),
    isEnabled(agent) { return this.state.get(agent.id) === true },
    async setEnabled(agent, enabled) {
      if (options.fail) throw new Error('TEAM_STATE_CORRUPT')
      calls.push([agent.id, enabled]); this.state.set(agent.id, enabled)
    },
  }
  const ctx = {
    logger: { warn: (...args) => warnings.push(args) },
    get(name) { return name === 'agentTeams' ? service : undefined },
  }
  const driver = { deliver() {}, status: () => 'idle', memberModel: () => null, turnOf: () => undefined, catalog: CATALOG, async modelCatalog() { return CATALOG } }
  const actions = new Actions(store, driver)
  const personal = new PersonalMira(hubStore, driver, store, actions)
  const { projectId } = actions.createProject({ name: '团队协作' })
  const project = store.get(projectId)
  const open = title => actions.openThread(project, { title, brief: '走一遍', assignee: '工程师' }).threadId
  return { root, store, hubStore, service, calls, warnings, ctx, driver, actions, personal, projectId, project, open }
}

test('a member or task team pick is durable, survives a replay, and never touches the config revision', t => {
  const f = fixture(t)
  const threadId = f.open('查日志'), before = f.project.configRevision
  f.store.append(f.projectId, { type: 'member.team', memberId: 'engineer', enabled: true, by: { kind: 'human', id: 'owner' } })
  f.store.append(f.projectId, { type: 'thread.team', threadId, enabled: false, by: { kind: 'human', id: 'owner' } })
  assert.equal(f.project.members.find(m => m.id === 'engineer').teamEnabled, true)
  assert.equal(f.project.threads.get(threadId).teamEnabled, false)
  assert.equal(f.project.configRevision, before, 'a team pick is not a config change')
  const replay = new ProjectStore(f.root, { warn() {} }); replay.load()
  const again = replay.get(f.projectId)
  assert.equal(again.members.find(m => m.id === 'engineer').teamEnabled, true)
  assert.equal(again.threads.get(threadId).teamEnabled, false)
  assert.equal(again.threads.get(threadId).taskRevision, again.events.filter(e => e.type === 'thread.team').at(-1).seq, 'the task revision moves so an old page cannot overwrite it')
})

test('a new task follows its executor until it is given its own pick', t => {
  const f = fixture(t), threadId = f.open('写简介')
  assert.equal(f.project.threads.get(threadId).teamEnabled, null)
  f.store.append(f.projectId, { type: 'thread.team', threadId, enabled: true })
  f.store.append(f.projectId, { type: 'thread.team', threadId, enabled: null })
  assert.equal(f.project.threads.get(threadId).teamEnabled, null)
})

test('the settings page cannot invent a team value for a member', () => {
  const previous = [{ id: 'coordinator', kind: 'assistant', role: 'coordinator', name: '协调员', persona: 'a', active: true },
    { id: 'mira', kind: 'assistant', role: 'memory', name: '记忆助理', persona: 'b', active: true },
    { id: 'engineer', kind: 'assistant', role: 'worker', name: '工程师', persona: 'c', active: true, teamEnabled: true }]
  const base = previous.map(({ active, kind, ...rest }) => rest)
  const kept = normalizeMembers(base, previous).find(m => m.id === 'engineer')
  assert.equal(kept.teamEnabled, true, 'an omitted field keeps the stored pick')
  const changed = normalizeMembers(base.map(m => m.id === 'engineer' ? { ...m, teamEnabled: false } : m), previous).find(m => m.id === 'engineer')
  assert.equal(changed.teamEnabled, false)
  assert.throws(() => normalizeMembers(base.map(m => m.id === 'engineer' ? { ...m, teamEnabled: 'yes' } : m), previous), /开启、关闭或跟随默认/)
})

test('a task team pick needs the host service, is idempotent, and an unset pick follows the executor', async t => {
  const f = fixture(t), threadId = f.open('核对派发')
  f.driver.teamAvailable = () => true
  assert.equal((await f.actions.setTaskTeam({ projectId: f.projectId, threadId, enabled: true })).teamEnabled, true)
  assert.equal(f.project.threads.get(threadId).teamEnabled, true)
  assert.equal((await f.actions.setTaskTeam({ projectId: f.projectId, threadId, enabled: true })).unchanged, true)
  await assert.rejects(f.actions.setTaskTeam({ projectId: f.projectId, threadId, enabled: 'on' }), /开启、关闭或跟随执行者/)
  assert.equal((await f.actions.setTaskTeam({ projectId: f.projectId, threadId, enabled: null })).teamEnabled, null)
  assert.equal(f.project.threads.get(threadId).teamEnabled, null)
  f.driver.teamAvailable = () => false
  await assert.rejects(f.actions.setTaskTeam({ projectId: f.projectId, threadId, enabled: true }), /没有开启智能体团队协作的服务/)
})

test('the personal assistant and project assistants each keep their own team setting', async t => {
  const f = fixture(t)
  f.driver.teamAvailable = () => true
  assert.equal((await f.personal.setTeam({ enabled: true })).teamEnabled, true)
  assert.equal(f.hubStore.get(HUB_ID).members.find(m => m.id === 'mira').teamEnabled, true)
  assert.equal((await f.personal.setTeam({ enabled: true })).unchanged, true)
  assert.equal((await f.personal.setTeam({ projectId: f.projectId, member: '工程师', enabled: false })).teamEnabled, false)
  assert.equal(f.project.members.find(m => m.id === 'engineer').teamEnabled, false)
  await assert.rejects(f.personal.setTeam({ member: '工程师', enabled: true }), /只改你自己/)
  await assert.rejects(f.personal.setTeam({ projectId: f.projectId, member: '工程师', enabled: 'on' }), /开启、关闭或跟随默认/)
  const listing = await f.personal.models(CATALOG)
  assert.equal(listing.teamAvailable, true)
  assert.equal(listing.agents.find(a => !a.projectId).team, true)
  assert.equal(listing.agents.find(a => a.projectId === f.projectId && a.member === 'engineer').team, false)
})

test('the driver writes the mode DSH actually keeps, and a refusal is latched instead of silently running on', async t => {
  const f = fixture(t)
  const binding = { projectId: f.projectId, key: workerKey(f.open('跑一遍')), sessionId: 's_team', runtime: 'dsh' }
  f.store.append(f.projectId, { type: 'session.bound', key: binding.key, sessionId: 's_team', generation: 1, runtime: 'dsh' })
  const driver = new Driver(f.ctx, f.store, content => ({ content }), {})
  const agent = { id: 's_team', status: 'idle', session: { id: 's_team' } }
  f.store.append(f.projectId, { type: 'thread.team', threadId: binding.key.slice(2), enabled: true })
  assert.equal(driver.teamAvailable(), true)
  assert.equal(await driver.applyConfiguredTeam(agent), true)
  assert.deepEqual(f.calls, [['s_team', true]])
  assert.equal(await driver.applyConfiguredTeam(agent), true, 'the same mode is not written again')
  assert.equal(f.calls.length, 1)
  assert.equal(driver.teamFailure(agent), undefined)
  const failing = fixture(t, { fail: true })
  failing.store.append(failing.projectId, { type: 'session.bound', key: 'w:t1', sessionId: 's_bad', generation: 1, runtime: 'dsh' })
  failing.store.append(failing.projectId, { type: 'thread.opened', threadId: 't1', title: '跑', brief: 'b', assignee: 'engineer', openedBy: { kind: 'human', id: 'owner' } })
  failing.store.append(failing.projectId, { type: 'thread.team', threadId: 't1', enabled: true })
  const badDriver = new Driver(failing.ctx, failing.store, content => ({ content }), {})
  const bad = { id: 's_bad', status: 'idle', session: { id: 's_bad' } }
  assert.equal(await badDriver.applyConfiguredTeam(bad), null)
  assert.match(badDriver.teamFailure(bad).message, /智能体团队协作开启失败/)

  // 跟随默认 is the way out of a latched failure: with nothing left to enforce, the task must run again.
  failing.store.append(failing.projectId, { type: 'thread.team', threadId: 't1', enabled: null })
  assert.equal(await badDriver.applyConfiguredTeam(bad), null)
  assert.equal(badDriver.teamFailure(bad), undefined)
})

test('a host without the agent-team service hides the switch and refuses to save it', async t => {
  const f = fixture(t, { service: false })
  const driver = new Driver(f.ctx, f.store, content => ({ content }), {})
  assert.equal(driver.teamAvailable(), false)
  const agent = { id: 's_none', status: 'idle', session: { id: 's_none' } }
  assert.equal(await driver.applyConfiguredTeam(agent), null)
  const card = { id: 't_none', state: 'working', status: 'idle', assignee: 'engineer', messageIds: [], checklist: [] }
  assert.equal(snapshot(f.store, driver, f.projectId).project.teamAvailable, false)
  assert.equal(snapshot(f.store, driver, f.projectId).project.threads.length, 0)
  assert.equal(card.teamAvailable, undefined)
})

test('the HTTP layer carries the task pick and its capability, and rejects a save without the service', async t => {
  const routes = new Map()
  const f = fixture(t)
  f.driver.teamAvailable = () => true
  f.driver.retryTask = () => ({ ok: true })
  const dispose = registerRoutes({ connection: { fetch: { register(r) { routes.set(r.path, r.fetch); return () => {} } } } }, { driver: f.driver, store: f.store, actions: f.actions, hub: { personal: f.personal, store: f.hubStore } })
  t.after(dispose)
  const threadId = f.open('走一遍')
  const post = body => routes.get(ACTION_PATH)(new Request('http://localhost' + ACTION_PATH, { method: 'POST', body: JSON.stringify(body) }))
  const ok = await post({ op: 'setTaskTeam', projectId: f.projectId, threadId, enabled: true })
  assert.equal(ok.status, 200)
  assert.equal((await ok.json()).teamEnabled, true)
  const card = snapshot(f.store, f.driver, f.projectId).project.threads[0]
  assert.equal(card.teamEnabled, true)
  assert.equal(card.teamAvailable, true)
  const off = await post({ op: 'setTaskTeam', projectId: f.projectId, threadId, enabled: null })
  assert.equal((await off.json()).teamEnabled, null)
  f.driver.teamAvailable = () => false
  const refused = await post({ op: 'setTaskTeam', projectId: f.projectId, threadId, enabled: true })
  assert.equal(refused.status, 400)
  assert.match((await refused.json()).error, /没有开启智能体团队协作的服务/)
})

test('the page and the task panel only offer the switch where the host supports it', () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  // An outside runner has no DSH Session to switch: only 跟随执行者 stays selectable, so an old pick can be cleared
  // but a new one cannot be stored and silently ignored.
  assert.match(source, /thread\.teamAvailable === true \? h\("div"/)
  assert.match(source, /h\("option", \{ value: "on", disabled: next !== "dsh" \}, "开启"\)/)
  assert.match(source, /h\("option", \{ value: "on", disabled: external \}, "开启"\)/)
  assert.match(source, /h\("option", \{ value: "on", disabled: runner !== "dsh" \}, "开启"\)/)
  assert.match(source, /data\.teamAvailable === true/)
  assert.match(source, /project\.teamAvailable === true/)
  assert.match(source, /call\("setTaskTeam"/)
  assert.match(source, /act\("setTeam"/)
  assert.equal(client.modelKey({ provider: 'ds', model: 'flash' }), JSON.stringify({ provider: 'ds', model: 'flash' }))
})

test('the personal assistant may use DSH team tools only while the mode is on', () => {
  const guard = []
  const agent = {
    id: 'hub-session',
    ctx: {
      get: () => ({ isEnabled: () => true }),
      tools: { registrations: { getAll: () => [] }, restrict() {}, guard: fn => guard.push(fn) },
    },
  }
  restrictPersonalAgent(agent, new Set(['hub_reply']), null)
  const check = guard[0]
  assert.equal(check({ name: 'team_task_create', arguments: {} }), undefined)
  assert.match(check({ name: 'computer_run', arguments: {} }), /不直接跑命令/)
  const off = { ...agent, ctx: { ...agent.ctx, get: () => ({ isEnabled: () => false }) } }
  guard.length = 0
  restrictPersonalAgent(off, new Set(['hub_reply']), null)
  assert.match(guard[0]({ name: 'team_task_create', arguments: {} }), /智能体团队协作没有开启/)
})

test('Mira can switch the mode herself, citing the owner\'s words, and says so when the host has no service', async t => {
  const f = fixture(t)
  f.driver.teamAvailable = () => true
  const hubActions = new HubActions(f.hubStore, f.driver, f.store, f.actions)
  const tools = createHubTools({ defineTool: d => d, hubStore: f.hubStore, hubDriver: f.driver, hubActions, projects: f.store, projectDriver: f.driver, personal: f.personal })
  const tool = tools.find(item => item.definition.name === 'hub_set_team').definition
  f.hubStore.append(HUB_ID, { type: 'session.bound', key: 'mira', sessionId: 's-hub', assignee: 'mira' })
  const { messageId } = f.personal.post({ text: '把我自己的智能体团队协作打开', requestId: 'team-tool-001' })
  const result = JSON.parse(await tool.execute({ enabled: true, user_message_id: messageId }, { agent: { id: 's-hub' } }))
  assert.equal(result.ok, true)
  assert.equal(f.hubStore.get(HUB_ID).members.find(m => m.id === 'mira').teamEnabled, true)
  const event = f.hubStore.get(HUB_ID).events.filter(e => e.type === 'member.team').at(-1)
  assert.equal(event.by.kind, 'assistant')
  assert.equal(event.sourceMessageId, messageId)
  assert.match(f.personal.snapshot().actions.at(-1).text, /智能体团队协作改成开启/)
  f.driver.teamAvailable = () => false
  await assert.rejects(tool.execute({ enabled: false, user_message_id: messageId }, { agent: { id: 's-hub' } }), /没有开启智能体团队协作的服务/)
})

test('a service that cannot read or switch the mode is not offered, so the switch is never a dead end', async t => {
  const f = fixture(t)
  const half = new Driver({ ...f.ctx, get: () => ({ isEnabled: () => true }) }, f.store, content => ({ content }), {})
  assert.equal(half.teamAvailable(), false)
  assert.equal(await half.applyConfiguredTeam({ id: 's_half', session: { id: 's_half' } }), null)
  // The real service has both halves, and a page then shows the switch.
  const full = new Driver(f.ctx, f.store, content => ({ content }), {})
  assert.equal(full.teamAvailable(), true)
})

test('Mira prompt and model listing teach her the switch, so an owner asking her is not left without a tool', async t => {
  const f = fixture(t)
  const prompt = hubRolePrompt(f.hubStore.get(HUB_ID))
  assert.match(prompt, /hub_set_team/)
  assert.match(prompt, /智能体团队协作/)
  const tools = createHubTools({ defineTool: d => d, hubStore: f.hubStore, hubDriver: f.driver, hubActions: new HubActions(f.hubStore, f.driver, f.store, f.actions), projects: f.store, projectDriver: f.driver, personal: f.personal })
  const listed = tools.find(item => item.definition.name === 'hub_models').definition
  assert.match(listed.description, /team/)
})

test('one setting writes the mode once even when creation and the first step both ask', async t => {
  const f = fixture(t)
  f.store.append(f.projectId, { type: 'session.bound', key: 'w:t2', sessionId: 's_race', generation: 1, runtime: 'dsh' })
  f.store.append(f.projectId, { type: 'thread.opened', threadId: 't2', title: '跑', brief: 'b', assignee: 'engineer', openedBy: { kind: 'human', id: 'owner' } })
  f.store.append(f.projectId, { type: 'thread.team', threadId: 't2', enabled: true })
  const driver = new Driver(f.ctx, f.store, content => ({ content }), {})
  const agent = { id: 's_race', status: 'idle', session: { id: 's_race' } }
  const [first, second] = await Promise.all([driver.applyConfiguredTeam(agent), driver.applyConfiguredTeam(agent)])
  assert.equal(first, true)
  assert.equal(second, true)
  assert.deepEqual(f.calls, [['s_race', true]], 'the second caller joins the switch already in flight')
})

test('an outside runner keeps no DSH team switch, and clearing an old pick stays possible', async t => {
  const f = fixture(t)
  f.store.append(f.projectId, { type: 'session.bound', key: 'w:t3', sessionId: 's_out', generation: 1, runtime: 'dsh' })
  f.store.append(f.projectId, { type: 'thread.opened', threadId: 't3', title: '跑', brief: 'b', assignee: 'engineer', openedBy: { kind: 'human', id: 'owner' } })
  f.store.append(f.projectId, { type: 'thread.team', threadId: 't3', enabled: true })
  const driver = new Driver(f.ctx, f.store, content => ({ content }), {})
  // The task moved to Claude Code after the pick was made: its DSH Session must not be switched behind its back.
  driver.external = { provider: () => 'claude' }
  assert.equal(await driver.applyConfiguredTeam({ id: 's_out', session: { id: 's_out' } }), null)
  assert.deepEqual(f.calls, [])
  assert.equal(driver.teamFailure({ id: 's_out' }), undefined, 'no latched failure on a route that has no DSH turn')
  // The page disables the control there, so the stored pick has to be clearable or it would be stuck forever.
  f.driver.teamAvailable = () => true
  f.store.append(f.projectId, { type: 'member.model', memberId: 'engineer', modelSelection: null })
  const member = f.project.members.find(m => m.id === 'engineer')
  member.runtimeSelection = { provider: 'claude', deviceId: 'local' }
  await assert.rejects(f.personal.setTeam({ projectId: f.projectId, member: '工程师', enabled: true }), /没有可切换的 DSH 会话/)
  // Nothing was stored yet, so clearing is the unchanged answer rather than a new event; both mean the same setting.
  const cleared = await f.personal.setTeam({ projectId: f.projectId, member: '工程师', enabled: null })
  assert.equal(cleared.ok, true)
  assert.equal(f.project.members.find(m => m.id === 'engineer').teamEnabled ?? null, null)
  // A task pick on that same route is refused the same way, and its old pick is clearable too.
  f.driver.external = { provider: () => 'claude' }
  await assert.rejects(f.actions.setTaskTeam({ projectId: f.projectId, threadId: 't3', enabled: false }), /外部执行器/)
  assert.equal((await f.actions.setTaskTeam({ projectId: f.projectId, threadId: 't3', enabled: null })).teamEnabled, null)
  f.driver.external = undefined
})

test('the personal assistant own Session gets the mode she was given, and 跟随默认 leaves it alone', async t => {
  const f = fixture(t)
  f.hubStore.append(HUB_ID, { type: 'session.bound', key: 'mira', sessionId: 's_personal', generation: 1, runtime: 'dsh' })
  const driver = new Driver(f.ctx, f.hubStore, content => ({ content }), {})
  const agent = { id: 's_personal', status: 'idle', session: { id: 's_personal' } }
  // Nothing picked yet: this plugin has nothing to enforce, so the Session keeps DSH's own default.
  assert.equal(await driver.applyConfiguredTeam(agent), null)
  assert.deepEqual(f.calls, [])
  f.hubStore.append(HUB_ID, { type: 'member.team', memberId: 'mira', enabled: true, by: { kind: 'human', id: 'owner' } })
  assert.equal(await driver.applyConfiguredTeam(agent), true)
  assert.deepEqual(f.calls, [['s_personal', true]])
  // Back to following DSH's default: the stored pick is gone, so no further switch is written.
  f.hubStore.append(HUB_ID, { type: 'member.team', memberId: 'mira', enabled: null, by: { kind: 'human', id: 'owner' } })
  assert.equal(await driver.applyConfiguredTeam(agent), null)
  assert.equal(f.calls.length, 1)
})

test('a new task starts with the team mode the project policy and its own size ask for', async t => {
  const f = fixture(t)
  f.driver.teamAvailable = () => true
  const open = (args, project = f.project) => f.actions.openThread(project, { title: '改一处文案', brief: '把按钮文字改掉', assignee: '工程师', ...args })
  // 自动 (the default) leaves a small single-point change to follow its executor, so the per-assistant switch still counts.
  const small = open({})
  assert.equal(f.project.threads.get(small.threadId).teamEnabled, null)
  assert.equal(small.team.source, 'auto')
  // A big task — several modules, long instructions, many acceptance items — is worth splitting.
  const big = open({ title: '重构支付链路', brief: '把支付拆成多个模块，同时改前后端接口契约，补齐回归测试',
    acceptance: ['下单成功', '退款成功', '对账一致'], constraints: ['不改数据库结构', '不动风控'],
    dependencies: [small.threadId] })
  assert.equal(f.project.threads.get(big.threadId).teamEnabled, true)
  assert.equal(big.team.source, 'auto')
  assert.match(big.team.note, /复杂度/)
  // A read-only task never splits: one reader is enough.
  const read = open({ title: '看一下登录慢在哪', brief: '分析登录慢的原因，只读，不要改代码' })
  assert.equal(f.project.threads.get(read.threadId).teamEnabled, null)
  // The dispatcher can always overrule 自动 in either direction.
  assert.equal(f.project.threads.get(open({ team: 'on' }).threadId).teamEnabled, true)
  assert.equal(f.project.threads.get(open({ team: 'off', title: '重构整个项目', brief: '重写全部模块' }).threadId).teamEnabled, false)
  await assert.rejects(async () => open({ team: 'maybe' }), /team 只能是自动、开启或关闭/)
})

test('the project policy is stored, validated and applied to new tasks only', async t => {
  const f = fixture(t)
  f.driver.teamAvailable = () => true
  // The settings page sends the assistants it shows; ids keep the stored persona, so only the policy moves here.
  const memberInput = () => f.project.members.filter(m => m.kind === 'assistant' && m.active !== false)
    .map(m => ({ id: m.id, name: m.name, role: m.role, persona: m.persona ?? '' }))
  const configure = policy => f.actions.configureProject({ projectId: f.projectId, expectedRevision: f.project.configRevision,
    name: f.project.name, instructions: f.project.instructions, members: memberInput(), teamPolicy: policy })
  const before = f.actions.openThread(f.project, { title: '改一处文案', brief: '把按钮文字改掉', assignee: '工程师' })
  assert.equal(f.project.threads.get(before.threadId).teamEnabled, null)
  await configure('always')
  assert.equal(f.project.teamPolicy, 'always')
  assert.equal(f.actions.openThread(f.project, { title: '改一处文案', brief: '改个错字', assignee: '工程师' }).team.enabled, true, '总是开启 wins over the task being small')
  // A task already open keeps the mode it started with: changing the policy never rewrites history.
  assert.equal(f.project.threads.get(before.threadId).teamEnabled, null)
  await configure('never')
  assert.equal(f.actions.openThread(f.project, { title: '重构支付链路', brief: '重写全部模块', assignee: '工程师' }).team.enabled, false)
  await configure('inherit')
  const inherited = f.actions.openThread(f.project, { title: '重构支付链路', brief: '重写全部模块', assignee: '工程师' })
  assert.equal(inherited.team.enabled, null, '跟随执行者 stores no pick of its own')
  assert.equal(f.project.threads.get(inherited.threadId).teamEnabled, null)
  await assert.rejects(async () => configure('sometimes'), /团队协作策略只能是/)
  // An omitted field keeps the stored policy, so a page that saved only a name cannot roll it back.
  await configure(undefined)
  assert.equal(f.project.teamPolicy, 'inherit')
})

test('a host without the team service stores 跟随 instead of promising a mode nothing can switch', async t => {
  const f = fixture(t, { service: false })
  const driver = new Driver(f.ctx, f.store, content => ({ content }), {})
  f.actions.driver.teamAvailable = () => driver.teamAvailable()
  const sent = f.actions.openThread(f.project, { title: '重构支付链路', brief: '重写全部模块', assignee: '工程师', team: 'on' })
  assert.equal(sent.team.enabled, null)
  assert.equal(sent.team.source, 'unavailable')
  assert.equal(f.project.threads.get(sent.threadId).teamEnabled, null)
})

test('the prompts tell both sides how the dispatch decides, and what an executor may do with it', () => {
  const source = readFileSync(new URL('../lib/protocol.js', import.meta.url), 'utf8')
  // The coordinator decides on a request, so it has to know 自动 exists and when to overrule it.
  assert.match(source, /open_thread 的 team 默认 auto/)
  // The executor learns the mode from its wake, and is told not to call team tools when it is off.
  assert.match(source, /这个任务开启了智能体团队协作/)
  assert.match(source, /这个任务没有开启智能体团队协作/)
  assert.match(source, /若这个任务开启了智能体团队协作（唤醒文本会写明）/)
})

test('the settings page offers the policy and the task card says which rule decided', () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(source, /const \[teamPolicy, setTeamPolicy\] = useState/)
  assert.match(source, /h\("option", \{ value: "auto" \}, "按任务复杂度自动决定（推荐）"\)/)
  assert.match(source, /await act\("configureProject", \{ projectId: project\.id, expectedRevision: revision, name, instructions, members: payload, workspaceMode, teamPolicy,/)
  assert.match(source, /packet\.team/)
  assert.match(source, /mp4-task-team/)
})

test('the wake text follows the task switch the owner last set, not the decision taken at dispatch', async t => {
  const f = fixture(t)
  f.driver.teamAvailable = () => true
  const sent = f.actions.openThread(f.project, { title: '重构支付链路', brief: '重写全部模块，同时改前后端接口契约', accept: [], assignee: '工程师', team: 'on' })
  const key = workerKey(sent.threadId)
  const wake = () => wakeText(f.project, key, [], 'message')
  assert.match(wake(), /开启了智能体团队协作/)
  // The owner flips it off in the task panel: the next wake must not keep telling the executor it may split the work.
  await f.actions.setTaskTeam({ projectId: f.projectId, threadId: sent.threadId, enabled: false })
  assert.match(wake(), /没有开启智能体团队协作/)
  await f.actions.setTaskTeam({ projectId: f.projectId, threadId: sent.threadId, enabled: null })
  assert.doesNotMatch(wake(), /智能体团队协作/)
})
