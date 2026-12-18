import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Driver } from '../lib/driver.js'
import { ProjectStore, workerKey } from '../lib/store.js'
import { Actions } from '../lib/actions.js'

const owner = id => ({ id, source: { kind: 'user' }, content: [{ type: 'text', text: id }] })
const wake = id => ({ id, source: { kind: 'mira-projects' }, content: [{ type: 'text', text: id }] })

function fakeDriver(t, agent, runtime = 'dsh') {
  const store = {
    projects: new Map([['p', { id: 'p', sessions: new Map([['w:t', { sessionId: 's', runtime }]]) }]]),
    touch() {},
  }
  return new Driver({ agents: new Map([['s', agent]]), logger: { warn() {} }, get: () => undefined }, store, x => x)
}

test('interrupt cancels only a running DSH task and keeps what the owner already queued', () => {
  const calls = []
  const agent = { status: 'running', cancel: (cause, options) => calls.push({ cause, options }) }
  const driver = fakeDriver(null, agent)
  driver.slots.set('p|w:t', { running: true, timer: null, interrupted: false })
  driver.turns.set('s', { readThrough: 0 })
  assert.equal(driver.interrupt('p', 'w:t'), true)
  assert.deepEqual(calls, [{ cause: { kind: 'user' }, options: { keepInbox: true } }])
  assert.equal(driver.slots.get('p|w:t').interrupted, true)
  agent.status = 'idle'
  assert.equal(driver.interrupt('p', 'w:t'), false)
})

test('interrupt leaves tasks another runtime executes alone', () => {
  let cancelled = false
  const agent = { status: 'running', cancel() { cancelled = true } }
  const driver = fakeDriver(null, agent, 'codex')
  assert.equal(driver.interrupt('p', 'w:t'), false)
  assert.equal(cancelled, false)
})

test('queued counts only the owner messages waiting for their next turn', () => {
  const agent = { status: 'idle', inbox: { nextTurn: [owner('a'), wake('b'), owner('c')], nextStep: [owner('d')] } }
  const driver = fakeDriver(null, agent)
  assert.equal(driver.queued('p', 'w:t'), 2)
  agent.inbox.nextTurn = []
  assert.equal(driver.queued('p', 'w:t'), 0)
})

test('flushQueued stops the running turn and steers the owner messages that were waiting', async t => {
  const events = []
  const agent = {
    status: 'running',
    inbox: {
      nextTurn: [owner('a'), wake('b'), owner('c')],
      nextStep: [owner('d')],
      remove(id) {
        const at = this.nextTurn.findIndex(message => message.id === id)
        if (at < 0) return false
        this.nextTurn.splice(at, 1)
        return true
      },
    },
    cancel(cause, options) { events.push(['cancel', cause.kind, options.keepInbox]);this.status = 'idle' },
    async whenIdle() { events.push(['idle']) },
    steer(message) { events.push(['steer', message.id]) },
  }
  const driver = fakeDriver(t, agent)
  assert.deepEqual(await driver.flushQueued('p', 'w:t'), { ok: true, count: 2 })
  assert.deepEqual(events, [['cancel', 'user', true], ['idle'], ['steer', 'a'], ['steer', 'c']])
  assert.equal(driver.queued('p', 'w:t'), 0)
})

test('an identity inserted twice is recorded once, including DSH steering a queued message itself', () => {
  const driver = fakeDriver(null, { status: 'idle' })
  assert.equal(driver.seenInsertion('s', 'm'), false)
  assert.equal(driver.seenInsertion('s', 'm'), true)
  assert.equal(driver.seenInsertion('other', 'm'), false)
})

test('a failed steer returns the owner message to the queue instead of losing it', async t => {
  const agent = {
    status: 'idle',
    inbox: {
      nextTurn: [owner('a')],
      nextStep: [],
      remove(id) { this.nextTurn = this.nextTurn.filter(message => message.id !== id);return true },
      append(target, message) { if (target === 'next-turn') this.nextTurn.push(message) },
    },
    steer() { throw new Error('agent gone') },
  }
  const driver = fakeDriver(t, agent)
  await assert.rejects(driver.flushQueued('p', 'w:t'), /agent gone/)
  assert.deepEqual(agent.inbox.nextTurn.map(message => message.id), ['a'])
})

test('interrupting a driver wake skips the nudge and acknowledges only what the aborted turn read', async () => {
  const project = { id: 'p', sessions: new Map([['w:t', { sessionId: 'main' }]]) }
  const event = { seq: 1, type: 'message.posted', author: { kind: 'human' }, to: ['w:t'] }
  const events = []
  const store = {
    projects: new Map([['p', project]]),
    touch() {}, get: () => project,
    unread: () => events.some(item => item.type === 'inbox.acked') ? [] : [event],
    append: (_projectId, item) => events.push(item),
  }
  let release
  const turns = []
  const agent = {
    id: 'main', status: 'idle', session: {},
    followup(message) {
      turns.push(message)
      agent.status = 'running'
      Object.assign(driver.turnOf('main'), { platform: false, replied: false, readThrough: 1 })
    },
    whenIdle() { return agent.status === 'running' ? new Promise(resolve => { release = resolve }) : Promise.resolve() },
    cancel(cause, options) {
      events.push({ type: 'cancelled', cause, options })
      agent.status = 'idle'
      release?.()
    },
  }
  const driver = new Driver({ agents: new Map([['main', agent]]), sessions: { flush: async () => {} }, logger: { warn() {} } }, store, x => x, { wakeText: () => 'wake' })
  driver.ensureAgent = async () => ({ agent, continuity: false })
  driver.registerScoped = () => {}
  const slot = { running: false, again: false, wokenThrough: 0, timer: null, interrupted: false }
  driver.slots.set('p|w:t', slot)
  const run = driver.run('p', 'w:t', slot)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(turns.length, 1)
  assert.equal(driver.interrupt('p', 'w:t'), true)
  await run
  assert.equal(turns.length, 1, 'the aborted wake is not followed by a nudge')
  assert.deepEqual(events.map(item => item.type), ['turn.dispatched', 'cancelled', 'inbox.acked', 'turn.ended'])
  assert.equal(events[2].cursor, 1)
  assert.equal(events[3].interrupted, true)
})

