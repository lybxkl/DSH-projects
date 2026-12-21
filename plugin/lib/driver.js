/**
 * Session driver: one ordinary DSH Session per (assistant, thread), woken
 * serially by a Raft-style notice.
 *
 * A wake is delivered only while nothing is running for that session key, and
 * only when the inbox holds an event newer than the last one already
 * announced, so an assistant that ignores its inbox is not woken in a loop.
 * Items read inside a woken turn are acknowledged when that turn ends; a turn
 * that crashes leaves them unread and the next wake announces them again.
 *
 * Project assistants are DSH Sessions with inboxes. A member may in turn use
 * DSH's own `subagent` tool; those children belong to the member's Session,
 * not to the project, and the driver only lists them for the card.
 */

import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { COORDINATOR, MIRA, workerKey } from './store.js'
import { continuityNotice, DELIVERED, NUDGE, projectLiveContext, rolePrompt, steerText, UNANSWERED, wakeText } from './protocol.js'
import { ThreadWorkspaces } from './worktrees.js'
import { RETURN_NOTICE } from './external-runtime.js'
import { defaultFolder, folderName } from './folders.js'
import { cutNotice, placeOf } from './computers.js'
import { normalizeStopError, recordStop } from './anomaly.js'
import { WorkspaceLeases, isReadOnlyEnvelope } from './workspace-lease.js'

const DEBOUNCE_MS = 250
/** A change of executor goes out after a moment, so the model or computer picked right after it counts from the first round. */
const HANDOFF_MS = 5_000
const MAX_ROUNDS = 6
const RETRY_NOTE = '上次执行没有完整确认。先查任务记录和现有文件，已完成的不要重做；发送、发布、付款等操作结果不明确时先请用户核实，不能直接重试。'

// A stale preparation never reached the executor; take a fresh snapshot rather than reporting a failed task.
const staleWake = () => Object.assign(new Error('任务或未读内容已变更'), { stale: true })
/** A wake is built from event snapshots. A withdrawn or edited event must never ride an already-prepared prompt. */
function eventSnapshot(unread) {
  return unread.map(ref => ({ ref, seq: ref.seq, type: ref.type, text: ref.text, typed: ref.typed, editedAt: ref.editedAt, removed: ref.removed === true,
    media: JSON.stringify(ref.media ?? []), attachments: JSON.stringify(ref.attachments ?? []), materials: JSON.stringify(ref.materials ?? []),
    to: JSON.stringify(ref.to ?? []), digest: ref.digest === true }))
}
function snapshotChanged(snapshot, onlyRemoved = false) {
  return snapshot.some(item => {
    const ref = item.ref
    if (!ref || ref.removed === true || item.removed) return true
    if (onlyRemoved) return false
    return ref.text !== item.text || ref.typed !== item.typed || ref.editedAt !== item.editedAt
      || JSON.stringify(ref.media ?? []) !== item.media || JSON.stringify(ref.attachments ?? []) !== item.attachments
      || JSON.stringify(ref.materials ?? []) !== item.materials || JSON.stringify(ref.to ?? []) !== item.to || (ref.digest === true) !== item.digest
  })
}
function sameMaterial(a, b) {
  if (!a || !b) return false
  return ['id', 'kind', 'source', 'attachmentId', 'fileId', 'revision', 'mime', 'bytes'].every(key => a[key] === b[key])
}
const CHILDREN_TTL_MS = 8_000
/** What happens inside tasks reaches the project assistant once things go quiet, and at the latest after this long. */
const DIGEST_QUIET_MS = 10 * 60_000
const DIGEST_MAX_MS = 30 * 60_000

/** Whether two selections name the same route and effort; an effort that is absent reads as no explicit effort. */
function sameSelection(a, b) {
  return Boolean(a && b && a.provider === b.provider && a.model === b.model && (a.reasoningEffort ?? null) === (b.reasoningEffort ?? null))
}

/** Whether two instructions agree exactly, so an explicit "model default" (null) is not confused with an old selection. */
function sameIntent(a, b) {
  if (a === b) return true
  if (!a || !b || a.provider !== b.provider || a.model !== b.model) return false
  const left = Object.prototype.hasOwnProperty.call(a, 'reasoningEffort'), right = Object.prototype.hasOwnProperty.call(b, 'reasoningEffort')
  return left === right && (left ? (a.reasoningEffort ?? null) === (b.reasoningEffort ?? null) : true)
}

export { defaultFolder, folderName }

export class Driver {
  /**
   * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context with agents and sessions.
   * @param {import('./store.js').ProjectStore} store
   * @param {(content: object[]) => object} makeMessage - builds a UserMessage for followup.
   */
  constructor(ctx, store, makeMessage, text = {}) {
    this.ctx = ctx
    /** Prompt builders; the hub driver passes its own (see hub.js). */
    this.text = { rolePrompt, wakeText, continuityNotice, steerText, nudge: NUDGE, unanswered: UNANSWERED, delivered: DELIVERED, liveContext: projectLiveContext, ...text }
    this.store = store
    this.workspaces = new ThreadWorkspaces(store)
    this.makeMessage = makeMessage
    this.makeOwnerMessage = text.makeOwnerMessage ?? makeMessage
    this.controller = undefined
    this.ensuring = new Map()
    this.slots = new Map()
    /** agent id → active woken turn */
    this.turns = new Map()
    /** "agent|message" identities already seen in the inbox; moving one to steering inserts it again. */
    this.inserted = new Set()
    this.scoped = new WeakSet()
    this.watched = new WeakSet()
    this.stopped = false
    /** parent session id → { at, rows, pending } */
    this.children = new Map()
    /** session id → { provider, model } the session last sent a request with */
    this.models = new Map()
    /** Last model catalog seen, so a legacy model change can tell whether an inherited effort exists there. */
    this.catalog = undefined
    /** "project|session" → the model this plugin last wrote on that Session */
    this.applied = new Map()
    this.modelErrors = new WeakMap()
    /** agent → the last agent-team switch failure, kept apart from model failures. */
    this.teamErrors = new WeakMap()
    /** agent → the switch still in flight, so the pre-step hook awaits it instead of writing the mode twice. */
    this.teamApplying = new WeakMap()
    this.selecting = new Set()
    /**
     * session id → the user message that started its current turn. `cite_message_ids: ['latest']` resolves here, so a
     * task can only ever carry words the model already had, never one that queued up after the turn began.
     */
    this.ownerMessages = new Map()
    this.installModelSelection = text.installModelSelection
    /** Materials service used to hand a task's first wake its pictures. Wired after construction (see index.js). */
    this.materials = text.materials
    this.handoffMs = text.handoffMs ?? HANDOFF_MS
    /** Replacement sessions made by opening the project conversation; their first wake still carries the continuity notice. */
    this.pendingContinuity = new Set()
    /** project id → the digest waiting to wake the project assistant: { first, timer } */
    this.digests = new Map()
    this.digestQuietMs = text.digestQuietMs ?? DIGEST_QUIET_MS
    this.digestMaxMs = text.digestMaxMs ?? DIGEST_MAX_MS
    /** Shared-directory write leases: write-capable tasks on the same project folder take turns. */
    this.workspaceLeases = new WorkspaceLeases({ folder: project => project.cwd ?? defaultFolder(this.store, project) })
  }

  setController(controller) {
    this.controller = controller
    if (controller !== undefined) this.recover()
  }

  stop() {
    this.stopped = true
    for (const slot of this.slots.values()) clearTimeout(slot.timer)
    for (const digest of this.digests.values()) clearTimeout(digest.timer)
  }

  /**
   * A task replied, or the owner spoke inside a task: the project assistant hears of it as one digest, after the task has
   * been quiet for a while (and at most DIGEST_MAX_MS after the first item), not once per message. A wake for any other
   * reason before then reads the same items.
   */
  digestSoon(projectId) {
    if (this.stopped) return
    const digest = this.digests.get(projectId) ?? { first: Date.now(), timer: null }
    clearTimeout(digest.timer)
    const wait = Math.max(0, Math.min(this.digestQuietMs, digest.first + this.digestMaxMs - Date.now()))
    digest.timer = setTimeout(() => {
      this.digests.delete(projectId)
      const project = this.store.projects?.get(projectId)
      if (project && !project.hub && this.store.unread(project, COORDINATOR).some(e => e.digest === true)) this.schedule(projectId, COORDINATOR, 'digest')
    }, wait)
    digest.timer.unref?.()
    this.digests.set(projectId, digest)
  }

  /** Runtime status per session key for the UI: running, queued or idle. */
  status(projectId, key) {
    const slot = this.slots.get(`${projectId}|${key}`)
    const binding = this.store.projects?.get(projectId)?.sessions.get(key)
    // DSH can resume a parent on a subagent completion without a Driver wake.
    if (slot?.running || (binding && this.ctx.agents.get(binding.sessionId)?.status === 'running')) return 'running'
    return slot && slot.timer !== null ? 'queued' : 'idle'
  }

  /**
   * Stop the turn a project session is running now. Input already queued stays in the inbox, so the owner's
   * words and any project message the driver still owes are not lost. The driver's own loop delivers the
   * project unread right after the aborted turn settles.
   */
  interrupt(projectId, key) {
    try {
      const binding = this.store.projects?.get(projectId)?.sessions.get(key)
      if (binding === undefined || (binding.runtime ?? 'dsh') !== 'dsh') return false
      const agent = this.ctx.agents.get(binding.sessionId)
      if (agent === undefined || agent.status !== 'running') return false
      agent.cancel({ kind: 'user' }, { keepInbox: true })
      // The driver's own loop is waiting on whenIdle; it must not add a nudge after this aborted turn.
      if (this.turns.has(binding.sessionId)) {
        const slot = this.slots.get(`${projectId}|${key}`)
        if (slot?.running) slot.interrupted = true
      }
      return true
    } catch { return false }
  }

  /** The newest project event a session has actually read, so a queued relay knows it is still changeable. */
  readThrough(projectId, key) {
    try {
      const project = this.store.projects?.get(projectId)
      const cursor = project?.cursors?.get(key) ?? 0
      const binding = project?.sessions.get(key)
      const agent = binding === undefined ? undefined : this.ctx.agents.get(binding.sessionId)
      const turn = agent === undefined ? undefined : this.turns.get(agent.id)
      return Math.max(cursor, turn?.readThrough ?? 0)
    } catch { return 0 }
  }

