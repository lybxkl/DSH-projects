import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProjectStore, COORDINATOR, MIRA, workerKey } from '../lib/store.js'
import { Actions } from '../lib/actions.js'
import { createTools } from '../lib/tools.js'
import { ProjectFiles, FileBlobs } from '../lib/files.js'

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mira-delivery-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  let store
  const driver = {
    seen: [], concluded: [], turns: new Map(),
    turnOf(id) { return this.turns.get(id) },
    deliver(event, reason) {
      const project = store.get(event.projectId)
      this.seen.push({ type: event.type, reason: reason ?? null, state: event.threadId ? project.threads.get(event.threadId)?.state : null,
        hasMessage: typeof event.messageId === 'string' ? project.messages.has(event.messageId) : null })
    },
  }
  store = new ProjectStore(dir, { warn() {} });store.load()
  const blobs = new FileBlobs(join(dir, 'blobs'));await blobs.initialize()
  const files = new ProjectFiles(store, driver, { blobs })
  const actions = new Actions(store, driver, { files })
  const { projectId } = actions.createProject({ name: '交付一致性' })
  const project = store.get(projectId)
  const tools = createTools({ defineTool: d => d, store, driver, actions, files })
  async function worker(title = '写报告', id = 'worker-session') {
    const { threadId } = actions.openThread(project, { title, brief: '完成并交付报告', assignee: '工程师' })
    const thread = project.threads.get(threadId), key = workerKey(threadId)
    store.append(projectId, { type: 'session.bound', key, sessionId: id, assignee: thread.assignee })
    const turn = { projectId, key, platform: false, replied: false, readThrough: 0 }
    driver.turns.set(id, turn)
    return { threadId, thread, key, id, turn }
  }
  async function invoke(id, name, args = {}) {
    const tool = tools.find(entry => entry.definition.name === name)
    assert.ok(tool, 'missing tool ' + name)
    return tool.definition.execute(args, { agent: { id }, concludeTurn() { driver.concluded.push({ id, name }) } })
  }
  return { dir, store, driver, blobs, files, actions, projectId, project, tools, worker, invoke }
}

const rawRecords = f => readFileSync(join(f.dir, f.projectId, 'events.jsonl'), 'utf8').trimEnd().split('\n')
const eventLines = (f, thread) => rawRecords(f).map(line => JSON.parse(line)).flatMap(entry => entry.type === '__batch' ? entry.events : [entry])

