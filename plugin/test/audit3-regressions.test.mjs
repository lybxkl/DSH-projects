import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProjectStore, COORDINATOR, workerKey } from '../lib/store.js'
import { Actions } from '../lib/actions.js'
import { backgroundAt } from '../lib/protocol.js'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'mira-audit3-'));t.after(() => rmSync(root, { recursive: true, force: true }))
  let store
  const delivered = []
  const driver = {
    computers: undefined,
    deliver(event, reason) {
      const project = store.get(event.projectId), targetId = event.threadId ?? (event.type === 'relay.sent' ? event.toThreadId : undefined)
      delivered.push({ type: event.type, seq: event.seq, reason: reason ?? null,
        state: targetId ? project.threads.get(targetId)?.state : null,
        cards: event.type === 'thread.opened' ? [...project.messages.values()].filter(m => m.card?.threadId === event.threadId).length : null,
        hasMessage: typeof event.messageId === 'string' ? project.messages.has(event.messageId) : null })
    },
  }
  store = new ProjectStore(root, { warn() {} });store.load()
  const actions = new Actions(store, driver)
  const { projectId } = actions.createProject({ name: '第三轮回归' })
  const project = store.get(projectId)
  delivered.length = 0
  return { root, store, driver, delivered, actions, projectId, project }
}

const done = (f, threadId) => f.store.append(f.projectId, { type: 'thread.updated', threadId, patch: { state: 'done', resolved: true }, by: { kind: 'assistant', id: 'worker' }, to: [] })

test('opening a task writes the thread and its chat card atomically, then delivers only once with the card present', t => {
  const f = fixture(t)
  const appendBatch = f.store.appendBatch.bind(f.store)
  f.store.appendBatch = () => { throw new Error('disk full writing opening batch') }
  assert.throws(() => f.actions.openThread(f.project, { title: '原子开单', brief: '核对派发' }, { agentId: 'coord-1', callId: 'open-1' }), /disk full/)
  assert.equal(f.project.threads.size, 0);assert.equal(f.project.messages.size, 0, 'no orphan card or half-open task is applied')
  assert.deepEqual(f.delivered, [], 'nobody is woken before the complete task record exists')
  f.store.appendBatch = appendBatch
  const receipt = f.actions.openThread(f.project, { title: '原子开单', brief: '核对派发' }, { agentId: 'coord-1', callId: 'open-1' })
  assert.equal(receipt.repeated, false)
  const thread = f.project.threads.get(receipt.threadId)
  assert.ok(thread)
  assert.equal([...f.project.messages.values()].filter(m => m.card?.threadId === thread.id).length, 1)
  assert.deepEqual(f.delivered.map(item => item.type), ['thread.opened'])
  assert.equal(f.delivered[0].cards, 1, 'the chat card already exists when the executor is woken')
  const again = f.actions.openThread(f.project, { title: '原子开单', brief: '核对派发' }, { agentId: 'coord-1', callId: 'open-1' })
  assert.equal(again.repeated, true);assert.equal(again.threadId, receipt.threadId);assert.equal(f.project.threads.size, 1)
  assert.equal([...f.project.messages.values()].filter(m => m.card?.threadId === thread.id).length, 1)
  assert.equal(f.delivered.length, 1)
})

test('a failed owner message or relay never leaves a finished task reopened or woken without content', t => {
  const f = fixture(t)
  const { threadId } = f.actions.openThread(f.project, { title: '返工任务', brief: '先交付一个版本' })
  f.delivered.length = 0
  const key = workerKey(threadId)
  const appendBatch = f.store.appendBatch.bind(f.store)
  done(f, threadId)
  assert.equal(f.project.threads.get(threadId).state, 'done');assert.equal(f.project.threads.get(threadId).resolved, true)
  const beforeMessages = f.project.messages.size, beforeRevision = f.project.threads.get(threadId).taskRevision
  f.store.appendBatch = () => { throw new Error('disk full owner message') }
  assert.throws(() => f.actions.ownerPost({ projectId: f.projectId, threadId, text: '请继续返工' }), /disk full owner message/)
  let thread = f.project.threads.get(threadId)
  assert.equal(thread.state, 'done');assert.equal(thread.resolved, true);assert.equal(thread.taskRevision, beforeRevision)
  assert.equal(f.project.messages.size, beforeMessages);assert.deepEqual(f.delivered, [])
  f.store.appendBatch = appendBatch
  const posted = f.actions.ownerPost({ projectId: f.projectId, threadId, text: '请继续返工' })
  thread = f.project.threads.get(threadId)
  assert.equal(thread.state, 'working');assert.equal(thread.resolved, false)
  assert.ok(f.project.messages.has(posted.messageId))
  assert.deepEqual(f.delivered.map(item => item.type), ['thread.reopened', 'message.posted'])
  assert.equal(f.delivered.every(item => item.state === 'working'), true)
  done(f, threadId)
  const deliveredBeforeRelay = f.delivered.length
  const beforeRelays = f.project.events.filter(e => e.type === 'relay.sent').length
  f.store.appendBatch = () => { throw new Error('disk full relay') }
  assert.throws(() => f.actions.relay(f.project, COORDINATOR, { toKey: key, text: '请继续核对' }), /disk full relay/)
  thread = f.project.threads.get(threadId)
  assert.equal(thread.state, 'done');assert.equal(thread.resolved, true)
  assert.equal(f.project.events.filter(e => e.type === 'relay.sent').length, beforeRelays)
  assert.equal(f.project.relayIndex.size, 0);assert.equal(f.delivered.length, deliveredBeforeRelay, 'no wake from the failed relay')
  f.store.appendBatch = appendBatch
  const sent = f.actions.relay(f.project, COORDINATOR, { toKey: key, text: '请继续核对' })
  thread = f.project.threads.get(threadId)
  assert.equal(thread.state, 'working');assert.equal(f.project.relayIndex.has(sent.relayId), true)
  assert.deepEqual(f.delivered.slice(-2).map(item => item.type), ['thread.reopened', 'relay.sent'])
  assert.equal(f.delivered.at(-1).state, 'working')
})

