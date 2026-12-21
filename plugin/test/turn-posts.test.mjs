import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

let client
runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
  window: { __ModuleLoader__: { load(definition) { client = definition.factory(() => ({})) } } },
})

// DSH's turn location: steps, each with its assistant-step blocks.
const step = (...blocks) => ({ data: new Map([['assistant-step', { blocks }]]) })
const tool = (callId, name, args) => ({ kind: 'tool-call', callId, name, argsRaw: typeof args === 'string' ? args : JSON.stringify(args) })

test('a finished turn gives back what it said through post_message, in order, and nothing else', () => {
  const turn = { turn: 7, status: 'closed', steps: [
    step(tool('a', 'bash', { command: 'ls' })),
    step({ kind: 'text', text: '内心独白' }, tool('b', 'post_message', { text: '  第一条\n换行  ', file_paths: ['x.md'] })),
    step(tool('c', 'post_message', { text: '' }), tool('d', 'post_message', '{"text":')),
    step(tool('e', 'post_message', { text: '第二条' }), tool('f', 'no_reply', { reason: '已回复' })),
    {},
  ] }
  assert.deepEqual(JSON.parse(JSON.stringify(client.turnPosts(turn))), [{ id: 'b', text: '第一条\n换行' }, { id: 'e', text: '第二条' }])
})

test('a turn with no steps, or no words for the owner, gives back nothing', () => {
  assert.equal(client.turnPosts(undefined).length, 0)
  assert.equal(client.turnPosts({ steps: [step(tool('a', 'no_reply', { reason: 'x' }))] }).length, 0)
})

// DSH 0.3: the plain assistant-step blocks carry no tool result, and under the default PTC preset the visible call is
// run_code while post_message / complete_delivery are sub-calls. The assembled chat snapshot has both.
const settled = (callId, name, args, text, isError = false, subCalls = []) => ({
  kind: 'tool-result', callId, name, call: { name, argsRaw: JSON.stringify(args) },
  content: [{ type: 'text', text }], isError, subCalls,
})
const started = (callId, name, args, subCalls = []) => ({ phase: 'start', callId, name, argsRaw: JSON.stringify(args), subCalls })
const chatOf = (turn, nodes) => ({
  locations: { getTurn: n => n === turn ? Object.keys(nodes) : [] },
  nodes: { get: key => nodes[key] },
})
const receipt = (id, request) => `已交付，待用户验收。消息编号 ${id}，请求编号 ${request}。`

test('a delivery made inside run_code is read from the chat tool nodes, not the plain assistant blocks', () => {
  // The real turn.steps shape: a tool-call block with no content and no result.
  const turn = { turn: 1, status: 'closed', steps: [step({ kind: 'tool-call', callId: 'r1', name: 'run_code', argsRaw: '{"code":"await tools.complete_delivery(...)"}' })] }
  const message = '  成片做好了：结论第一行\n第二行  '
  const args = { summary: '完成', message, file_paths: ['a.mp4', ' a.mp4 ', '', 3] }
  const root = settled('r1', 'run_code', { code: 'await tools.complete_delivery(...)' }, '卡片已更新：summary、checklist、state。\n' + receipt('m_1', 'req-1'), false, [
    settled('r1:ptc:1', 'update_card', { state: 'review_ready' }, '卡片已更新：summary、checklist、state。'),
    settled('r1:ptc:2', 'complete_delivery', args, receipt('m_1', 'req-1')),
  ])
  const chat = chatOf(1, {
    'assistant:1:1': { kind: 'assistant-step' },
    'tool:r1': { kind: 'tool-call', data: { root } },
    'turn-tail:1': { kind: 'turn-tail' },
  })
  assert.deepEqual(JSON.parse(JSON.stringify(client.turnPosts(turn))), [], 'without the chat snapshot a PTC delivery is invisible')
  const posts = JSON.parse(JSON.stringify(client.turnPosts(turn, chat)))
  assert.deepEqual(posts, [{ id: 'r1:ptc:2', text: '成片做好了：结论第一行\n第二行', files: ['a.mp4'] }])
})