test('complete_delivery writes message and card in one durable record, notifies after both exist, and replays exactly once', async t => {
  const f = await fixture(t), w = await f.worker()
  const published = await f.files.writeText(f.projectId, w.key, { path: 'report.md', text: '# 已核验的报告\n', expected_revision: 0 })
  const args = { summary: '报告已写完并核对', message: '报告写好了，结论和限制都在正文里。', file_paths: ['report.md'], request_id: 'deliver-once',
    checklist: [{ text: '写入报告', done: true }, { text: '核对数据', done: true }] }
  const before = rawRecords(f).length
  f.driver.seen.length = 0
  const response = await f.invoke(w.id, 'complete_delivery', args)
  assert.match(response, /^已交付，待用户验收。/)
  assert.equal(f.driver.concluded.length, 1)
  assert.equal(w.turn.platform, true);assert.equal(w.turn.replied, true);assert.equal(w.turn.deliveryFailed, false)
  const receipt = w.turn.delivery
  assert.equal(receipt.repeat, false);assert.equal(receipt.requestId, 'deliver-once');assert.equal(receipt.threadId, w.threadId)
  assert.equal(w.thread.state, 'review_ready');assert.equal(w.thread.summary, args.summary)
  assert.deepEqual(w.thread.checklist, args.checklist)
  const message = f.project.messages.get(receipt.messageId)
  assert.equal(message.text, args.message);assert.equal(message.threadId, w.threadId)
  assert.equal(message.attachments[0].path, 'report.md');assert.equal(message.attachments[0].revision, published.revision)
  // appendBatch writes one JSONL record; the wrapper adds only tool.called after it. Both projections were applied before any wake.
  const raw = eventLines(f, w.thread)
  assert.equal(raw.length, before + 4, 'opening is its own batch; delivery adds message, state and withdrawal')
  const batch = JSON.parse(rawRecords(f)[before])
  assert.equal(batch.type, '__batch')
  assert.deepEqual(batch.events.map(e => e.type), ['message.posted', 'thread.updated'])
  assert.equal(batch.events[0].delivery.messageId, receipt.messageId)
  assert.equal(batch.events[1].delivery.requestId, 'deliver-once')
  assert.equal(batch.events[1].seq, batch.events[0].seq + 1)
  assert.deepEqual(f.driver.seen.map(e => [e.type, e.state, e.hasMessage]), [['message.posted', 'review_ready', true], ['thread.updated', 'review_ready', null]])
  assert.deepEqual(batch.events[1].to, [COORDINATOR])
  // Rebuilding from disk yields one visible message and a reviewable task, with no hidden message-only projection.
  const replay = new ProjectStore(f.dir, { warn() {} });replay.load()
  const p = replay.get(f.projectId), thread = p.threads.get(w.threadId)
  assert.equal(thread.state, 'review_ready');assert.equal(thread.summary, args.summary)
  assert.deepEqual(thread.checklist, args.checklist)
  assert.equal([...p.messages.values()].filter(m => m.text === args.message).length, 1)
  assert.equal(p.messages.get(receipt.messageId).attachments[0].path, 'report.md')
  assert.equal(thread.taskRevision, batch.events[1].seq)
  assert.equal(p.events.flatMap(e => e.delivery ? [e.delivery.requestId] : []).filter(id => id === 'deliver-once').length, 2)
})

test('complete_delivery retries are idempotent; changed content, stale revisions and failed delivery cannot finish the turn silently', async t => {
  const f = await fixture(t), w = await f.worker()
  const args = { summary: '初稿已完成', message: '交付初稿。', request_id: 'stable-request', expected_task_revision: w.thread.taskRevision }
  await f.invoke(w.id, 'complete_delivery', args)
  assert.equal(f.driver.concluded.length, 1)
  const first = w.turn.delivery, messageCount = f.project.messages.size
  const replay = await f.invoke(w.id, 'complete_delivery', args)
  assert.match(replay, /^已交付过，未重复发送。/)
  assert.equal(w.turn.delivery.repeat, true);assert.equal(w.turn.delivery.seq, first.seq)
  assert.equal(f.project.messages.size, messageCount)
  assert.equal(eventLines(f, w.thread).filter(e => e.delivery).length, 2)
  await assert.rejects(f.invoke(w.id, 'complete_delivery', { ...args, message: '换一份内容' }), /内容已改变/)
  assert.equal(w.turn.deliveryFailed, true)
  await assert.rejects(f.invoke(w.id, 'no_reply', { reason: '完成' }), /交付未成功/)
  assert.equal(f.driver.concluded.length, 2) // the idempotent retry may conclude this turn again
  // A new delivery is a new version. A stale revision is refused without writing either half and keeps the failure visible.
  await assert.rejects(f.invoke(w.id, 'complete_delivery', { summary: '第二版', message: '第二版交付。', request_id: 'new-version', expected_task_revision: args.expected_task_revision }), /任务版本已变化/)
  assert.equal(f.project.messages.size, messageCount);assert.equal(w.thread.state, 'review_ready')
  await assert.rejects(f.invoke(w.id, 'no_reply', { reason: '完成' }), /交付未成功/)
  assert.equal(f.driver.concluded.length, 2)

  // Omitting request_id is retryable within the same revision, not across later rework.
  const g = await fixture(t), second = await g.worker()
  const plain = { summary: '纯文本交付', message: '回答写在交付里。', expected_task_revision: second.thread.taskRevision }
  await g.invoke(second.id, 'complete_delivery', plain)
  const generated = second.turn.delivery
  assert.equal(g.project.messages.size, 2)
  await g.invoke(second.id, 'complete_delivery', plain)
  assert.equal(second.turn.delivery.repeat, true);assert.equal(second.turn.delivery.messageId, generated.messageId)
  assert.equal(second.turn.delivery.requestId, generated.requestId)
  assert.equal(g.project.messages.size, 2)
})

