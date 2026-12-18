import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProjectStore, workerKey } from '../lib/store.js'
import { Driver } from '../lib/driver.js'
import { Actions } from '../lib/actions.js'
import { createTools, guardReadOnlyTools } from '../lib/tools.js'

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'mira-access-'));t.after(() => rmSync(root, { recursive: true, force: true }))
  const ctx = { logger: { warn() {} }, agents: { withoutInitiator: fn => fn(), get: () => undefined }, sessions: { flush: async () => true }, get: () => undefined }
  const store = new ProjectStore(root, ctx.logger);store.load()
  const driver = new Driver(ctx, store, content => ({ content }))
  const actions = new Actions(store, driver)
  const devices = { call: async (_p, _k, request) => ({ ok: true, op: request.op }), snapshot: () => ({}) }
  const tools = createTools({ defineTool: d => d, store, driver, actions, devices })
  const { projectId } = actions.createProject({ name: '权限检查', cwd: root })
  const project = () => store.get(projectId)
  const call = (sessionId, name, args = {}) => tools.find(t => t.definition.name === name).definition.execute(args, { agent: { id: sessionId }, callId: 'call-' + name })
  const bind = (threadId, sessionId) => store.append(projectId, { type: 'session.bound', key: workerKey(threadId), sessionId, node: 'local', assignee: 'worker', generation: 1 })
  return { store, driver, actions, tools, projectId, project, call, bind }
}

test('read_thread preview is bounded, full archive is lossless, and before_seq walks older task events', async t => {
  const f = setup(t)
  const original = '原话开头' + '字'.repeat(4000) + '原话尾部'
  const { messageId } = f.actions.ownerPost({ projectId: f.projectId, text: original })
  const brief = '目标开头' + '任'.repeat(5000) + '目标尾部'
  const { threadId } = f.actions.openThread(f.project(), { title: '核对档案', brief, cite_message_ids: [messageId] })
  f.bind(threadId, 'w-access')
  const key = workerKey(threadId)
  f.actions.assistantPost(f.project(), key, '进度一')
  f.actions.assistantPost(f.project(), key, '进度二')
  const preview = await f.call('w-access', 'read_thread', { limit: 1 })
  assert.match(preview, /已截断/);assert.doesNotMatch(preview, /原话尾部|目标尾部/)
  assert.match(preview, /进度二/);assert.match(preview, /before_seq=(\d+)/)
  const full = await f.call('w-access', 'read_thread', { full: true })
  assert.match(full, /原话尾部/);assert.match(full, /目标尾部/);assert.doesNotMatch(full, /<project-context/)
  const before = Number(/before_seq=(\d+)/.exec(preview)[1])
  const older = await f.call('w-access', 'read_thread', { before_seq: before, limit: 1 })
  assert.match(older, /进度一/);assert.doesNotMatch(older, /进度二/)
  await assert.rejects(f.call('w-access', 'read_thread', { before_seq: 0 }), /before_seq/)
})

test('a worker reads project chat only up to its opening cutoff and can page backwards', async t => {
  const f = setup(t)
  f.actions.ownerPost({ projectId: f.projectId, text: '群聊第一句' })
  f.actions.ownerPost({ projectId: f.projectId, text: '群聊第二句' })
  const { threadId } = f.actions.openThread(f.project(), { title: '读旧群聊', brief: '核对', cite_message_ids: [] })
  f.bind(threadId, 'w-chat')
  f.actions.ownerPost({ projectId: f.projectId, text: '开单之后的秘密' })
  const latest = await f.call('w-chat', 'read_project_chat', { limit: 1 })
  assert.match(latest, /群聊第二句/);assert.doesNotMatch(latest, /群聊第一句|开单之后的秘密/);assert.match(latest, /before_seq=(\d+)/)
  const before = Number(/before_seq=(\d+)/.exec(latest)[1])
  const older = await f.call('w-chat', 'read_project_chat', { before_seq: before, limit: 1 })
  assert.match(older, /群聊第一句/);assert.doesNotMatch(older, /群聊第二句|开单之后的秘密/)
  await assert.rejects(f.call('w-chat', 'read_project_chat', { before_seq: -1 }), /before_seq/)
})

