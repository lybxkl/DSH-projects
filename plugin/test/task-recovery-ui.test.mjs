import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { registerRoutes, ACTION_PATH, snapshot } from '../lib/http.js'
import { ProjectStore, workerKey } from '../lib/store.js'
import { Actions } from '../lib/actions.js'
import { isReadOnly, allowedTool } from '../lib/runtime/wake.js'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
function loadClient(fetch) {
  let client
  runInNewContext(source, { fetch, window: { __ModuleLoader__: { load(def) { client = def.factory(() => ({})) } } } })
  return client
}
const stopped = { id: 't_x', state: 'working', status: 'idle', canRetry: true, retrySupported: true, abnormal: { error: { message: '模型不可用' } } }

test('full task snapshots carry the frozen packet and local driver eligibility, but not on old/remote hosts', t => {
  const root = mkdtempSync(join(tmpdir(), 'mira-recovery-ui-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ProjectStore(root, { warn() {} })
  store.load()
  const driver = { status: () => 'idle', deliver() {}, childrenOf: () => [] }
  const actions = new Actions(store, driver)
  const { projectId } = actions.createProject({ name: '任务恢复' })
  const project = store.get(projectId)
  const { threadId } = actions.openThread(project, { title: '查日志', brief: '查明原因', cite_message_ids: [] })
  const thread = project.threads.get(threadId)
  const read = () => snapshot(store, driver, projectId).project.threads[0]
  store.append(projectId, { type: 'turn.failed', key: workerKey(threadId), error: '模型不可用' })
  const client = loadClient()
  // Exercise an old projected thread even when new dispatches always get a packet.
  delete thread.envelope
  assert.equal(read().envelope, null)
  assert.equal(client.taskEnvelopeView(project, read()), null)
  assert.equal(read().canRetry, false)
  assert.match(client.taskRecovery(read()).unavailable, /宿主/)
  driver.retryTask = () => { throw Error('a read must never retry') }
  driver.canRetryTask = (p, id) => p === projectId && id === threadId
  thread.envelope = { version: 1, mode: 'analysis', readOnly: true, objective: '查明原因', cutoffSeq: 5, scope: '服务日志', constraints: ['不发消息'], acceptance: ['列出证据'], dependencies: ['t_a', 't_missing'], sourceIds: ['m_original'], contextSourceIds: ['m_context'] }
  const card = read()
  assert.equal(card.canRetry, true)
  assert.equal(card.readOnly, true)
  assert.deepEqual(card.envelope, thread.envelope)
  const enabled = snapshot(store, driver, projectId, undefined, undefined, undefined, { canSetReadOnly: true })
  assert.equal(enabled.canSetReadOnly, true, 'only the capability given by this host enables the switch')
  assert.equal(snapshot(store, driver, projectId).canSetReadOnly, undefined)
  assert.equal(client.taskRecovery(card).reason, '模型不可用')
  const view = client.taskEnvelopeView({ threads: [{ id: 't_a', title: '收集材料' }] }, card)
  assert.equal(view.mode, '分析（只读）')
  assert.equal(view.objective, '查明原因')
  assert.equal(view.sources, 1)
  assert.ok(view.context.has('m_context'))
  assert.deepEqual(JSON.parse(JSON.stringify(view.rows)), [['范围', ['服务日志']], ['约束', ['不发消息']], ['验收标准', ['列出证据']], ['依赖任务', ['收集材料', '关联任务不可用']]])
  assert.doesNotMatch(JSON.stringify(view), /t_missing|t_a|m_original|m_context/)
  // A later mode change shows its own frozen user words, not a second copy of the opening source or its ids.
  thread.relays.push({ id: 'r_1', cited: [{ id: 'm_follow', seq: 7, at: 100, text: '可以改文件了', author: { kind: 'human', id: 'owner' }, from: '用户', trust: 'principal' }] })
  thread.envelope = { ...thread.envelope, modeBy: 'owner', modeSourceIds: ['m_follow', 'm_original'], readOnly: false }
  const changed = read()
  assert.equal(changed.modeSources.length, 1)
  assert.equal(changed.modeSources[0].text, '可以改文件了')
  const changedView = client.taskEnvelopeView({ threads: [{ id: 't_a', title: '收集材料' }] }, changed)
  assert.equal(changedView.mode, '分析（允许修改）')
  assert.deepEqual(JSON.parse(JSON.stringify(changedView.modeSources)), [{ id: 'm_follow', seq: 7, at: 100, text: '可以改文件了', author: { kind: 'human', id: 'owner' }, from: '用户', trust: 'principal' }])
})

test('HTTP retry awaits the local driver, preserves its rejection, and never falls back to sending another message', async t => {
  const routes = new Map(), driver = {}
  const dispose = registerRoutes({ connection: { fetch: { register(r) { routes.set(r.path, r.fetch); return () => {} } } } }, { driver, store: { onChange: () => () => {} } })
  t.after(dispose)
  const post = () => routes.get(ACTION_PATH)(new Request('http://localhost' + ACTION_PATH, { method: 'POST', body: JSON.stringify({ op: 'retryTask', projectId: 'p', threadId: 't_x' }) }))
  const unavailable = await post()
  assert.equal(unavailable.status, 400)
  assert.match((await unavailable.json()).error, /宿主/)
  driver.retryTask = async (...args) => { assert.deepEqual(args, ['p', 't_x']); return { ok: true, queued: true } }
  assert.deepEqual(await (await post()).json(), { ok: true, queued: true })
  driver.retryTask = async () => { throw Error('已接手') }
  const held = await post()
  assert.equal(held.status, 400)
  assert.equal((await held.json()).error, '已接手')
})

test('stale failures do not mask a running retry, and closed, held or unavailable tasks cannot submit', async () => {
  const client = loadClient(() => assert.fail('no retry allowed'))
  assert.equal(client.taskStatus(stopped), 'failed')
  assert.equal(client.bannerOf({}, stopped)[0], '异常停止')
  assert.equal(client.taskRecovery({ ...stopped, abnormal: null }).label, '从检查点继续')
  assert.equal(client.taskRecovery({ ...stopped, abnormal: null, lastTurn: { failed: true, error: '启动失败' } }).reason, '启动失败')
  assert.equal(client.taskStatus({ ...stopped, experience: { execution: { active: true } } }), 'working')
  assert.equal(client.taskStatus({ ...stopped, experience: { execution: { phase: 'queued' } } }), 'queued')
  assert.equal(client.taskStatus({ ...stopped, status: 'running' }), 'working', 'a fresh running retry does not retain the last failure icon')
  assert.equal(client.taskStatus({ ...stopped, status: 'queued' }), 'queued')
  assert.equal(client.bannerOf({}, { ...stopped, status: 'running' })[0], '进行中')
  assert.equal(client.taskRecovery({ ...stopped, status: 'running' }), null)
  for (const patch of [{ state: 'done' }, { resolved: true }, { held: { at: 1 } }, { status: 'running' }, { status: 'queued' }, { status: 'stopping' }, { computerWait: {} }, { experience: { execution: { active: true } } }, { experience: { execution: { phase: 'unconfirmed' } } }, { retrySupported: false }, { canRetry: false }]) {
    const thread = { ...stopped, ...patch }
    assert.notEqual(client.taskRecovery(thread)?.unavailable, '')
    await client.taskCommand('p', thread, 'retryTask')
  }
})

test('retry serializes with model changes and rapid clicks across views until a fresh checkpoint arrives', async () => {
  const calls = [], replies = []
  const client = loadClient((_url, init) => new Promise(resolve => {
    calls.push(JSON.parse(init.body))
    replies.push(data => resolve(Response.json(data)))
  }))
  const command = (op = 'retryTask', thread = stopped) => client.taskCommand('p', thread, op)
  const saving = command('setTaskModel')
  await command()
  assert.equal(calls.length, 1)
  replies.shift()({ ok: true })
  await saving
  const retry = command()
  await command('retryTask', { ...stopped })
  assert.deepEqual(calls[1], { op: 'retryTask', projectId: 'p', threadId: 't_x' })
  assert.equal(calls.length, 2)
  assert.equal(client.taskCommandState('p', stopped), 'retryTask')
  replies.shift()({ ok: true, queued: true })
  await retry
  await command()
  assert.equal(calls.length, 2)
  assert.equal(client.taskCommandState('p', stopped), 'accepted')
  const newer = { ...stopped, lastTurn: { at: 12, failed: true } }
  const failed = command('retryTask', newer)
  replies.shift()({ error: '已经开始执行' })
  await assert.rejects(failed, /已经开始执行/)
  assert.equal(client.taskCommandState('p', newer), '')
})

test('a delivery is shown only after success, with message and shared file_paths rather than text args or errors', () => {
  const client = loadClient(() => assert.fail('rendering never calls a tool'))
  const step = (...blocks) => ({ data: new Map([['assistant-step', { blocks }]]) })
  const call = (id, name, args, extra = {}) => ({ kind: 'tool-call', callId: id, name, argsRaw: JSON.stringify(args), ...extra })
  const receipt = id => `已交付，待用户验收。消息编号 m_${id}，请求编号 r_${id}。`
  const args = { summary: '完成', message: '  结论与核验结果\n第二行  ', text: '不是交付正文', file_paths: ['report.md', ' report.md ', '', 'images/chart.png', 3] }
  const turn = { turn: 3, status: 'closed', steps: [step(
    call('c1', 'complete_delivery', args, { isError: false, content: [{ type: 'text', text: receipt('one') }] }),
    call('c2', 'complete_delivery', args, { isError: true, content: [{ type: 'text', text: receipt('one') }] }),
    call('c3', 'complete_delivery', args, { isError: false, content: [{ type: 'text', text: receipt('three') }] }),
    { kind: 'tool-call', call: { id: 'c4', name: 'complete_delivery', argsRaw: JSON.stringify(args) }, isError: false, content: [{ type: 'text', text: receipt('four') }] },
    call('c5', 'complete_delivery', args),
    call('c5again', 'complete_delivery', { ...args, message: '已成功交付后的幂等重试', request_id: 'same' }, { isError: false, content: [{ type: 'text', text: receipt('one').replace('已交付，待用户验收', '已交付过，未重复发送') }] }),
    call('c6', 'post_message', { text: '已发送的进度' }),
    call('c7', 'post_message', { text: '失败的进度' }, { isError: true }),
    call('c8', 'complete_delivery', { ...args, message: '同一个请求不能显示成另一次交付', request_id: 'same' }, { isError: false }),
  )] }
  const posts = JSON.parse(JSON.stringify(client.turnPosts(turn)))
  assert.deepEqual(posts.map(p => [p.id, p.text]), [['c1', '结论与核验结果\n第二行'], ['c3', '结论与核验结果\n第二行'], ['c4', '结论与核验结果\n第二行'], ['c5', '结论与核验结果\n第二行'], ['c6', '已发送的进度']])
  assert.deepEqual(posts[0].files, ['report.md', 'images/chart.png'])
  assert.equal(posts.find(p => p.id === 'c6').files, undefined)
  assert.equal(posts.length, 5, 'two successful retries sharing the receipt messageId or request_id are shown once; failed or unconfirmed calls show nothing')
  const failedOnly = { steps: [step(call('x', 'complete_delivery', args, { isError: true }))] }
  assert.deepEqual(JSON.parse(JSON.stringify(client.turnPosts(failedOnly))), [])
  // Without a receipt or an explicit success flag a grouped call is still being confirmed, not shown as delivered.
  const unconfirmed = { steps: [step({ kind: 'tool-call', call: { name: 'complete_delivery', argsRaw: JSON.stringify(args) }, content: [{ type: 'text', text: '那你自己写吧。' }] })] }
  assert.deepEqual(JSON.parse(JSON.stringify(client.turnPosts(unconfirmed))), [])
})

test('complete_delivery streams its message field (escapes included), never the summary or text field', () => {
  const client = loadClient()
  const live = (time, chunk) => ({ type: 'transient', event: { type: 'assistant/live-chunk', seq: 9.5, time, data: { chunk } } })
  const delta = (time, id, argumentsDelta, name) => live(time, { type: 'tool-call-delta', index: 0, id, ...(name ? { name } : {}), argumentsDelta })
  const pieces = ['{"message": "交付结论：\\', 'n已核对 \\u4e', '2d第二行 \\"引号\\"", "text":"内部备注", "summary":"摘要"}']
  const last = client.livePosts(pieces.map((p, k) => delta(100 + k, 'd1', p, k === 0 ? 'complete_delivery' : undefined)))
  assert.deepEqual(JSON.parse(JSON.stringify(last.map(p => [p.id, p.text, p.at]))), [['d1', '交付结论：\n已核对 中第二行 "引号"', 100]])
  assert.equal(client.livePosts([delta(1, 's', '{"summary":"摘要","message":"",', 'complete_delivery')]).length, 0)
  assert.equal(client.livePosts([delta(1, 'x', '{"message":"别的工具"}', 'update_card')]).length, 0)
})

test('HTTP switches workspace permission only through the local actions method and surfaces its refusals', async t => {
  const routes = new Map(), actions = {}, calls = []
  const dispose = registerRoutes({ connection: { fetch: { register(r) { routes.set(r.path, r.fetch); return () => {} } } } }, { actions, driver: {}, store: { onChange: () => () => {} } })
  t.after(dispose)
  const post = readOnly => routes.get(ACTION_PATH)(new Request('http://localhost' + ACTION_PATH, { method: 'POST', body: JSON.stringify({ op: 'setTaskReadOnly', projectId: 'p', threadId: 't', readOnly }) }))
  const unsupported = await post(true)
  assert.equal(unsupported.status, 400)
  assert.match((await unsupported.json()).error, /不支持/)
  actions.setTaskReadOnly = async input => { calls.push(input); if (input.readOnly === false) throw Error('运行中不能切换'); return { ok: true, readOnly: input.readOnly } }
  assert.deepEqual(await (await post(true)).json(), { ok: true, readOnly: true })
  assert.deepEqual(calls[0], { projectId: 'p', threadId: 't', readOnly: true })
  const refused = await post(false)
  assert.equal(refused.status, 400)
  assert.equal((await refused.json()).error, '运行中不能切换')
  assert.deepEqual(calls[1], { projectId: 'p', threadId: 't', readOnly: false })
})


test('HTTP GitLab acceptance forwards expected_task_revision and checks it before starting a merge', async t => {
  const routes = new Map(), calls = [], project = { id: 'p_git', gitlab: { token: 'x' }, threads: new Map([['t_git', { id: 't_git', state: 'review_ready', resolved: false, taskRevision: 9, gitlab: { sha: 'abc123', status: 'ready', iid: 3 } }]]) }
  const dispose = registerRoutes({ connection: { fetch: { register(r) { routes.set(r.path, r.fetch); return () => {} } } } }, {
    actions: { checkTaskRevision(thread, expected) { calls.push(['check', expected]); if (expected !== undefined && expected !== thread.taskRevision) throw Error('任务版本已变化') } },
    driver: {}, gitlab: { async accept(projectId, threadId, sha, revision) { calls.push(['accept', projectId, threadId, sha, revision]); return { ok: true, merged: true } } },
    store: { get: id => id === 'p_git' ? project : undefined, onChange: () => () => {} },
  })
  t.after(dispose)
  const send = body => routes.get(ACTION_PATH)(new Request('http://localhost' + ACTION_PATH, { method: 'POST', body: JSON.stringify({ op: 'updateThread', projectId: 'p_git', threadId: 't_git', resolved: true, state: 'done', expectedSha: 'abc123', ...body }) }))
  const ok = await send({ expected_task_revision: 9 })
  assert.equal(ok.status, 200);assert.deepEqual(await ok.json(), { ok: true, merged: true })
  assert.deepEqual(calls, [['check', 9], ['accept', 'p_git', 't_git', 'abc123', 9]])
  calls.length = 0
  const stale = await send({ expectedTaskRevision: 8 })
  assert.equal(stale.status, 400);assert.match((await stale.json()).error, /任务版本已变化/)
  assert.deepEqual(calls, [['check', 8]], 'a stale snapshot never reaches the GitLab merge queue')
})

test('permission changes honor envelope.readOnly, reject running/held/closed snapshots and cannot double-submit', async () => {
  const calls = [], replies = []
  const client = loadClient((_url, init) => new Promise(resolve => {
    calls.push(JSON.parse(init.body))
    replies.push(data => resolve(Response.json(data)))
  }))
  const old = { id: 't_access', state: 'working', status: 'idle', envelope: { version: 1, mode: 'analysis', readOnly: true } }
  const view = packet => client.taskEnvelopeView({}, { envelope: packet })
  assert.equal(view(old.envelope).mode, '分析（只读）')
  assert.equal(view({ ...old.envelope, mode: 'implementation', readOnly: true }).mode, '实施（只读）')
  assert.equal(view({ ...old.envelope, readOnly: false, modeBy: 'owner' }).mode, '分析（允许修改）')
  for (const patch of [{ state: 'done' }, { state: 'failed' }, { resolved: true }, { held: { at: 1 } }, { status: 'running' }, { status: 'queued' }, { status: 'stopping' }, { computerWait: { name: 'pc' } }, { experience: { execution: { active: true } } }, { experience: { execution: { held: { at: 1 } } } }, { experience: { execution: { phase: 'unconfirmed' } } }]) {
    const blocked = { ...old, ...patch }
    assert.notEqual(client.taskReadOnlyBlocker(blocked), '', JSON.stringify(patch))
    await client.taskCommand('p', blocked, 'setTaskReadOnly', { readOnly: false })
  }
  assert.equal(client.taskReadOnlyBlocker(old), '')
  const saving = client.taskCommand('p', old, 'setTaskReadOnly', { readOnly: false })
  await client.taskCommand('p', old, 'setTaskReadOnly', { readOnly: false })
  await client.taskCommand('p', old, 'retryTask')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], { op: 'setTaskReadOnly', projectId: 'p', threadId: 't_access', readOnly: false })
  assert.equal(client.taskCommandState('p', old), 'setTaskReadOnly')
  replies.shift()({ ok: true, readOnly: false })
  await saving
  assert.equal(client.taskCommandState('p', old), 'readonly-accepted')
  await client.taskCommand('p', old, 'setTaskReadOnly', { readOnly: true })
  assert.equal(calls.length, 1, 'the old snapshot stays locked until a new task snapshot arrives')
  const fresh = { ...old, envelope: { ...old.envelope, readOnly: false, modeBy: 'owner' } }
  assert.equal(client.taskCommandState('p', fresh), '')
  const refused = client.taskCommand('p', fresh, 'setTaskReadOnly', { readOnly: true })
  replies.shift()({ error: '任务运行中，不能切换工作区权限' })
  await assert.rejects(refused, /不能切换/)
  assert.equal(client.taskCommandState('p', fresh), '')
  assert.deepEqual(calls[1], { op: 'setTaskReadOnly', projectId: 'p', threadId: 't_access', readOnly: true })
})

