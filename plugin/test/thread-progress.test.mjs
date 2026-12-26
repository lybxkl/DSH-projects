import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runInNewContext } from 'node:vm'
import { ProjectStore, COORDINATOR } from '../lib/store.js'
import { ThreadProgress, checkProgress, checkOverview, material, fingerprint, waitsOnOwner, overviewMaterial, MIN_GAP_MS, SETTLE_MS, MAX_TRIES, OVERVIEW_GAP_MS } from '../lib/thread-progress.js'

const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime()
const reply = JSON.stringify({ now: '装好了，就差你在弹窗里点允许', waiting: '点一下弹窗里的允许', next: '你点完我就装好并打开', milestones: [{ ref: 'e2', text: '确认你用的是 Windows' }, { ref: 'e1', text: '定下装 Elfy 本身' }, { ref: 'e99', text: '编的' }] })

const byKind = c => c.system.includes('看板顶上') ? '{"text":"会员方案做完了，安装还差你点一下"}' : reply
function setup(t, { answer = byKind } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mira-progress-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ProjectStore(root, { warn() {} }); store.load()
  store.append('p1', { type: 'project.created', name: '逗逗', instructions: '做出逗逗 2.0', nonce: 'n', members: [{ id: 'owner', kind: 'human', name: '我' }, { id: COORDINATOR, kind: 'assistant', role: 'coordinator', name: '项目助理' }] })
  store.append('p1', { type: 'thread.opened', threadId: 't1', title: '装好 Elfy', brief: '装成能打开的应用', assignee: COORDINATOR, priority: 'P2', checklist: [], by: { kind: 'assistant', id: COORDINATOR } })
  store.append('p1', { type: 'message.posted', messageId: 'm1', threadId: 't1', author: { kind: 'human', id: 'owner' }, trust: 'principal', text: '我是 Windows 电脑', mentions: [], to: [], attachments: [] })
  store.append('p1', { type: 'thread.updated', threadId: 't1', patch: { checklist: [{ text: '找到安装包', done: true }, { text: '装好并打开', done: false }] } })
  let clock = at(18, 12)
  const calls = []
  const progress = new ThreadProgress({ store, now: () => clock, complete: async c => { calls.push(c); return typeof answer === 'function' ? answer(c, calls.length) : answer } })
  return { store, progress, calls, set: v => { clock = v }, get: () => clock, thread: () => store.get('p1').threads.get('t1'), project: () => store.get('p1') }
}

test('the summary is checked: milestones keep only records it was shown, at their time, oldest first; 等你 only when the task waits', t => {
  const { project, thread } = setup(t)
  const m = material(project(), thread(), at(18, 12))
  assert.match(m.text, /\[e1\] .*开出任务「装好 Elfy」/)
  assert.match(m.text, /怎么算完成（1\/2）/)
  const working = checkProgress(reply, m)
  assert.equal(working.waiting, '', 'a working task does not wait on the owner, whatever the model says')
  assert.deepEqual(working.milestones.map(x => x.text), ['定下装 Elfy 本身', '确认你用的是 Windows'])
  assert.ok(working.milestones.every(x => x.at === m.items.get('e1') || x.at === m.items.get('e2')))
  assert.equal(checkProgress(reply, { ...m, waits: true }).waiting, '点一下弹窗里的允许')
  assert.throws(() => checkProgress('不是 JSON', m), /not_json/)
  assert.throws(() => checkProgress(JSON.stringify({ now: 'x'.repeat(60) }), m), /now_too_long/)
  assert.throws(() => checkProgress(JSON.stringify({ now: '改好了 lib/client.js' }), m), /leaks/)
  assert.throws(() => checkProgress(JSON.stringify({ now: '写好了 pricing-history.md' }), m), /leaks/)
  assert.equal(checkProgress(JSON.stringify({ now: '在 Mac/Windows 上都能打开，2/4 做完' }), m).now, '在 Mac/Windows 上都能打开，2/4 做完')
  assert.equal(checkOverview('{"text":"会员方案做完了"}').text, '会员方案做完了')
})

test('a task waits on the owner when it asks, delivers or fails; never once it is done', t => {
  const { store, project, thread } = setup(t)
  assert.equal(waitsOnOwner(project(), thread()), false)
  store.append('p1', { type: 'thread.updated', threadId: 't1', patch: { state: 'review_ready' } })
  assert.equal(waitsOnOwner(project(), thread()), true)
  store.append('p1', { type: 'thread.updated', threadId: 't1', patch: { state: 'done', resolved: true } })
  assert.equal(waitsOnOwner(project(), thread()), false)
})