test('flushQueued does not stop a turn when the owner queued nothing', async t => {
  let cancelled = false
  const agent = { status: 'running', inbox: { nextTurn: [wake('a')], nextStep: [], remove() { return true } }, cancel() { cancelled = true }, async whenIdle() {} }
  const driver = fakeDriver(t, agent)
  await assert.rejects(driver.flushQueued('p', 'w:t'), /没有排队的消息/)
  assert.equal(cancelled, false)
})

test('posting with interrupt asks the driver to stop the running target, and posting without it does not', t => {
  const directory = mkdtempSync(join(tmpdir(), 'mira-interrupt-'));t.after(() => rmSync(directory, { recursive: true, force: true }))
  const store = new ProjectStore(directory, { warn() {} });store.load()
  const interrupted = [], delivered = []
  const driver = { deliver: event => delivered.push(event), status: () => 'idle', interrupt: (projectId, key) => interrupted.push([projectId, key]) }
  const actions = new Actions(store, driver), { projectId } = actions.createProject({ name: '打断发送' })
  actions.ownerPost({ projectId, text: '先停一下', interrupt: true })
  assert.deepEqual(interrupted, [[projectId, 'coordinator']])
  actions.ownerPost({ projectId, text: '继续' })
  assert.equal(interrupted.length, 1)
  assert.equal(delivered.length, 2)
  const project = store.get(projectId), { threadId } = actions.openThread(project, { title: '任务', brief: '测试', assignee: '工程师' })
  actions.ownerPost({ projectId, threadId, text: '换成这个做法', interrupt: true })
  assert.deepEqual(interrupted.at(-1), [projectId, workerKey(threadId)])
  actions.ownerPost({ projectId, text: '@Mira 只记一句', interrupt: true })
  assert.deepEqual(interrupted.at(-1), [projectId, 'coordinator'], 'an @ to Mira alone still stops the chat run the composer belongs to')
  actions.holdTask({ projectId, threadId })
  actions.ownerPost({ projectId, threadId, text: '我先来', interrupt: true })
  assert.equal(interrupted.length, 3, 'nothing is interrupted while the owner holds the task')
})

test('a native owner message already recorded is recognized before a steered re-insertion', t => {
  const directory = mkdtempSync(join(tmpdir(), 'mira-interrupt-'));t.after(() => rmSync(directory, { recursive: true, force: true }))
  const store = new ProjectStore(directory, { warn() {} });store.load()
  const actions = new Actions(store, { deliver() {}, status: () => 'idle' }), project = store.get(actions.createProject({ name: '原生消息' }).projectId)
  const { threadId } = actions.openThread(project, { title: '执行中', brief: '测试', assignee: '工程师' })
  const task = actions.mirrorNativeMessage({ projectId: project.id, threadId, text: '先改首页', nativeId: 'dsh-message-1' })
  const chat = actions.mirrorNativeChat({ projectId: project.id, text: '整体慢一点', nativeId: 'dsh-message-2' })
  assert.equal(project.messages.get(task.messageId).nativeId, 'dsh-message-1')
  assert.equal(actions.nativeMirrored({ projectId: project.id, threadId, nativeId: 'dsh-message-1' }), true)
  assert.equal(actions.nativeMirrored({ projectId: project.id, threadId: null, nativeId: 'dsh-message-2' }), true)
  assert.equal(actions.nativeMirrored({ projectId: project.id, threadId, nativeId: 'dsh-message-2' }), false)
  assert.equal(actions.nativeMirrored({ projectId: project.id, threadId, nativeId: undefined }), false)
  assert.equal(project.messages.get(chat.messageId).nativeId, 'dsh-message-2')
})

test('flushQueued action refuses a closed task and delegates an open DSH task', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'mira-interrupt-'));t.after(() => rmSync(directory, { recursive: true, force: true }))
  const store = new ProjectStore(directory, { warn() {} });store.load()
  const driver = { deliver() {}, status: () => 'idle', async flushQueued(projectId, key) { return { ok: true, projectId, key, count: 1 } } }
  const actions = new Actions(store, driver), project = store.get(actions.createProject({ name: '排队发送' }).projectId)
  assert.deepEqual(await actions.flushQueued({ projectId: project.id }), { ok: true, projectId: project.id, key: 'coordinator', count: 1 })
  const { threadId } = actions.openThread(project, { title: '执行中', brief: '测试', assignee: '工程师' })
  assert.deepEqual(await actions.flushQueued({ projectId: project.id, threadId }), { ok: true, projectId: project.id, key: workerKey(threadId), count: 1 })
  actions.holdTask({ projectId: project.id, threadId })
  await assert.rejects(actions.flushQueued({ projectId: project.id, threadId }), /接手/)
  actions.releaseTask({ projectId: project.id, threadId })
  actions.updateCard(project, workerKey(threadId), { state: 'review_ready', summary: '测试完成' })
  actions.ownerUpdateThread({ projectId: project.id, threadId, state: 'done' })
  await assert.rejects(actions.flushQueued({ projectId: project.id, threadId }), /已经结束/)
})