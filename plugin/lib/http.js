/**
 * Browser routes on the DSH `/api` channel. Connection authenticates them with
 * the DSH browser cookie and lets only the owner Peer through, so the
 * handlers trust the caller as the project owner.
 */

import { COORDINATOR, MIRA, OBSERVABLE, PERSONAL_NAME, STARTER_MEMBERS, workerKey } from './store.js'
import { STATE_LABEL } from './protocol.js'
import { homedir } from 'node:os'
import { dockHtml } from './dock.js'
import { HUB_ID, todayView } from './hub.js'
import { cardCovered } from './today.js'
import { fingerprint as progressPrint, PROGRESS_RULES } from './thread-progress.js'
import { createHash } from 'node:crypto'
import { diaryHtml } from './dream.js'
import { todayHtml } from './today-page.js'
import { conversationDetail, historyWindowDetail, workersView } from './workers-view.js'
import { workersHtml } from './workers-page.js'
import { decodeFileChunk, inlineMimeFor } from './files.js'
import { sessionHistories, sessionHistory, taskExperience } from './task-experience.js'
import { runtimeView } from './external-runtime.js'
import { placeOf } from './computers.js'
import { agentProfile } from './agent-profile.js'
import { findMaterial, materialView } from './materials.js'
import { activeStops, stopView } from './anomaly.js'

export const STATE_PATH = '/api/mira-projects/state'
export const ACTION_PATH = '/api/mira-projects/action'
export const DOCK_PATH = '/api/mira-projects/dock'
export const TODAY_PATH = '/api/mira-projects/today'
export const TODAY_VIEW_PATH = '/api/mira-projects/today/view'
export const DREAM_DIARY_PATH = '/api/mira-projects/dream/diary'
export const WORKERS_PATH = '/api/mira-projects/workers'
export const WORKERS_VIEW_PATH = '/api/mira-projects/workers/view'
export const MODELS_PATH = '/api/mira-projects/models'
export const AGENT_PATH = '/api/mira-projects/agent'
export const FILE_PATH = '/api/mira-projects/file'
export const MATERIAL_PATH = '/api/mira-projects/material'
export const WAKE_PATH = '/api/mira-projects/wake'
const LONG_POLL_MS = 20_000
const executionChildren = (driver, id) => driver.descendantsOf?.(id) ?? driver.childrenOf(id)

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

/**
 * A page's read that it may already hold. Every change anywhere bumps the revision and each open page reads its views
 * again, mostly to find them as they were. The page sends the mark of what it holds (x-mp-have); when the view is the same
 * apart from the revision number and the server's clock, the answer is a few bytes ({ same: true, rev, now, retentionNow })
 * instead of the whole view.
 */
export function viewMark(value) {
  const { rev: _rev, now: _now, ...rest } = value ?? {}
  if (rest.retention && typeof rest.retention === 'object') { const { now: _clock, ...retention } = rest.retention; rest.retention = retention }
  return createHash('sha256').update(JSON.stringify(rest)).digest('base64url').slice(0, 22)
}
function view(request, value) {
  const mark = viewMark(value), headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-mp-mark': mark }
  if (request.headers.get('x-mp-have') === mark) return new Response(JSON.stringify({ same: true, rev: value?.rev, now: value?.now, retentionNow: value?.retention?.now }), { status: 200, headers })
  return new Response(JSON.stringify(value), { status: 200, headers })
}

function memberName(project, author) {
  if (author?.kind === 'human') return '我'
  if (author?.kind === 'system') return '系统'
  return project.members.find(m => m.id === author?.id)?.name ?? author?.id ?? ''
}

function message(project, id) {
  const m = project.messages.get(id)
  return {
    id: m.id, seq: m.seq, at: m.at, threadId: m.threadId, trust: m.trust, text: m.text, native: m.native === true,
    ...(m.editedAt !== undefined ? { editedAt: m.editedAt } : {}),
    author: { ...m.author, name: m.via === 'personal' ? PERSONAL_NAME : memberName(project, m.author) },
    mentions: m.mentions, card: m.card ?? null, reactions: m.reactions,
    ...(m.about ? { about: m.about, aboutTitle: m.aboutTitle } : {}),
    ...(m.handoff ? { handoff: { id: m.handoff.id, sourceRef: m.handoff.sourceRef, sourceMessageId: m.handoff.sourceMessageId, ...(m.handoff.note ? { note: m.handoff.note } : {}) } } : {}),
    attachments: m.attachments.map(item => {
      const file = [...project.files.values()].find(file => file.id === item.fileId)?.versions.at(-1)
      return { ...item, latestRevision: file?.revision ?? item.revision }
    }),
    // Pictures and files the owner sent natively: the page downloads them by material id, never by a host path.
    ...(m.media?.length ? { media: m.media.map(materialView) } : {}),
  }
}

/** The project message a queued native message became, so a row can offer its queue controls. */
function mirroredNative(project, ids, nativeId) {
  for (const id of ids ?? []) if (project.messages.get(id)?.nativeId === nativeId) return id
  return null
}

/** While a task is with Claude Code / Codex: the DSH session it had before, which it goes back to. Null otherwise. */
function dshSessionOf(project, key) {
  const bound = project.sessions.get(key)
  if (bound === undefined || (bound.runtime ?? 'dsh') === 'dsh') return null
  return project.events.findLast(e => e.type === 'session.bound' && e.key === key && (e.runtime ?? 'dsh') === 'dsh' && (e.node ?? 'local') === 'local')?.sessionId ?? null
}

/**
 * The model a task's DSH session is known to run on, or null: not DSH, no session yet, or not seen since this
 * process started (DSH's default is not reported then, so an old session is never shown under a new default).
 */
function taskModel(driver, project, thread) {
  const session = project.sessions.get(workerKey(thread.id))
  if (session === undefined || (session.runtime ?? 'dsh') !== 'dsh') return null
  const seen = driver.modelOf?.(session.sessionId)
  return seen?.source === 'session' ? { provider: seen.provider, model: seen.model, ...(seen.reasoningEffort ? { reasoningEffort: seen.reasoningEffort } : {}) } : null
}

