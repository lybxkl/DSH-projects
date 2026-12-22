import test from 'node:test'
import assert from 'node:assert/strict'
import { WorkspaceLeases } from '../lib/workspace-lease.js'

const project = { id: 'p_one', cwd: '/shared', workspace: { mode: 'shared' }, threads: new Map([
  ['t_a', { id: 't_a', envelope: { mode: 'implementation', readOnly: false } }],
  ['t_b', { id: 't_b', envelope: { mode: 'execution' } }],
  ['t_read', { id: 't_read', envelope: { mode: 'analysis', readOnly: true } }],
  ['t_own', { id: 't_own', envelope: { mode: 'implementation', readOnly: false }, workspace: { path: '/wt/t_own' } }],
  ['t_planned', { id: 't_planned', envelope: { mode: 'implementation', readOnly: false }, workspacePlan: { mode: 'worktree' } }],
]) }

test('shared tasks serialize whatever their mode, while own worktrees run independently', () => {
  const leases = new WorkspaceLeases()
  const key = leases.key(project, 'w:t_a')
  assert.match(key, /^local:/)
  assert.deepEqual(leases.acquire(project, 'w:t_a'), { ok: true, leased: true, id: key })
  assert.equal(leases.acquire(project, 'w:t_b').ok, false)
  assert.equal(leases.acquire(project, 'w:t_a').ok, true, 'the holder may continue its next round')
  assert.equal(leases.acquire(project, 'w:t_read').ok, false, 'an analysis task is not treated as read-only: DSH decides its permission, so it still waits for the shared folder')
  assert.equal(leases.acquire(project, 'w:t_own').leased, false)
  assert.equal(leases.acquire(project, 'w:t_planned').leased, false)
  assert.equal(leases.holder(project), 't_a')
  assert.equal(leases.release(project, 'w:t_b'), false, 'a waiter cannot release someone else\'s lease')
  assert.equal(leases.release(project, 'w:t_a'), true)
  assert.equal(leases.acquire(project, 'w:t_b').ok, true)
})

test('leases follow real shared folders across projects and release the recorded lease after a mid-round worktree switch', () => {
  const leases = new WorkspaceLeases({ folder: () => '/shared/business' })
  const second = { ...project, id: 'p_two', threads: new Map([['t_second', { id: 't_second', envelope: { mode: 'implementation', readOnly: false } }]]) }
  const mutable = { ...project, threads: new Map([...project.threads].map(([id, thread]) => [id, { ...thread, envelope: thread.envelope ? { ...thread.envelope } : thread.envelope }])) }
  const result = leases.acquire(mutable, 'w:t_a')
  assert.match(result.id, /^local:/)
  assert.equal(leases.acquire(second, 'w:t_second').ok, false, 'another project writing the same business folder waits')
  assert.equal(leases.holder(second), 't_a')
  mutable.threads.get('t_a').workspacePlan = { mode: 'worktree' }
  assert.equal(leases.key(mutable, 'w:t_a'), null, 'the task moved to its own worktree mid-round')
  assert.equal(leases.release(mutable, 'w:t_a'), true, 'release still uses the lease recorded at acquire time')
  assert.equal(leases.acquire(second, 'w:t_second').ok, true)
  assert.equal(leases.release(undefined, 'w:t_second'), false)
  assert.equal(leases.release({ id: 'p_two' }, 'w:t_second'), true, 'a deleted project can still release by stable owner identity')
})

test('freeing a shared directory wakes waiters from any project, not just the releaser', () => {
  const driver = Object.create(Driver.prototype)
  driver.stopped = false
  driver.slots = new Map([['p_a|w:t1', { waitingWorkspace: true, reason: 'relay', running: false, halted: false }], ['p_b|w:t2', { waitingWorkspace: true, reason: 'spawn', running: false, halted: false }], ['p_c|w:t3', { waitingWorkspace: true, running: true, halted: false }]])
  const wake = []
  driver.schedule = (projectId, key, reason) => wake.push([projectId, key, reason])
  driver.wakeWorkspaceWaiters()
  assert.deepEqual(wake, [['p_a', 'w:t1', 'relay'], ['p_b', 'w:t2', 'spawn']])
  assert.equal(driver.slots.get('p_c|w:t3').waitingWorkspace, true)
})

