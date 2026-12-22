import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { registerRoutes, ACTION_PATH, snapshot } from '../lib/http.js'
import { ProjectStore, workerKey } from '../lib/store.js'
import { Actions } from '../lib/actions.js'
import { allowedTool } from '../lib/runtime/wake.js'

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
  assert.equal('readOnly' in card, false, 'the card no longer exposes a plugin permission flag')
  assert.deepEqual(card.envelope, thread.envelope, 'legacy envelopes replay as stored, but their readOnly flag is ignored')
  assert.equal(snapshot(store, driver, projectId).canSetReadOnly, undefined, 'the host no longer advertises a permission switch capability')
  assert.equal(client.taskRecovery(card).reason, '模型不可用')
  const view = client.taskEnvelopeView({ threads: [{ id: 't_a', title: '收集材料' }] }, card)
  assert.equal(view.mode, '分析', 'a legacy readOnly:true flag no longer labels the task read-only')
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
  assert.equal(changedView.mode, '分析', 'mode changes no longer append a permission label')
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


test('task envelopes show the work mode only; workspace permission is no longer a plugin setting', async t => {
  const client = loadClient()
  const view = packet => client.taskEnvelopeView({}, { envelope: packet })
  assert.equal(view({ version: 1, mode: 'analysis', readOnly: true }).mode, '分析')
  assert.equal(view({ version: 1, mode: 'implementation', readOnly: false }).mode, '实施')
  assert.equal(view({ version: 1, mode: 'review', readOnly: true, modeBy: 'owner' }).mode, '审查')
  assert.equal(typeof client.taskReadOnlyBlocker, 'undefined')
  assert.doesNotMatch(source, /setTaskReadOnly|工作区权限|canSetReadOnly/)
  const routes = new Map()
  const dispose = registerRoutes({ connection: { fetch: { register(r) { routes.set(r.path, r.fetch); return () => {} } } } }, { actions: {}, driver: {}, store: { onChange: () => () => {} } })
  t.after(dispose)
  const res = await routes.get(ACTION_PATH)(new Request('http://localhost' + ACTION_PATH, { method: 'POST', body: JSON.stringify({ op: 'setTaskReadOnly', projectId: 'p', threadId: 't', readOnly: false }) }))
  assert.equal(res.status, 400)
})

test('DSH owns the permission: an analysis task has no plugin readOnly flag and the runtime allows writes', t => {
  const root = mkdtempSync(join(tmpdir(), 'mira-dsh-perm-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ProjectStore(root, { warn() {} });store.load()
  const driver = { status: () => 'idle', deliver() {}, childrenOf: () => [] }
  const actions = new Actions(store, driver)
  const { projectId } = actions.createProject({ name: '权限' })
  const project = store.get(projectId)
  const analysis = actions.openThread(project, { title: '分析任务', brief: '分析原因', mode: 'analysis', cite_message_ids: [] })
  const card = snapshot(store, driver, projectId).project.threads.find(item => item.id === analysis.threadId)
  assert.equal(card.envelope.mode, 'analysis')
  assert.equal('readOnly' in card.envelope, false)
  assert.equal('readOnly' in card, false)
  assert.equal(typeof actions.setTaskReadOnly, 'undefined')
  const key = workerKey(analysis.threadId)
  assert.equal(allowedTool(project, key, 'write'), true)
  assert.equal(allowedTool(project, key, 'edit'), true)
  assert.equal(allowedTool(project, key, 'schedule_wake'), false, 'the lab still lacks a local scheduler')
})