test('a new task is summarised at once; a changed one waits to settle and for the gap; the result lands on the task', async t => {
  const { store, progress, calls, set, get, thread, project } = setup(t)
  assert.equal((await progress.tick()).length, 1)
  assert.equal(calls.length, 2, 'one task, then the project overview')
  assert.equal(thread().progress.now, '装好了，就差你在弹窗里点允许')
  assert.equal(thread().progress.fingerprint, fingerprint(project(), thread()))
  assert.ok(project().progress.text, 'the overview is written too')
  assert.equal((await progress.tick()).length, 0, 'nothing changed, nothing rewritten')
  store.append('p1', { type: 'message.posted', messageId: 'm2', threadId: 't1', author: { kind: 'assistant', id: COORDINATOR }, trust: 'relay', text: '找到了安装包', mentions: [], to: [], attachments: [] })
  assert.equal((await progress.tick()).length, 0, 'first sight of the change: let it settle')
  set(get() + SETTLE_MS + 1)
  assert.equal((await progress.tick()).length, 0, 'still inside the gap since the last summary')
  set(get() + MIN_GAP_MS)
  assert.equal((await progress.tick()).length, 1)
  // Restart: the summary is back from the log, and nothing is rewritten.
  const again = new ProjectStore(store.root, { warn() {} }); again.load()
  assert.equal(again.get('p1').threads.get('t1').progress.now, '装好了，就差你在弹窗里点允许')
  assert.equal(again.get('p1').progress.text, project().progress.text)
})

test('an answer that is too long is asked once more; one that keeps failing stops after a few tries and keeps the old one', async t => {
  const { progress, calls, thread, set, get } = setup(t, { answer: (c, n) => n === 1 ? JSON.stringify({ now: '长'.repeat(60) }) : n === 2 ? reply : '{"text":"概况"}' })
  await progress.tick()
  assert.match(calls[1].input, /now 超过 40 字了/)
  assert.equal(thread().progress.now, '装好了，就差你在弹窗里点允许')

  const bad = setup(t, { answer: c => c.system.includes('看板顶上') ? '{"text":"概况"}' : 'nope' })
  for (let i = 0; i < MAX_TRIES + 2; i++) { await bad.progress.tick(); bad.set(bad.get() + MIN_GAP_MS + 1) }
  assert.equal(bad.calls.filter(c => !c.system.includes('看板顶上')).length, MAX_TRIES)
  assert.equal(bad.thread().progress, undefined)
  void set; void get
})

test('progress records stay out of 今天\'s counts and the task timeline', t => {
  const src = readFileSync(new URL('../lib/today.js', import.meta.url), 'utf8')
  assert.match(src, /p\.events\.filter\(e => e\.removed !== true && inDay\(e\.at\) && !PROGRESS_TYPES\.has\(e\.type\)\)/)
  const { store, thread } = setup(t)
  store.append('p1', { type: 'thread.progress', forThread: 't1', fingerprint: 'x', now: '一句话', waiting: '', next: '', milestones: [], rules: 1 })
  assert.equal(thread().progress.now, '一句话')
  const before = store.get('p1').updatedAt
  store.append('p1', { type: 'project.progress', fingerprint: 'y', text: '概况', rules: 1, at: before + 1 })
  assert.equal(store.get('p1').updatedAt, before, 'a summary does not move the project up the list')
  assert.equal(thread().messageIds.length, 1, 'a summary is not a message')
})

