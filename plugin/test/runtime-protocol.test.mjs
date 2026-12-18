import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProjectStore, workerKey } from '../lib/store.js'
import { Driver } from '../lib/driver.js'
import { Actions } from '../lib/actions.js'
import { createTools } from '../lib/tools.js'
import { ExternalRuntime } from '../lib/external-runtime.js'
import { allowedTool, deliverWake, runtimePrompt, trackTool, turnState } from '../lib/runtime/wake.js'
import { PostgresRuntime } from '../lib/runtime/postgres.js'
import { ProjectControl } from '../lib/runtime/control.js'

const FAKE = [
  "import { appendFileSync, readFileSync } from 'node:fs'",
  "import { request } from 'node:http'",
  "import { createInterface } from 'node:readline'",
  "const args = process.argv.slice(2), config = JSON.parse(readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8'))",
  "const socketPath = config.mcpServers['mira-project'].args[1], mode = process.env.FAKE_MODE, log = process.env.FAKE_LOG",
  "const rpc = (name, input, callId, clientId = 'cli-fixed') => new Promise((resolve, reject) => {",
  "  const req = request({ socketPath, path: '/call', method: 'POST', headers: { 'content-type': 'application/json' } }, res => {",
  "    let data = ''; res.setEncoding('utf8'); res.on('data', chunk => { data += chunk }); res.on('end', () => {",
  "      const value = JSON.parse(data); appendFileSync(log, JSON.stringify({ kind: 'rpc', name, callId, socketPath, response: value }) + '\\n')",
  "      if (res.statusCode !== 200 || value.error) reject(new Error(value.error || 'bridge ' + res.statusCode)); else resolve(value)",
  "    })",
  "  }); req.on('error', reject); req.end(JSON.stringify({ name, args: input, clientId, callId }))",
  "})",
  "createInterface({ input: process.stdin, crlfDelay: Infinity }).once('line', line => { run(line).catch(error => { console.error(error); process.exit(1) }) })",
  "const finish = text => { console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'native-test-fixed' })); console.log(JSON.stringify({ type: 'result', subtype: 'success', session_id: 'native-test-fixed', result: text, is_error: false })) }",
  "async function run(line) {",
  "  appendFileSync(log, JSON.stringify({ kind: 'prompt', prompt: JSON.parse(line).message.content[0].text }) + '\\n')",
  "  await rpc('inbox_read', {}, 'inbox')",
  "  if (mode === 'empty') return finish('')",
  "  if (mode === 'text') return finish('已解释完成')",
  "  if (mode === 'delivery') {",
  "    const input = { summary: '报告已写', message: '报告已写完，请验收', request_id: 'delivery-req-1' }",
  "    const [a, b] = await Promise.all([rpc('complete_delivery', input, 'deliver'), rpc('complete_delivery', input, 'deliver')])",
  "    appendFileSync(log, JSON.stringify({ kind: 'duplicates', a: a.text, b: b.text }) + '\\n'); return finish('最终文字不是第二条交付')",
  "  }",
  "  const [a, b] = await Promise.all([rpc('post_message', { text: '模拟交付说明' }, 'post'), rpc('post_message', { text: '模拟交付说明' }, 'post')])",
  "  appendFileSync(log, JSON.stringify({ kind: 'duplicates', a: a.text, b: b.text }) + '\\n'); return finish('最终回答不应重复发送')",
  "}",
].join('\n');