function card(project, thread, driver, deviceExecutions) {
  const key = workerKey(thread.id)
  const session = project.sessions.get(key)
  const stop = activeStops(project, driver).find(item => item.key === key)
  const sessions = sessionHistory(project, key)
  const children = sessions.flatMap(s => executionChildren(driver, s.id).map(c => ({ ...c, parentId: c.parentId ?? s.id, rootSessionId: s.id })))
  const experience = taskExperience(thread, { status: driver.status(project.id, key), children, lastTurn: project.turns.get(key), devices: deviceExecutions.get(project.id + '|' + key) }, project.decisions)
  const attached = new Map(thread.messageIds.flatMap(id => (project.messages.get(id)?.attachments ?? []).map(item => [item.fileId, item])))
  const queuedItems = driver.queuedItems?.(project.id, key) ?? []
  return {
    id: thread.id, title: thread.title, brief: thread.brief, note: thread.note,
    relatedThreadId: thread.relatedThreadId ?? null,
    envelope: thread.envelope ?? null,
    taskRevision: Number.isSafeInteger(thread.taskRevision) ? thread.taskRevision : null,
    // This task's own agent-team pick (null follows its executor); the page offers the switch only when the host has it.
    teamEnabled: thread.teamEnabled ?? null,
    // Why the task started with that mode: policy, the dispatcher's request, and the task size that decided it.
    teamDecision: thread.teamDecision ?? null,
    // DSH Agent preset chosen at dispatch (label, reason, source); null on tasks opened before this existed.
    agentMode: thread.agentMode ?? null,
    teamAvailable: driver.teamAvailable?.() === true,
    // The local driver owns the unread checkpoint. Remote views must not promise recovery.
    retrySupported: typeof driver.retryTask === 'function',
    canRetry: typeof driver.retryTask === 'function' && driver.canRetryTask?.(project.id, thread.id) === true,
    assignee: thread.assignee, assigneeName: project.members.find(m => m.id === thread.assignee)?.name ?? thread.assignee,
    priority: thread.priority, state: thread.state, summary: thread.summary, checklist: thread.checklist,
    // 进展摘要: where it stands in plain words (null until one is written; the board then shows what it showed before).
    progress: thread.progress ? { now: thread.progress.now, waiting: thread.progress.waiting, next: thread.progress.next, milestones: thread.progress.milestones, at: thread.progress.at, current: thread.progress.rules === PROGRESS_RULES && thread.progress.fingerprint === progressPrint(project, thread) } : null,
    workspace: thread.workspace ?? null,
    gitlab: thread.gitlab ?? null,
    resolved: thread.resolved, openedAt: thread.openedAt, updatedAt: thread.updatedAt,
    cardMessageId: thread.cardMessageId, decisionIds: thread.decisionIds,
    attachments: [...attached.values()].map(item => ({ ...item,
      latestRevision: [...project.files.values()].find(file => file.id === item.fileId)?.versions.at(-1)?.revision ?? item.revision })),
    // Frozen citations: what the task was opened from, even if the message was edited or deleted since.
    cited: (thread.cited ?? []).map(item => typeof item === 'string'
      ? (project.messages.has(item) ? message(project, item) : null)
      : { id: item.id, seq: item.seq, at: item.at, text: item.text, author: item.author, from: item.from, trust: item.trust,
        ...(item.media?.length ? { media: item.media.map(materialView) } : {}) }).filter(Boolean),
    // Only the citations that changed the mode; owner switches have none. Frozen text, never another task's internal ids.
    modeSources: (thread.envelope?.modeSourceIds ?? []).map(id => (thread.relays ?? []).flatMap(relay => relay.cited ?? []).find(item => item?.id === id)).filter(Boolean).map(item => ({
      id: item.id, seq: item.seq, at: item.at, text: item.text, author: { kind: item.author?.kind, id: item.author?.id }, from: item.from, trust: item.trust,
    })),
    materials: (thread.materials ?? []).map(materialView),
    timeline: timeline(project, thread, driver),
    sessionId: session?.sessionId ?? null, generation: session?.generation ?? 0, continuity: session?.continuity === true,
    runtime: runtimeView(session),
    // v4 harness: who the next round goes to, whether the owner is driving, and the last change of hands.
    runner: driver.external?.provider(project, key) ?? 'dsh',
    dshSessionId: dshSessionOf(project, key),
    held: thread.heldAt ? { at: thread.heldAt } : null,
    // The task's own model pick, and the model its DSH session runs on now (or will start on).
    modelSelection: thread.modelSelection ?? null,
    model: taskModel(driver, project, thread),
    // An outside runner's own model pick for this task, per runner.
    runnerModels: thread.runnerModels ?? {},
    // Which of the owner's computers its next round runs on (null: this machine), and why it is waiting for it, if it is.
    computer: placeOf(project, key), computerWait: driver.computers?.waiting(project, key) ?? null,
    handoff: thread.handoff ?? null,
    status: driver.status(project.id, key),
    queued: queuedItems.length,
    queuedItems: queuedItems.map(item => ({ ...item, messageId: mirroredNative(project, thread.messageIds, item.id) })),
    lastTurn: project.turns.get(key) ?? null,
    // The latest abnormal stop of this task's Session (model call or model switch failure); null once it runs again.
    abnormal: stopView(stop) ?? null,
    activity: project.activity.get(key) ?? null,
    toolCalls: Object.fromEntries(project.toolCalls.get(key) ?? []),
    inputs: shownInputs(thread.inputs ?? [], [thread.workspace?.cwd, project.cwd]),
    children, experience,
    sessions: sessions.map(s => ({ ...s, current: s.id === session?.sessionId })),
  }
}

/**
 * The files a task read, as the task board shows them: relative to the task's or project's folder, and `~` for the home
 * folder, so the page (and a screenshot of it) never shows the machine's user name. Same file twice shows once.
 */
export function shownInputs(paths, roots, home = homedir()) {
  const bases = roots.filter(Boolean).map(r => r.replace(/\/+$/, ''))
  const shown = paths.map(p => {
    for (const base of bases) if (p.startsWith(base + '/')) return p.slice(base.length + 1)
    return home && p.startsWith(home + '/') ? '~' + p.slice(home.length) : p
  })
  return [...new Set(shown)]
}

/** Messages, relays and the thread's own lifecycle events, in log order. */
function timeline(project, thread, driver) {
  const rows = thread.messageIds.map(id => ({ kind: 'message', ...message(project, id) }))
  const through = driver?.readThrough?.(project.id, workerKey(thread.id)) ?? project.cursors.get(workerKey(thread.id)) ?? 0
  for (const relay of thread.relays) {
    rows.push({
      kind: 'relay', id: relay.id, seq: relay.seq, at: relay.at, text: relay.text,
      from: memberName(project, relay.from), toThread: relay.toThreadId ?? null, fromThread: relay.fromThreadId ?? null,
      ...(relay.editedAt !== undefined ? { editedAt: relay.editedAt } : {}),
      ...(relay.toThreadId === thread.id && relay.seq > through ? { queued: true } : {}),
    })
  }
  for (const event of project.events) {
    const line = eventLine(project, thread, event)
    if (line !== undefined) rows.push({ kind: 'event', id: `e_${event.seq}`, seq: event.seq, at: event.at, ...line })
  }
  return rows.sort((a, b) => a.seq - b.seq)
}

/** One lifecycle event of a thread as a folded, avatar-less line (Raft: event lines, not messages). */
function eventLine(project, thread, event) {
  switch (event.type) {
    case 'thread.opened':
      return event.threadId === thread.id
        ? { text: `${memberName(project, event.openedBy)}开出任务，交给${project.members.find(m => m.id === event.assignee)?.name ?? event.assignee}`, tone: 'neutral' }
        : undefined
    case 'thread.updated': {
      if (event.threadId !== thread.id) return undefined
      // A worker asked for 「进行中」 while a question still waited: the state stayed and the timeline says why (bug 16, r10).
      if (Array.isArray(event.ignored) && event.ignored.includes('state')) {
        // The same request again (r24): the first row already says it.
        if (event.repeat === true) return undefined
        // A closed thread stays closed (r26): the row says who tried, and what did not happen.
        if (event.closed === true) return { text: `${memberName(project, event.by)}想把已关单的线程改为「${STATE_LABEL[event.wanted] ?? event.wanted}」，关了的线程不重开`, tone: 'neutral', held: true }
        const wanted = event.wanted === 'review_ready' ? '想直接交付「待验收」' : '想把状态改回「进行中」'
        return { text: `${memberName(project, event.by)}${wanted}，还有没答的拍板，保持「等你」`, tone: 'neutral', held: true }
      }
      const state = event.patch?.state
      if (state !== undefined) return { text: `${memberName(project, event.by)}把状态改为${STATE_LABEL[state] ?? state}`, tone: state, state }
      if (event.patch?.resolved === true) return { text: '归档', tone: 'closed' }
      if (event.patch?.resolved === false) return { text: '重新打开', tone: 'neutral' }
      return undefined
    }
    case 'decision.answered': {
      const decision = project.decisions.get(event.decisionId)
      if (decision === undefined || decision.threadId !== thread.id) return undefined
      return { text: `你拍板：${decision.options[event.chosen]?.label ?? event.chosen}`, tone: 'decision' }
    }
    case 'decision.withdrawn': {
      const decision = project.decisions.get(event.decisionId)
      if (decision === undefined || decision.threadId !== thread.id) return undefined
      return { text: `${memberName(project, event.by)}作废了拍板「${decision.question}」：${event.reason ?? ''}`, tone: 'closed' }
    }
    case 'turn.cut':
      return event.key === workerKey(thread.id) ? { text: String(event.error ?? '这一轮被打断了，会接着做'), tone: 'neutral' } : undefined
    case 'turn.failed':
      if (event.key !== workerKey(thread.id)) return undefined
      // E2E #17: an outside runner that is installed but not signed in fails with its own raw error; say what to do next.
      if (thread.runner === 'claude' || thread.runner === 'codex') {
        const name = thread.runner === 'claude' ? 'Claude Code' : 'Codex'
        // A sign-in failure already says the way out (external-runtime.js signInError); anything else gets one.
        const error = String(event.error ?? '未知错误').replace(/[。.]\s*$/, '')
        return { text: `${name} 这一轮没跑起来：${error}。${/换回/.test(error) ? '' : '可以在「执行」里换回 DeepSeek Harness。'}`, tone: 'error' }
      }
      return { text: `这一轮没跑起来：${event.error ?? '未知错误'}`, tone: 'error' }
    case 'runtime.event': {
      if (event.key !== workerKey(thread.id) || event.kind !== 'tool') return undefined
      let label = event.text
      try {
        const value = JSON.parse(event.text)
        label = value.tool ?? value.name ?? value.item_type ?? value.type ?? event.text
      } catch { /* plain tool text */ }
      return { text: `外部执行：${String(label).slice(0, 180)}`, tone: 'neutral' }
    }
    case 'wake.scheduled':
      return event.threadId === thread.id ? { text: `定了提醒：${new Date(event.dueAt).toLocaleString('zh-CN', { hour12: false })}，${event.note}`, tone: 'neutral' } : undefined
    case 'wake.fired':
      return event.threadId === thread.id ? { text: `提醒到了：${event.note}`, tone: 'neutral' } : undefined
    case 'wake.cancelled': {
      const wake = project.wakes?.get(event.wakeId)
      return wake?.threadId === thread.id ? { text: `取消了提醒：${wake.note}`, tone: 'closed' } : undefined
    }
    case 'thread.reopened':
      return event.threadId === thread.id ? { text: `重新打开：${event.why === 'owner_wrote' ? '你在任务里写了话' : event.why === 'relay' ? `${memberName(project, event.by)}转来了新的话` : '执行者接着做'}`, tone: 'neutral' } : undefined
    case 'session.bound':
      return event.key === workerKey(thread.id) && event.continuity ? { text: '换了一段新对话接着做', tone: 'warning' } : undefined
    default:
      return undefined
  }
}