test('real Actions switches permission on an old or analysis task without changing its work mode', t => {
  const root = mkdtempSync(join(tmpdir(), 'mira-readonly-ui-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ProjectStore(root, { warn() {} })
  store.load()
  const driver = { status: () => 'idle', deliver() {}, childrenOf: () => [] }
  const actions = new Actions(store, driver)
  const { projectId } = actions.createProject({ name: '权限' })
  const project = store.get(projectId)
  const client = loadClient()
  const { threadId } = actions.openThread(project, { title: '旧任务', brief: '查数据', cite_message_ids: [] })
  const thread = project.threads.get(threadId)
  delete thread.envelope
  assert.equal(actions.setTaskReadOnly({ projectId, threadId, readOnly: true }).readOnly, true)
  let card = snapshot(store, driver, projectId).project.threads.find(item => item.id === threadId)
  assert.equal(card.readOnly, true)
  assert.equal(card.envelope.mode, 'execution')
  assert.equal(card.envelope.modeBy, 'owner')
  assert.deepEqual(card.envelope.modeSourceIds, [])
  assert.equal(actions.setTaskReadOnly({ projectId, threadId, readOnly: false }).readOnly, false)
  card = snapshot(store, driver, projectId).project.threads.find(item => item.id === threadId)
  assert.equal(card.readOnly, false)
  assert.equal(card.envelope.mode, 'execution')
  assert.equal(client.taskEnvelopeView(project, card).mode, '执行（允许修改）')
  const analysis = actions.openThread(project, { title: '只读分析', brief: '只看不改', mode: 'analysis', cite_message_ids: [] })
  assert.equal(snapshot(store, driver, projectId).project.threads.find(item => item.id === analysis.threadId).readOnly, true)
  actions.setTaskReadOnly({ projectId, threadId: analysis.threadId, readOnly: false })
  const allowed = snapshot(store, driver, projectId).project.threads.find(item => item.id === analysis.threadId)
  assert.equal(allowed.envelope.mode, 'analysis', 'the work category is kept')
  assert.equal(allowed.readOnly, false, 'the explicit permission is kept separately from the category')
  assert.equal(client.taskEnvelopeView(project, allowed).mode, '分析（允许修改）')
  const key = workerKey(threadId)
  assert.equal(isReadOnly(project, key), false, 'the old task now explicitly allows workspace changes')
  actions.setTaskReadOnly({ projectId, threadId, readOnly: true })
  assert.equal(isReadOnly(project, key), true, 'an explicit refusal also holds for a writable work category')
  assert.equal(allowedTool(project, key, 'write'), false)
  assert.equal(allowedTool(project, workerKey(analysis.threadId), 'write'), true, 'allowing the workspace really permits writes even though the task is still analysis')
  assert.equal(allowedTool(project, workerKey(analysis.threadId), 'edit'), true)
})