function raw(socketPath, name, args) {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path: '/call', method: 'POST', headers: { 'content-type': 'application/json' } }, res => {
      let body = ''; res.setEncoding('utf8'); res.on('data', chunk => { body += chunk }); res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(body) }))
    })
    req.on('error', reject); req.end(JSON.stringify({ name, args, clientId: 'stale-client', callId: 'stale-call' }))
  })
}

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'mira-runtime-protocol-')), fakePath = join(root, 'fake-cli.mjs'), logPath = join(root, 'log.jsonl')
  writeFileSync(fakePath, FAKE); if (process.platform !== 'win32') chmodSync(fakePath, 0o700)
  const store = new ProjectStore(join(root, 'data'), { warn() {} }); store.load()
  const ctx = { logger: { warn() {} }, agents: { withoutInitiator: fn => fn(), get: () => undefined }, sessions: { flush: async () => {} }, get: () => undefined }
  const driver = new Driver(ctx, store, content => ({ content })); driver.schedule = () => {}
  const actions = new Actions(store, driver), tools = createTools({ defineTool: d => d, store, driver, actions }), state = { mode: 'reply' }
  const external = new ExternalRuntime(ctx, store, driver, actions, tools, { root: join(root, 'runtime'), timeoutMs: 15000, inactivityMs: 5000, loadOar: async () => null,
    spawn: (_command, args, options) => spawn(process.execPath, [fakePath, ...args], { ...options, env: { ...options.env, FAKE_MODE: state.mode, FAKE_LOG: logPath } }) })
  driver.external = external
  t.after(async () => { await external.stop(); rmSync(root, { recursive: true, force: true }) })
  const { projectId } = actions.createProject({ name: '运行时协议模拟' }), project = store.get(projectId)
  project.members.find(member => member.id === 'engineer').runtimeSelection = { provider: 'claude', deviceId: 'local' }
  const { threadId } = actions.openThread(project, { title: '模拟执行', brief: '核对外部回执', assignee: '工程师' })
  const key = workerKey(threadId), logs = () => existsSync(logPath) ? readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
  const slot = { running: false, again: false, reason: 'spawn', wokenThrough: 0 }
  const replies = () => project.threads.get(threadId).messageIds.map(id => project.messages.get(id)).filter(message => message.author.kind === 'assistant')
  return { project, projectId, threadId, key, action: actions, driver, external, state, slot, logs, replies, store }
}

test('read-only capability gate blocks mutation but permits explicit shared reporting', async t => {
  const f = setup(t); f.action.ownerPost({ projectId: f.projectId, threadId: f.threadId, text: '做只读分析' })
  const { threadId } = f.action.openThread(f.project, { title: '只读分析', brief: '查看并给出结论', assignee: '工程师', mode: 'analysis' }), key = workerKey(threadId)
  assert.equal(f.project.threads.get(threadId).envelope.readOnly, true)
  for (const name of ['write', 'edit', 'bash', 'device_fs_write', 'device_exec']) assert.equal(allowedTool(f.project, key, name), false, name)
  for (const name of ['project_files_write', 'artifact_publish', 'post_message', 'complete_delivery', 'inbox_read']) assert.equal(allowedTool(f.project, key, name), true, name)
  assert.equal(allowedTool(f.project, f.key, 'write'), true)
  const prompt = runtimePrompt(f.project, key, new Set(['inbox_read', 'post_message', 'project_files_write', 'complete_delivery']))
  assert.match(prompt, /只读任务.*project_files_write/)
  assert.match(prompt, /这是平台唤醒.*post_message/)
  assert.throws(() => f.external.ensure(f.project, key), /只读任务.*切换为 DSH/)
  await assert.rejects(f.external.takeover(f.project, key), /只读任务.*切换为 DSH/)
})

test('tool receipts survive platform-only turns without losing the delivery or silence constraints', async () => {
  let concluded = 0; const turn = { platform: false, replied: false, readThrough: 0 }
  await trackTool(turn, 'inbox_read', async () => ({ text: '有消息', readThrough: 17 }), {})
  assert.equal(turn.readThrough, 17); assert.equal(turn.platform, false)
  await trackTool(turn, 'artifact_publish', async () => ({ result: '{}', platform: true, published: true, concluded: false }), { concludeTurn() { concluded++ } })
  assert.equal(turn.published, true); assert.equal(concluded, 0)
  await trackTool(turn, 'post_message', async () => ({ result: '已发送', platform: true, replied: true, lastPostSeq: 42 }), {})
  assert.equal(turn.lastPostSeq, 42); assert.equal(turnState(turn).lastPostSeq, 42)
  const delivery = { messageId: 'm_delivered', requestId: 'req-1' }
  await trackTool(turn, 'complete_delivery', async () => ({ result: '已交付，待验收。', platform: true, replied: true, concluded: true, delivery }), { concludeTurn() { concluded++ } })
  assert.equal(concluded, 1); assert.deepEqual(turn.delivery, delivery); assert.equal(turnState(turn).published, true); assert.equal(turnState(turn).delivery.messageId, 'm_delivered')
  await assert.rejects(trackTool(turn, 'complete_delivery', async () => { throw new Error('清单不完整') }, {}), /清单不完整/)
  assert.equal(turn.deliveryFailed, true); assert.equal(turnState(turn).deliveryFailed, true)
  assert.deepEqual(Object.keys(turnState(turn)).sort(), ['delivery', 'deliveryFailed', 'lastPostSeq', 'published'])
})