test('upgrading a read-only task accepts new implementation words while still rejecting only old read-only citations', t => {
  const f = fixture(t)
  const { threadId } = f.actions.openThread(f.project, { title: '模式升级', brief: '检查并修复登录问题' })
  const key = workerKey(threadId)
  const old = f.actions.ownerPost({ projectId: f.projectId, text: '先只分析原因，不要改代码' }).messageId
  f.actions.relay(f.project, COORDINATOR, { toKey: key, text: '先只读检查', cite_message_ids: [old], mode: 'analysis' }, { agentId: 'coord-1', callId: 'mode-a' })
  assert.equal(f.project.threads.get(threadId).envelope.mode, 'analysis');assert.equal(f.project.threads.get(threadId).envelope.readOnly, true)
  const fresh = f.actions.ownerPost({ projectId: f.projectId, text: '请开始实施，修复登录问题' }).messageId
  f.driver.currentOwnerMessage = agentId => agentId === 'coord-1' ? { projectId: f.projectId, messageId: fresh } : undefined
  f.actions.relay(f.project, COORDINATOR, { toKey: key, text: '按新要求修复', cite_message_ids: [old, fresh], mode: 'implementation' }, { agentId: 'coord-1', callId: 'mode-b' })
  const envelope = f.project.threads.get(threadId).envelope
  assert.equal(envelope.mode, 'implementation');assert.equal(envelope.readOnly, false)
})

test('withdrawing mode relays in any order recomputes the envelope from the original mode, also after replay', t => {
  const f = fixture(t)
  const { threadId } = f.actions.openThread(f.project, { title: '撤回顺序', brief: '实现功能' })
  const original = { ...f.project.threads.get(threadId).envelope }
  const send = (relayId, cutoffSeq, mode, readOnly) => f.store.append(f.projectId, { type: 'relay.sent', relayId, from: { kind: 'assistant', id: 'coordinator' }, fromThreadId: null, toThreadId: threadId, text: relayId, cited: [], materials: [], modeChange: { mode, readOnly, cutoffSeq, sourceIds: ['m-' + cutoffSeq] }, to: [] })
  send('relay-a', 20, 'analysis', true)
  send('relay-b', 21, 'implementation', false)
  let thread = f.project.threads.get(threadId)
  assert.equal(thread.envelope.mode, 'implementation')
  f.store.append(f.projectId, { type: 'relay.removed', relayId: 'relay-a', threadId })
  thread = f.project.threads.get(threadId)
  assert.equal(thread.envelope.mode, 'implementation', 'the later surviving relay still governs')
  assert.equal(thread.relays.find(item => item.id === 'relay-b').previousEnvelope.mode, 'implementation')
  assert.equal(thread.relays.find(item => item.id === 'relay-b').previousEnvelope.readOnly, false)
  f.store.append(f.projectId, { type: 'relay.removed', relayId: 'relay-b', threadId })
  thread = f.project.threads.get(threadId)
  assert.deepEqual(thread.envelope, original, 'removing both restores the mode before either relay')
  const replay = new ProjectStore(f.root, { warn() {} });replay.load()
  assert.deepEqual(replay.get(f.projectId).threads.get(threadId).envelope, original)
})