const WAKE_TEXT_MAX = 20_000

const WAKE_LABELS = {
  'thread.opened': '新任务', 'thread.updated': '任务状态', 'thread.runner': '换了执行者', 'thread.released': '任务交还',
  'decision.requested': '等你拍板', 'decision.answered': '你拍了板', 'decision.withdrawn': '拍板作废',
  'card.acted': '你点了卡片', 'card.dismissed': '你忽略了卡片', 'project.configured': '项目设置改了',
  'file.published': '文件更新', 'external.received': '外部事件', 'automation.triggered': '定时任务',
  'repository.imported': '导入了仓库', 'merge_request': '合并请求', 'mira.requested': '整理请求',
  'turn.failed': '唤醒失败', 'session.bound': '对话接手', 'runtime.event': '执行动态',
  'project.attention': '项目里需要你看的事', 'feishu.attention': '飞书里等回复的消息',
}

function wakeWhere(project, threadId) {
  if (!threadId) return '项目对话'
  const thread = project.threads.get(threadId)
  return thread === undefined ? '一个任务' : `任务「${thread.title}」`
}

function wakeWho(project, author) {
  if (author?.kind === 'human') return '你'
  return memberName(project, author)
}

/** One inbox event as the owner reads it when a wake is opened: who, where, the words themselves. */
function wakeItem(project, event) {
  const at = event.at, seq = event.seq, where = wakeWhere(project, event.threadId)
  switch (event.type) {
    case 'message.posted': {
      const message = project.messages.get(event.messageId), attachments = message?.attachments ?? event.attachments ?? []
      return { seq, at, kind: 'message', who: wakeWho(project, event.author), where, text: message?.text ?? event.text,
        ...(message?.editedAt !== undefined ? { editedAt: message.editedAt } : {}),
        ...(attachments.length ? { files: attachments.map(item => item.path).filter(Boolean) } : {}),
        ...(message?.media?.length ? { media: message.media.map(item => ({ id: item.id, kind: item.kind, name: item.name })) } : {}) }
    }
    case 'relay.sent': {
      const to = event.toThreadId ? `转给${wakeWhere(project, event.toThreadId)}` : event.fromThreadId ? `来自${wakeWhere(project, event.fromThreadId)}` : '项目对话'
      return { seq, at, kind: 'relay', who: wakeWho(project, event.from), where: to, text: event.text,
        ...(event.removed === true ? { removed: true } : {}), ...(event.editedAt !== undefined ? { editedAt: event.editedAt } : {}) }
    }
    case 'thread.opened':
      return { seq, at, kind: 'task', who: wakeWho(project, event.openedBy), where: '新任务', text: `「${event.title}」${event.brief ? `：${event.brief}` : ''}` }
    case 'decision.requested': {
      const options = (event.options ?? []).map((option, index) => `${index === event.recommended ? '推荐 ' : ''}${option.label}`)
      return { seq, at, kind: 'decision', who: '执行者', where, text: `${event.question}${options.length ? `\n选项：${options.join(' / ')}` : ''}` }
    }
    case 'decision.answered': {
      const decision = project.decisions.get(event.decisionId), option = decision?.options?.[event.chosen]
      return { seq, at, kind: 'decision', who: '你', where, text: `${decision?.question ? `${decision.question}\n` : ''}选了「${option?.label ?? event.chosen}」` }
    }
    case 'decision.withdrawn': {
      const decision = project.decisions.get(event.decisionId)
      return { seq, at, kind: 'decision', who: wakeWho(project, event.by), where, text: `作废了拍板「${decision?.question ?? ''}」${event.reason ? `：${event.reason}` : ''}` }
    }
    case 'thread.updated': {
      const state = event.patch?.state
      return { seq, at, kind: 'event', who: '任务', where, text: state !== undefined ? `状态改为${STATE_LABEL[state] ?? state}` : event.patch?.resolved === true ? '归档' : event.patch?.resolved === false ? '重新打开' : '任务卡更新' }
    }
    case 'turn.failed':
      return { seq, at, kind: 'event', who: '系统', where, text: `这一轮没跑起来${event.error ? `：${event.error}` : ''}` }
    case 'project.attention':
      return { seq, at, kind: 'event', who: '项目动态', where: event.projectName ? `项目「${event.projectName}」` : where, text: event.text ?? WAKE_LABELS[event.type] }
    case 'feishu.attention':
      return { seq, at, kind: 'message', who: event.who ?? '飞书', where: event.title ?? '飞书', text: event.text ?? event.ask ?? WAKE_LABELS[event.type] }
    case 'mira.requested':
      return { seq, at, kind: 'event', who: '你', where: '项目助理', text: `${event.reason === 'morning' ? '早上整理' : event.reason === 'evening' ? '晚上回顾' : '现在整理'}${event.note ? `：${event.note}` : ''}` }
    default:
      return { seq, at, kind: 'event', who: '项目动态', where, text: WAKE_LABELS[event.type] ?? event.type }
  }
}

/**
 * What a wake announced, read back from the event log. A wake carries counts, not bodies; the owner can open it
 * and see the same items inbox_read would have shown, up to the moment that wake was made.
 */
export function wakeItems(project, { key, at, limit = 40 } = {}) {
  if (!Number.isFinite(at) || at <= 0) throw new Error('缺少唤醒时间')
  if (typeof key !== 'string' || !key) throw new Error('不知道这次唤醒属于谁')
  if (key !== COORDINATOR && key !== MIRA && !(key.startsWith('w:') && project.threads.has(key.slice(2)))) throw new Error('这次唤醒不属于这个项目')
  const removalAt = new Map()
  for (const event of project.events) {
    if (event.type === 'relay.removed' && typeof event.relayId === 'string') removalAt.set(event.relayId, event.at)
    if (event.type === 'message.removed' && typeof event.messageId === 'string') removalAt.set(event.messageId, event.at)
  }
  let cursor = 0
  for (const event of project.events) {
    if (event.type === 'inbox.acked' && event.key === key && typeof event.cursor === 'number' && event.at <= at && event.cursor > cursor) cursor = event.cursor
  }
  const removedFor = event => event.type === 'relay.sent' ? removalAt.get(event.relayId) : event.type === 'message.posted' ? removalAt.get(event.messageId) : undefined
  const selected = project.events.filter(event => {
    if (event.seq <= cursor || event.at > at + 1500) return false
    const removed = removedFor(event)
    if (removed !== undefined && removed <= at) return false
    if (event.removed === true && removed === undefined) return false
    if (key === MIRA) return OBSERVABLE.has(event.type) && !(event.type === 'message.posted' && event.author?.id === MIRA)
    return Array.isArray(event.to) && event.to.includes(key)
  })
  const cap = Math.max(1, Math.min(Number(limit) || 40, 80))
  const items = selected.slice(-cap).map(event => {
    const item = wakeItem(project, event)
    const removed = removedFor(event)
    const withdrawn = removed !== undefined && removed > at
    const text = withdrawn ? '' : item.text
    const out = { ...item, ...(withdrawn ? { removed: true, removedAt: removed } : {}) }
    if (typeof text === 'string' && text.length > WAKE_TEXT_MAX) return { ...out, text: text.slice(0, WAKE_TEXT_MAX), truncated: true }
    return { ...out, text }
  })
  return { items, more: Math.max(0, selected.length - cap) }
}