test('platform wake confirms the whole batch before acknowledging and keeps the explicit reply requirement', async t => {
  const f = setup(t); f.action.ownerPost({ projectId: f.projectId, threadId: f.threadId, text: '请核对并回答' })
  const unread = f.store.unread(f.project, f.key), last = unread.at(-1).seq
  const turn = { platform: false, replied: false, readThrough: 0, deliveryFailed: false }, calls = []
  await assert.rejects(deliverWake(f.project, f.key, unread, 'message', '', turn, async text => { calls.push(text) }), /收件箱尚未读完/) 
  assert.equal(calls.length, 2, 'first wake and one corrective follow-up')
  assert.match(calls[0], /先调用 inbox_read/); assert.match(calls[1], /no_platform_call/)
  assert.equal(turn.readThrough, 0, 'a failed no-tool wake never confirms its unread batch')
  const second = { platform: false, replied: false, readThrough: 0, deliveryFailed: false }, again = []
  await assert.rejects(deliverWake(f.project, f.key, unread, 'message', '', second, async text => { again.push(text) }), /收件箱尚未读完/)
  assert.equal(second.readThrough, 0)
  const published = { platform: false, replied: false, readThrough: last, deliveryFailed: false }, notice = []
  await trackTool(published, 'artifact_publish', async () => ({ result: '{}', platform: true, published: true }), {})
  await assert.rejects(deliverWake(f.project, f.key, unread, 'message', '', published, async text => { notice.push(text) }), /未成功回复或交付/)
  assert.equal(notice.length, 2); assert.match(notice[1], /file_without_words/)
})

test('a completed delivery confirms read messages once and reports the receipt', async t => {
  const f = setup(t); f.action.ownerPost({ projectId: f.projectId, threadId: f.threadId, text: '请交付报告' })
  const unread = f.store.unread(f.project, f.key), turn = { platform: false, replied: false, readThrough: 0, deliveryFailed: false }, calls = []
  await trackTool(turn, 'inbox_read', async () => ({ text: 'ok', readThrough: unread.at(-1).seq }), {})
  let concluded = false
  await trackTool(turn, 'complete_delivery', async () => ({ result: '已交付，待验收。', platform: true, replied: true, concluded: true, delivery: { messageId: 'm1', requestId: 'r1' } }), { concludeTurn() { concluded = true } })
  const receipt = await deliverWake(f.project, f.key, unread, 'message', '', turn, async text => { calls.push(text) })
  assert.equal(calls.length, 1); assert.equal(concluded, true); assert.equal(receipt.nudged, false); assert.equal(receipt.unanswered, false)
  const failed = { platform: true, replied: true, readThrough: unread.at(-1).seq, deliveryFailed: true }, notices = []
  await assert.rejects(deliverWake(f.project, f.key, unread, 'retry', '', failed, async text => { notices.push(text) }), /未成功回复或交付/)
  assert.match(notices[1], /交付未成功/)
})

