import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProjectStore } from '../lib/store.js'
import { Driver } from '../lib/driver.js'

const waitFor = async (check, timeout = 2000) => {
  const until = Date.now() + timeout
  while (!check()) {
    if (Date.now() > until) throw new Error('条件等待超时')
    await new Promise(resolve => setTimeout(resolve, 8))
  }
}

/** A real event store and one controllable DSH-like executor; no model, network or real work is involved. */
function world(t, configure) {
  const root = mkdtempSync(join(tmpdir(), 'mira-driver-reliability-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ProjectStore(root, { warn() {} }); store.load()
  const p = store.get(store.createProject({ name: '唤醒可靠性' }).projectId)
  const threadId = 't1', key = 'w:' + threadId, id = p.id + '|' + key
  store.append(p.id, { type: 'thread.opened', threadId, title: '核对派发', brief: '检查派发确认与恢复', assignee: 'worker', openedBy: { kind: 'human', id: 'owner' }, at: Date.now() })
  store.append(p.id, { type: 'session.bound', key, sessionId: 's1', generation: 1, runtime: 'dsh' })
  const project = store.get(p.id), agents = new Map(), sent = [], steers = [], warnings = []
  let messageId = 0, wakeIndex = 0, driver
  const agent = {
    id: 's1', status: 'idle', session: { id: 's1', requestHeader: () => ({ config: { provider: 'p', model: 'm' } }) },
    followup(message) { sent.push(message); agent.status = 'running' },
    steer(message) { steers.push(message) },
    async whenIdle() {
      const turn = driver.turns.get(agent.id)
      const index = wakeIndex++
      if (configure?.whenIdle) await configure.whenIdle(turn, agent, index, driver)
      else { const unread = store.unread(project, key); turn.readThrough = unread.at(-1).seq; turn.platform = true;turn.replied = true }
      agent.status = 'idle'
    },
  }
  if (configure?.agent) configure.agent(agent)
  agents.set(agent.id, agent)
  const ctx = { agents: { get: sessionId => agents.get(sessionId), withoutInitiator: run => run() }, sessions: { async flush() {} }, logger: { warn(...args) { warnings.push(args) } }, get(name) { return name === 'llm' ? { resolveModelInfo: async () => ({ inputModalities: ['image'] }) } : undefined } }
  driver = new Driver(ctx, store, content => ({ id: 'driver-wake-' + (++messageId), source: { kind: 'mira-projects' }, content }), { handoffMs: 1 })
  driver.ensureAgent = async () => ({ agent, continuity: false, returning: false })
  driver.registerScoped = () => {}
  t.after(() => driver.stop())
  const say = (text, extra = {}) => store.append(p.id, { type: 'message.posted', messageId: 'm_' + (++messageId), threadId, text, author: { kind: 'human', id: 'owner' }, trust: 'principal', to: [key], ...extra })
  const slot = (extra = {}) => { const value = { running: false, again: false, wokenThrough: 0, timer: null, interrupted: false, signals: 0, consumedSignals: 0, ...extra };driver.slots.set(id, value);return value }
  return { root, store, p, project, threadId, key, id, driver, ctx, agent, sent, steers, warnings, say, slot }
}

test('native errors keep unread work, suppress automatic redo, and only an explicit retry succeeds', async t => {
  let first
  const w = world(t, { whenIdle(turn, agent, index, driver) {
    if (index === 0) {
      turn.readThrough = first.seq;turn.platform = true;turn.replied = true
      driver.observeEnd(agent.session, { type: 'turn/end', data: { reason: { kind: 'error', error: { message: 'quota exceeded' } } } })
    } else { turn.readThrough = w.store.unread(w.project, w.key).at(-1).seq;turn.platform = true;turn.replied = true }
  } })
  first = w.say('执行这个操作')
  await w.driver.run(w.p.id, w.key, w.slot())
  assert.equal(w.sent.length, 1, 'a failed turn must not receive a no-platform-call nudge')
  assert.equal(w.project.cursors.get(w.key) ?? 0, 0, 'an error after inbox_read does not acknowledge the work')
  assert.equal(w.store.unread(w.project, w.key).length, 1)
  assert.equal(w.project.turns.get(w.key).failed, true)
  assert.equal(w.project.turns.get(w.key).error, 'quota exceeded')
  assert.deepEqual(w.p.events.filter(e => ['turn.dispatched', 'inbox.acked', 'turn.ended'].includes(e.type)).map(e => e.type), ['turn.dispatched', 'turn.ended'])
  assert.equal(w.driver.modelFailure(w.agent), undefined)
  assert.equal(w.driver.canRetryTask(w.p.id, w.threadId), true)
  const later = w.say('另一条新要求')
  w.driver.deliver(later, 'message')
  await new Promise(resolve => setTimeout(resolve, 45))
  assert.equal(w.sent.length, 1, 'a new message must not automatically replay work that may have had side effects')
  assert.equal(w.driver.status(w.p.id, w.key), 'idle')
  assert.deepEqual(w.driver.retryTask(w.p.id, w.threadId), { ok: true, queued: true })
  await waitFor(() => w.sent.length === 2 && w.driver.status(w.p.id, w.key) === 'idle')
  assert.equal(w.store.unread(w.project, w.key).length, 0)
  assert.equal(w.project.cursors.get(w.key), later.seq)
  assert.equal(w.project.turns.get(w.key).failed, false)
  assert.match(w.sent[1].content[0].text, /先查任务记录和现有文件/, 'the manual retry carries an idempotency warning')
  assert.match(w.sent[1].content[0].text, new RegExp('unread="2" said="' + first.messageId + ',' + later.messageId + '"'), 'both still-unread message ids are carried, without duplicating either event')
  assert.equal(w.store.unread(w.project, w.key).length, 0)
  assert.throws(() => w.driver.retryTask(w.p.id, w.threadId), /没有待重试/)
})

test('partial inbox reads are acknowledged progressively and automatic catch-up is bounded', async t => {
  const w = world(t, { whenIdle(turn) {
    const unread = w.store.unread(w.project, w.key)
    const page = w.driver.slots.get(w.id)?.reason === 'retry' ? unread : unread.slice(0, 2)
    turn.readThrough = page.at(-1).seq;turn.platform = true;turn.replied = true
  } })
  const messages = Array.from({ length: 16 }, (_, i) => w.say('消息 ' + (i + 1)))
  const firstSlot = w.slot()
  await w.driver.run(w.p.id, w.key, firstSlot)
  assert.equal(w.sent.length, 6, 'at most MAX_ROUNDS automatic catch-up wakes')
  assert.equal(w.project.cursors.get(w.key), messages[11].seq)
  assert.equal(w.store.unread(w.project, w.key).length, 4)
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(w.sent.length, 6, 'the pagination budget does not turn into a polling loop')
  assert.equal(w.driver.canRetryTask(w.p.id, w.threadId), true)
  w.driver.retryTask(w.p.id, w.threadId)
  await waitFor(() => w.sent.length === 7 && w.driver.status(w.p.id, w.key) === 'idle')
  assert.equal(w.project.cursors.get(w.key), messages.at(-1).seq)
  assert.equal(w.store.unread(w.project, w.key).length, 0)
  const cursors = w.p.events.filter(e => e.type === 'inbox.acked').map(e => e.cursor)
  assert.deepEqual(cursors, [messages[1].seq, messages[3].seq, messages[5].seq, messages[7].seq, messages[9].seq, messages[11].seq, messages[15].seq])
  assert.equal(w.store.unread(w.project, w.key).length, 0)
})

test('a mid-round interjection uses native steer, stays pending without inbox_read, and is reminded once boundedly', async t => {
  let release, first
  const w = world(t, { whenIdle(turn, agent, index) {
    if (index === 0) {
      return new Promise(resolve => { release = () => { turn.platform = true;turn.replied = true;turn.readThrough = first.seq;resolve() } })
    }
    turn.platform = true;turn.replied = true;turn.readThrough = w.store.unread(w.project, w.key).at(-1).seq
  } })
  first = w.say('先做这个')
  const running = w.driver.run(w.p.id, w.key, w.slot())
  await waitFor(() => w.sent.length === 1 && release !== undefined)
  const said = w.say('改做那个')
  w.driver.deliver(said, 'message')
  const turn = w.driver.turnOf(w.agent.id), entry = w.driver.slots.get(w.id)
  assert.equal(w.agent.status, 'running')
  assert.equal(w.sent.length, 1, 'steer is used instead of a second followup')
  assert.equal(w.steers.length, 1)
  assert.equal(turn.steerThrough, said.seq)
  assert.equal(entry.wokenThrough, first.seq, 'steer delivery itself is not inbox confirmation')
  assert.equal(w.driver.inboxLimit(w.project, w.key, turn), said.seq)
  release(); await running
  assert.equal(w.steers.length, 1, 'the interjection is physically given only once')
  assert.equal(w.sent.length, 2, 'an unconfirmed interjection triggers a followup reminder wake')
  assert.match(w.sent[1].content[0].text, new RegExp('said="' + said.messageId + '"'), 'the reminder wake targets the unconfirmed interjection, not the already-read first message')
  assert.equal(w.project.cursors.get(w.key), said.seq)
  assert.equal(w.store.unread(w.project, w.key).length, 0)
})

test('prepare pictures against the live material ledger: an edit retries with new words', async t => {
  const ref = { attachmentId: 'media-ref' }
  let calls = 0, resolveFirst
  const w = world(t, { whenIdle(turn) { turn.readThrough = w.store.unread(w.project, w.key).at(-1).seq;turn.platform = true;turn.replied = true } })
  const image = { id: 'mat_1', kind: 'image', name: 'shot.png', source: 'attachment', attachmentId: 'a1', mime: 'image/png', bytes: 4, width: 2, height: 2 }
  const original = w.say('旧文字', { media: [image] })
  const viewed = []
  const built = w.driver.text.wakeText
  w.driver.text.wakeText = (project, key, unread, ...rest) => { viewed.push(unread.map(event => event.text));return built(project, key, unread, ...rest) }
  w.driver.materials = { image: async () => { calls++;if (calls === 1) return new Promise(resolve => { resolveFirst = resolve });return ref } }
  const running = w.driver.run(w.p.id, w.key, w.slot())
  await waitFor(() => resolveFirst !== undefined)
  w.store.append(w.p.id, { type: 'message.edited', messageId: original.messageId, text: '新文字', at: Date.now() })
  resolveFirst(ref)
  await running
  assert.equal(calls, 2, 'the outdated picture preparation is discarded and built again from the new snapshot')
  assert.equal(w.sent.length, 1)
  assert.deepEqual(viewed, [['新文字']], 'the prompt is rendered only after picture preparation is valid; the discarded attempt never becomes model input')
  assert.equal(w.sent[0].content[1].attachment.attachmentId, 'media-ref')
  assert.equal(w.project.cursors.get(w.key), original.seq)
})

test('a picture withdrawn while it is being read is never sent with the wake', async t => {
  let calls = 0, resolveFirst
  const w = world(t)
  const image = { id: 'mat_withdraw', kind: 'image', name: 'secret.png', source: 'attachment', attachmentId: 'a2', mime: 'image/png', bytes: 4, width: 2, height: 2 }
  const original = w.say('秘密图片', { media: [image] })
  w.driver.materials = { image: async () => { calls++;return new Promise(resolve => { resolveFirst = resolve }) } }
  const running = w.driver.run(w.p.id, w.key, w.slot())
  await waitFor(() => resolveFirst !== undefined)
  w.store.append(w.p.id, { type: 'message.removed', messageId: original.messageId })
  assert.equal((w.project.threads.get(w.threadId).materials ?? []).length, 0)
  resolveFirst({ type: 'image', attachment: { id: 'withdrawn-ref' } })
  await running
  assert.equal(calls, 1)
  assert.equal(w.sent.length, 0, 'neither stale text nor withdrawn image is dispatched')
  assert.equal(w.project.cursors.get(w.key) ?? 0, 0)
  assert.equal(w.p.events.some(e => e.type === 'turn.dispatched'), false)
})

test('owner takeover while a picture is being prepared prevents dispatch and leaves unread work until retry', async t => {
  let resolveFirst
  const ref = { type: 'image', attachment: { id: 'after-release' } }
  const w = world(t)
  const image = { id: 'mat_hold', kind: 'image', name: 'shot.png', source: 'attachment', attachmentId: 'a3', mime: 'image/png', bytes: 4, width: 2, height: 2 }
  w.say('等我回来', { media: [image] })
  let first = true
  w.driver.materials = { image: async () => { if (first) { first = false;return new Promise(resolve => { resolveFirst = resolve }) }return ref } }
  const running = w.driver.run(w.p.id, w.key, w.slot())
  await waitFor(() => resolveFirst !== undefined)
  w.store.append(w.p.id, { type: 'thread.held', threadId: w.threadId, at: Date.now() })
  resolveFirst(ref)
  await running
  assert.equal(w.sent.length, 0, 'the old executor is not handed work after takeover')
  assert.equal(w.store.unread(w.project, w.key).length, 1)
  assert.equal(w.driver.canRetryTask(w.p.id, w.threadId), false, 'held work is awaiting the owner, not an error retry')
  w.store.append(w.p.id, { type: 'thread.released', threadId: w.threadId, at: Date.now(), runner: 'dsh' })
  assert.equal(w.driver.canRetryTask(w.p.id, w.threadId), true)
  w.driver.retryTask(w.p.id, w.threadId)
  await waitFor(() => w.sent.length === 1 && w.driver.status(w.p.id, w.key) === 'idle')
  assert.equal(w.store.unread(w.project, w.key).length, 0)
  assert.equal(w.project.cursors.get(w.key), w.p.events.find(e => e.type === 'message.posted').seq)
  assert.match(w.sent[0].content[0].text, /reason="retry" unread="1"/, 'the deferred snapshot contains the original message once')
})

test('switching executor during picture preparation never invokes the old DSH session; the new executor gets the same unread once', async t => {
  let resolveFirst
  const ref = { type: 'image', attachment: { id: 'switched-route' } }
  const w = world(t)
  const image = { id: 'mat_route', kind: 'image', name: 'shot.png', source: 'attachment', attachmentId: 'a4', mime: 'image/png', bytes: 4, width: 2, height: 2 }
  const message = w.say('切去外部执行', { media: [image] })
  let first = true
  w.driver.materials = { image: async () => { if (first) { first = false;return new Promise(resolve => { resolveFirst = resolve }) }return ref } }
  const calls = []
  w.driver.external = {
    provider(project, key) { return project.threads.get(key.slice(2))?.runner ?? 'dsh' },
    handles(project, key) { return this.provider(project, key) !== 'dsh' },
    async run(options) {
      w.store.append(w.p.id, { type: 'session.bound', key: w.key, sessionId: 'external-1', runtime: 'codex', generation: 2 })
      const turn = { projectId: w.p.id, key: w.key, platform: false, replied: false, readThrough: 0 }
      calls.push('prepared')
      options.beforeDispatch(turn)
      calls.push('dispatched')
      assert.equal(turn.dispatchThrough, message.seq)
      assert.equal(w.driver.inboxLimit(w.project, w.key, turn), message.seq)
      turn.platform = true;turn.replied = true;turn.readThrough = options.unread.at(-1).seq
      return { binding: w.project.sessions.get(w.key), turn, unanswered: false }
    },
  }
  const running = w.driver.run(w.p.id, w.key, w.slot())
  await waitFor(() => resolveFirst !== undefined)
  w.store.append(w.p.id, { type: 'thread.runner', threadId: w.threadId, provider: 'codex', from: 'dsh' })
  resolveFirst(ref)
  await running
  assert.equal(w.sent.length, 0, 'the old DSH executor is never called after switching away')
  assert.equal(w.agent.status, 'idle')
  assert.deepEqual(calls, ['prepared', 'dispatched'])
  assert.equal(w.project.cursors.get(w.key), message.seq)
  assert.equal(w.store.unread(w.project, w.key).length, 0)
  assert.equal(w.p.events.some(e => e.type === 'turn.dispatched' && e.runtime === 'dsh'), false, 'the discarded native preparation wrote no dispatch checkpoint')
  assert.equal(w.p.events.filter(e => e.type === 'turn.dispatched').length, 1)
  assert.equal(w.p.events.some(e => e.type === 'turn.dispatched' && e.runtime === 'codex' && e.through === message.seq), true)
})

test('a failed model switch blocks dispatch with a visible error, and changing the model allows explicit retry', async t => {
  const selected = []
  const w = world(t, { agent(agent) { agent.model = { select(wanted) { selected.push(wanted.model);if (wanted.model === 'bad') throw new Error('model unavailable') } } } })
  w.store.append(w.p.id, { type: 'thread.model', threadId: w.threadId, modelSelection: { provider: 'p', model: 'bad' } })
  w.say('不要发错模型')
  await w.driver.run(w.p.id, w.key, w.slot())
  assert.equal(w.sent.length, 0)
  assert.match(w.driver.modelFailure(w.agent).message, /模型切换失败.*model unavailable/)
  assert.equal(w.project.cursors.get(w.key) ?? 0, 0)
  assert.equal(w.store.unread(w.project, w.key).length, 1)
  assert.equal(w.project.turns.get(w.key).failed, true)
  assert.equal(w.project.abnormal.get(w.key).source, 'model-switch')
  assert.equal(w.driver.canRetryTask(w.p.id, w.threadId), true)
  w.store.append(w.p.id, { type: 'thread.model', threadId: w.threadId, modelSelection: { provider: 'p', model: 'good' } })
  w.driver.retryTask(w.p.id, w.threadId)
  await waitFor(() => w.sent.length === 1 && w.driver.status(w.p.id, w.key) === 'idle')
  assert.deepEqual(selected, ['bad', 'good'])
  assert.equal(w.driver.modelFailure(w.agent), undefined)
  assert.equal(w.project.cursors.get(w.key), w.p.events.find(e => e.type === 'message.posted').seq)
  assert.equal(w.store.unread(w.project, w.key).length, 0)
})

test('observeEnd latches the real error even if whenIdle later resolves after another completed turn', () => {
  const driver = new Driver({ logger: { warn() {} } }, { projects: new Map() }, x => x)
  const turn = { projectId: 'p', key: 'w:t', platform: false, replied: false, readThrough: 0 }
  driver.turns.set('s', turn)
  assert.equal(driver.observeEnd({ id: 's' }, { type: 'turn/end', data: { reason: { kind: 'completed' } } }), true)
  assert.equal(turn.failure, undefined)
  assert.equal(driver.observeEnd({ id: 's' }, { type: 'turn/end', data: { reason: { kind: 'error', error: { message: 'network reset', code: 'E_RESET' } } } }), true)
  assert.match(turn.failure.message, /network reset/)
  assert.equal(driver.observeEnd({ id: 's' }, { type: 'turn/end', data: { reason: { kind: 'completed' } } }), true)
  assert.match(turn.failure.message, /network reset/, 'a later success does not erase the earlier failure')
  assert.equal(driver.observeEnd({ id: 'other' }, { type: 'turn/end', data: { reason: { kind: 'completed' } } }), false)
})

test('a durable dispatch checkpoint is never automatically replayed after restart or while a native wake is still queued', async t => {
  const w = world(t)
  const message = w.say('只允许明确重试')
  w.store.append(w.p.id, { type: 'turn.dispatched', key: w.key, through: message.seq, runtime: 'dsh', sessionId: 's1' })
  const fresh = new Driver(w.ctx, w.store, content => ({ content, source: { kind: 'mira-projects' } }), { handoffMs: 1 })
  const scheduled = []
  fresh.schedule = (...args) => scheduled.push(args)
  t.after(() => fresh.stop())
  fresh.recover()
  assert.deepEqual(scheduled, [], 'recovery must not replay ambiguous dispatched work')
  assert.equal(w.store.unread(w.project, w.key).length, 1)
  assert.equal(w.project.turns.get(w.key).failed, true)
  assert.equal(w.project.turns.get(w.key).error.includes('不会自动重做'), true)
  const raw = w.p.events.findLast(e => e.type === 'turn.failed')
  assert.equal(raw.through, message.seq)
  assert.equal(raw.uncertain, true)
  fresh.recover()
  assert.equal(w.p.events.filter(e => e.type === 'turn.failed').length, 1, 'a second restart does not add another failure or replay')
  w.agent.inbox = { nextTurn: [{ source: { kind: 'mira-projects' } }], nextStep: [] }
  assert.equal(fresh.canRetryTask(w.p.id, w.threadId), false)
  assert.throws(() => fresh.retryTask(w.p.id, w.threadId), /未处理的唤醒/)
  w.agent.inbox.nextTurn = []
  assert.equal(fresh.canRetryTask(w.p.id, w.threadId), true, 'the owner can explicitly retry after verifying side effects')
})

test('a relay arriving during the first debounce still carries project background, and only the first wake repeats it', async t => {
  const w = world(t)
  w.say('先读项目背景再开工')
  w.driver.schedule(w.p.id, w.key, 'spawn')
  w.driver.schedule(w.p.id, w.key, 'relay')
  await waitFor(() => w.sent.length === 1 && w.driver.status(w.p.id, w.key) === 'idle')
  assert.match(w.sent[0].content[0].text, /<project-context /, 'the first round keeps its opening background despite the later relay reason')
  w.say('下一轮的追加工作')
  w.driver.schedule(w.p.id, w.key, 'message')
  await waitFor(() => w.sent.length === 2 && w.driver.status(w.p.id, w.key) === 'idle')
  assert.doesNotMatch(w.sent[1].content[0].text, /<project-context /, 'a later round does not re-inject the frozen background')
})

test('the sixth disconnect fails the round with unread work intact instead of acknowledging it as success', async t => {
  let attempts = 0
  const w = world(t, { whenIdle(turn) { attempts++;turn.platform = true;turn.replied = true;turn.away = '电脑已断开' } })
  w.say('在远程电脑上完成这项')
  const slot = w.slot()
  await w.driver.run(w.p.id, w.key, slot)
  await waitFor(() => w.project.turns.get(w.key)?.failed === true, 2500)
  assert.equal(attempts, 6)
  assert.equal(slot.halted, true);assert.equal(slot.again, false)
  assert.match(w.project.turns.get(w.key).error, /连续多次.*断开/)
  assert.equal(w.store.unread(w.project, w.key).length, 1)
  assert.equal(w.project.cursors.get(w.key) ?? 0, 0)
})

test('an external executor failure after dispatch stays ambiguous, keeps unread work and never replays until explicit retry', async t => {
  const w = world(t)
  const first = w.say('把这个文件改好')
  w.store.append(w.p.id, { type: 'session.bound', key: w.key, sessionId: 'ext-1', runtime: 'codex', generation: 2, assignee: 'worker' })
  w.store.append(w.p.id, { type: 'thread.runner', threadId: w.threadId, provider: 'codex', from: 'dsh' })
  let calls = 0
  w.driver.external = {
    provider(project, key) { return project.threads.get(key.slice(2))?.runner ?? 'dsh' },
    handles(project, key) { return this.provider(project, key) !== 'dsh' },
    async run(options) {
      calls++
      const turn = { projectId: w.p.id, key: w.key, platform: false, replied: false, readThrough: 0 }
      options.beforeDispatch(turn)
      if (calls === 1) { const error = new Error('切换执行位置的确认已过期');error.stale = true;throw error }
      turn.platform = true;turn.replied = true;turn.readThrough = options.unread.at(-1).seq
      return { binding: w.project.sessions.get(w.key), turn, unanswered: false }
    },
  }
  const slot = w.slot()
  await w.driver.run(w.p.id, w.key, slot)
  assert.equal(calls, 1)
  assert.equal(slot.halted, true, 'side effects after dispatch are uncertain and must not auto-retry')
  assert.equal(w.project.turns.get(w.key).failed, true)
  assert.equal(w.store.unread(w.project, w.key).length, 1)
  assert.equal(w.project.cursors.get(w.key) ?? 0, 0)
  assert.equal(w.p.events.filter(event => event.type === 'turn.dispatched').length, 1)
  w.driver.deliver(w.say('这只是后续补充'), 'message')
  await new Promise(resolve => setTimeout(resolve, 80))
  assert.equal(calls, 1, 'new mail must not bypass the ambiguous-stop latch')
  assert.equal(w.store.unread(w.project, w.key).length, 2)
  w.driver.retryTask(w.p.id, w.threadId)
  await waitFor(() => calls === 2 && w.driver.status(w.p.id, w.key) === 'idle', 2000)
  assert.equal(w.store.unread(w.project, w.key).length, 0)
  assert.equal(w.project.cursors.get(w.key), w.store.get(w.p.id).events.findLast(event => event.type === 'message.posted').seq)
})

test('steer delivery is idempotent and never injects a withdrawn message into a running round', async t => {
  const w = world(t)
  const first = w.say('先做第一步')
  w.agent.status = 'running'
  w.driver.turns.set(w.agent.id, { projectId: w.p.id, key: w.key, platform: false, replied: false, readThrough: 0 })
  assert.equal(w.driver.steerIn(w.p.id, w.key, first), true)
  assert.equal(w.driver.steerIn(w.p.id, w.key, first), false, 'an HTTP retry must not inject the same words twice')
  assert.equal(w.steers.length, 1)
  const second = w.say('再补一句')
  assert.equal(w.driver.steerIn(w.p.id, w.key, second), true);assert.equal(w.steers.length, 2)
  const gone = w.say('这句马上撤回')
  w.store.append(w.p.id, { type: 'message.removed', messageId: gone.messageId })
  assert.equal(w.driver.steerIn(w.p.id, w.key, gone), false)
  assert.equal(w.steers.length, 2)
})

test('a successful lease acquisition clears a queued workspace flag and explicit retry also clears it', async t => {
  const w = world(t)
  w.say('首次写任务')
  const slot = w.slot({ waitingWorkspace: true })
  await w.driver.run(w.p.id, w.key, slot)
  assert.equal(slot.waitingWorkspace, false, 'own successful acquire must not leave the slot looking like a waiter')
  let ran = 0
  w.driver.run = async () => { ran++ }
  w.driver.status = () => 'idle'
  w.driver.hasPendingNativeWake = () => false
  const later = w.slot({ halted: true, waitingWorkspace: true, reason: 'workspace' })
  w.say('重试等待任务')
  w.driver.retryTask(w.p.id, w.threadId)
  assert.equal(later.waitingWorkspace, false);assert.equal(later.halted, false)
})


test('the driver never touches DSH permission presets: a task follows the session permission whatever its mode', t => {
  const w = world(t)
  const modes = new Map([['s1', 'workspace-write']])
  const calls = []
  const presets = { names: ['read-only', 'workspace-write', 'danger-full-access'], defaultPreset: 'danger-full-access',
    current: session => modes.get(session.id), set(session, name) { calls.push([session.id, name]);modes.set(session.id, name) } }
  w.ctx.get = name => name === 'permissionPresets' ? presets : undefined
  w.store.append(w.p.id, { type: 'thread.mode', threadId: w.threadId, mode: 'analysis', readOnly: true })
  w.driver.applyConfiguredModel(w.agent)
  assert.deepEqual(calls, [], 'an analysis task no longer pins the session to read-only')
  assert.equal(modes.get('s1'), 'workspace-write')
  assert.equal(w.p.events.some(e => e.type === 'thread.sandbox'), false)
  assert.equal('sandboxPin' in w.project.threads.get(w.threadId), false)
  assert.equal(typeof w.driver.applyTaskSandbox, 'undefined')
  w.store.append(w.p.id, { type: 'thread.mode', threadId: w.threadId, mode: 'implementation', readOnly: false })
  w.driver.applyConfiguredModel(w.agent)
  assert.deepEqual(calls, [], 'a later mode change never switches the preset either')
  assert.equal(modes.get('s1'), 'workspace-write')
  assert.equal(w.driver.modelFailure(w.agent), undefined)
})

test('a PTC session on a host without a permission-preset service still runs: the plugin requires no read-only sandbox', t => {
  const w = world(t)
  w.store.append(w.p.id, { type: 'thread.mode', threadId: w.threadId, mode: 'analysis', readOnly: true })
  w.agent.session.agentPreset = 'ptc'
  assert.equal(w.driver.applyConfiguredModel(w.agent), null)
  assert.equal(w.driver.modelFailure(w.agent), undefined)
  // A replayed legacy pin event is ignored: it cannot switch the session or block the turn.
  w.store.append(w.p.id, { type: 'thread.sandbox', threadId: w.threadId, key: w.key, sessionId: 's1', pinned: true, restore: 'workspace-write' })
  w.driver.applyConfiguredModel(w.agent)
  assert.equal(w.driver.modelFailure(w.agent), undefined)
  assert.equal('sandboxPin' in w.project.threads.get(w.threadId), false)
})