function miraCard(project, c) {
  const thread = c.threadId ? project.threads.get(c.threadId) : undefined
  return {
    id: c.id, kind: c.kind, title: c.title, body: c.body, threadId: c.threadId, threadTitle: thread?.title ?? null,
    // r28: 「回一句」 on a card about a closed thread goes to the chat — a post into the closed thread wakes nobody who can act.
    threadClosed: thread !== undefined && (thread.state === 'done' || thread.resolved === true),
    actions: c.actions, evidence: c.evidence, confidence: c.confidence, at: c.at, state: c.state, actedWith: c.actedWith, closedAt: c.closedAt, closedNote: c.closedNote ?? null,
  }
}

function assistant(project, key, driver) {
  const session = project.sessions.get(key), queuedItems = driver.queuedItems?.(project.id, key) ?? []
  return {
    sessionId: session?.sessionId ?? null,
    runtime: runtimeView(session),
    status: driver.status(project.id, key),
    queued: queuedItems.length,
    queuedItems: queuedItems.map(item => ({ ...item, messageId: key === COORDINATOR ? mirroredNative(project, project.chat, item.id) : null })),
    lastTurn: project.turns.get(key) ?? null,
    abnormal: stopView(activeStops(project, driver).find(item => item.key === key)) ?? null,
    activity: project.activity.get(key) ?? null,
  }
}

/** Everything the floating dock needs across projects: what waits for the owner. */
function dock(store, driver, hubStore, deviceExecutions) {
  const cards = []
  const hub = hubStore?.projects.get(HUB_ID)
  for (const c of hub === undefined ? [] : hub.cardOrder.map(id => hub.cards.get(id)).filter(c => c.state === 'open' && cardCovered(c, store.projects) !== 'closed')) {
    // Hub cards act through the hub (projectId: hub) and jump into the project they point at.
    cards.push({
      ...miraCard(hub, c), projectId: HUB_ID, projectName: `个人助理${c.target?.projectName ? ` · ${c.target.projectName}` : ''}`,
      threadId: c.target?.threadId ?? null, threadTitle: c.target?.threadTitle ?? null, jumpProjectId: c.target?.projectId ?? null,
      evidence: c.refs ?? [], level: c.level ?? 'board', hub: true,
    })
  }
  const waiting = []
  const review = []
  const working = []
  for (const p of store.projects.values()) {
    for (const c of store.openCards(p)) cards.push({ projectId: p.id, projectName: p.name, ...miraCard(p, c) })
    for (const d of p.decisions.values()) {
      if (d.chosen !== null || d.withdrawn) continue
      waiting.push({ projectId: p.id, projectName: p.name, id: d.id, threadId: d.threadId, threadTitle: p.threads.get(d.threadId)?.title ?? '', question: d.question, options: d.options, recommended: d.recommended, at: d.at })
    }
    for (const t of p.threads.values()) {
      if (!t.resolved && t.state === 'review_ready') review.push({ projectId: p.id, projectName: p.name, id: t.id, title: t.title, summary: t.summary, assigneeName: p.members.find(m => m.id === t.assignee)?.name ?? t.assignee, updatedAt: t.updatedAt, gitlab: t.gitlab ?? null, usesGitlab: Boolean(p.gitlab && t.gitlab) })
      const key = workerKey(t.id)
      const experience = taskExperience(t, { status: driver.status(p.id, key), children: sessionHistory(p, key).flatMap(s => executionChildren(driver, s.id)), devices: deviceExecutions.get(p.id + '|' + key) }, p.decisions)
      if (experience.execution.active) working.push({ projectId: p.id, projectName: p.name, threadId: t.id, title: t.title, who: p.members.find(m => m.id === t.assignee)?.name ?? t.assignee, activity: p.activity.get(key) ?? null, execution: experience.execution })
    }
    if (driver.status(p.id, COORDINATOR) === 'running') working.push({ projectId: p.id, projectName: p.name, threadId: null, title: '群聊', who: '项目助理', activity: p.activity.get(COORDINATOR) ?? null })
    if (p.hub) continue
    if (driver.status(p.id, MIRA) === 'running') working.push({ projectId: p.id, projectName: p.name, threadId: null, title: '整理记忆', who: '记忆助理', activity: p.activity.get(MIRA) ?? null })
  }
  cards.sort((a, b) => b.at - a.at)
  waiting.sort((a, b) => b.at - a.at)
  review.sort((a, b) => b.updatedAt - a.updatedAt)
  const recap = hub?.recaps.at(-1)
  const headline = recap !== undefined && recap.at > Date.now() - 20 * 60 * 60_000 ? { kind: recap.kind, headline: recap.headline, at: recap.at } : null
  return { cards, waiting, review, working, headline }
}