  /** The last project event this driver turn may claim: never a message sent after handoff/takeover. */
  inboxLimit(project, key, turn) {
    if (!turn) return Infinity
    if (turn.projectId !== undefined && turn.projectId !== project?.id) return 0
    if (turn.key !== undefined && turn.key !== key) return 0
    if (!Number.isSafeInteger(turn.dispatchThrough)) return Infinity
    return Math.max(turn.dispatchThrough, turn.steerThrough ?? 0)
  }

  /** The owner's own messages waiting for their next turn in a task's DSH session. */
  queued(projectId, key) {
    return this.queuedItems(projectId, key).length
  }

  /** Those messages with the words a screen can show; one carrying non-text content is listed but cannot be edited. */
  queuedItems(projectId, key) {
    try {
      const project = this.store.projects?.get(projectId), binding = project?.sessions.get(key)
      if (binding === undefined || (binding.runtime ?? 'dsh') !== 'dsh') return []
      // A task another runner took over no longer reads this DSH inbox; its queue is not ours to offer.
      if (key.startsWith('w:') && (this.external?.provider?.(project, key) ?? 'dsh') !== 'dsh') return []
      const pending = this.ctx.agents.get(binding.sessionId)?.inbox?.nextTurn ?? []
      return pending.filter(message => message?.source?.kind === 'user').map(message => {
        const blocks = Array.isArray(message.content) ? message.content : []
        const texts = blocks.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text)
        return { id: message.id, text: texts.join('\n'), editable: blocks.length > 0 && texts.length === blocks.length }
      })
    } catch { return [] }
  }

  /** The queued occurrence to change; only the owner's words, and only while DSH has not started on them. */
  pendingQueue(projectId, key, messageId) {
    const binding = this.store.projects?.get(projectId)?.sessions.get(key)
    if (binding === undefined || (binding.runtime ?? 'dsh') !== 'dsh') throw new Error('这段对话现在不是由 DSH 在跑，不能在这里插话')
    const agent = this.ctx.agents.get(binding.sessionId)
    if (agent === undefined) throw new Error('这段 DSH 对话暂时不在，先打开它再试')
    if (typeof messageId !== 'string' || !messageId) throw new Error('没有这条排队消息')
    const message = (agent.inbox?.nextTurn ?? []).find(item => item?.id === messageId && item.source?.kind === 'user')
    if (message === undefined) throw new Error('这条排队消息已经开始执行，或者已经不在队列里')
    return { agent, message }
  }

  /** Replace the words of one queued message; DSH reads the new text when the running turn ends. */
  editQueued(projectId, key, messageId, text) {
    const { agent, message } = this.pendingQueue(projectId, key, messageId)
    const blocks = Array.isArray(message.content) ? message.content : []
    if (blocks.length === 0 || blocks.some(block => block?.type !== 'text' || typeof block.text !== 'string')) throw new Error('这条排队消息含非文本内容，暂不支持编辑')
    if (agent.inbox.replace(messageId, { ...message, content: [{ type: 'text', text }] }) === false) throw new Error('这条排队消息已经开始执行，或者已经不在队列里')
    this.store.touch()
    return { id: messageId, text }
  }

  /** DSH binds a queued prompt's uploads to its `rpcId`; a prompt removed outside DSH's own queue must retire them too. */
  retireQueuedUploads(agent, message) {
    const source = message?.source
    if (source?.kind !== 'user' || !('rpcId' in source)) return
    try { this.ctx.fileUploads?.retirePrompt?.(agent, source.rpcId) } catch (error) {
      this.ctx.logger.warn('mira-projects: retiring the uploads of a removed queued message failed', error)
    }
  }

  /** Withdraw one queued message before DSH reads it. */
  removeQueued(projectId, key, messageId) {
    const { agent, message } = this.pendingQueue(projectId, key, messageId)
    if (agent.inbox.remove(messageId) === false) throw new Error('这条排队消息已经开始执行，或者已经不在队列里')
    this.retireQueuedUploads(agent, message)
    this.store.touch()
    return { id: messageId }
  }

  /**
   * A queued message moved to the next step, or steered from DSH's own queue, is inserted twice. The platform
   * records the owner's words once; a second sighting of the same identity is not a second message.
   */
  seenInsertion(agentId, messageId) {
    const key = `${agentId}|${messageId}`
    if (this.inserted.has(key)) return true
    this.inserted.add(key)
    if (this.inserted.size > 10_000) this.inserted.delete(this.inserted.values().next().value)
    return false
  }

  /**
   * Interrupt a running task and send the owner's queued messages now: stop the active turn while keeping
   * the inbox, then move their next-turn messages to the next step so DSH reads them at the next boundary.
   */
  async flushQueued(projectId, key) {
    const binding = this.store.projects?.get(projectId)?.sessions.get(key)
    if (binding === undefined || (binding.runtime ?? 'dsh') !== 'dsh') throw new Error('这段对话现在不是由 DSH 在跑，不能在这里插话')
    const agent = this.ctx.agents.get(binding.sessionId)
    const ownerTurn = message => message?.source?.kind === 'user'
    const pending = () => (agent?.inbox?.nextTurn ?? []).filter(ownerTurn)
    if (agent === undefined) throw new Error('这段 DSH 对话暂时不在，先打开它再试')
    if (pending().length === 0) throw new Error('没有排队的消息')
    if (agent.status === 'running') {
      const slot = this.turns.has(binding.sessionId) ? this.slots.get(`${projectId}|${key}`) : undefined
      agent.cancel({ kind: 'user' }, { keepInbox: true })
      // The driver's own loop is waiting on whenIdle; it must not add a nudge after this aborted turn.
      if (slot?.running) slot.interrupted = true
      await agent.whenIdle()
    }
    let count = 0
    for (const message of pending()) {
      if (!agent.inbox.remove(message.id)) continue
      try { agent.steer(message) } catch (error) {
        // Never lose the owner's words if steering fails after the message left the queue.
        if (![...agent.inbox.nextTurn, ...agent.inbox.nextStep].some(pending => pending.id === message.id)) {
          try { agent.inbox.append('next-turn', message) } catch { /* the agent is gone */ }
        }
        throw error
      }
      count++
    }
    this.store.touch()
    return { ok: true, count }
  }

  /** Whether the backed DSH session still holds a driver wake that has not been consumed. */
  hasPendingNativeWake(project, key) {
    if ((this.external?.provider?.(project, key) ?? 'dsh') !== 'dsh') return false
    const binding = project.sessions?.get(key)
    if (!binding || (binding.runtime ?? 'dsh') !== 'dsh') return false
    const agent = this.ctx.agents?.get?.(binding.sessionId)
    return [...(agent?.inbox?.nextTurn ?? []), ...(agent?.inbox?.nextStep ?? [])]
      .some(message => message?.source?.kind === 'mira-projects')
  }

  /** Consume the external wake signals included in a dispatched snapshot, without losing later arrivals. */
  consumeSignal(slot) {
    slot.consumedSignals = slot.signals ?? 0
    slot.again = false
  }

  /** Replay only pending work. A dispatched checkpoint is not proof the work did not run. */
  recover() {
    for (const project of this.store.projects.values()) {
      const keys = new Set()
      for (const event of project.events) for (const key of event.to ?? []) keys.add(key)
      for (const key of keys) {
        const unread = this.store.unread(project, key)
        if (!unread.length) continue
        const last = project.events.findLast(e => e.key === key && ['turn.dispatched', 'turn.failed', 'turn.cut', 'turn.ended'].includes(e.type))
        if (last?.type === 'turn.dispatched' && unread.some(e => e.seq <= last.through)) {
          this.store.append(project.id, { type: 'turn.failed', key, through: last.through, uncertain: true, error: '上次派发后会话中断，结果未确认。请先核对已有操作，再手动重试；不会自动重做。' })
          continue
        }
        if (last?.type === 'turn.failed' || (last?.type === 'turn.ended' && last.failed === true)) continue
        if (last?.type === 'turn.ended' && Number.isSafeInteger(last.through) && last.through >= unread.at(-1).seq) continue
        this.schedule(project.id, key, last?.type === 'turn.cut' ? 'computer' : 'recover')
      }
    }
  }

  retryError(projectId, threadId) {
    const project = this.store.projects.get(projectId), thread = project?.threads.get(threadId)
    if (!thread) return '没有这个任务'
    if (this.stopped) return '会话服务已停止'
    if (thread.resolved || thread.state === 'done') return '任务已结束或已归档'
    if (thread.heldAt) return '你正在接手任务，请先交还'
    const key = workerKey(threadId)
    if (this.status(projectId, key) !== 'idle') return '任务已在执行或排队，请勿重复重试'
    if (this.computers?.waiting(project, key)) return '任务正在等待电脑恢复'
    if (this.hasPendingNativeWake(project, key)) return '会话里还有上一次未处理的唤醒，请先确认或等待它执行'
    if (!this.store.unread(project, key).length) return '没有待重试的未读消息'
    return null
  }

  canRetryTask(projectId, threadId) {
    return this.retryError(projectId, threadId) === null
  }

  /** Explicit retry re-arms delivery; it never rewinds the cursor or copies a user message. */
  retryTask(projectId, threadId) {
    const error = this.retryError(projectId, threadId)
    if (error) throw new Error(error)
    const key = workerKey(threadId), slot = this.slots.get(`${projectId}|${key}`)
    if (slot) {
      clearTimeout(slot.timer)
      slot.timer = null
      slot.halted = false
      slot.inflight = false
      slot.wokenThrough = 0
      slot.lost = 0
      slot.waitingWorkspace = false
      slot.interrupted = false
      slot.undo = undefined
      slot.consumedSignals = slot.signals ?? 0
      slot.again = false
    }
    this.schedule(projectId, key, 'retry')
    return { ok: true, queued: true }
  }

  schedule(projectId, key, reason) {
    if (this.stopped) return
    const id = `${projectId}|${key}`
    let slot = this.slots.get(id)
    if (slot === undefined) {
      slot = { timer: null, running: false, again: false, reason, wokenThrough: 0, interrupted: false, signals: 0, consumedSignals: 0,
        needsBackground: ['recover', 'spawn', 'computer'].includes(reason) }
      this.slots.set(id, slot)
    }
    if (slot.halted) return
    // A debounce window can absorb a later relay/message over spawn/recover; the first round still owes background.
    if (['recover', 'spawn', 'computer'].includes(reason)) slot.needsBackground = true
    if (reason === 'handoff') slot.settleUntil = Date.now() + this.handoffMs
    slot.reason = slot.settleUntil > Date.now() ? 'handoff' : reason
    if (slot.running) {
      slot.again = true
      slot.signals = (slot.signals ?? 0) + 1
      return
    }
    slot.again = false
    clearTimeout(slot.timer)
    // A wake scheduled from inside another tool call must not inherit that Agent as its initiator.
    slot.timer = this.ctx.agents.withoutInitiator(() => setTimeout(() => {
      slot.timer = null
      this.ctx.agents.withoutInitiator(() => this.run(projectId, key, slot)).catch((error) => {
        this.ctx.logger.warn(`mira-projects: wake for ${key} failed`, error)
      })
    }, Math.max(DEBOUNCE_MS, (slot.settleUntil ?? 0) - Date.now())))
    this.store.touch()
  }

  /** The owner is still choosing (a model, a computer) for a switch that has not gone out: wait a moment longer. */
  settle(projectId, key) {
    const slot = this.slots.get(`${projectId}|${key}`)
    if (slot && slot.settleUntil > Date.now()) this.schedule(projectId, key, 'handoff')
  }

  /** A computer can take work again: whatever waited for it is looked at. */
  computerReady(computerId) {
    for (const project of this.store.projects.values()) {
      if (project.hub) continue
      for (const thread of project.threads.values()) {
        const key = workerKey(thread.id)
        if (placeOf(project, key) === computerId && this.store.unread(project, key).length) this.schedule(project.id, key, 'computer')
      }
    }
  }

  /** v4: the project assistant answered in text in its own conversation, so the woken turn needs no nudge. */
  replied(sessionId) {
    const turn = this.turns.get(sessionId)
    if (turn !== undefined) { turn.platform = true; turn.replied = true }
  }

  /** The woken turn an Agent is running now, if the driver started it. */
  turnOf(agentId) {
    return this.turns.get(agentId)
  }

  /** DSH read one of the owner's messages into this session's turn. */
  noteClaimed(agent, message) {
    if (message?.source?.kind !== 'user' || typeof message.id !== 'string') return
    const binding = this.store.bySession?.(agent.id)
    if (binding === undefined) return
    this.ownerMessages.set(agent.id, { projectId: binding.projectId, messageId: message.id, at: Date.now() })
  }

  /** The turn is over: nothing is “the message this turn is about” any more. */
  noteTurnEnded(agentId) {
    this.ownerMessages.delete(agentId)
  }

  /** The owner message this session's running turn started from, or null. */
  currentOwnerMessage(agentId) {
    const entry = this.ownerMessages.get(agentId)
    if (entry === undefined) return null
    // A turn that never came back (killed process, abandoned session) must not bind a later turn's citation.
    if (Date.now() - entry.at > 6 * 60 * 60 * 1000) { this.ownerMessages.delete(agentId); return null }
    return entry
  }

  registerScoped(agent) {
    if (this.scoped.has(agent)) return
    const binding = this.store.bySession(agent.id)
    if (binding === undefined) return
    const project = this.store.get(binding.projectId)
    const member = project.members.find(m => m.id === this.assigneeOf(project, binding.key))
    if (binding.key.startsWith('w:')) this.retitleTask(agent, project, project.threads.get(binding.key.slice(2)))
    else this.retitleMember(agent, project, member)
    if (member?.active === false) throw new Error('这位成员已移出项目')
    // Either route pins the member model on the Session; a host with neither cannot run what the settings promise.
    // An external runner ignores this field entirely, so a missing DSH model service must not block its task.
    if (member?.modelSelection && (member.runtimeSelection?.provider ?? 'dsh') === 'dsh' && !this.installModelSelection && typeof agent?.model?.select !== 'function') throw new Error('成员模型选择服务尚未就绪')
    if (this.installModelSelection) {
      // The waterfall supplies DSH's model-switch notice, and older hosts that still read a selection source take the
      // member model from it. Current hosts ignore the source, so the model itself is recorded below on the Session.
      const driver = this, { projectId, key } = binding
      const selection = {
        assembled: undefined,
        get current() {
          const now = driver.store.projects.get(projectId)
          // A task's own pick wins over its member's.
          const own = key.startsWith('w:') ? now?.threads.get(key.slice(2))?.modelSelection : undefined
          const configured = own ?? now?.members.find(m => m.id === driver.assigneeOf(now, key))?.modelSelection
          if (!configured) return undefined
          // The reasoning level goes along: the override drops the conversation's own level, so it must carry the configured one.
          const effort = typeof configured.reasoningEffort === 'string' && configured.reasoningEffort !== '' ? { reasoningEffort: configured.reasoningEffort } : {}
          return { provider: configured.provider, model: configured.model, ...effort }
        },
      }
      this.installModelSelection({ on: (event, listener, options) => agent.ctx.on(event, listener, { ...options, prepend: true }) }, selection)
    }
    // DSH reads a Session's own model selection before every step; the owner's choice has to be recorded there,
    // or the first step (and every step after) runs on DSH's default while the card promises the configured model.
    this.applyConfiguredModel(agent)
    this.applyConfiguredTeam(agent).catch(error => this.ctx.logger?.warn?.('mira-projects: could not apply the team mode', error))
    this.watchModel(agent)
    this.text.toolPolicy?.(agent)
    try {
      agent.ctx.systemPrompt.section({
        name: 'mira-projects:role',
        order: 10100,
        interpolate: false,
        // Frozen for the session so the prompt prefix stays cacheable; settings that change arrive as per-turn live context.
        text: this.text.rolePrompt(project, binding.key),
      })
      this.scoped.add(agent)
    } catch (error) {
      this.ctx.logger.warn(`mira-projects: could not add the role prompt to ${agent.id}`, error)
    }
    // Text that changes between turns (the hub's 关于你): DSH appends it as runtime context, never as the owner's message.
    if (this.text.liveContext && this.scoped.has(agent)) try {
      agent.ctx.systemPrompt.context?.({ name: 'mira-projects:live', order: 300, interpolate: false,
        text: () => { try { return this.text.liveContext(this.store.projects.get(binding.projectId) ?? project, binding.key) } catch { return '' } } })
    } catch (error) { this.ctx.logger.warn(`mira-projects: could not add the live context to ${agent.id}`, error) }
  }

  // ---------------------------------------------------------------- models

  /**
   * Owner 2026-12-01: a model picked in a conversation's own model menu (DSH writes it into the conversation as
   * model/selection, and only for such a pick) becomes that task's model, or that assistant's. The configured model
   * overrides the conversation's own pick on every request, so without this the menu showed the new model while the
   * requests kept going to the configured one. The reasoning level picked with it is kept too. Returns whether it was recorded.
   */
  adoptSessionPick(sessionId, pick) {
    // A synchronous model/selection emitted by our own write is not a new task-level override.
    if (this.selecting.has(sessionId)) return false
    if (!pick || typeof pick.provider !== 'string' || typeof pick.model !== 'string' || !pick.provider || !pick.model) return false
    const binding = this.store.bySession(sessionId)
    const project = binding === undefined ? undefined : this.store.get(binding.projectId)
    if (project === undefined) return false
    const selection = { provider: pick.provider, model: pick.model, ...(typeof pick.reasoningEffort === 'string' && pick.reasoningEffort ? { reasoningEffort: pick.reasoningEffort } : {}) }
    const same = current => current?.provider === selection.provider && current?.model === selection.model && (current?.reasoningEffort ?? null) === (selection.reasoningEffort ?? null)
    const by = { kind: 'human', id: 'owner' }
    if (binding.key.startsWith('w:')) {
      const thread = project.threads.get(binding.key.slice(2))
      if (thread === undefined || same(thread.modelSelection)) return false
      this.store.append(project.id, { type: 'thread.model', threadId: thread.id, modelSelection: selection, by, via: 'model-menu' })
      return true
    }
    const memberId = this.assigneeOf(project, binding.key)
    const member = project.members.find(m => m.id === memberId)
    if (member === undefined || same(member.modelSelection)) return false
    this.store.append(project.id, { type: 'member.model', memberId, modelSelection: selection, by, via: 'model-menu' })
    return true
  }

  /**
   * Remember which model a project session runs on, for the avatars. DSH has no
   * public `agent.model`: the routed provider/model shows on each request
   * (`agent/request` resolves to it, after model selection applies) and in the
   * session's last request header. Never throws; a miss leaves the default.
   */
  watchModel(agent) {
    if (this.watched.has(agent)) return
    this.watched.add(agent)
    const note = (route) => {
      if (route && typeof route.model === 'string' && route.model !== '') {
        const seen = { provider: typeof route.provider === 'string' ? route.provider : null, model: route.model }
        if (typeof route.reasoningEffort === 'string' && route.reasoningEffort !== '') seen.reasoningEffort = route.reasoningEffort
        if (sameSelection(this.models.get(agent.id), seen)) return
        this.models.set(agent.id, seen)
        this.store.touch()
      }
    }
    try { note(agent.session?.requestHeader?.()?.config) } catch { /* no header yet */ }
    try {
      agent.ctx?.on?.('agent/status', () => this.store.touch())
      agent.ctx?.on?.('agent/request', async (_payload, next) => {
        const resolved = await next()
        try { note(resolved) } catch { /* display only */ }
        return resolved
      }, { prepend: true })
    } catch (error) {
      this.ctx.logger.warn(`mira-projects: cannot watch the model of ${agent.id}`, error)
    }
  }

  /** The model a session last used, else DSH's current default for new agents. */
  modelOf(sessionId) {
    const seen = sessionId ? this.models.get(sessionId) : undefined
    if (seen !== undefined) return { ...seen, source: 'session' }
    return this.defaultModel()
  }

  defaultModel() {
    try {
      const selection = this.ctx.get('agentDefaultModel')?.currentSelection?.()
      if (selection && typeof selection.model === 'string' && selection.model !== '') {
        const effort = typeof selection.reasoningEffort === 'string' && selection.reasoningEffort !== '' ? { reasoningEffort: selection.reasoningEffort } : {}
        return { provider: selection.provider ?? null, model: selection.model, ...effort, source: 'default' }
      }
    } catch { /* not available on this profile */ }
    return null
  }

  async modelCatalog() {
    // DSH 0.2.3 moved the catalog out of the session controller: the settings controller owns it as
    // modelController (the `models` Remote namespace). Keep the session-controller call for older hosts.
    let models
    try { models = this.ctx?.get?.('modelController') } catch { models = undefined }
    if (typeof models?.catalog === 'function') {
      try {
        const catalog = await models.catalog()
        this.catalog = catalog
        return catalog
      } catch (error) {
        if (typeof this.controller?.modelCatalog !== 'function') throw error
        this.ctx?.logger?.warn?.('mira-projects: modelController catalog failed; falling back to the SessionController', error)
      }
    }
    if (typeof this.controller?.modelCatalog === 'function') {
      const catalog = await this.controller.modelCatalog()
      this.catalog = catalog
      return catalog
    }
    throw new Error('DSH 模型列表尚未就绪')
  }

  /** The effort ids a catalog model offers, or undefined when this driver has not seen the catalog/model yet. */
  catalogEfforts(provider, model) {
    const entry = this.catalog?.groups?.find(group => group.id === provider)?.models?.find(item => item.id === model)
    if (entry === undefined) return undefined
    const efforts = entry.reasoning?.efforts
    return Array.isArray(efforts) ? efforts.map(item => item.id) : []
  }

  /**
   * Record the model the owner configured for this Session: the task's own pick first, else its member's.
   * The host keeps one selection per Session and reads it before each step, so this is what actually runs the
   * work; nothing configured leaves the Session on its own model. Returns the selection in force, or null.
   *
   * A model the owner picks inside the conversation itself is theirs to keep: once this Session no longer runs
   * what the plugin last recorded, later turns leave it alone. Only a new setting (the member's model, or the
   * task's own pick) takes the conversation back to the configured model.
   */
  applyConfiguredModel(agent) {
    this.modelErrors.delete(agent)
    try { this.applyTaskSandbox(agent) } catch (error) {
      // Do not throw through DSH's pre-step/creation hooks: latch the visible failure so the driver marks the turn
      // failed (or the next wake refuses to dispatch), and an explicit retry after fixing permissions can clear it.
      this.modelErrors.set(agent, error instanceof Error ? error : new Error(String(error)))
      return null
    }
    if (typeof agent?.model?.select !== 'function' || typeof agent.id !== 'string') return null
    const binding = this.store.bySession?.(agent.id)
    if (binding === undefined) return null
    const project = this.store.projects.get(binding.projectId)
    if (project === undefined) return null
    const own = binding.key.startsWith('w:') ? project.threads.get(binding.key.slice(2))?.modelSelection : undefined
    const configured = own ?? project.members.find(m => m.id === this.assigneeOf(project, binding.key))?.modelSelection
    if (typeof configured?.provider !== 'string' || typeof configured?.model !== 'string') return null
    const wanted = { provider: configured.provider, model: configured.model }
    const running = this.currentModel(agent)
    // An explicit effort (including null for the model's default) is the instruction; an old selection that never
    // named one keeps whatever effort this conversation already runs with, as it always did.
    const hasEffort = Object.prototype.hasOwnProperty.call(configured, 'reasoningEffort')
    if (hasEffort) {
      if (typeof configured.reasoningEffort === 'string' && configured.reasoningEffort !== '') wanted.reasoningEffort = configured.reasoningEffort
    } else if (typeof running?.reasoningEffort === 'string' && running.reasoningEffort !== '') {
      // The effort belongs to the model it ran on. Keep it across a legacy model change only when the new model
      // offers the same id; otherwise the Session would be given an effort DSH refuses at the next step.
      const efforts = this.catalogEfforts(configured.provider, configured.model)
      if (efforts === undefined || efforts.includes(running.reasoningEffort)) wanted.reasoningEffort = running.reasoningEffort
    }
    // What the setting asks for, including an explicit null. DSH's own selection schema has no null: the Session is
    // asked for the model alone, while this record still tells "model default" apart from an old selection. An old
    // selection that never named an effort records only the route: the effort belongs to the conversation, so a later
    // model picked there is not mistaken for a new instruction just because its effort differs too.
    const intent = hasEffort
      ? { provider: configured.provider, model: configured.model, reasoningEffort: typeof configured.reasoningEffort === 'string' && configured.reasoningEffort !== '' ? configured.reasoningEffort : null }
      : { provider: configured.provider, model: configured.model }
    const written = this.appliedModel(project, agent.id)
    // For an old selection that never named an effort, the route is the whole instruction: records written before this
    // version may also carry the effort inherited at the time, and those must not look like a new instruction.
    const recorded = hasEffort ? sameIntent(written, intent) : Boolean(written && written.provider === configured.provider && written.model === configured.model)
    if (recorded && running !== undefined) {
      // A later manual selection belongs to the owner. A resumed, not-yet-loaded projection still needs a write.
      return sameSelection(running, wanted) ? wanted : null
    }
    this.selecting.add(agent.id)
    try {
      agent.model.select(wanted)
    } catch (error) {
      this.ctx.logger?.warn?.('mira-projects: recording the configured model on the Session failed', error)
      const failure = new Error(`模型切换失败：${normalizeStopError(error).message}`)
      this.modelErrors.set(agent, failure)
      const turn = this.turns.get(agent.id)
      if (turn) turn.failure ??= failure
      recordStop(this.store, project, binding.key, agent.id, error, { source: 'model-switch' }, this.ctx.logger)
      return null
    } finally { this.selecting.delete(agent.id) }
    if (!recorded) this.rememberApplied(project, agent.id, binding.key, intent)
    return wanted
  }

  modelFailure(agent) {
    return this.modelErrors.get(agent)
  }

  /** Whether this host has DSH's agent-team service at all; a page hides the switch when it does not. */
  teamAvailable() {
    // The same shape applyConfiguredTeam needs: a service that cannot switch or read the mode would make the switch
    // a dead end, so it is not offered at all.
    try {
      const service = this.ctx.get?.('agentTeams')
      return service !== undefined && typeof service.setEnabled === 'function' && typeof service.isEnabled === 'function'
    } catch { return false }
  }

  /** The failure of the last agent-team switch, so a turn stops instead of running with the wrong mode. */
  teamFailure(agent) {
    return this.teamErrors.get(agent)
  }

  /** What this Session's team mode should be, or null when this plugin has nothing to enforce here. */
  teamDesired(agent) {
    const binding = this.store.bySession?.(agent.id)
    if (binding === undefined) return null
    const project = this.store.projects?.get?.(binding.projectId) ?? this.store.get?.(binding.projectId)
    if (project === undefined) return null
    // A task handed to Claude Code / Codex has no DSH turn to switch; its Session may still exist from before, and a
    // latched failure there would only stop a turn nobody runs. The pick stays on record for when it comes back.
    if ((binding.runtime ?? 'dsh') !== 'dsh' || (this.external?.provider?.(project, binding.key) ?? 'dsh') !== 'dsh') return null
    const own = binding.key.startsWith('w:') ? project.threads?.get(binding.key.slice(2))?.teamEnabled : undefined
    // Following DSH's default means this plugin has nothing to enforce, so a failure from an earlier pick must not
    // keep stopping the turn: clearing the latch here is what makes 跟随默认 a working way out.
    return own ?? project.members.find(m => m.id === this.assigneeOf(project, binding.key))?.teamEnabled ?? null
  }

  /**
   * DSH's 智能体团队协作 for one Session: the task's own pick, else its executor's. Null follows DSH's default and is
   * left alone. DSH keeps the choice on the root Session log, so switching it here is what the owner's switch promises.
   * Awaited by the pre-step hook, so the next model request already runs with the mode the owner picked.
   */
  async applyConfiguredTeam(agent) {
    if (typeof agent?.id !== 'string') return null
    let service
    try { service = this.ctx.get?.('agentTeams') } catch { service = undefined }
    if (service === undefined || typeof service.setEnabled !== 'function' || typeof service.isEnabled !== 'function') { this.teamErrors.delete(agent);return null }
    let desired = this.teamDesired(agent)
    if (desired === null) { this.teamErrors.delete(agent);return null }
    // One switch per Session at a time. Creation starts the switch without waiting (registerScoped) and the first
    // pre-step awaits it; two switches running side by side could each read the old mode and then append two different
    // modes in an order nobody chose, leaving the Session on a setting the owner never picked.
    const inflight = this.teamApplying.get(agent)
    if (inflight !== undefined) {
      try { await inflight } catch { /* that attempt latched its own failure */ }
      // The setting may have moved while the earlier switch was in flight; the latest one wins.
      desired = this.teamDesired(agent)
      if (desired === null) { this.teamErrors.delete(agent);return null }
    }
    const promise = this.switchTeam(agent, service, desired)
    this.teamApplying.set(agent, promise)
    try { return await promise } finally { if (this.teamApplying.get(agent) === promise) this.teamApplying.delete(agent) }
  }

  /** Write one team mode on the Session and latch a refusal; separated so a concurrent caller can await the same try. */
  async switchTeam(agent, service, desired) {
    // A corrupt Team projection is a real failure, not a reason to run on with an unknown mode.
    let actual
    try { actual = service.isEnabled(agent) === true }
    catch (error) {
      this.ctx.logger?.warn?.('mira-projects: reading DSH team mode failed', error)
      this.teamErrors.set(agent, new Error(`读取智能体团队协作失败：${normalizeStopError(error).message}`))
      return null
    }
    if (actual === desired) { this.teamErrors.delete(agent);return desired }
    try {
      await service.setEnabled(agent, desired)
      this.teamErrors.delete(agent)
      return desired
    } catch (error) {
      this.ctx.logger?.warn?.('mira-projects: switching DSH team mode failed', error)
      this.teamErrors.set(agent, new Error(`智能体团队协作${desired ? '开启' : '关闭'}失败：${normalizeStopError(error).message}`))
      return null
    }
  }

  /** whenIdle also resolves on failures and can span several turns. A later success must not hide an earlier error. */
  observeEnd(session, event) {
    if (event?.type !== 'turn/end') return false
    const turn = this.turns.get(session?.id)
    if (!turn) return false
    const reason = event.data?.reason
    if (reason?.kind !== 'completed') {
      turn.failure ??= new Error(reason?.kind === 'error' ? normalizeStopError(reason.error).message : `DSH 执行未完成：${reason?.kind ?? '未知原因'}`)
    }
    return true
  }

  /**
   * Keep each task Session's DSH permission in step with the task's workspace permission. Native tool guards are
   * advisory to PTC run_code; DSH's session sandbox is what confines its process, so read-only tasks pin the
   * read-only permission preset before every step and remember the owner's prior named preset to restore on allow.
   */
  applyTaskSandbox(agent) {
    if (typeof agent?.id !== 'string') return null
    const binding = this.store.bySession?.(agent.id)
    if (!binding || !binding.key?.startsWith('w:')) return null
    const project = this.store.projects?.get(binding.projectId) ?? this.store.get?.(binding.projectId)
    const thread = project?.threads?.get(binding.key.slice(2))
    if (!project || !thread) return null
    const readOnly = isReadOnlyEnvelope(thread.envelope)
    let presets
    try { presets = this.ctx.get?.('permissionPresets') } catch { presets = undefined }
    const session = agent.session
    if (typeof presets?.set !== 'function' || typeof presets?.current !== 'function') {
      if (!readOnly) return null
      // Hosts without the permission-preset service cannot confine run_code. Only positively identified native
      // presets may rely on the per-tool guard; PTC and unknown presets are refused instead of silently running open.
      let preset
      try { preset = this.ctx.get?.('agentPresets')?.presetForSession?.(session) ?? session?.agentPreset } catch { preset = undefined }
      if (['standard', 'minimal', 'chat'].includes(preset)) return null
      throw new Error('当前 DSH 不支持或无法确认只读沙箱，无法安全运行只读任务；请升级 DSH 或在任务里允许修改工作区')
    }
    let current
    try { current = presets.current(session) } catch (error) {
      if (readOnly) throw new Error(`无法读取任务会话的权限预设：${String(error?.message ?? error)}`)
      return null
    }
    let pin = thread.sandboxPin && thread.sandboxPin.sessionId === agent.id ? thread.sandboxPin : null
    if (thread.sandboxPin && !pin) {
      try { this.store.append(project.id, { type: 'thread.sandbox', threadId: thread.id, key: binding.key, sessionId: thread.sandboxPin.sessionId, pinned: false }) } catch { /* old stale pin */ }
    }
    const names = Array.isArray(presets.names) ? presets.names : []
    const usable = name => typeof name === 'string' && name !== '' && name !== 'read-only' && (names.length === 0 || names.includes(name))
    // The owner's explicit allow means write inside the workspace, not an unapproved escalation to a host-wide mode.
    const fallbackWritable = () => names.includes('workspace-write') ? 'workspace-write' : usable(presets.defaultPreset) ? presets.defaultPreset : names.includes('danger-full-access') ? 'danger-full-access' : null
    const savePin = (pinned, restore) => this.store.append(project.id, { type: 'thread.sandbox', threadId: thread.id, key: binding.key, sessionId: agent.id, pinned, ...(pinned ? { restore: restore ?? null } : {}) })
    if (readOnly) {
      if (current !== 'read-only') {
        if (names.length > 0 && !names.includes('read-only')) throw new Error('当前 DSH 没有配置 read-only 权限预设，无法运行只读任务；请在设置中恢复该预设或在任务里允许修改工作区')
        const restore = usable(current) ? current : usable(pin?.restore) ? pin.restore : fallbackWritable()
        const wrotePin = !pin || pin.restore !== restore
        // Persist the owner's original permission before changing the Session. A crash between the two writes then
        // leaves a recoverable pin; if the pin cannot be saved we do not switch and latch a visible failure instead.
        if (wrotePin) {
          try { savePin(true, restore) } catch (error) { throw new Error(`无法记录任务原来的权限预设，未切换为只读模式：${String(error?.message ?? error)}`) }
        }
        try { presets.set(session, 'read-only') } catch (error) {
          if (wrotePin) try { savePin(false) } catch (clearError) { this.ctx.logger?.warn?.('mira-projects: clearing the unsaved task permission pin failed', clearError) }
          throw new Error(`只读任务无法进入只读沙箱：${String(error?.message ?? error)}`)
        }
        return 'read-only'
      }
      if (!pin) {
        // Unknown prior preset (for example a newly started Session already on read-only): record the safe writable
        // fallback as the pin. Without a durable pin an allow-write step would have nothing it could restore from.
        try { savePin(true, fallbackWritable()) } catch (error) { throw new Error(`无法记录任务原来的权限预设，无法运行只读任务：${String(error?.message ?? error)}`) }
      }
      return 'read-only'
    }
    if (pin) {
      const target = usable(pin.restore) && pin.restore !== 'read-only' ? pin.restore : fallbackWritable()
      if (target === null) throw new Error('当前 DSH 没有可用的可写权限预设；无法把任务切回允许修改工作区')
      try { if (current !== target) presets.set(session, target) } catch (error) { throw new Error(`任务切回可写权限失败：${String(error?.message ?? error)}`) }
      try { savePin(false) } catch (error) { this.ctx.logger?.warn?.('mira-projects: clearing the task permission pin failed', error) }
      return target
    }
    // Legacy or externally pinned Sessions may still be read-only after a crash that lost the pin. Never report a
    // writable task as ready while leaving its Session confined; restore the least-privileged writable preset.
    if (current === 'read-only') {
      const target = fallbackWritable()
      if (target === null) throw new Error('当前 DSH 没有可用的可写权限预设；无法把任务切回允许修改工作区')
      try { presets.set(session, target) } catch (error) { throw new Error(`任务切回可写权限失败：${String(error?.message ?? error)}`) }
      return target
    }
    return current
  }

  /** What this plugin last recorded on a Session, from the project log so it also survives a restart. */
  appliedModel(project, sessionId) {
    const key = project.id + '|' + sessionId
    if (this.applied.has(key)) return this.applied.get(key)
    let found = null
    for (let index = project.events.length - 1; index >= 0; index -= 1) {
      const event = project.events[index]
      if (event.type === 'model.applied' && event.sessionId === sessionId) { found = event.selection ?? null;break }
    }
    this.applied.set(key, found)
    return found
  }

  rememberApplied(project, sessionId, memberKey, selection) {
    this.applied.set(project.id + '|' + sessionId, selection)
    try { this.store.append(project.id, { type: 'model.applied', key: memberKey, sessionId, selection }) } catch (error) {
      // The Session already runs it; the record only protects the owner's later pick from a restart.
      this.ctx.logger?.warn?.('mira-projects: recording the model a Session was given failed', error)
    }
  }

  /** The model a Session is recorded to run, when the host can be asked; undefined on hosts that cannot say. */
  currentModel(agent) {
    try {
      const current = typeof agent?.model?.current === 'function' ? agent.model.current() : undefined
      if (typeof current?.provider !== 'string' || typeof current?.model !== 'string') return undefined
      // The effort belongs to the owner as well: a model change must not reset it to the adapter default.
      const effort = typeof current.reasoningEffort === 'string' && current.reasoningEffort !== '' ? { reasoningEffort: current.reasoningEffort } : {}
      return { provider: current.provider, model: current.model, ...effort }
    } catch {
      return undefined
    }
  }

  /** A member's model: the newest of its sessions that has one, else the default. */
  memberModel(project, memberId) {
    const member = project.members.find(m => m.id === memberId)
    if (member?.runtimeSelection?.provider === 'claude') return { provider: 'claude', model: 'Claude Code', source: 'runtime' }
    if (member?.runtimeSelection?.provider === 'codex') return { provider: 'codex', model: 'Codex', source: 'runtime' }
    let best
    for (const binding of project.sessions.values()) {
      if (binding.assignee !== memberId) continue
      const seen = this.models.get(binding.sessionId)
      if (seen !== undefined && (best === undefined || binding.boundAt > best.at)) best = { at: binding.boundAt, model: seen }
    }
    const selection = project.members.find(m => m.id === memberId)?.modelSelection
    return best !== undefined ? { ...best.model, source: 'session' } : selection ? { ...selection, source: 'member' } : this.defaultModel()
  }

  /**
   * The DSH Workspace that holds a project's sessions, so they group under the
   * project in the sidebar: the project's own folder when it has one, otherwise
   * a folder named after the project, apart from the project's log (folders.js).
   * @returns the Workspace id, or undefined when no registry is available.
   */
  async workspaceFor(project, thread) {
    const registry = this.ctx.get('workspaceRegistry')
    if (registry === undefined) return undefined
    try {
      const path = thread?.workspace?.cwd ?? project.cwd ?? defaultFolder(this.store, project)
      if (project.cwd === undefined) mkdirSync(path, { recursive: true })
      return (await registry.create(path, thread?.workspace ? `${project.name} · ${thread.title}` : project.name)).id
    } catch (error) {
      this.ctx.logger.warn(`mira-projects: no workspace for project ${project.id}`, error)
      return undefined
    }
  }

  assigneeOf(project, key) {
    if (key === COORDINATOR) return 'coordinator'
    if (key === MIRA) return MIRA
    return project.threads.get(key.slice(2))?.assignee ?? 'worker'
  }

  async ensureAgent(project, key) {
    const pendingKey = `${project.id}|${key}`, pending = this.ensuring.get(pendingKey)
    if (pending !== undefined) return pending
    const job = this.ensureAgentOnce(project, key).finally(() => {
      if (this.ensuring.get(pendingKey) === job) this.ensuring.delete(pendingKey)
    })
    this.ensuring.set(pendingKey, job)
    return job
  }

  async ensureAgentOnce(project, key) {
    const controller = this.controller
    const thread = key.startsWith('w:') ? project.threads.get(key.slice(2)) : undefined
    if (thread !== undefined && !(this.repositories && await this.repositories.ensureThread(project, thread))) this.workspaces.ensure(project, thread)
    const binding = project.sessions.get(key)
    // v4 harness: the task was with Claude Code / Codex and comes back to DSH. Its own DSH session of this task is
    // picked up again so going away and back does not cost it what it knew; settings arrive as live context.
    if (binding !== undefined && (binding.runtime ?? 'dsh') !== 'dsh') {
      const earlier = project.events.findLast(e => e.type === 'session.bound' && e.key === key && (e.runtime ?? 'dsh') === 'dsh' && (e.node ?? 'local') === 'local')
      if (earlier !== undefined) {
        let agent = this.ctx.agents.get(earlier.sessionId)
        if (agent === undefined && controller !== undefined) {
          const resolved = await controller.resolveAgent(earlier.sessionId)
          if ('error' in resolved) this.ctx.logger.warn(`mira-projects: session ${earlier.sessionId} could not be picked up again (${String(resolved.error?.message ?? resolved.error)}); starting a new one`)
          else agent = resolved.agent
        }
        if (agent !== undefined) {
          this.store.append(project.id, {
            type: 'session.bound', key, sessionId: earlier.sessionId, node: 'local', assignee: this.assigneeOf(project, key),
            generation: (binding.generation ?? 0) + 1, continuity: false, configRevision: project.configRevision ?? 0,
          })
          return { agent, continuity: false, returning: true }
        }
      }
    } else if (binding !== undefined) {
      const live = this.ctx.agents.get(binding.sessionId)
      if (live !== undefined) return { agent: live, continuity: false }
      if (controller !== undefined) {
        const resolved = await controller.resolveAgent(binding.sessionId)
        if (!('error' in resolved)) return { agent: resolved.agent, continuity: false }
        this.ctx.logger.warn(`mira-projects: session ${binding.sessionId} could not resume (${String(resolved.error?.message ?? resolved.error)}); starting a new one`)
      }
    }
    if (controller === undefined) throw new Error('DSH 会话服务还没就绪（需要 Web profile）')
    const assignee = this.assigneeOf(project, key)
    const member = project.members.find(m => m.id === assignee)
    const sessionId = `session-${randomUUID()}`
    // Bind before creation so the agent/created hook already knows this is a project session.
    this.store.append(project.id, {
      type: 'session.bound', key, sessionId, node: 'local', assignee,
      generation: (binding?.generation ?? 0) + 1, continuity: binding !== undefined,
      configRevision: project.configRevision ?? 0,
    })
    const workspaceId = await this.workspaceFor(project, thread)
    const created = await controller.create({
      sessionId,
      ...(workspaceId !== undefined ? { workspaceId } : thread?.workspace?.cwd || project.cwd ? { cwd: thread?.workspace?.cwd ?? project.cwd } : {}),
      ...(member?.preset ? { agentPreset: member.preset } : {}),
    })
    if (created.sessionId !== sessionId) {
      this.store.append(project.id, {
        type: 'session.bound', key, sessionId: created.sessionId, node: 'local', assignee,
        generation: (binding?.generation ?? 0) + 1, continuity: binding !== undefined,
        configRevision: project.configRevision ?? 0,
      })
    }
    const resolved = await controller.resolveAgent(created.sessionId)
    if ('error' in resolved) throw resolved.error
    this.nameSession(resolved.agent, project, thread, member)
    return { agent: resolved.agent, continuity: binding !== undefined }
  }

  /**
   * v4: a conversation the owner opens from the page is that assistant's own DSH Session: the project assistant's for a
   * project, Mira's for the hub. Returns that Session, making it only when there is none yet or it cannot be resumed.
   */
  async openChat(project, key = COORDINATOR) {
    const { agent, continuity } = await this.ensureAgent(project, key)
    this.registerScoped(agent)
    if (continuity) this.pendingContinuity.add(agent.id)
    return agent.id
  }

  nameSession(agent, project, thread, member) {
    const titles = this.ctx.get('sessionTitle')
    if (titles === undefined) return
    try {
      // A task's title is the task alone: the page shows its project and member beside the title.
      titles.rename(agent.session, thread === undefined ? this.memberTitle(project, member) : thread.title)
    } catch (error) {
      this.ctx.logger.warn(`mira-projects: session ${agent.id} was not named`, error)
    }
  }

  /**
   * The project conversation (the project assistant's Session) is titled with the project's name alone; another member's
   * is `项目的成员`. The personal assistant's is its name alone, which is also the hub's. No separator dots in titles.
   */
  memberTitle(project, member) {
    if (project.hub || !member || member.id === COORDINATOR) return project.name
    return `${project.name}的${member.name}`
  }

  /**
   * Both assistants were called Mira until 2026-11, so their Sessions are titled `项目 · Mira` (the hub's `Mira 总管 · Mira`).
   * A title still in that shape gets today's name when its Session next comes up; any other title is the owner's and stays.
   */
  retitleMember(agent, project, member) {
    // Best effort, like retitleTask.
    try {
      const titles = this.ctx.get('sessionTitle'), current = titles?.get(agent.session)?.title
      if (typeof current !== 'string') return
      // Older shapes: `项目 · Mira` (both assistants were Mira until 2026-11) and `项目 · 成员` (until 2026-11-15).
      const old = current === `${project.name} · ${member?.name ?? '协调员'}` || (member?.id === MIRA && current.endsWith(' · Mira'))
      if (old && current !== this.memberTitle(project, member)) titles.rename(agent.session, this.memberTitle(project, member))
    } catch (error) {
      this.ctx.logger.warn(`mira-projects: session ${agent.id} kept its old title`, error)
    }
  }

  /**
   * Tasks used to be titled `项目 · 任务 · 成员`. A title still in that shape is cut down to the task when its Session
   * next comes up; any other title is one the owner gave it and stays. DSH cuts titles at 80 bytes, so the old title may
   * stop inside the task name, or carry whichever member held the task when it was named.
   */
  retitleTask(agent, project, thread) {
    // Best effort, and never in the way of the role prompt that registerScoped goes on to install.
    try {
      const current = thread && this.ctx.get('sessionTitle')?.get(agent.session)?.title
      if (typeof current !== 'string') return
      const clean = text => String(text).replace(/\s+/gu, ' ').trim()
      const task = clean(thread.title), old = `${clean(project.name)} · ${task}`
      if (task.startsWith(current) || !current.startsWith(`${clean(project.name)} ·`)) return
      if (old.startsWith(current) || current.startsWith(`${old} ·`)) this.ctx.get('sessionTitle').rename(agent.session, thread.title)
    } catch (error) {
      this.ctx.logger.warn(`mira-projects: session ${agent.id} kept its old title`, error)
    }
  }

  /** Whether the route this session currently runs on can actually see a picture. Unknown refuses. */
  async imageCapable(agent) {
    try {
      if (!agent?.session) return false
      const routed = agent.session.requestHeader?.()?.config
      const current = this.currentModel(agent)
      const provider = current?.provider ?? routed?.provider ?? agent?.options?.provider
      const model = current?.model ?? routed?.model ?? agent?.options?.model
      if (!provider || !model) return false
      const llm = this.ctx.get('llm')
      if (!llm) return false
      const info = await llm.resolveModelInfo(provider, model)
      return Array.isArray(info?.inputModalities) && info.inputModalities.includes('image')
    } catch {
      return false
    }
  }

  /**
   * Pictures carried by the event that woke this task, as image blocks. The words still name the material tools, but a
   * picture the model can see directly is not something it can forget to look up. Only the opening/relay event's own
   * pictures are sent; a later ordinary message must not re-send every image the task ever carried.
   */
  async wakeImages(project, thread, agent, unread) {
    const materials = this.materials
    if (!materials || typeof materials.image !== 'function' || !thread) return []
    const events = Array.isArray(unread) ? unread : []
    const snapshot = eventSnapshot(events)
    const currentThread = () => {
      const projectNow = this.store.projects?.get(project.id)
      if (projectNow?.threads && projectNow.threads.get(thread.id) !== thread) throw staleWake()
      if (snapshotChanged(snapshot, true)) throw staleWake()
      return thread
    }
    const carried = []
    for (const event of events) {
      for (const item of [
        ...(Array.isArray(event?.materials) ? event.materials : []),
        ...(Array.isArray(event?.media) ? event.media : []),
      ]) if (item && typeof item === 'object') carried.push(item)
    }
    const shared = events.flatMap(event => Array.isArray(event?.attachments) ? event.attachments : []).filter(item => item && typeof item === 'object')
    const opened = events.some(event => (event?.type === 'thread.opened' || event?.type === 'relay.sent') && Array.isArray(event?.materials) && event.materials.length > 0)
    if (!opened && carried.length === 0 && shared.length === 0) return []
    const wanted = new Set(carried.map(item => item.id).filter(id => typeof id === 'string'))
    for (const item of Array.isArray(thread.materials) ? thread.materials : []) {
      if (!item || item.kind !== 'image' || item.source !== 'shared' || typeof item.fileId !== 'string') continue
      if (!shared.some(att => att.fileId === item.fileId && (att.revision === undefined || att.revision === item.revision))) continue
      if (typeof item.id === 'string') wanted.add(item.id)
    }
    const candidates = (Array.isArray(thread.materials) ? thread.materials : [])
      .filter(item => item && item.kind === 'image' && (item.source === 'shared' || (typeof item.attachmentId === 'string' && item.attachmentId !== '')) && wanted.has(item.id))
      .slice(0, 4)
    // Do not call the model catalog when there is no picture to send; a text-only task must keep its ordinary wake.
    if (candidates.length === 0) return []
    const capable = await this.imageCapable(agent)
    if (!capable) return []
    currentThread()
    const blocks = []
    for (const material of candidates) {
      let attachment
      try {
        attachment = await materials.image(project.id, material)
      } catch (error) {
        this.ctx.logger?.warn?.('mira-projects: sending a task picture with its wake failed', error)
        currentThread()
        continue
      }
      currentThread()
      // A withdrawal during the read removes it from the material ledger; a replacement is a different snapshot.
      const live = (thread.materials ?? []).find(item => item?.id === material.id)
      if (!sameMaterial(material, live)) throw staleWake()
      if (attachment) blocks.push({ type: 'image', attachment })
    }
    return blocks
  }

  /** The snapshot is still the same unread work: no edits, withdrawals, or acknowledgement since it was built. */
  verifyWake(projectId, key, snapshot) {
    const project = this.store.projects?.get(projectId)
    if (!project || snapshotChanged(snapshot)) throw staleWake()
    const present = new Set(this.store.unread(project, key).map(event => event.seq))
    if (snapshot.some(item => !present.has(item.seq))) throw staleWake()
    return project
  }

  /** stop: wait for the owner/computer; switch: a newer route must start this round instead. */
  nativeRoute(projectId, key, agent) {
    if (this.stopped) return 'stop'
    const project = this.store.projects?.get?.(projectId) ?? this.store.get?.(projectId)
    if (!project) return 'stop'
    if (key.startsWith('w:') && project.threads) {
      const thread = project.threads.get(key.slice(2))
      if (!thread || thread.heldAt) return 'stop'
    }
    if (this.computers?.waiting(project, key)) return 'stop'
    if ((this.external?.provider?.(project, key) ?? 'dsh') !== 'dsh') return 'switch'
    const binding = project.sessions?.get(key)
    if (!agent || (binding && (binding.sessionId !== agent.id || (binding.runtime ?? 'dsh') !== 'dsh'))) return 'switch'
    return null
  }

  /** Synchronous guard immediately before an external executor receives any work. */
  externalRoute(projectId, key, provider, snapshot, turn) {
    const project = this.verifyWake(projectId, key, snapshot)
    if (key.startsWith('w:') && project.threads?.get(key.slice(2))?.heldAt) throw staleWake()
    if (this.computers?.waiting(project, key)) throw staleWake()
    if ((this.external?.provider?.(project, key) ?? 'dsh') !== provider) throw staleWake()
    const binding = project.sessions?.get(key)
    if (!binding || (binding.runtime ?? 'dsh') !== provider) throw staleWake()
    if (!turn || typeof turn !== 'object') throw staleWake()
    if ((turn.projectId !== undefined && turn.projectId !== projectId) || (turn.key !== undefined && turn.key !== key)) throw staleWake()
    return binding
  }

  /** Durable before the executor is called: a crash afterwards is ambiguous, never silently replayed. */
  checkpoint(projectId, key, through, runtime, sessionId, slot, before) {
    this.store.append(projectId, { type: 'turn.dispatched', key, through, runtime, sessionId })
    slot.wokenThrough = through
    slot.lastThrough = through
    slot.inflight = true
    slot.undo = () => { slot.wokenThrough = before;slot.inflight = false }
    this.consumeSignal(slot)
  }

  failTurn(projectId, key, slot, sessionId, turn, error) {
    const message = String(error?.message ?? error ?? '未知错误')
    this.store.append(projectId, { type: 'turn.ended', key, sessionId, silent: !turn.platform, nudged: false, failed: true, error: message, through: turn.dispatchThrough })
    slot.halted = true
    slot.again = false
    slot.inflight = false
    slot.undo = undefined
    slot.consumedSignals = slot.signals ?? 0
  }

  /** Schedule tasks waiting for a writer on any shared directory; a released directory may be shared across projects. */
  wakeWorkspaceWaiters() {
    for (const [id, waiting] of this.slots) {
      if (!waiting.waitingWorkspace || waiting.halted || waiting.running || this.stopped) continue
      const cut = id.indexOf('|')
      if (cut < 1) continue
      waiting.waitingWorkspace = false
      this.schedule(id.slice(0, cut), id.slice(cut + 1), waiting.reason ?? 'workspace')
    }
  }

  async run(projectId, key, slot) {
    slot.running = true
    this.store.touch()
    try {
      for (let round = 0; round < MAX_ROUNDS && !this.stopped; round++) {
        const project = this.store.get(projectId)
        // Owner takeover and an unreachable computer wait for an explicit release/return, never a polling loop.
        if ((key.startsWith('w:') && project.threads?.get(key.slice(2))?.heldAt) || this.computers?.waiting(project, key)) {
          this.consumeSignal(slot)
          break
        }
        let unread = this.store.unread(project, key)
        let newest = unread.at(-1)?.seq ?? 0
        if (unread.length === 0 || newest <= slot.wokenThrough) { this.consumeSignal(slot);break }
        // Two write-capable tasks sharing one folder cannot safely edit concurrently (native editors and shells bypass
        // the plugin file tools). Keep this task's unread work and run it as soon as the current writer finishes.
        if (key.startsWith('w:')) {
          // The owner can move a running task to another computer or shared folder. Re-evaluate the place every round
          // so the lease covers where this round actually writes, not wherever the run first started.
          const lease = this.workspaceLeases.acquire(project, key, placeOf(project, key))
          if (!lease.ok) {
            slot.waitingWorkspace = true
            if (lease.released !== undefined) this.wakeWorkspaceWaiters()
            this.consumeSignal(slot);break
          }
          slot.waitingWorkspace = false
          if (lease.movedFrom !== undefined) this.wakeWorkspaceWaiters()
        }
        const before = slot.wokenThrough
        const wakeReason = slot.needsBackground && !['recover', 'spawn', 'computer'].includes(slot.reason) ? 'recover' : slot.reason
        if (this.external?.handles(project, key)) {
          // A native turn from before the switch gets to settle first; two executors never work on one task at once.
          const bound = project.sessions.get(key)
          const native = bound !== undefined && (bound.runtime ?? 'dsh') === 'dsh' ? this.ctx.agents.get(bound.sessionId) : undefined
          if (native?.status === 'running') {
            await native.whenIdle()
            if (this.stopped) break
            continue
          }
          const provider = this.external.provider?.(project, key) ?? bound?.runtime ?? 'external'
          const snapshot = eventSnapshot(unread)
          const addressed = unread.some(e => e.type === 'message.posted' && e.author?.kind === 'human' && Array.isArray(e.to) && e.to.includes(key))
          let dispatched = false
          let result
          try {
            result = await this.external.run({ project, key, unread, reason: wakeReason, notice: false, addressed, beforeDispatch: (turn) => {
              if (this.stopped) throw staleWake()
              const live = this.externalRoute(projectId, key, provider, snapshot, turn)
              if (dispatched) return
              const through = snapshot.at(-1).seq
              this.checkpoint(projectId, key, through, live.runtime ?? provider, live.sessionId, slot, before)
              turn.projectId ??= projectId
              turn.key ??= key
              turn.dispatchThrough = through
              dispatched = true
            } })
          } catch (error) {
            if (error?.stale) {
              // Before handoff the checkpoint was never written, so another executor may safely take the same work.
              if (!dispatched) {
                slot.wokenThrough = before;slot.inflight = false;slot.undo = undefined
                if (this.stopped) break
                continue
              }
              // After the external executor was actually dispatched its effects are unknown. Never roll back the
              // checkpoint or replay automatically: fall through to the ambiguous failure latch and explicit retry.
            }
            throw error
          }
          if (!result?.binding || !result?.turn) throw new Error('外部执行器没有返回本轮回执')
          if (!dispatched) throw new Error('外部执行器绕过了派发检查点；未确认本轮结果')
          const { binding, turn, unanswered } = result
          if (turn.failure) { this.failTurn(projectId, key, slot, binding.sessionId, turn, turn.failure);break }
          const ackedBefore = project.cursors?.get(key) ?? 0
          const rawRead = Number.isSafeInteger(turn.readThrough) ? turn.readThrough : 0
          const through = Math.min(rawRead, this.inboxLimit(project, key, turn))
          if (through > ackedBefore) {
            this.store.append(projectId, { type: 'inbox.acked', key, cursor: through })
            slot.wokenThrough = through
          }
          slot.lost = 0
          slot.inflight = false
          slot.undo = undefined
          this.store.append(projectId, { type: 'turn.ended', key, sessionId: binding.sessionId, silent: !turn.platform, nudged: false, through: slot.wokenThrough, ...(unanswered ? { unanswered: true } : {}) })
          slot.needsBackground = false
          continue
        }
        await this.devices?.assertStopped(projectId, key)
        if (this.stopped) break
        if ((this.external?.provider?.(this.store.get(projectId), key) ?? 'dsh') !== 'dsh') continue
        const { agent, continuity, returning } = await this.ensureAgent(project, key)
        this.registerScoped(agent)
        let route = this.nativeRoute(projectId, key, agent)
        if (route) { if (route === 'stop') { this.consumeSignal(slot);break } continue }
        if (agent.status === 'running') {
          // Native work not started by this loop owns its tools until it settles, and may consume inbox entries itself.
          await agent.whenIdle()
          if (this.stopped) break
          continue
        }
        this.applyConfiguredModel(agent)
        // Retried here as well as in the pre-step hook: a latched switch failure stops the turn before any step runs,
        // so 显式重试 must give the switch another chance or the task could never leave the failed state.
        await this.applyConfiguredTeam(agent)
        if (this.modelFailure(agent)) throw this.modelFailure(agent)
        if (this.teamFailure(agent)) throw this.teamFailure(agent)
        route = this.nativeRoute(projectId, key, agent)
        if (route) { if (route === 'stop') { this.consumeSignal(slot);break } continue }
        // Include messages that arrived while the session was being opened or resumed.
        unread = this.store.unread(project, key)
        newest = unread.at(-1)?.seq ?? 0
        if (unread.length === 0 || newest <= before) { this.consumeSignal(slot);break }
        const snapshot = eventSnapshot(unread)
        const thread = key.startsWith('w:') && project.threads ? project.threads.get(key.slice(2)) : undefined
        let blocks = []
        if (thread) {
          try {
            blocks = await this.wakeImages(project, thread, agent, unread)
            this.verifyWake(projectId, key, snapshot)
          } catch (error) { if (error?.stale) continue;throw error }
        }
        route = this.nativeRoute(projectId, key, agent)
        if (route) { if (route === 'stop') { this.consumeSignal(slot);break } continue }
        if (this.modelFailure(agent)) throw this.modelFailure(agent)
        const notice = this.pendingContinuity.has(agent.id) || continuity
        const where = this.computers?.note(project, key) ?? ''
        const repeated = slot.reason === 'retry' || project.turns?.get(key)?.failed === true
        const extra = [returning ? RETURN_NOTICE : notice ? this.text.continuityNotice(project, key) : '', where, cutNotice(project, key), repeated ? RETRY_NOTE : ''].filter(Boolean).join('\n\n')
        const text = this.text.wakeText(project, key, unread, wakeReason, extra)
        const turn = { projectId, key, platform: false, replied: false, readThrough: 0, wokenBy: [...new Set(unread.map(e => e.threadId).filter(id => typeof id === 'string'))],
          ownerWords: unread.filter(e => e.type === 'message.posted' && e.author?.kind === 'human' && !e.threadId).map(e => e.messageId) }
        const addressed = unread.some(e => e.type === 'message.posted' && e.author?.kind === 'human' && Array.isArray(e.to) && e.to.includes(key)) || this.text.addressed?.(unread) === true
        this.checkpoint(projectId, key, newest, 'dsh', agent.id, slot, before)
        turn.dispatchThrough = newest
        this.pendingContinuity.delete(agent.id)
        this.turns.set(agent.id, turn)
        const content = [{ type: 'text', text }, ...blocks]
        const interruptedNow = () => { if (!slot.interrupted) return false;slot.interrupted = false;return true }
        const recordInterrupted = () => {
          const through = Math.min(Number.isSafeInteger(turn.readThrough) ? turn.readThrough : 0, this.inboxLimit(project, key, turn))
          const ackedBefore = project.cursors?.get(key) ?? 0
          if (through > ackedBefore) this.store.append(projectId, { type: 'inbox.acked', key, cursor: through })
          this.store.append(projectId, { type: 'turn.ended', key, sessionId: agent.id, silent: !turn.platform, nudged: false, interrupted: true, through: slot.wokenThrough })
          slot.inflight = false;slot.undo = undefined
        }
        // A model or agent-team switch that DSH refused stops the turn with its own message: running on would use a
        // setting the owner did not choose.
        const failureNow = () => turn.failure ?? this.modelFailure(agent) ?? this.teamFailure(agent)
        const stopFailed = () => { const error = failureNow();if (!error) return false;this.failTurn(projectId, key, slot, agent.id, turn, error);return true }
        try {
          try {
            agent.followup(this.makeMessage(content))
          } catch (error) {
            if (content.length === 1) throw error
            // A host rejecting a picture must not cost the task its whole turn; the words still name material tools.
            this.ctx.logger?.warn?.('mira-projects: a task wake with pictures was rejected; sending its text alone', error)
            agent.followup(this.makeMessage([{ type: 'text', text }]))
          }
          await this.ctx.sessions.flush(agent.session)
          await agent.whenIdle()
          if (interruptedNow()) { recordInterrupted();continue }
          if (stopFailed()) break
          let nudged = false
          let unanswered = false
          if (!turn.platform && !this.stopped) {
            nudged = true
            agent.followup(this.makeMessage([{ type: 'text', text: this.text.nudge }]))
            await agent.whenIdle()
            if (interruptedNow()) { recordInterrupted();continue }
            if (stopFailed()) break
          } else if ((addressed || turn.published) && !turn.replied && !this.stopped) {
            unanswered = true;nudged = true
            agent.followup(this.makeMessage([{ type: 'text', text: addressed ? this.text.unanswered : this.text.delivered }]))
            await agent.whenIdle()
            if (interruptedNow()) { recordInterrupted();continue }
            if (stopFailed()) break
          }
          await this.devices?.assertStopped(projectId, key)
          if (stopFailed()) break
          // Its computer went away mid-turn: retain unread work and retry a bounded number of times on return.
          if (turn.away) {
            if ((slot.lost = (slot.lost ?? 0) + 1) <= 5) {
              this.store.append(projectId, { type: 'turn.cut', key, error: turn.away })
              slot.undo?.()
              slot.undo = undefined;slot.inflight = false
              slot.again = true;slot.reason = 'computer'
              slot.signals = (slot.signals ?? 0) + 1
            } else {
              // Exhausted retry budget: keep the work unread and surface a failure. Never fall through to the success path.
              this.failTurn(projectId, key, slot, agent.id, turn, new Error('电脑连续多次在执行中断开，已暂停自动重试；请确认电脑恢复后手动重试任务。'))
            }
            break
          }
          slot.lost = 0
          const ackedBefore = project.cursors?.get(key) ?? 0
          const rawRead = Number.isSafeInteger(turn.readThrough) ? turn.readThrough : 0
          const through = Math.min(rawRead, this.inboxLimit(project, key, turn))
          if (through > ackedBefore) {
            this.store.append(projectId, { type: 'inbox.acked', key, cursor: through })
            slot.wokenThrough = through
          }
          slot.inflight = false;slot.undo = undefined
          this.store.append(projectId, { type: 'turn.ended', key, sessionId: agent.id, silent: !turn.platform, nudged, through: slot.wokenThrough, ...(unanswered ? { unanswered: true } : {}) })
          slot.needsBackground = false
        } finally {
          this.turns.delete(agent.id)
          if (slot.interrupted) slot.interrupted = false
        }
      }
    } catch (error) {
      this.ctx.logger.warn(`mira-projects: delivering to ${key} failed`, error)
      const wasInflight = Boolean(slot.inflight)
      const cut = Boolean(error?.lost) && (slot.lost = (slot.lost ?? 0) + 1) <= 5
      try {
        this.store.append(projectId, { type: cut ? 'turn.cut' : 'turn.failed', key, error: String(error?.message ?? error), ...(wasInflight ? { through: slot.lastThrough } : {}) })
      } catch { /* the project may be gone */ }
      if (cut) {
        slot.undo?.()
        slot.undo = undefined;slot.inflight = false
        slot.again = true;slot.reason = 'computer'
        slot.signals = (slot.signals ?? 0) + 1
      } else {
        // An error after dispatch is ambiguous. Stop automatic retries; the owner must verify and retry explicitly.
        if (wasInflight) slot.halted = true
        slot.again = false;slot.inflight = false;slot.undo = undefined
        slot.consumedSignals = slot.signals ?? 0
      }
    } finally {
      slot.running = false
      const released = this.workspaceLeases.release(this.store.projects?.get?.(projectId) ?? this.store.get(projectId) ?? { id: projectId }, key)
      this.store.touch()
      const pending = (slot.signals ?? 0) > (slot.consumedSignals ?? 0)
      if ((slot.again || pending) && !slot.halted && !this.stopped) this.schedule(projectId, key, slot.reason)
      if (released) this.wakeWorkspaceWaiters()
    }
  }

  /** Wake every recipient of a committed event; one already at work hears the owner at once (steerIn). */
  deliver(event, reason) {
    if (event.digest === true && !(event.to ?? []).includes(COORDINATOR)) this.digestSoon(event.projectId)
    for (const key of event.to ?? []) {
      this.steerIn(event.projectId, key, event)
      this.schedule(event.projectId, key, reason)
    }
  }

  /**
   * The owner spoke to someone who is in the middle of a round: hand the words to that round instead of letting them
   * wait for it to end. Only DSH's own sessions can be spoken to mid-round; a round carried out elsewhere still waits.
   */
  steerIn(projectId, key, event) {
    if (event?.type !== 'message.posted' || event.author?.kind !== 'human' || !Number.isSafeInteger(event.seq)) return false
    const project = this.store.projects?.get(projectId), binding = project?.sessions.get(key)
    if (!project || !binding || (binding.runtime ?? 'dsh') !== 'dsh') return false
    // A thread can still point at its old DSH binding after choosing another executor or owner handover.
    if ((this.external?.provider?.(project, key) ?? 'dsh') !== 'dsh') return false
    if (project.threads?.get(key.slice(2))?.heldAt) return false
    if (this.computers?.waiting(project, key)) return false
    const agent = this.ctx.agents.get(binding.sessionId)
    if (agent?.status !== 'running') return false
    const turn = this.turns.get(agent.id)
    if (turn === undefined || turn.key !== key || turn.projectId !== projectId) return false
    // Idempotent HTTP retries must not steer the same message twice, and a withdrawn message must never be injected.
    if (event.removed === true || event.seq <= (turn.steered ?? 0)) return false
    if (turn.dispatchThrough !== undefined && !Number.isSafeInteger(turn.dispatchThrough)) return false
    if (turn.failure || this.modelFailure(agent) || this.teamFailure(agent)) return false
    try {
      const message = this.makeMessage([{ type: 'text', text: this.text.steerText(project, key, event) }])
      // Current hosts deliver at the next step boundary; old hosts only expose followup and still get the words.
      if (typeof agent.steer === 'function') agent.steer(message)
      else agent.followup(message)
    } catch (error) { this.ctx.logger.warn(`mira-projects: could not hand ${key} the owner's words mid-round`, error); return false }
    turn.steered = Math.max(turn.steered ?? 0, event.seq)
    // Delivery is not acknowledgement: expand only what this round may read, and keep wokenThrough until inbox_read.
    turn.steerThrough = Math.max(turn.steerThrough ?? 0, event.seq)
    this.store.touch()
    return true
  }

  // ---------------------------------------------------------------- sub-agents

  /**
   * Cached list of a member session's DSH sub-agents (children spawned with the
   * `subagent` tool). Sync for the snapshot; `refreshChildren` fills the cache.
   */
  childrenOf(sessionId) {
    if (!sessionId) return []
    return this.children.get(sessionId)?.rows ?? []
  }

  /** Descendants remain attached to their real parent, even when an intermediate agent is idle. */
  descendantsOf(sessionId) {
    const rows = [], seen = new Set([sessionId])
    const visit = (parentId, depth) => {
      for (const child of this.childrenOf(parentId)) {
        if (seen.has(child.id)) continue
        seen.add(child.id)
        rows.push({ ...child, parentId, rootSessionId: sessionId, depth })
        visit(child.id, depth + 1)
      }
    }
    visit(sessionId, 1)
    return rows
  }

  /** Refresh child lists for the given session ids when the cache is stale; never throws. */
  async refreshChildren(sessionIds, visited = new Set()) {
    const runtime = this.ctx.get('subagents')
    if (runtime === undefined || typeof runtime.listChildren !== 'function') return
    const now = Date.now()
    await Promise.all([...new Set(sessionIds.filter(Boolean))].map(async (sessionId) => {
      if (visited.has(sessionId)) return
      visited.add(sessionId)
      const cached = this.children.get(sessionId)
      if (cached !== undefined && (cached.pending || now - cached.at < CHILDREN_TTL_MS)) {
        if (!cached.pending) await this.refreshChildren(cached.rows.map(c => c.id), visited)
        return
      }
      const entry = { at: now, rows: cached?.rows ?? [], pending: true }
      this.children.set(sessionId, entry)
      try {
        const rows = await runtime.listChildren(sessionId)
        entry.rows = rows.map((row) => {
          const live = this.ctx.agents.get(row.id)
          return {
            id: row.id, label: row.label ?? '', mode: row.mode ?? 'unknown', createdAt: row.createdAt ?? null,
            running: live !== undefined && live.status !== 'idle',
            status: live?.status ?? 'not_loaded',
          }
        })
        if (JSON.stringify(entry.rows) !== JSON.stringify(cached?.rows ?? [])) this.store.touch()
      } catch (error) {
        // A session without a catalog is normal; keep what we had.
        if (!/catalog|not found|unavailable/i.test(String(error?.message ?? error))) {
          this.ctx.logger.warn(`mira-projects: listing sub-agents of ${sessionId} failed`, error)
        }
      } finally {
        entry.pending = false
        entry.at = Date.now()
      }
      await this.refreshChildren(entry.rows.map(c => c.id), visited)
    }))
  }
}

export { COORDINATOR, MIRA, workerKey }