test('a superseded delivery request id never replays success after rework or a newer delivery', async t => {
  const f = await fixture(t), w = await f.worker()
  const first = { summary: '第一版已完成', message: '第一版交付。', request_id: 'old-delivery' }
  await f.invoke(w.id, 'complete_delivery', first)
  assert.equal(w.thread.state, 'review_ready')
  const messagesAfterFirst = f.project.messages.size
  const deliveries = () => f.project.events.filter(e => e.threadId === w.threadId && e.delivery)
  const deliveriesAfterFirst = deliveries().length
  f.actions.updateCard(f.project, w.key, { state: 'working', summary: '按反馈返工' })
  const reworkRevision = w.thread.taskRevision
  await assert.rejects(f.invoke(w.id, 'complete_delivery', { ...first, expected_task_revision: reworkRevision }), /已被后续返工或新交付取代的旧版本/)
  assert.equal(w.thread.state, 'working');assert.equal(deliveries().length, deliveriesAfterFirst, 'old success must not be reinstalled as a new delivery')
  assert.equal(f.project.messages.size, messagesAfterFirst);assert.equal(w.turn.deliveryFailed, true)
  const second = { summary: '第二版已完成', message: '第二版已修订。', request_id: 'new-delivery', expected_task_revision: reworkRevision }
  await f.invoke(w.id, 'complete_delivery', second)
  assert.equal(w.thread.state, 'review_ready');assert.equal(w.turn.delivery.requestId, 'new-delivery')
  const messagesAfterSecond = f.project.messages.size
  await assert.rejects(f.invoke(w.id, 'complete_delivery', { ...first, expected_task_revision: w.thread.taskRevision }), /已被后续返工或新交付取代的旧版本/)
  assert.equal(f.project.messages.size, messagesAfterSecond);assert.equal(deliveries().at(-1).delivery.requestId, 'new-delivery')
  const retried = await f.invoke(w.id, 'complete_delivery', { ...second, expected_task_revision: w.thread.taskRevision })
  assert.match(retried, /^已交付过，未重复发送。/);assert.equal(w.turn.delivery.requestId, 'new-delivery');assert.equal(w.turn.delivery.repeat, true)
  assert.equal(deliveries().length, deliveriesAfterFirst + 2, 'a true retry appends nothing')
})