export function snapshot(store, driver, projectId, hubStore, devices, deviceExecutions = new Map(), capabilities = {}) {
  const projects = [...store.projects.values()]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((p) => {
      const threads = [...p.threads.values()].filter(t => !t.resolved)
      // One pass over the log for every Session this project ever bound, instead of one scan per task.
      const histories = sessionHistories(p)
      const historyOf = key => histories.get(key) ?? []
      const stops = activeStops(p, driver)
      const stopByThread = new Map(stops.filter(stop => stop.threadId).map(stop => [stop.threadId, stop]))
      const navigation = p.threadOrder.map(id => p.threads.get(id)).map(t => {
        const key = workerKey(t.id), history = historyOf(key)
        return {
          id: t.id, title: t.title, state: t.state, resolved: t.resolved,
          // DSH tasks open their native Session; external tasks carry their provider and stay on the project task page.
          sessionId: p.sessions.get(key)?.sessionId ?? null, updatedAt: t.updatedAt,
          runtime: runtimeView(p.sessions.get(key)),
          dshSessionId: dshSessionOf(p, key),
          nativeSessionIds: history.filter(s => s.runtime === 'dsh' && s.node === 'local').map(s => s.id),
          modelSelection: t.modelSelection ?? null, model: taskModel(driver, p, t),
          abnormal: stopView(stopByThread.get(t.id)) ?? null,
          // How far its 怎么算完成 list has come, [done, total], for the 3/5 beside each task in the sidebar.
          checks: t.checklist?.length ? [t.checklist.filter(c => c.done).length, t.checklist.length] : undefined,
          experience: taskExperience(t, { status: driver.status(p.id, key), children: history.flatMap(s => executionChildren(driver, s.id)), lastTurn: p.turns.get(key), devices: deviceExecutions.get(p.id + '|' + key) }, p.decisions),
        }
      })
      return {
        id: p.id, name: p.name, icon: p.icon ?? null, color: p.color ?? null, updatedAt: p.updatedAt, desc: String(p.instructions ?? '').split('\n')[0].slice(0, 120),
        createdAt: p.createdAt, lastConversationAt: p.lastConversationAt ?? null,
        chatSessionId: p.sessions.get(COORDINATOR)?.sessionId ?? null,
        // The project's memory assistant Session: wake cards shown there must route to this project with key 「mira」.
        miraSessionId: p.sessions.get(MIRA)?.sessionId ?? null,
        // A settings change starts a new project conversation; the earlier ones stay openable from the project menu.
        chats: historyOf(COORDINATOR).map(s => ({ id: s.id, generation: s.generation, boundAt: s.boundAt ?? null, continuity: s.continuity, current: s.id === p.sessions.get(COORDINATOR)?.sessionId })),
        working: navigation.filter(t => t.experience.group === 'executing').length,
        waiting: threads.filter(t => t.state === 'blocked').length,
        review: threads.filter(t => t.state === 'review_ready').length,
        cards: store.openCards(p).length,
        // The workspace tree addresses conversations, independently of worker sessions.
        threads: navigation,
        // Any stopped Session of this project (project assistant, memory assistant or an open task).
        abnormal: stops.length ? { count: stops.length, ...stopView(stops[0]) } : null,
        busy: navigation.some(t => t.experience.execution.active) || [COORDINATOR, MIRA].some(key => driver.status(p.id, key) === 'running'),
      }
    })
  const p = projectId ? store.projects.get(projectId) : undefined
  const trash = [...store.trash.values()].sort((a, b) => b.deletedAt - a.deletedAt).map(t => ({ id: t.id, name: t.name, deletedAt: t.deletedAt, threads: t.threadOrder.length }))
  // The personal assistant lives in the hub store, outside the list of projects. Its alert rides on the state view so
  // the sidebar can mark 个人助理 even when a project is open.
  const hubProject = hubStore?.projects?.get?.(HUB_ID)
  const personalStops = hubProject ? activeStops(hubProject) : []
  const personalAbnormal = personalStops.length ? { count: personalStops.length, ...stopView(personalStops[0]) } : null
  // `capabilities` are what THIS host can do (a file manager, say); a runtime without the feature leaves them off.
  const base = { rev: store.rev + (hubStore?.rev ?? 0), projects, trash, personalAbnormal, dock: dock(store, driver, hubStore, deviceExecutions), runtimes: driver.external?.available?.() ?? { claude: false, codex: false }, runnerModelMenus: driver.external?.modelMenus?.() ?? {}, ...(driver.computers ? { computers: driver.computers.view(), joins: driver.computers.joinsView(), joinCommands: driver.computers.program?.fixed('127.0.0.1:18199') ?? null, hostName: driver.computers.hostName ?? '总台' } : {}), ...capabilities }
  if (p === undefined) return { ...base, project: null }
  return {
    ...base,
    project: {
      id: p.id, name: p.name, icon: p.icon ?? null, color: p.color ?? null, instructions: p.instructions, configRevision: p.configRevision ?? 0, cwd: p.cwd ?? null, workspace: p.workspace, gitlab: p.gitlab,
      // Whether this host has DSH's agent-team service, so the settings page knows whether to offer the switch.
      teamAvailable: driver.teamAvailable?.() === true,
      // How this project starts new tasks on 智能体团队协作: follow / auto / always / never.
      teamPolicy: p.teamPolicy ?? 'auto',
      // Keep configured next-wake selection separate from the model actually observed on a request.
      members: p.members.filter(m => m.active !== false).map(m => m.kind === 'assistant'
        ? { ...m, model: driver.memberModel?.(p, m.id) ?? null }
        : m),
      automations: [...p.automations.values()].filter(t => t.status !== 'deleted').map(({ occurrences, ...task }) => task),
      // Wakes the assistants set for themselves that have not come yet, shown where each one works (task or project chat).
      wakes: [...(p.wakes?.values() ?? [])].filter(w => w.status === 'pending').map(({ id, key, threadId, dueAt, note, at }) => ({ id, key, threadId, dueAt, note, at })),
      chat: p.chat.map(id => message(p, id)),
      files: [...p.files.values()].map(file => ({ ...file.versions.at(-1), versions: file.versions.map(v => v.revision) })),
      repository: p.repository,
      computers: Object.fromEntries(p.computers ?? []), defaultComputer: p.defaultComputer ?? null,
      ...(devices ? { devices: devices.snapshot(p.id) } : {}),
      threads: p.threadOrder.map(id => card(p, p.threads.get(id), driver, deviceExecutions)),
      decisions: Object.fromEntries([...p.decisions].map(([id, d]) => [id, d])),
      coordinator: assistant(p, COORDINATOR, driver),
      mira: { ...assistant(p, MIRA, driver), pending: store.unread(p, MIRA).length, morningDay: p.morningDay },
      memory: p.memory,
      progress: p.progress?.text ? { text: p.progress.text, at: p.progress.at } : null,
      memoryNotes: [...(p.memoryNotes?.values() ?? [])].sort((a, b) => b.at - a.at).map(n => ({ subject: n.subject, text: n.text, version: n.version, at: n.at, by: memberName(p, n.by) })),
      cards: p.cardOrder.map(id => miraCard(p, p.cards.get(id))),
    },
  }
}

/** One byte range from a Range header, so media can seek; multi-range requests fall back to the full body. */
function byteRange(header, total) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header ?? '').trim())
  if (!match || (match[1] === '' && match[2] === '')) return null
  let start, end
  if (match[1] === '') {
    const suffix = Number(match[2])
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { invalid: true }
    start = Math.max(0, total - suffix);end = total - 1
  } else {
    start = Number(match[1]);end = match[2] === '' ? total - 1 : Number(match[2])
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) return { invalid: true }
  }
  if (start >= total) return { invalid: true }
  return { start, end: Math.min(end, total - 1) }
}

/**
 * Register the routes.
 * @returns one disposer that removes them and releases waiting long-polls.
 */
