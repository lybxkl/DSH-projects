import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProjectStore, workerKey } from '../lib/store.js'
import { Driver } from '../lib/driver.js'
import { Actions } from '../lib/actions.js'
import { createTools } from '../lib/tools.js'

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

test('an analysis task keeps its mode label but the plugin imposes no read-only permission on it', async t => {
  const f = setup(t)
  const { threadId } = f.actions.openThread(f.project(), { title: '分析任务', brief: '分析原因', mode: 'analysis', cite_message_ids: [] })
  f.bind(threadId, 'w-read')
  const thread = f.project().threads.get(threadId)
  assert.equal(thread.envelope.mode, 'analysis')
  assert.equal('readOnly' in thread.envelope, false)
  assert.equal(typeof f.actions.setTaskReadOnly, 'undefined')
  const output = await f.call('w-read', 'device_exec', { grant_id: 'g', command: 'echo ok' })
  assert.match(output, /device_result/)
  assert.equal(f.project().threads.get(threadId).envelope.mode, 'analysis', 'running a tool does not rewrite the task mode')
})

test('the tools module installs no plugin-level read-only guard: native and plugin tools are left to DSH', async t => {
  const toolsMod = await import('../lib/tools.js')
  assert.equal(toolsMod.guardReadOnlyTools, undefined)
  const f = setup(t)
  const { threadId } = f.actions.openThread(f.project(), { title: '分析任务', brief: '分析', mode: 'analysis', cite_message_ids: [] })
  f.bind(threadId, 'w-guard')
  assert.ok(f.tools.some(entry => entry.definition.name === 'read_thread'))
  // The tools module has no native-write name list or guard installer left to gate DSH's own tools.
  const modSource = String(toolsMod.createTools)
  assert.doesNotMatch(modSource, /只读模式|readOnlyDenied/)
})