test('validation and storage failures leave no message or review state; a persisted message can be resumed without duplication', async t => {
  const f = await fixture(t), w = await f.worker()
  f.actions.updateCard(f.project, w.key, { state: 'working', checklist: [{ text: '完成分析', done: true }, { text: '核对结论', done: false }] })
  const initialMessages = f.project.messages.size
  let args = { summary: '分析完成', message: '分析写完。', request_id: 'checked-handoff', expected_task_revision: w.thread.taskRevision }
  await assert.rejects(f.invoke(w.id, 'complete_delivery', args), /漏掉或跳过清单项/)
  assert.equal(f.project.messages.size, initialMessages);assert.equal(w.thread.state, 'working');assert.equal(w.turn.deliveryFailed, true);assert.equal(w.turn.delivery, undefined)
  await assert.rejects(f.invoke(w.id, 'complete_delivery', { ...args, checklist: [{ text: '完成分析', done: true }, { text: '核对结论', done: false }] }), /漏掉或跳过清单项/)
  await assert.rejects(f.invoke(w.id, 'complete_delivery', { ...args, file_paths: ['not-published.md'], checklist: [{ text: '完成分析', done: true }, { text: '核对结论', done: true }] }), /已发布/)
  assert.equal(f.project.messages.size, initialMessages);assert.equal(w.thread.state, 'working')
  assert.equal(w.thread.taskRevision, args.expected_task_revision, 'the failed attempts themselves must not advance the task revision')
  const valid = { ...args, checklist: [{ text: '完成分析', done: true }, { text: '核对结论', done: true }] }
  await f.invoke(w.id, 'complete_delivery', valid)
  assert.equal(w.thread.state, 'review_ready');assert.equal(w.turn.deliveryFailed, false)

  // Disk failure before commit: nothing visible, no conclusion, no notification.
  const g = await fixture(t), second = await g.worker()
  const original = g.store.appendBatch.bind(g.store)
  const beforeFailure = g.project.messages.size, initialSeen = g.driver.seen.length
  g.store.appendBatch = () => { throw new Error('disk full') }
  await assert.rejects(g.invoke(second.id, 'complete_delivery', { summary: '写入失败', message: '不应可见。', request_id: 'disk-failure' }), /disk full/)
  assert.equal(g.project.messages.size, beforeFailure);assert.equal(second.thread.state, 'working');assert.equal(second.turn.deliveryFailed, true);assert.equal(g.driver.concluded.length, 0)
  assert.equal(g.driver.seen.length, initialSeen)

  // Crash after the first event was persisted. Retrying the same request only adds the missing state transition.
  const h = await fixture(t), third = await h.worker(), batch = h.store.appendBatch.bind(h.store)
  const pending = { summary: '可续办交付', message: '只写了一次的成果。', request_id: 'resume-request' }
  const beforePartial = h.project.messages.size
  h.store.appendBatch = (pid, events) => { h.store.append(pid, events[0]);throw new Error('interrupted after message') }
  await assert.rejects(h.invoke(third.id, 'complete_delivery', pending), /interrupted after message/)
  assert.equal(h.project.messages.size, beforePartial + 1);assert.equal(third.thread.state, 'working');assert.equal(third.turn.deliveryFailed, true)
  const firstId = [...h.project.messages.values()].find(m => m.text === pending.message).id
  h.store.appendBatch = batch
  await h.invoke(third.id, 'complete_delivery', pending)
  assert.equal(third.thread.state, 'review_ready');assert.equal(h.project.messages.size, beforePartial + 1)
  assert.equal(third.turn.delivery.messageId, firstId);assert.equal(third.turn.delivery.repeat, false)
  assert.equal(h.project.events.filter(e => e.type === 'message.posted' && e.delivery?.requestId === 'resume-request').length, 1)
  assert.equal(h.project.events.filter(e => e.type === 'thread.updated' && e.delivery?.requestId === 'resume-request').length, 1)
  assert.equal(h.driver.concluded.length, 1);assert.equal(third.turn.deliveryFailed, false)
})