test('external bridge deduplicates an identical retry, survives into a new round without replaying cached effects', async t => {
  const f = setup(t); f.state.mode = 'reply'
  await f.driver.run(f.projectId, f.key, f.slot)
  assert.equal(f.project.turns.get(f.key).failed, false)
  assert.equal(f.replies().length, 1); assert.equal(f.replies()[0].text, '模拟交付说明')
  const first = f.logs().filter(entry => entry.kind === 'duplicates'); assert.equal(first.length, 1); assert.equal(first[0].a, first[0].b)
  f.action.ownerPost({ projectId: f.projectId, threadId: f.threadId, text: '再来一次' }); f.slot.reason = 'message'
  await f.driver.run(f.projectId, f.key, f.slot)
  assert.equal(f.project.turns.get(f.key).failed, false); assert.equal(f.replies().length, 2); assert.equal(f.replies()[1].text, '模拟交付说明')
  const duplicates = f.logs().filter(entry => entry.kind === 'duplicates'); assert.equal(duplicates.length, 2, 'each round executed once; same retry text was served from its own round')
  assert.notEqual(duplicates[0].a, duplicates[1].a, 'a later round must not receive the previous round\'s cached message id')
})

test('external final text is a visible fallback only without an explicit platform reply, and an empty reply fails', async t => {
  const f = setup(t); f.state.mode = 'text'; f.action.ownerPost({ projectId: f.projectId, threadId: f.threadId, text: '解释一下' })
  await f.driver.run(f.projectId, f.key, f.slot)
  assert.equal(f.project.turns.get(f.key).failed, false); assert.equal(f.replies().length, 1); assert.equal(f.replies()[0].text, '已解释完成')
  const g = setup(t); g.state.mode = 'empty'; g.action.ownerPost({ projectId: g.projectId, threadId: g.threadId, text: '请回答' })
  await g.driver.run(g.projectId, g.key, g.slot)
  assert.equal(g.project.turns.get(g.key).failed, true); assert.match(g.project.turns.get(g.key).error, /没有给出有效回复/)
  assert.equal(g.replies().length, 0); assert.equal(g.logs().filter(entry => entry.kind === 'prompt').length, 1)
})

test('complete_delivery through the external bridge runs once for a retried MCP request and acknowledges once', async t => {
  const f = setup(t); f.state.mode = 'delivery'
  await f.driver.run(f.projectId, f.key, f.slot)
  assert.equal(f.project.turns.get(f.key).failed, false); assert.equal(f.project.threads.get(f.threadId).state, 'review_ready'); assert.equal(f.replies().length, 1)
  const duplicates = f.logs().filter(entry => entry.kind === 'duplicates'); assert.equal(duplicates.length, 1); assert.equal(duplicates[0].a, duplicates[0].b); assert.match(duplicates[0].a, /已交付，待用户验收/)
  assert.equal(f.project.events.filter(event => event.type === 'thread.updated' && event.delivery).length, 1)
})

test('a previous binding\'s bridge cannot mutate after takeover, and an aborted pre-dispatch round closes its new bridge', async t => {
  const f = setup(t); f.state.mode = 'reply'; await f.driver.run(f.projectId, f.key, f.slot)
  const socketPath = f.logs().find(entry => entry.kind === 'rpc').socketPath, before = f.replies().length
  f.store.append(f.projectId, { type: 'session.bound', key: f.key, sessionId: 'native-other', runtime: 'dsh', node: 'local', generation: 2, configRevision: f.project.configRevision ?? 0 })
  const result = await raw(socketPath, 'post_message', { text: '过期桥不应发送' })
  assert.equal(result.status, 400); assert.match(result.body.error, /切换执行方式|旧执行者/); assert.equal(f.replies().length, before)
  const g = setup(t); g.state.mode = 'reply'; const bridgesBefore = g.external.bridges.size
  await assert.rejects(g.external.run({ project: g.project, key: g.key, unread: g.store.unread(g.project, g.key), reason: 'spawn', addressed: false, beforeDispatch: () => { throw Object.assign(new Error('抢占'), { stale: true }) } }), error => error.stale === true && /抢占/.test(error.message))
  assert.equal(g.external.bridges.size, bridgesBefore); assert.equal(g.logs().filter(entry => entry.kind === 'prompt').length, 0)
})