test('progress and a later delivery inside one program keep call order; failed calls and duplicates stay hidden', () => {
  const turn = { turn: 2, status: 'closed', steps: [] }
  const root = settled('r2', 'run_code', { code: '...' }, 'ok', false, [
    settled('r2:ptc:1', 'post_message', { text: '先报进度' }, '已发送。'),
    settled('r2:ptc:2', 'post_message', { text: '失败的进度' }, '工具被拒绝', true),
    settled('r2:ptc:3', 'complete_delivery', { message: '失败的交付' }, '任务版本已变化', true),
    settled('r2:ptc:4', 'complete_delivery', { message: '第一版交付', request_id: 'deliver-1' }, receipt('m_2', 'deliver-1')),
    // A retry of the same delivery reports the same persisted message and must not repeat it.
    settled('r2:ptc:5', 'complete_delivery', { message: '重复的交付', request_id: 'deliver-1' }, '已交付过，未重复发送。消息编号 m_2，请求编号 deliver-1。'),
  ])
  // Top-level calls (non-PTC presets) live as their own root tool nodes and are read the same way.
  const topPost = settled('t1', 'post_message', { text: '直接发送的说明' }, '已发送。')
  const topFailed = settled('t2', 'post_message', { text: '直接失败' }, '没有发出去', true)
  const topDelivery = settled('t3', 'complete_delivery', { message: '第二版交付' }, receipt('m_3', 'deliver-2'))
  const chat = chatOf(2, {
    'tool:r2': { kind: 'tool-call', data: { root: { ...root, subCalls: [...root.subCalls, settled('r2:ptc:6', 'update_card', { state: 'done' }, '卡片已更新')] } } },
    'tool:t1': { kind: 'tool-call', data: { root: topPost } },
    'tool:t2': { kind: 'tool-call', data: { root: topFailed } },
    'tool:t3': { kind: 'tool-call', data: { root: topDelivery } },
  })
  const posts = JSON.parse(JSON.stringify(client.turnPosts(turn, chat)))
  assert.deepEqual(posts.map(p => [p.id, p.text]), [['r2:ptc:1', '先报进度'], ['r2:ptc:4', '第一版交付'], ['t1', '直接发送的说明'], ['t3', '第二版交付']])
})

test('a snapshot that does not cover the turn falls back to the step blocks; a covered turn with no posts stays empty', () => {
  const legacyTurn = { turn: 7, status: 'closed', steps: [step(tool('b', 'post_message', { text: '旧版直接发的话' }))] }
  const empty = { locations: { getTurn: () => [] }, nodes: { get: () => undefined } }
  assert.deepEqual(JSON.parse(JSON.stringify(client.turnPosts(legacyTurn, empty))), [{ id: 'b', text: '旧版直接发的话' }])
  const broken = { locations: { getTurn: () => { throw new Error('inactive session') } }, nodes: { get: () => undefined } }
  assert.deepEqual(JSON.parse(JSON.stringify(client.turnPosts(legacyTurn, broken))), [{ id: 'b', text: '旧版直接发的话' }])
  // A covered turn whose only node is an assistant step has no tool result: an unconfirmed block in turn.steps must not leak out.
  const covered = chatOf(7, { 'assistant:7:1': { kind: 'assistant-step' } })
  assert.deepEqual(JSON.parse(JSON.stringify(client.turnPosts(legacyTurn, covered))), [])
})

test('the tail subscribes to the session chat view and passes the snapshot into turnPosts', () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(source, /shell\.uiConversation = ctx\.uiConversation;/)
  assert.match(source, /shell\.uiConversation\.binding\(sessionId\)\.target\("chat"\)/)
  assert.match(source, /const posts = useTurnPosts\(turn, sessionId\);/)
  assert.match(source, /closed \? turnPosts\(turn, chat\) : \[\]/)
  assert.match(source, /id: "mira-projects-posts", order: -10, priority: 10, locale: NS, inject: \(sessionId\) => \(\{ sessionId \}\) \}, TurnPostsTail/)
})