test('unanswered decisions keep the task waiting; withdrawal is explicit and a successful retry clears the tool failure', async t => {
  const f = await fixture(t), w = await f.worker()
  const { decisionId } = f.actions.requestDecision(f.project, w.key, { question: '采用哪种排版？', options: [{ label: '纵向' }, { label: '横向' }] })
  assert.equal(w.thread.state, 'blocked')
  const args = { summary: '草稿已完成', message: '正文已写好，排版待选。', request_id: 'waiting-decision', expected_task_revision: w.thread.taskRevision }
  await assert.rejects(f.invoke(w.id, 'complete_delivery', args), /还有未答的拍板/)
  assert.equal(w.thread.state, 'blocked');assert.equal(f.project.decisions.get(decisionId).chosen, null);assert.equal(f.project.decisions.get(decisionId).withdrawn, false)
  assert.equal(f.project.messages.has(w.turn.delivery?.messageId), false);assert.equal([...f.project.messages.values()].some(m => m.text === args.message), false)
  assert.equal(w.turn.deliveryFailed, true);assert.equal(f.driver.concluded.length, 0)
  assert.throws(() => f.actions.ownerUpdateThread({ projectId: f.projectId, threadId: w.threadId, state: 'done' }), /拍板/)
  assert.equal(w.thread.state, 'blocked');assert.equal(f.project.decisions.get(decisionId).withdrawn, false)
  f.actions.withdrawDecision(f.project, w.key, { decision_id: decisionId, reason: '本次交付不包含该选择' })
  assert.equal(f.project.decisions.get(decisionId).withdrawn, true);assert.equal(w.thread.state, 'working')
  await f.invoke(w.id, 'complete_delivery', { ...args, message: '正文已写好。', expected_task_revision: w.thread.taskRevision })
  assert.equal(w.thread.state, 'review_ready');assert.equal(w.turn.deliveryFailed, false)
  await f.invoke(w.id, 'no_reply', { reason: '交付已完成' })
  assert.equal(f.driver.concluded.length, 2)
})

test('accepted work needs the owner’s fresh, unambiguous acceptance; direct thread words work without an id and a new delivery invalidates old words', async t => {
  const f = await fixture(t), w = await f.worker()
  assert.throws(() => f.actions.ownerUpdateThread({ projectId: f.projectId, threadId: w.threadId, state: 'done', resolved: true }), /已交付且待验收/)
  assert.equal(w.thread.state, 'working');assert.notEqual(w.thread.resolved, true)
  await f.invoke(w.id, 'complete_delivery', { summary: '初稿交付', message: '初稿写好了。', request_id: 'review-1' })
  assert.equal(f.actions.acceptanceEvidence(f.project, w.thread), null)
  await assert.rejects(f.invoke(w.id, 'update_card', { state: 'done' }), /只有用户针对本次交付明确验收/)
  assert.equal(w.thread.state, 'review_ready')
  for (const text of ['如果报告没问题，就验收通过', '验收通过的话就关单', '没验收通过，再改改', '引用示例：\n\`\`\`\n验收通过\n\`\`\`', '不要把「写报告」我收了当作批准', '我看了，还没验收通过']) {
    const { messageId } = f.actions.ownerPost({ projectId: f.projectId, threadId: w.threadId, text })
    assert.equal(f.actions.acceptanceEvidence(f.project, w.thread, messageId), null, text)
  }
  f.actions.assistantPost(f.project, w.key, '验收通过。')
  const assistantWord = [...f.project.messages.values()].at(-1).id
  assert.equal(f.actions.acceptanceEvidence(f.project, w.thread, assistantWord), null)
  const other = await f.worker('另一项任务', 'worker-other')
  const elsewhere = f.actions.ownerPost({ projectId: f.projectId, threadId: other.threadId, text: '验收通过' })
  assert.equal(f.actions.acceptanceEvidence(f.project, w.thread, elsewhere.messageId), null)
  const duplicate = await f.worker('写报告', 'worker-duplicate')
  const ambiguous = f.actions.ownerPost({ projectId: f.projectId, text: '「写报告」我看了，这张我收了。' })
  assert.equal(f.actions.acceptanceEvidence(f.project, w.thread, ambiguous.messageId), null)
  assert.equal(f.actions.acceptanceEvidence(f.project, duplicate.thread, ambiguous.messageId), null)
  const wrong = f.actions.ownerPost({ projectId: f.projectId, threadId: w.threadId, text: '验收通过' })
  const staleId = f.actions.ownerPost({ projectId: f.projectId, threadId: w.threadId, text: '验收通过' })
  assert.equal(f.actions.acceptanceEvidence(f.project, w.thread, wrong.messageId), null, 'only the latest relevant owner message counts')
  await assert.rejects(f.invoke(w.id, 'update_card', { state: 'done', acceptance_message_id: wrong.messageId }), /明确验收/)
  await assert.rejects(f.invoke(w.id, 'update_card', { state: 'done', acceptance_message_id: assistantWord }), /明确验收/)

  // A later version after rework cannot reuse the old acceptance.
  f.actions.updateCard(f.project, w.key, { state: 'working', summary: '按反馈修订' })
  await f.invoke(w.id, 'complete_delivery', { summary: '修订版交付', message: '已按反馈修改。', request_id: 'review-2', expected_task_revision: w.thread.taskRevision })
  assert.equal(f.actions.acceptanceEvidence(f.project, w.thread, staleId.messageId), null)
  await assert.rejects(f.invoke(w.id, 'update_card', { state: 'done', acceptance_message_id: staleId.messageId }), /明确验收/)
  const fresh = f.actions.ownerPost({ projectId: f.projectId, threadId: w.threadId, text: '这版验收通过。' })
  assert.equal(f.actions.acceptanceEvidence(f.project, w.thread, fresh.messageId)?.id, fresh.messageId)
  f.actions.updateCard(f.project, w.key, { state: 'done', acceptance_message_id: fresh.messageId })
  assert.equal(w.thread.state, 'done');assert.equal(w.thread.resolved, false, 'oral acceptance does not archive the task')
  const closed = f.project.events.findLast(e => e.type === 'thread.updated' && e.threadId === w.threadId && e.patch?.state === 'done')
  assert.equal(closed.acceptanceMessageId, fresh.messageId)

  // Unambiguous chat acceptance is attributable to its sole matching task and authorizes closing it.
  const g = await fixture(t), second = await g.worker()
  await g.invoke(second.id, 'complete_delivery', { summary: '说明已写好', message: '说明写好了。', request_id: 'chat-accept' })
  const said = g.actions.ownerPost({ projectId: g.projectId, text: '「写报告」我看了，这张我收了，把卡片关掉。@Mira 记一下：这条验收过了，以后别再提醒我。' })
  assert.equal(g.actions.acceptanceEvidence(g.project, second.thread)?.id, said.messageId)
  g.actions.updateCard(g.project, second.key, { state: 'done', acceptance_message_id: said.messageId })
  assert.equal(second.thread.state, 'done')
})