export function registerRoutes(ctx, { store, driver, actions, mira, hub, gitlab, automations, files, materials, repositories, devices, computers }) {
  const disposeFile = ctx.connection.fetch.register({ path: FILE_PATH, methods: ['GET'], requestBody: 'buffered', fetch: async request => {
    try {
      if (!files) throw new Error('项目文件服务尚未就绪')
      const query = new URL(request.url).searchParams, projectId = query.get('projectId')
      const { file, bytes } = await files.read(projectId, { file_id: query.get('fileId'), ...(query.has('revision') ? { revision: Number(query.get('revision')) } : {}) })
      const name = file.path.split('/').at(-1)
      const inline = query.get('inline') === '1' ? inlineMimeFor(file.path) : null
      if (!inline) return new Response(bytes, { headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes.length),
        'content-disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(name),
        'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'" } })
      // Inline responses carry their real type so video, audio and PDF render in place, and byte ranges so playback can seek.
      const total = bytes.length, headers = { 'content-type': inline, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
        'content-disposition': 'inline', 'accept-ranges': 'bytes' }, range = byteRange(request.headers.get('range'), total)
      if (range?.invalid) return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${total}` } })
      if (range) {
        const body = bytes.subarray(range.start, range.end + 1)
        return new Response(body, { status: 206, headers: { ...headers, 'content-length': String(body.length),
          'content-range': `bytes ${range.start}-${range.end}/${total}` } })
      }
      return new Response(bytes, { headers: { ...headers, 'content-length': String(total) } })
    } catch (error) { return json({ error: String(error?.message ?? error) }, 400) }
  } })
  // One assistant's profile for the 助理 page: wake rules, the instructions it reads, model and harness, the strategy.
  const disposeAgent = ctx.connection.fetch.register({ path: AGENT_PATH, methods: ['GET'], requestBody: 'buffered', fetch: async request => {
    try {
      const query = new URL(request.url).searchParams
      return json(agentProfile({ store, driver, hub }, { projectId: query.get('projectId') || null, member: query.get('member') || '' }))
    } catch (error) { return json({ error: String(error?.message ?? error) }, 400) }
  } })
  const disposeWake = ctx.connection.fetch.register({ path: WAKE_PATH, methods: ['GET'], requestBody: 'buffered', fetch: async request => {
    try {
      const query = new URL(request.url).searchParams, projectId = query.get('projectId'), name = query.get('project')
      const all = [...(hub?.store?.projects.values() ?? []), ...store.projects.values()]
      const project = projectId ? (store.projects.get(projectId) ?? hub?.store?.projects.get(projectId)) : (name ? all.find(item => item.name === name) : undefined)
      if (project === undefined) throw new Error('没有这个项目')
      const key = query.get('key') || (query.get('threadId') ? workerKey(query.get('threadId')) : '')
      return json(wakeItems(project, { key, at: Number(query.get('at')), limit: Number(query.get('limit')) }))
    } catch (error) {
      return json({ error: String(error?.message ?? error) }, 400)
    }
  } })

  const disposeModels = ctx.connection.fetch.register({ path: MODELS_PATH, methods: ['GET'], requestBody: 'buffered', fetch: async () => {
    try {
      const catalog = await driver.modelCatalog()
      // v4: with personal Mira on, also every assistant's configured and running model, for the 智能体 page.
      let agents, strategies
      try { if (hub?.personal) ({ agents, strategies } = await hub.personal.models(catalog)) } catch (error) { ctx.logger.warn('mira-projects: listing assistant models failed', error) }
      return json({ default: catalog.default, groups: catalog.groups, failures: (catalog.failures ?? []).map(f => ({ id: f.id, name: f.name })),
        // Whether this host has DSH's agent-team service, so the page hides the switch instead of failing on save.
        teamAvailable: driver.teamAvailable?.() === true, ...(agents ? { agents } : {}), ...(strategies ? { strategies } : {}) })
    } catch { return json({ error: 'DSH 模型列表暂不可用' }, 503) }
  } })
  const waiters = new Set()
  const wakeAll = () => { for (const wake of [...waiters]) wake() }
  const unsubscribe = store.onChange(wakeAll)
  const unsubscribeHub = hub?.store.onChange(wakeAll)
  const rev = () => store.rev + (hub?.store.rev ?? 0)

  const waitForChange = (since, signal) => new Promise((resolve) => {
    if (rev() !== since) return resolve()
    const done = () => {
      waiters.delete(done)
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, LONG_POLL_MS)
    waiters.add(done)
    signal?.addEventListener('abort', done, { once: true })
    if (signal?.aborted) done()
  })

  // One lightweight notification can serve every view and browser tab. It
  // carries no domain content; each view still reads its authenticated source.
  const disposeRevision = ctx.connection.fetch.register({ path: '/api/mira-projects/revision', methods: ['GET'], requestBody: 'buffered', fetch: async request => {
    const query = new URL(request.url).searchParams, since = Number(query.get('since'))
    if (query.get('wait') === '1' && Number.isSafeInteger(since)) await waitForChange(since, request.signal)
    return json({ rev: rev() })
  } })

  const disposeState = ctx.connection.fetch.register({
    path: STATE_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request) => {
      const url = new URL(request.url)
      const projectId = url.searchParams.get('project') || undefined
      const since = Number(url.searchParams.get('since'))
      const waiting = url.searchParams.get('wait') === '1' && Number.isFinite(since)
      if (waiting) await waitForChange(since, request.signal)
      try {
        const project = projectId ? store.projects.get(projectId) : undefined
        const observed = project ? [project] : [...store.projects.values()]
        for (const item of observed) {
          // Replaced main sessions can still own children. Their activity remains part of the task.
          await driver.refreshChildren([...new Set(item.events.filter(e => e.type === 'session.bound' && (e.runtime ?? 'dsh') === 'dsh' && e.key.startsWith('w:')).map(e => e.sessionId))])
        }
        if (project !== undefined) {
          // Opening the page is the moment for the morning card when the host was asleep at dawn.
          if (!waiting) mira?.maybeMorning(project)
        }
        const deviceExecutions = await devices?.executionStates([...store.projects.values()])
        return view(request, snapshot(store, driver, projectId, hub?.store, devices, deviceExecutions, { canReveal: actions?.reveal?.available?.() === true }))
      } catch (error) {
        return json({ error: String(error?.message ?? error) }, 500)
      }
    },
  })

  const hubOnly = () => {
    if (hub === undefined) throw new Error('个人助理没有启动')
    return hub.actions
  }

  const dreamOnly = () => {
    if (!hub?.dream) throw new Error('个人助理没有启动')
    return hub.dream
  }

  const lookOnly = () => {
    if (!hub?.look) throw new Error('个人助理没有启动')
    return hub.look
  }

  const personalOnly = () => {
    if (!hub?.personal) throw new Error('当前环境未开启个人助理')
    return hub.personal
  }
  const disposePersonal = ctx.connection.fetch.register({ path: '/api/mira-projects/personal', methods: ['GET'], requestBody: 'buffered', fetch: async request => {
    const url = new URL(request.url), since = Number(url.searchParams.get('since'))
    if (url.searchParams.get('wait') === '1' && Number.isFinite(since)) await waitForChange(since, request.signal)
    if (!hub?.personal) return json({ enabled: false, rev: rev() })
    try { return view(request, { rev: rev(), ...personalOnly().snapshot({ ...(url.searchParams.has('before') ? { before: Number(url.searchParams.get('before')) } : {}) }) }) }
    catch (error) { return json({ error: String(error?.message ?? error) }, 400) }
  } })
  const disposeSource = ctx.connection.fetch.register({ path: '/api/mira-projects/personal/source', methods: ['GET'], requestBody: 'buffered', fetch: async request => {
    try { return json(personalOnly().source(new URL(request.url).searchParams.get('ref'))) }
    catch (error) { return json({ error: String(error?.message ?? error) }, 400) }
  } })
  const observations = () => { if (!hub?.observations) throw new Error('当前环境未开启观察同步');return hub.observations }
  const disposeObservations = ctx.connection.fetch.register({ path: '/api/mira-projects/observations', methods: ['GET'], requestBody: 'buffered', fetch: async request => {
    try {
      const q = new URL(request.url).searchParams
      return json(observations().snapshot(Object.fromEntries([...q].map(([k, v]) => [k, ['limit', 'since', 'until'].includes(k) ? Number(v) : v]))))
    } catch (error) { return json({ error: error.message }, 400) }
  } })
  const disposeObservationImage = ctx.connection.fetch.register({ path: '/api/mira-projects/observation/image', methods: ['GET'], requestBody: 'buffered', fetch: async request => {
    try {
      const { bytes, mime } = await observations().image(new URL(request.url).searchParams.get('ref'))
      return new Response(bytes, { headers: { 'content-type': mime, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" } })
    } catch (error) { return json({ error: error.message }, error.code === 'IMAGE_UNAVAILABLE' ? 410 : 404) }
  } })

  // 截图来问: the page picks up a screenshot the shortcut handed in, and fetches the picture to put in the composer.
  const shots = () => { if (!hub?.shots) throw new Error('当前环境未开启截图来问');return hub.shots }
  const disposeShotImage = ctx.connection.fetch.register({ path: '/api/mira-projects/shot/image', methods: ['GET'], requestBody: 'buffered', fetch: async request => {
    try {
      const { bytes, mime } = shots().image(new URL(request.url).searchParams.get('id'))
      return new Response(bytes, { headers: { 'content-type': mime, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" } })
    } catch (error) { return json({ error: error.message }, error.code === 'IMAGE_UNAVAILABLE' ? 410 : 404) }
  } })

  const disposeToday = ctx.connection.fetch.register({
    path: TODAY_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request) => {
      const url = new URL(request.url)
      const since = Number(url.searchParams.get('since'))
      const waiting = url.searchParams.get('wait') === '1' && Number.isFinite(since)
      if (waiting) await waitForChange(since, request.signal)
      try {
        // Opening the board is the moment for the morning or evening recap when the host slept through it.
        if (!waiting) { hub?.service.maybeMorning(); hub?.service.maybeEvening() }
        const deviceExecutions = await devices?.executionStates([...store.projects.values()]) ?? new Map()
        const todayData = todayView(store, hub?.store, { day: url.searchParams.get('day') || undefined, status: (p, k) => driver.status(p, k),
          execution: (p, t) => taskExperience(t, { status: driver.status(p.id, workerKey(t.id)),
            children: sessionHistory(p, workerKey(t.id)).flatMap(s => executionChildren(driver, s.id)),
            devices: deviceExecutions.get(p.id + '|' + workerKey(t.id)) }, p.decisions).execution })
        return view(request, { rev: rev(), hubStatus: hub ? hub.driver.status(HUB_ID, MIRA) : 'off', ...todayData, ...(hub?.history ? { computer: { live: hub.history.live() } } : {}), ...(hub?.dream ? { dream: hub.dream.view() } : {}) })
      } catch (error) {
        return json({ error: String(error?.message ?? error) }, 500)
      }
    },
  })

  const disposeTodayView = ctx.connection.fetch.register({
    path: TODAY_VIEW_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => new Response(todayHtml(), {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
    }),
  })

  // The developer view: what each background worker was given and what it wrote. Read-only.
  const disposeWorkers = ctx.connection.fetch.register({ path: WORKERS_PATH, methods: ['GET'], requestBody: 'buffered', fetch: async request => {
    if (!hub?.history || !hub.followups || !hub.observations) return json({ error: '当前环境没有开启后台环节' }, 404)
    try {
      const q = new URL(request.url).searchParams, log = hub.store.get(HUB_ID), parts = { history: hub.history, followups: hub.followups, observations: hub.observations, autoMemory: hub.autoMemory }
      if (q.has('window')) return json(historyWindowDetail(log, parts, q.get('window')))
      if (q.has('conversation')) return json(conversationDetail(log, parts, q.get('conversation')))
      return json(workersView(log, parts, { day: q.get('day') || undefined }))
    } catch (error) { return json({ error: String(error?.message ?? error) }, 400) }
  } })
  const disposeWorkersView = ctx.connection.fetch.register({ path: WORKERS_VIEW_PATH, methods: ['GET'], requestBody: 'buffered',
    fetch: async () => new Response(workersHtml(), { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } }) })

  const disposeAction = ctx.connection.fetch.register({
    path: ACTION_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      let body
      try { body = await request.json() } catch { return json({ error: '请求体不是 JSON' }, 400) }
      try {
        switch (body?.op) {
          case 'observationHello': return json(observations().hello(body.deviceId, body.name, body.report))
          case 'observationChunk': return json(await observations().chunk(body.deviceId, body))
          case 'observationIngest': return json(await observations().ingest(body.deviceId, body))
          case 'observationConfigure': return json(await observations().configure(body))
          case 'observationClearMedia': return json(await observations().clearMedia(body))
          case 'retentionConfigure': {
            if (!hub?.retention) throw new Error('当前环境未开启资料保留设置')
            return json(hub.retention.configure(body))
          }
          case 'retentionCollect': {
            if (!hub?.retention) throw new Error('当前环境未开启资料保留设置')
            return json(hub.retention.collect())
          }
          case 'connectorConfigure': {
            if (!hub?.connectors) throw new Error('当前环境未开启连接器')
            return json(hub.connectors.configure(body))
          }
          // v4: the owner sets aside a Feishu conversation that seemed to wait for their reply.
          case 'followupDismiss': {
            if (!hub?.followups) throw new Error('当前环境未开启待回复提醒')
            return json(hub.followups.dismiss({ conversation: body.conversation, through: body.through }))
          }
          // v4: the owner's own switch for Feishu reminders, and the two browser steps that connect live Feishu reading.
          case 'attentionMode': {
            if (!hub?.attention) throw new Error('当前环境未开启飞书主动提醒')
            return json(hub.attention.setMode(body.mode))
          }
          case 'feishuLiveStatus':
          case 'feishuLiveConnect': {
            if (!hub?.feishuLive) throw new Error('当前环境未开启飞书实时读取')
            return json(body.op === 'feishuLiveConnect' ? await hub.feishuLive.connect() : await hub.feishuLive.status())
          }
          // v4: reading the owner's computer. The page can see the state and pause it; only the assistant's tool asks for a read.
          case 'shotClaim': return json(shots().claim(body.id))
          case 'macFilesStatus':
          case 'macFilesMode': {
            if (!hub?.macFiles) throw new Error('当前环境未开启读电脑')
            return json(body.op === 'macFilesMode' ? hub.macFiles.setMode(body.mode) : hub.macFiles.status())
          }
          // v4: the command that reopens a task's Claude Code / Codex session in a terminal, made on demand.
          case 'takeover': {
            const project = store.projects.get(body.projectId)
            if (project === undefined || project.hub || !project.threads.has(body.threadId)) throw new Error('没有这个任务')
            if (!driver.external) throw new Error('当前环境未开启外部执行')
            return json(await driver.external.takeover(project, workerKey(body.threadId)))
          }
          case 'nativePreview': return json(await actions.nativePreview(body))
          case 'revealFile': return json(await actions.revealFile(body))
          // 2026-12-02: the owner's own computers (computers.js).
          case 'setTaskComputer': return json(actions.setTaskComputer({ projectId: body.projectId, threadId: body.threadId, computerId: body.computerId }))
          case 'setProjectComputer': return json(actions.setProjectComputer({ projectId: body.projectId, computerId: body.computerId, use: body.use, folderId: body.folderId }))
          case 'setProjectDefaultComputer': return json(actions.setProjectDefaultComputer({ projectId: body.projectId, computerId: body.computerId }))
          case 'computers':
          case 'computerPair':
          case 'computerRename':
          case 'computerRemove':
          case 'computerPause':
          case 'computerOpen':
          case 'computerLook':
          case 'computerJoin':
          case 'ownerHere':
          case 'computerAsk': {
            if (!computers) throw new Error('当前环境没有开启电脑')
            if (body.op === 'computerPair') {
              const { code, expiresAt } = computers.createPairing(), commands = computers.program?.commands(code, '127.0.0.1:18199')
              if (!commands) throw new Error('还没有配置电脑从哪里连进来（computersUrl）')
              return json({ code, expiresAt, commands })
            }
            if (body.op === 'computerRename') return json(computers.rename({ computerId: body.computerId, name: body.name }))
            if (body.op === 'computerRemove') return json(computers.remove({ computerId: body.computerId }))
            if (body.op === 'computerPause') return json(computers.setPaused({ computerId: body.computerId, paused: body.paused }))
            if (body.op === 'computerOpen') return json(computers.setOpen({ computerId: body.computerId, open: body.open }))
            if (body.op === 'computerLook') return json(computers.setLook({ computerId: body.computerId, look: body.look }))
            if (body.op === 'computerJoin') return json(computers.answerJoin({ joinId: body.joinId, yes: body.yes, look: body.look }))
            if (body.op === 'ownerHere') return json(computers.ownerHere({ platform: body.platform }))
            if (body.op === 'computerAsk') return json({ ok: computers.askThere({ computerId: body.computerId, what: body.what }).ok })
            return json({ computers: computers.view(), joins: computers.joinsView(), program: computers.program?.version ?? null })
          }
          case 'setTaskRunner': return json(actions.setTaskRunner({ projectId: body.projectId, threadId: body.threadId, provider: body.provider }))
          case 'setTaskModel': return json(await actions.setTaskModel({ projectId: body.projectId, threadId: body.threadId, provider: body.provider, model: body.model, reasoningEffort: body.reasoningEffort }))
          case 'setTaskTeam': return json(await actions.setTaskTeam({ projectId: body.projectId, threadId: body.threadId, enabled: body.enabled === undefined ? null : body.enabled }))
          case 'setTaskRunnerModel': return json(actions.setTaskRunnerModel({ projectId: body.projectId, threadId: body.threadId, runner: body.runner, model: body.model }))
          case 'retryTask':
            if (typeof driver.retryTask !== 'function') throw new Error('当前宿主不支持从检查点继续任务')
            return json(await driver.retryTask(body.projectId, body.threadId))
          case 'holdTask': return json(actions.holdTask({ projectId: body.projectId, threadId: body.threadId }))
          case 'releaseTask': return json(actions.releaseTask({ projectId: body.projectId, threadId: body.threadId }))
          case 'personalPost': return json(personalOnly().post(body))
          case 'personalRetry': return json(personalOnly().retry(body))
          case 'personalHandoff': return json(personalOnly().handoff(body))
          // v4: Mira's conversation is her own DSH Session; opening it makes one when needed.
          case 'openMiraChat': personalOnly(); return json({ sessionId: await hub.driver.openChat(hub.store.get(HUB_ID), MIRA) })
          case 'setModel': return json(await personalOnly().setModel({ projectId: body.projectId, member: body.member, provider: body.provider, model: body.model, reasoningEffort: body.reasoningEffort }))
          case 'setTeam': return json(await personalOnly().setTeam({ projectId: body.projectId, member: body.member, enabled: body.enabled === undefined ? null : body.enabled }))
          case 'setAllModels': return json(await personalOnly().setAllModels({ provider: body.provider, model: body.model, reasoningEffort: body.reasoningEffort, includeTasks: body.includeTasks === true }))
          case 'setModelStrategy': return json(personalOnly().setModelStrategy({ projectId: body.projectId || null, text: body.text }))
          case 'importRepository': {
            if (!repositories) throw new Error('仓库导入服务尚未就绪')
            return json(await repositories.import(body.projectId, body))
          }
          case 'fileChunk': {
            if (!files) throw new Error('项目文件服务尚未就绪')
            store.get(body.projectId)
            return json({ sha256: await files.blobs.put(body.projectId, decodeFileChunk(body.data)) })
          }
          case 'fileCommit': {
            if (!files) throw new Error('项目文件服务尚未就绪')
            return json(await files.commitUpload(body.projectId, 'owner', body))
          }
          case 'fileWrite': {
            if (!files) throw new Error('项目文件服务尚未就绪')
            return json(await files.writeText(body.projectId, 'owner', body))
          }
          case 'grantDevice':
          case 'revokeDevice': {
            if (!devices) throw new Error('设备桥尚未配置')
            const { op, projectId, ...input } = body
            return json(op === 'grantDevice' ? devices.grant(projectId, input) : devices.revoke(projectId, input))
          }
          // v4: a project from the page starts with the project assistant and Mira only; executors are added per task.
          case 'createProject': return json(actions.createProject({ ...body, members: STARTER_MEMBERS }))
          case 'configureProject': return json(await actions.configureProject(body))
          case 'deleteProject': return json(await actions.deleteProject(body))
          case 'restoreProject': return json(actions.restoreProject(body))
          case 'setProjectIcon': return json(actions.setProjectIcon(body))
          case 'createAutomation':
          case 'pauseAutomation':
          case 'resumeAutomation':
          case 'deleteAutomation': {
            if (!automations) throw new Error('自动任务服务尚未就绪')
            if (body.op === 'createAutomation') return json(await automations.create(body))
            if (body.op === 'resumeAutomation') return json(await automations.resume(body))
            return json(await automations.pause({ ...body, deleted: body.op === 'deleteAutomation' }))
          }
          case 'post': return json(actions.ownerPost(body))
          case 'flushQueued': return json(await actions.flushQueued(body))
          case 'editQueued': return json(await actions.editQueued(body))
          case 'removeQueued': return json(await actions.removeQueued(body))
          case 'editRelay': return json(await actions.editRelay(body))
          case 'removeRelay': return json(await actions.removeRelay(body))
          // v4: the project conversation is the project assistant's own DSH Session; opening it makes one when needed.
          case 'openChat': {
            const project = store.projects.get(body.projectId)
            if (project === undefined || project.hub) throw new Error('没有这个项目')
            return json({ sessionId: await driver.openChat(project) })
          }
          case 'answerDecision': return json(actions.answerDecision(body))
          case 'cancelWake': return json(actions.ownerCancelWake(body))
          case 'updateThread': {
            const expected = body.expectedTaskRevision ?? body.expected_task_revision
            const payload = expected !== undefined ? { ...body, expectedTaskRevision: expected } : body
            const project = store.get(body.projectId), thread = project?.threads.get(body.threadId)
            // Merge only the task that has an MR of its own; other acceptances take the ordinary path.
            if (body.state === 'done' && project?.gitlab && thread?.gitlab) {
              if (!gitlab) throw new Error('GitLab 服务尚未就绪')
              // The asynchronous merge path must reject a stale owner snapshot before starting network work.
              if (expected !== undefined) actions.checkTaskRevision(thread, expected)
              return json(await gitlab.accept(body.projectId, body.threadId, body.expectedSha, expected))
            }
            return json(actions.ownerUpdateThread(payload))
          }
          case 'publishThread': {
            if (!gitlab) throw new Error('GitLab 服务尚未就绪')
            return json(await gitlab.publish(body.projectId, body.threadId))
          }
          case 'miraRun': return json(actions.miraRun(body))
          case 'cardAction': return json(body.projectId === HUB_ID ? hubOnly().cardAction(body) : actions.cardAction(body))
          case 'memoryForget': return json(actions.memoryForget(body))
          // 做梦: the owner's answer to a morning item, and a dream on demand (the same checks as the night's).
          case 'dreamReact': return json(dreamOnly().react(body))
          case 'dreamRun': return json({ ok: true, written: Boolean(await dreamOnly().run({ force: true })) })
          // 技能自迭代: the owner's choice on a drafted 做事说明, and keeping or going back after 先试一次.
          case 'skillDecide': return json(dreamOnly().decideSkill(body))
          case 'skillSettle': return json(dreamOnly().settleSkill(body))
          case 'skillDraft': return json({ ok: true, notes: await dreamOnly().proposeSkills() })
          // The 记忆 tab of the personal assistant: the owner's own hand on what she keeps about them.
          case 'aboutAdd': return json(hubOnly().aboutAdd(body))
          case 'aboutEdit': return json(hubOnly().aboutEdit(body))
          case 'aboutForget': return json(hubOnly().aboutForget(body))
          case 'aboutRestore': return json(hubOnly().aboutRestore(body))
          case 'aboutUndo': return json(hubOnly().aboutUndo(body))
          case 'aboutAck': return json(hubOnly().aboutAck(body))
          case 'assistantLook': return json(lookOnly().save(body.look))
          case 'assistantLookDraft': return json(await lookOnly().draft(body.sentence))
          case 'miraPrompt': return json(await hubOnly().miraPrompt(body))
          case 'hubMemoryForget': return json(hubOnly().memoryForget(body))
          case 'hubMemoryRestore': return json(hubOnly().memoryRestore(body))
          case 'hubRun': return json(hubOnly().request('owner', body.note))
          case 'ingest': return json(hubOnly().ingest(body.events))
          default: return json({ error: `未知操作：${String(body?.op)}` }, 400)
        }
      } catch (error) {
        return json({ error: String(error?.message ?? error), code: error?.code ?? 'INVALID_ACTION' }, 400)
      }
    },
  })

  // The diary page of one morning: rendered from checked text only.
  const disposeDiary = ctx.connection.fetch.register({ path: DREAM_DIARY_PATH, methods: ['GET'], requestBody: 'buffered', fetch: async request => {
    const day = new URL(request.url).searchParams.get('day'), log = hub?.store.get(HUB_ID)
    const done = log?.events.findLast(e => e.type === 'dream.done' && (!day || e.day === day))
    if (!done) return new Response('还没有日记', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } })
    return new Response(diaryHtml(done, hub.look?.current?.() ?? null), { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" } })
  } })

  const disposeDock = ctx.connection.fetch.register({
    path: DOCK_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => new Response(dockHtml(), {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
    }),
  })

  // One task material by id, for the chips under a message and the task's 「材料」 list. Native attachments live in
  // DSH's own store, so the page never gets a host path it could re-use for anything else.
  const disposeMaterial = materials === undefined ? () => {} : ctx.connection.fetch.register({ path: MATERIAL_PATH, methods: ['GET'], requestBody: 'buffered', fetch: async request => {
    try {
      const query = new URL(request.url).searchParams, projectId = query.get('projectId')
      const project = store.projects.get(projectId) ?? hub?.store?.projects.get(projectId)
      if (project === undefined) return json({ error: '没有这个项目' }, 404)
      const found = findMaterial(project, query.get('id'))
      if (found === null) return json({ error: '没有这份材料' }, 404)
      const bytes = await materials.bytes(projectId, found.material), name = found.material.name || '材料'
      const inline = query.get('inline') === '1' && /^image\/(?:png|jpeg|gif|webp)$/.test(found.material.mime) ? found.material.mime : null
      return new Response(bytes, { headers: { 'content-type': inline ?? 'application/octet-stream', 'content-length': String(bytes.length),
        'content-disposition': inline ? 'inline' : "attachment; filename*=UTF-8''" + encodeURIComponent(name),
        'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } })
    } catch (error) { return json({ error: String(error?.message ?? error) }, 400) }
  } })

  return async () => {
    unsubscribe()
    unsubscribeHub?.()
    wakeAll()
    await Promise.all([disposeRevision(), disposeState(), disposeAction(), disposeDock(), disposeToday(), disposeTodayView(), disposeWake(), disposeModels(), disposeAgent(), disposeFile(), disposeMaterial(), disposePersonal(), disposeSource(), disposeObservations(), disposeObservationImage(), disposeShotImage(), disposeWorkers(), disposeWorkersView(), disposeDiary()])
  }
}