test('read-only task tools deny command execution until the owner explicitly allows writes, without changing its mode', async t => {
  const f = setup(t)
  const { threadId } = f.actions.openThread(f.project(), { title: '只读排查', brief: '分析原因，不修改', mode: 'analysis', cite_message_ids: [] })
  f.bind(threadId, 'w-read')
  assert.equal(f.project().threads.get(threadId).envelope.readOnly, true)
  const execArgs = { grant_id: 'g', command: 'echo ok' }
  await assert.rejects(f.call('w-read', 'device_exec', execArgs), /只读模式/)
  await assert.rejects(f.call('w-read', 'device_fs_write', { grant_id: 'g', path: 'a', text: 'b', expected_sha256: '' }), /只读模式/)
  const before = f.project().threads.get(threadId).taskRevision
  f.store.append(f.projectId, { type: 'tool.called', key: workerKey(threadId), tool: 'read', ok: true })
  assert.equal(f.project().threads.get(threadId).taskRevision, before, 'read activity does not invalidate a task revision')
  f.driver.status = () => 'idle'
  const changed = f.actions.setTaskReadOnly({ projectId: f.projectId, threadId, readOnly: false, expectedTaskRevision: before })
  assert.equal(changed.readOnly, false);assert.equal(changed.mode, 'analysis')
  assert.equal(f.project().threads.get(threadId).envelope.readOnly, false)
  assert.equal(f.project().threads.get(threadId).envelope.mode, 'analysis')
  assert.ok(changed.taskRevision > before)
  const output = await f.call('w-read', 'device_exec', execArgs)
  assert.match(output, /device_result/);assert.match(output, /"op":"exec"/)
  assert.throws(() => f.actions.setTaskReadOnly({ projectId: f.projectId, threadId, readOnly: true, expectedTaskRevision: before }), /任务版本已变化/)
})
test('native editors and shells are blocked for read-only local sessions and released by the owner switch', t => {
  const f = setup(t)
  const { threadId } = f.actions.openThread(f.project(), { title: '只读本地', brief: '分析', mode: 'analysis', cite_message_ids: [] })
  f.bind(threadId, 'w-native')
  let guard
  const agent = { id: 'w-native', ctx: { tools: { guard: fn => { guard = fn } } } }
  guardReadOnlyTools(agent, f.store, [{ name: 'artifact_publish' }, { name: 'computer_write' }])
  assert.equal(typeof guard, 'function')
  const call = (name, args) => guard({ agent: { id: 'w-native' }, name, args })
  assert.match(call('write'), /只读模式/);assert.match(call('edit'), /只读模式/);assert.match(call('bash'), /只读模式/)
  for (const name of ['pwsh', 'str_replace_editor', 'terminal_open', 'terminal_send', 'terminal_signal', 'terminal_close', 'document_convert', 'document_recalculate', 'team_task_create', 'team_task_update', 'todo_write', 'create_goal', 'update_goal', 'schedule_create', 'schedule_edit', 'change_host', 'subagent', 'subagent_fork', 'send_message', 'interrupt_agent', 'ralph', 'job_kill']) {
    assert.match(call(name, {}), /只读模式/, name)
  }
  assert.match(call('computer_setup', { what: { op: 'look' } }), /只读模式/)
  assert.equal(call('computer_setup', {}), undefined, 'querying available computers remains readable')
  assert.equal(call('read'), undefined);assert.equal(call('read_image'), undefined);assert.equal(call('run_code', { code: 'await tools.project_materials({})' }), undefined, 'PTC must stay able to call plugin report tools inside DSH read-only sandbox')
  assert.match(call('run_code', { code: 'await import("node:fs")', sandbox_permissions: 'workspace-write', justification: 'write' }), /不能为 run_code 请求更高的文件权限/)
  assert.equal(call('artifact_publish'), undefined, 'plugin report publication keeps its own gate')
  f.driver.status = () => 'idle'
  f.actions.setTaskReadOnly({ projectId: f.projectId, threadId, readOnly: false })
  assert.equal(call('write'), undefined, 'explicit permission takes effect on the same session')
})


test('real DSH tool arguments cannot escalate or run write/state-changing tools from a read-only task', async t => {
  const f = setup(t)
  const { threadId } = f.actions.openThread(f.project(), { title: '只读工具面', brief: '只检查，不改', mode: 'analysis', cite_message_ids: [] })
  f.bind(threadId, 'w-guard')
  let guard
  guardReadOnlyTools({ id: 's-guard', ctx: { tools: { guard: fn => { guard = fn } } } }, f.store, [{ name: 'artifact_publish' }])
  const real = (name, args = {}) => guard({ agent: { id: 'w-guard' }, name, arguments: args })
  assert.match(real('run_code', { code: 'await import("node:fs")', sandbox_permissions: 'workspace-write', justification: 'write' }), /不能为 run_code 请求更高的文件权限/)
  assert.match(real('run_code', { code: 'x', justification: 'need host' }), /不能为 run_code 请求更高的文件权限/)
  assert.equal(real('run_code', { code: 'await tools.project_materials({})' }), undefined)
  assert.match(real('plugin_manager', { action: 'set_plugin', target: 'evil', enabled: true }), /只读模式/)
  assert.match(real('plugin_manager', { action: 'install_bundle', target: 'evil' }), /只读模式/)
  for (const action of ['list_plugins', 'list_bundles', 'list_version_exemptions']) assert.equal(real('plugin_manager', { action }), undefined, action)
  assert.match(real('enter_worktree', { name: 'x' }), /只读模式/);assert.match(real('exit_worktree', {}), /只读模式/)
  assert.match(real('computer_setup', { what: { op: 'look' } }), /只读模式/)
  const toolsWithComputers = createTools({ defineTool: d => d, store: f.store, driver: f.driver, actions: f.actions, computers: {} })
  const taskComputer = toolsWithComputers.find(entry => entry.definition.name === 'task_computer')
  assert.ok(taskComputer, 'the real computer tool is registered when the host supplies computers')
  await assert.rejects(taskComputer.definition.execute({ computer: 'pc' }, { agent: { id: 'w-guard' }, callId: 'move-1' }), /只读模式/)
})