test('delivering atomically withdraws stale reminders while keeping unrelated cards', async t => {
  const f = await fixture(t), w = await f.worker()
  const reminder = f.actions.proposeCard(f.project, MIRA, { kind: 'reminder', title: '记得查看报告', thread_id: w.threadId, evidence_seq: [w.thread.taskRevision] })
  const other = await f.worker('整理资料', 'worker-other')
  const unrelated = f.actions.proposeCard(f.project, MIRA, { kind: 'reminder', title: '提醒整理资料', thread_id: other.threadId, evidence_seq: [other.thread.taskRevision] })
  assert.equal(f.project.cards.get(reminder.cardId).state, 'open');assert.equal(f.project.cards.get(unrelated.cardId).state, 'open')
  const before = rawRecords(f).length
  await f.invoke(w.id, 'complete_delivery', { summary: '报告已交付', message: '请验收报告。', request_id: 'retire-reminder' })
  const last = eventLines(f, w.thread).filter(e => e.type !== 'tool.called').slice(-3)
  assert.deepEqual(last.map(e => e.type), ['message.posted', 'thread.updated', 'card.withdrawn'])
  const batch = JSON.parse(rawRecords(f)[before])
  assert.equal(batch.type, '__batch');assert.equal(batch.events.length, 3)
  assert.equal(batch.events[2].cardId, reminder.cardId);assert.equal(batch.events[2].reason, 'stale')
  assert.equal(f.project.cards.get(reminder.cardId).state, 'stale');assert.equal(f.project.cards.get(reminder.cardId).closedNote, '线程已交付待验收')
  assert.equal(f.project.cards.get(unrelated.cardId).state, 'open')
})