test('lease identity separates local and remote computers, and every shared task takes a lease', () => {
  const leases = new WorkspaceLeases()
  assert.equal(leases.acquire(project, 'w:t_a', 'local').ok, true)
  assert.equal(leases.acquire(project, 'w:t_b', 'pc_mac').ok, true, 'another computer has its own folder copy')
  assert.equal(leases.acquire(project, 'w:t_b', 'local').ok, false)
  assert.equal(leases.holder(project, 'pc_mac'), null, 'moving to a busy folder releases the old lease instead of holding both in a wait cycle')
  assert.equal(leases.key(project, 'w:t_a', 'pc_mac'), 'pc_mac:p_one')
  assert.equal(leases.key(project, 'w:t_read', 'local'), leases.key(project, 'w:t_a', 'local'), 'an analysis task shares the same lease as any other task')
  assert.equal(leases.acquire(project, 'w:t_own').leased, false, 'only a task with its own worktree skips the shared lease')
})
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProjectStore } from '../lib/store.js'
import { Driver } from '../lib/driver.js'

test('the real driver lets one shared-folder writer run, keeps the other task unread, then wakes it after release', async t => {
  const root = mkdtempSync(join(tmpdir(), 'mira-lease-'));t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ProjectStore(root, { warn() {} });store.load()
  const { projectId } = store.createProject({ name: '共享写入', cwd: root })
  const project = store.get(projectId)
  const started = [], release = new Map(), agents = new Map()
  for (const name of ['a', 'b']) {
    const threadId = 't_' + name, key = 'w:' + threadId, sessionId = 's_' + name
    store.append(projectId, { type: 'thread.opened', threadId, title: '任务' + name, brief: '写入文件' + name, assignee: 'worker', openedBy: { kind: 'human', id: 'owner' }, envelope: { version: 1, mode: 'implementation', readOnly: false, cutoffSeq: 1 }, materials: [] })
    store.append(projectId, { type: 'session.bound', key, sessionId, runtime: 'dsh', generation: 1 })
    store.append(projectId, { type: 'message.posted', messageId: 'm_' + name, threadId, text: '请修改' + name, author: { kind: 'human', id: 'owner' }, trust: 'principal', to: [key] })
    const agent = { id: sessionId, status: 'idle', session: { id: sessionId }, followup() { agent.status = 'running' }, async whenIdle() {
      const turn = driver.turns.get(sessionId), unread = store.unread(project, key)
      turn.readThrough = unread.at(-1).seq;turn.platform = true;turn.replied = true;started.push(name)
      await new Promise(resolve => release.set(name, resolve));agent.status = 'idle'
    } }
    agents.set(sessionId, agent)
  }
  const warnings = []
  const ctx = { agents: { get: id => agents.get(id), withoutInitiator: run => run() }, sessions: { async flush() {} }, logger: { warn(...args) { warnings.push(args) } }, get: () => undefined }
  const driver = new Driver(ctx, store, content => ({ id: 'wake-' + Math.random(), source: { kind: 'mira-projects' }, content }), { handoffMs: 1 })
  driver.ensureAgent = async (_project, key) => ({ agent: agents.get(store.get(projectId).sessions.get(key).sessionId), continuity: false, returning: false })
  driver.registerScoped = () => {}
  t.after(() => driver.stop())
  const slotA = { running: false, again: false, wokenThrough: 0, timer: null, signals: 0, consumedSignals: 0 }
  const slotB = { running: false, again: false, wokenThrough: 0, timer: null, signals: 0, consumedSignals: 0 }
  driver.slots.set(projectId + '|w:t_a', slotA);driver.slots.set(projectId + '|w:t_b', slotB)
  const runA = driver.run(projectId, 'w:t_a', slotA)
  const waitStart = Date.now() + 900
  while (started.length === 0 && Date.now() < waitStart) await new Promise(resolve => setTimeout(resolve, 5))
  assert.deepEqual(started, ['a'], 'first writer must start: ' + warnings.map(args => args.map(String).join(' ')).join(' | '))
  const runB = driver.run(projectId, 'w:t_b', slotB)
  await runB
  assert.deepEqual(started, ['a'], 'the second writer must not enter its turn while A holds the directory')
  assert.equal(slotB.waitingWorkspace, true)
  assert.equal(store.unread(project, 'w:t_b').length, 1, 'waiting keeps B unread for the later automatic wake')
  release.get('a')();await runA
  assert.equal(driver.workspaceLeases.holder(project), null)
  const waitB = Date.now() + 1200
  while (!started.includes('b') && Date.now() < waitB) await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(started, ['a', 'b'])
  release.get('b')();await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(store.unread(project, 'w:t_b').length, 0)
  assert.equal(driver.workspaceLeases.holder(project), null)
})