test('the board row: 现在 from the summary, 等你 only while it waits, a bar with the step, else what it showed before', () => {
  let client
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  runInNewContext(source, { window: { __ModuleLoader__: { load(definition) { client = definition.factory(() => ({})) } } } })
  const plain = x => JSON.parse(JSON.stringify(x))
  const checklist = [{ text: '找到安装包', done: true }, { text: '装好并打开\n细节', done: false }, { text: '告诉你怎么登录', done: false }]
  const b = plain(client.taskBrief({ state: 'blocked', checklist, summary: '旧状态', progress: { now: '装好了。', waiting: '点允许', next: '装好', milestones: [{ at: 1, text: 'x' }] } }))
  assert.equal(b.now, '装好了')
  assert.equal(b.waiting, '点允许')
  assert.deepEqual(b.bar, { done: 1, total: 3, step: '装好并打开' })
  assert.equal(plain(client.taskBrief({ state: 'working', progress: { now: 'a', waiting: '点允许' } })).waiting, '', 'not waiting any more: no 等你')
  const old = plain(client.taskBrief({ state: 'working', summary: '执行者的状态' }))
  assert.equal(old.now, '执行者的状态')
  assert.equal(old.written, false)
  assert.equal(plain(client.taskBrief({ state: 'done', checklist })).bar, null)
  const archived = plain(client.taskBrief({ state: 'working', resolved: true, checklist, progress: { now: '旧摘要', waiting: '点允许', next: '继续做' } }))
  assert.equal(archived.bar, null, 'archived work has no active progress bar')
  assert.equal(archived.next, '', 'archived work has no next step')
  assert.equal(archived.waiting, '', 'archived work does not wait on the owner')
  assert.match(source, /q\.trim\(\) \? null : h\(ProjectGlance, \{ project \}\)/)
  assert.match(source, /\.mp4-row-wait\{[^}]*border-left:2px solid var\(--dsw-alias-state-business-primary,#4176e6\)/)
})

test('retracted words and withdrawn questions never reach the summariser; edits change the fingerprint', t => {
  const { store, project, thread } = setup(t)
  store.append('p1', { type: 'message.posted', messageId: 'm2', threadId: 't1', author: { kind: 'human', id: 'owner' }, trust: 'principal', text: '撤回的机密消息', mentions: [], to: [], attachments: [] })
  store.append('p1', { type: 'message.removed', messageId: 'm2', by: { kind: 'human', id: 'owner' } })
  store.append('p1', { type: 'relay.sent', relayId: 'r1', from: { kind: 'assistant', id: COORDINATOR }, fromThreadId: null, toThreadId: 't1', text: '撤回的转达', cited: [] })
  store.append('p1', { type: 'relay.removed', relayId: 'r1', by: { kind: 'human', id: 'owner' } })
  store.append('p1', { type: 'message.posted', messageId: 'm3', threadId: 't1', author: { kind: 'assistant', id: COORDINATOR }, trust: 'relay', text: '要不要删掉整个仓库', card: { kind: 'decision', decisionId: 'd1' }, mentions: [], to: [], attachments: [] })
  store.append('p1', { type: 'decision.requested', decisionId: 'd1', threadId: 't1', question: '要不要删掉整个仓库', options: [{ label: '删' }, { label: '不删' }], recommended: 1, messageId: 'm3', by: { kind: 'assistant', id: COORDINATOR } })
  store.append('p1', { type: 'decision.withdrawn', decisionId: 'd1', threadId: 't1', reason: '不改了', by: { kind: 'assistant', id: COORDINATOR } })
  const text = material(project(), thread()).text
  assert.doesNotMatch(text, /撤回的机密消息/)
  assert.doesNotMatch(text, /撤回的转达/)
  assert.doesNotMatch(text, /要不要删掉整个仓库/)
  assert.match(text, /我是 Windows 电脑/)
  const before = fingerprint(project(), thread())
  store.append('p1', { type: 'message.edited', messageId: 'm1', text: '我是 macOS 电脑' })
  assert.notEqual(fingerprint(project(), thread()), before, 'an edit must change the fingerprint')
  assert.match(material(project(), thread()).text, /我是 macOS 电脑/)
})

test('the project overview still refreshes after a task summary fails, and clears when no recent task is left', async t => {
  let taskOk = true, overviewText = '旧概况'
  const { store, progress, set, get, project } = setup(t, { answer: c => c.system.includes('看板顶上') ? JSON.stringify({ text: overviewText }) : taskOk ? reply : 'nope' })
  await progress.tick()
  assert.equal(project().progress.text, '旧概况')
  taskOk = false; overviewText = '新概况'
  store.append('p1', { type: 'thread.updated', threadId: 't1', patch: { state: 'review_ready' } })
  await progress.tick() // first sight of the change: settle
  for (let i = 0; i < MAX_TRIES; i++) { set(get() + MIN_GAP_MS + 1); await progress.tick() }
  assert.equal(progress.failed.get('t1').tries, MAX_TRIES)
  assert.equal(project().progress.text, '旧概况', 'overview is still inside its own cooldown')
  set(get() + OVERVIEW_GAP_MS + 1)
  await progress.tick() // no task summary was written this tick; the overview must still be reconsidered
  assert.equal(project().progress.text, '新概况')
  store.append('p1', { type: 'thread.updated', threadId: 't1', patch: { state: 'done', resolved: true }, at: at(10, 12) })
  await progress.tick()
  assert.equal(project().progress.text, '', 'an overview with no eligible task left is cleared')
})

test('the overview waiting count covers every eligible task, including ones older than the twelve in the prompt', () => {
  const now = at(18, 12), threads = new Map()
  for (let i = 0; i < 13; i++) threads.set('t' + i, { id: 't' + i, title: '任务' + i, state: i === 12 ? 'blocked' : 'working', resolved: false, updatedAt: now - i * 1000, checklist: [], decisionIds: [] })
  const m = overviewMaterial({ name: '测试项目', instructions: '', threads, decisions: new Map(), events: [] }, now)
  assert.match(m.text, /等他处理的任务：1 件/)
  assert.doesNotMatch(m.text, /任务12/, 'the oldest task is outside the twelve shown')
})