test('answering or withdrawing one of several decisions still advances the task revision and keeps blocked state', t => {
  const f = fixture(t)
  const { threadId } = f.actions.openThread(f.project, { title: '多条拍板', brief: '等两个选择' })
  const ask = (id) => f.store.append(f.projectId, { type: 'decision.requested', decisionId: id, threadId, question: '选哪个 ' + id, options: [{ label: '甲' }, { label: '乙' }], recommended: 0, messageId: 'qm-' + id })
  ask('d1');ask('d2')
  let thread = f.project.threads.get(threadId)
  assert.equal(thread.state, 'blocked')
  const before = thread.taskRevision
  const answered = f.store.append(f.projectId, { type: 'decision.answered', decisionId: 'd1', chosen: 0, by: 'owner' })
  thread = f.project.threads.get(threadId)
  assert.equal(thread.taskRevision, answered.seq);assert.ok(thread.taskRevision > before)
  assert.equal(thread.state, 'blocked');assert.equal(thread.blockedFrom, 'working')
  const withdrawing = f.store.append(f.projectId, { type: 'decision.withdrawn', decisionId: 'd2', by: 'owner', reason: '不再需要' })
  thread = f.project.threads.get(threadId)
  assert.equal(thread.taskRevision, withdrawing.seq);assert.equal(thread.state, 'working');assert.equal(thread.blockedFrom, null)
  const second = f.actions.openThread(f.project, { title: '撤回一条', brief: '保留另一条' })
  const otherId = second.threadId
  const ask2 = (id) => f.store.append(f.projectId, { type: 'decision.requested', decisionId: id, threadId: otherId, question: '选哪个 ' + id, options: [{ label: '甲' }, { label: '乙' }], recommended: 0, messageId: 'qm-' + id })
  ask2('d3');ask2('d4')
  thread = f.project.threads.get(otherId);const rev = thread.taskRevision
  const gone = f.store.append(f.projectId, { type: 'decision.withdrawn', decisionId: 'd3', by: 'owner', reason: '过期' })
  thread = f.project.threads.get(otherId)
  assert.equal(thread.taskRevision, gone.seq);assert.ok(thread.taskRevision > rev);assert.equal(thread.state, 'blocked')
})

test('backgroundAt is a true cutoff snapshot across later edits, attachments and withdrawals, including after reload', t => {
  const f = fixture(t)
  const messageId = f.actions.ownerPost({ projectId: f.projectId, text: '原始说法' }).messageId
  const originalSeq = f.project.messages.get(messageId).seq
  const edited = f.store.append(f.projectId, { type: 'message.edited', messageId, text: '后来改过的说法', threadId: null })
  assert.equal(f.project.messages.get(messageId).text, '后来改过的说法', 'live projection still reflects the edit')
  const atEdit = backgroundAt(f.project, edited.seq).messages.get(messageId)
  assert.equal(atEdit.text, '后来改过的说法');assert.equal(atEdit.editedAt, edited.at)
  const removed = f.store.append(f.projectId, { type: 'message.removed', messageId, threadId: null })
  assert.equal(f.project.messages.has(messageId), false);assert.equal(f.project.chat.includes(messageId), false)
  const ancient = backgroundAt(f.project, originalSeq)
  assert.equal(ancient.messages.get(messageId)?.text, '原始说法', 'a later edit cannot rewrite the words as of opening')
  assert.equal(ancient.messages.get(messageId)?.editedAt, undefined)
  assert.deepEqual(ancient.chat, [messageId])
  const between = backgroundAt(f.project, edited.seq)
  assert.equal(between.messages.get(messageId)?.text, '后来改过的说法');assert.equal(between.chat.includes(messageId), true, 'the withdrawal was later than this cutoff')
  const afterRemoval = backgroundAt(f.project, removed.seq)
  assert.equal(afterRemoval.messages.has(messageId), false);assert.equal(afterRemoval.chat.includes(messageId), false)
  const second = f.actions.ownerPost({ projectId: f.projectId, text: '带附件的原始话' }).messageId
  const beforeAttach = f.project.messages.get(second).seq
  const attached = f.store.append(f.projectId, { type: 'message.attachments', messageId: second, attachments: [{ fileId: 'f1', path: 'a.txt', revision: 1 }], media: [{ id: 'mat_original_media', kind: 'image', name: 'shot.png', mime: 'image/png', bytes: 4, width: 2, height: 2 }] })
  assert.equal(f.project.messages.get(second).attachments[0].fileId, 'f1', 'live projection includes asynchronously imported attachments')
  assert.equal(backgroundAt(f.project, beforeAttach).messages.get(second).attachments, undefined)
  const withFiles = backgroundAt(f.project, attached.seq).messages.get(second)
  assert.equal(withFiles.attachments[0].fileId, 'f1');assert.equal(withFiles.media[0].id, 'mat_original_media')
  const reloaded = new ProjectStore(f.root, { warn() {} });reloaded.load()
  const replay = reloaded.get(f.projectId)
  assert.equal(replay.messages.has(messageId), false, 'live projection after replay is still withdrawn')
  const replayAncient = backgroundAt(replay, originalSeq)
  assert.equal(replayAncient.messages.get(messageId)?.text, '原始说法');assert.deepEqual(replayAncient.chat, [messageId])
  assert.equal(backgroundAt(replay, beforeAttach).messages.get(second).attachments, undefined)
  assert.equal(backgroundAt(replay, attached.seq).messages.get(second).attachments[0].fileId, 'f1')
})
