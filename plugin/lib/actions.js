/**
 * Commands shared by the browser routes (the owner) and the assistant tools.
 * Each command appends events with their recipients and wakes those recipients.
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { MAX_FILE_BYTES } from './files.js'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { CARD_ACTIONS, CARD_KINDS, COORDINATOR, MEMORY_SECTIONS, MIRA, PRIORITIES, THREAD_STATES, THREAD_INPUTS_MAX, dayKey, workerKey, EXECUTOR_ID, EXECUTOR_MEMBER } from './store.js'
import { ThreadWorkspaces, workspaceAt, workspaceChanges } from './worktrees.js'
import { ownerIcon } from './project-icons.js'
import { EXTERNAL_PROVIDERS, RUNTIME_LABELS, runnerSlot } from './external-runtime.js'
import { COMPUTER_PLATFORMS, HOST, placeOf } from './computers.js'
import { normalizeGitlab } from './gitlab.js'
import { normalizeMembers, pickModel, sameModelSelection } from './members.js'
import { dedupeMaterials, sharedMaterial } from './materials.js'

const MAX_TEXT = 20_000
const NOTIFY_COORDINATOR = new Set(['review_ready', 'failed', 'done', 'blocked'])
/** Self-set wakes (schedule_wake): how soon, how far, how many waiting, how many fired in a day. */
export const WAKE_MIN_MS = 2 * 60_000
const WAKE_MAX_MS = 30 * 24 * 3600_000
const WAKE_PENDING = 3
const WAKE_DAILY = 12
/** Project notes (memory_note): how many subjects, how long one write and one note may be. */
export const NOTE_LIMITS = { subjects: 40, write: 2000, note: 4000 }
const MAX_OPEN_CARDS = 6
const DAILY_CARDS = 3
/** Earlier owner messages whose pictures/files may be carried into a task opened from the current turn. */
const CONTEXT_MEDIA_MESSAGES_MAX = 8
import { DISPATCH_MODES, readOnlyMode as readMode, dispatchIntent } from './dispatch-intent.js'
import { isReadOnlyEnvelope } from './workspace-lease.js'
import { TEAM_POLICIES, TEAM_REQUESTS, taskComplexity, decideTeam } from './team-policy.js'
function dispatchMode(mode) {
  if (!DISPATCH_MODES.includes(mode)) throw new Error('mode 必须是 ' + DISPATCH_MODES.join('、'))
  return mode
}

function dispatchList(values, field) {
  if (values === undefined) return []
  if (!Array.isArray(values) || values.length > 16) throw new Error(`${field} 必须为数组，最多 16 项`)
  return [...new Set(values.map(value => text(plain(value), field, 500).trim()))]
}

// Role and destination are part of the operation. An unanchored call can only be deduplicated
// with a stable call id, never against an unrelated future task that happens to have the same title.
function dispatchKey(cited, agentId, callId, operation) {
  if (!cited.length && !callId) return undefined
  const source = cited.length ? cited.map(c => c.id).sort() : [agentId, callId]
  return createHash('sha256').update(JSON.stringify([source, operation])).digest('hex')
}

function dispatchReceipt(event, repeated = false) {
  return { cited: event.cited.length, materials: event.materials.length, ...event.dispatchCounts, repeated }
}

/** Words that point back to a screenshot or document sent earlier, possibly before the last task was opened. */
const CONTEXT_MEDIA_CUE = /截图|截屏|图片|图像|照片|原图|配图|示意图|这张图|那张图|这个图|那个图|图里|图中|图上|按图|照图|看图|由图|刚才(?:的|那[份个张])?(?:文件|文档|表格|附件)|(?:文件|文档|表格|附件)里|screenshot|screenshots|photo|image|images|attached file|attachment/i
/** A thread in one of these states waits for nothing: its open decisions are moot. */
const RETIRES_DECISIONS = { review_ready: '线程已交付待验收', done: '线程已完成', failed: '线程已失败' }
/** Card kinds that describe a moment (what to do next, what is stuck) and go stale when it passes; recaps and captures stay. */
const STALE_KINDS = new Set(['next_step', 'reminder', 'open_loop'])
/** Sources with actual authored content or a user choice; bare status bookkeeping cannot establish a fact. */
const FACT_EVIDENCE = new Set(['project.created', 'project.configured', 'message.posted', 'thread.opened', 'decision.answered', 'relay.sent', 'workspace.ready', 'memory.fact.added'])
/**
 * bug ㉒ (cloud-run-14 #390): a chat line that speaks only to Mira but accepts or closes a thread must still reach the coordinator.
 * r20 (cloud-run-17 #335): 「…那个拍板作废了」 is a note about something that already happened, not a request — 作废 / 停掉 / 取消 dropped.
 * r22 (cloud-run-19 #401 「都关单了…别重复已经关掉的」, #416 「未收尾里那条…我要点头啥？」): bare keywords matched questions and
 * descriptions too. Only the shapes a user says when accepting or closing count now: 「这张我收了」「把卡片关掉」「验收过了」
 * 「置 done」「算了，归档吧」「先不做了」 — not 「已经关掉的」「都关单了」「未收尾」「待验收」.
 */
const CLOSING_ASKS = [
  /(?<![未没别不])收了(?!的)/,
  /(?<![未没别不待等要])验收(?:通过|过了|了)(?!的)/, /已验收|验过了/,
  /(?<![别不])把(?:(?!已经|都|早就|刚)[^，。！？!?]){0,8}?关(?:掉|了|单)(?!的)/, /关(?:掉|单|了)吧/, /(?:这张|那张|这条|那条|这个|那个|卡片)[^，。！？!?]{0,4}?关(?:掉|了|单)(?!的)/,
  /(?:置|设|改|标记?)\s*(?:为|成)?\s*done/i,
  /归档吧/,
  /收尾吧|可以收尾了/,
]
// r30 (cloud-run-27 #536): 「@Mira 翻页插卡那三个取舍先不做了，…把那条清掉」 gave up a row in Mira's memory, not a thread, yet
// 「先不做了」 woke the coordinator, who had nothing to add but 「这件事归 Mira 记，她已被点名」 (#539). Giving something up is his
// business only when it is a thread: the line has to name one (a thread's title, or 「线程」 itself); 「归档吧」 always is.
const DROP_ASKS = [/(?<![别不])(?:先不做了|不做了)/, /(?<![别不])算了(?:[，,。！!]|$)/]
const flat = s => String(s ?? '').replace(/\s+/g, '')
const asksToClose = text => CLOSING_ASKS.some(re => re.test(text))
const asksToDrop = (project, text) => DROP_ASKS.some(re => re.test(text))
  && (/线程/.test(text) || [...project.threads.values()].some(t => flat(t.title).length >= 4 && flat(text).includes(flat(t.title))))

const ACTION_LABEL = {
  open_thread: { label: '打开线程', tier: 'safe-read' },
  reply: { label: '回一句', tier: 'local-write' },
  save_memory: { label: '记下来', tier: 'local-write' },
  copy_text: { label: '复制', tier: 'safe-read' },
}

/**
 * v4: the text of a DSH assistant message that ends a turn, i.e. one with no tool call. Text that comes with a tool call
 * is the model thinking aloud on its way; reasoning is never shown. Empty when there is nothing to record.
 */
export function finalText(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  if (content.some(block => block?.type === 'tool-call')) return ''
  return content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text.trim()).filter(Boolean).join('\n')
}

/** Tool names that write rather than read; their paths are the task's output, not its input. */
const WRITE_TOOL = /write|edit|create|patch|delete|remove|move|rename|publish|upload/i

/**
 * The file paths a DSH assistant message's tool calls read or searched, for the task board's 输入. Only explicit path
 * arguments count; a shell command line is not parsed.
 */
export function toolPaths(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  const out = []
  for (const block of content) {
    if (block?.type !== 'tool-call') continue
    const name = String(block.toolName ?? block.name ?? '')
    if (WRITE_TOOL.test(name)) continue
    let args = block.args ?? block.input ?? block.arguments ?? {}
    if (typeof args === 'string') { try { args = JSON.parse(args) } catch { args = {} } }
    if (!args || typeof args !== 'object') continue
    for (const key of ['path', 'file_path', 'filePath', 'file', 'filename']) if (typeof args[key] === 'string' && args[key].trim()) out.push(args[key].trim())
    if (Array.isArray(args.paths)) for (const path of args.paths) if (typeof path === 'string' && path.trim()) out.push(path.trim())
  }
  return [...new Set(out)].filter(path => path.length <= 300)
}

function text(value, field, max = MAX_TEXT) {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${field} 不能为空`)
  if (value.length > max) throw new Error(`${field} 太长（上限 ${max} 字）`)
  return value
}

/** What the owner typed natively, or '' when the message is only pictures and files. */
function nativeText(body, media) {
  if (typeof body === 'string' && body.length > MAX_TEXT) throw new Error(`消息太长（上限 ${MAX_TEXT} 字）`)
  if ((body === undefined || body === '') && !media?.length) throw new Error('消息不能为空')
  return typeof body === 'string' ? body : ''
}

function seqList(value, field) {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error(`${field} 要是数字数组`)
  const clean = [...new Set(value.map(Number).filter(n => Number.isInteger(n) && n > 0))]
  if (clean.length > 12) throw new Error(`${field} 最多 12 条`)
  return clean
}

/** A model sometimes copies the platform's escaping back (`Q&amp;A`). The owner reads these fields as plain text. */
const plain = value => typeof value === 'string' ? value.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&') : value

/** The real path one workspace-relative name resolves to, or null when it leaves the root or no longer exists. */
function insideWorkspace(root, name) {
  let target
  try { target = realpathSync(resolve(root, name)) } catch { return null }
  const rel = relative(root, target), folded = process.platform === 'win32' ? rel.toLowerCase() : rel
  if (isAbsolute(folded) || folded === '..' || folded.startsWith('..' + sep)) return null
  return target
}
const isFile = path => { try { return statSync(path).isFile() } catch { return false } }
const isDirectory = path => { try { return statSync(path).isDirectory() } catch { return false } }
/** The folder part of a workspace path, using either separator; '' for a name at the root. */
const parentOf = name => { const cut = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')); return cut < 0 ? '' : name.slice(0, cut) }

export class Actions {
  /**
   * @param {import('./store.js').ProjectStore} store
   * @param {import('./driver.js').Driver} driver
   */
  constructor(store, driver, { files, reveal, workspace } = {}) {
    this.store = store
    this.driver = driver
    this.files = files
    this.reveal = reveal
    // The task work folder a delivered version can be shown from; the page never names one.
    this.workspace = workspace ?? ((project, thread) => thread?.workspace?.cwd ?? project.cwd ?? null)
    this.workspaces = new ThreadWorkspaces(store)
  }

  commit(projectId, event, reason) {
    const committed = this.store.append(projectId, event)
    this.driver.deliver(committed, reason)
    return committed
  }

  /** Commit related records in one durable batch, then wake recipients only after the whole batch exists. */
  commitBatch(projectId, events) {
    if (events.length === 0) return []
    const committed = typeof this.store.appendBatch === 'function'
      ? this.store.appendBatch(projectId, events)
      : events.map(event => this.store.append(projectId, event))
    for (const event of committed) {
      const reason = event.type === 'thread.opened' ? 'spawn'
        : event.type === 'relay.sent' ? 'relay'
        : event.type === 'thread.updated' || event.type === 'thread.reopened' ? 'thread_state'
        : event.type === 'message.posted' ? (event.mentions?.length ? 'mention' : 'message') : undefined
      // Events addressed to nobody and without a digest have no wake to perform (a chat thread card, for example).
      if (reason !== undefined && ((event.to?.length ?? 0) > 0 || event.digest === true)) this.driver.deliver(event, reason)
    }
    return committed
  }

  /** The author's display name at the moment of dispatch, frozen into the citation. */
  authorName(project, author, via) {
    if (via === 'personal') return '个人助理'
    if (author?.kind === 'human') return '用户'
    if (author?.kind === 'system') return '系统'
    return project.members.find(m => m.id === author?.id)?.name ?? author?.id ?? '未知'
  }

  /**
   * A frozen copy of one message: the owner's words plus the exact materials that came with them. A citation is a
   * snapshot, so editing or deleting the message later cannot change what a task was opened from (dogfood 2026-12-03:
   * the relayed words drifted when the message was edited, and citing a deleted one silently cited nothing).
   */
  citationOf(project, message) {
    if (message === undefined) return null
    const attachments = (message.attachments ?? []).map(item => ({ fileId: item.fileId, path: item.path, revision: item.revision }))
    const media = (message.media ?? []).map(item => ({ ...item }))
    return {
      id: message.id,
      seq: message.seq,
      at: message.at,
      author: { kind: message.author?.kind, id: message.author?.id },
      from: this.authorName(project, message.author, message.via),
      trust: message.trust,
      text: message.typed ?? message.text,
      threadId: message.threadId,
      // The personal assistant's own aside travels with the words it explains, outside the owner's instruction.
      ...(message.handoff ? { handoff: structuredClone(message.handoff) } : {}),
      ...(message.via ? { via: message.via } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(media.length ? { media } : {}),
    }
  }

  /** Only this session’s claim or the actual wake batch may supply an implicit source. */
  dispatchTurn(project, key, agentId) {
    if (agentId === undefined) return []
    const current = this.driver.currentOwnerMessage?.(agentId)
    if (current?.projectId === project.id) {
      const threadId = key.startsWith('w:') ? key.slice(2) : null
      const message = project.messages.get(current.messageId) ?? this.nativeMessage(project, threadId, current.messageId)
      if (!message || message.threadId !== threadId || !this.isPrincipal(message)) return [null]
      return [message]
    }
    const turn = this.driver.turnOf?.(agentId)
    if (!Array.isArray(turn?.ownerWords) || (turn.projectId && turn.projectId !== project.id) || (turn.key && turn.key !== key)) return []
    const threadId = key.startsWith('w:') ? key.slice(2) : null
    const words = turn.ownerWords.map(id => project.messages.get(id)).filter(Boolean)
    if (words.length !== turn.ownerWords.length || words.some(message => !this.isPrincipal(message) || message.threadId !== threadId)) return [null]
    return words
  }

  isPrincipal(message) {
    return message?.author?.kind === 'human' && message.author.id === 'owner' && message.trust === 'principal' && !message.removed
  }

  /** Validate before provisioning an executor or reopening anything. Keep the latest wake words on overflow. */
  citations(project, ids, { agentId, key = COORDINATOR, computer } = {}) {
    if (ids !== undefined && (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !id.trim()))) throw new Error('cite_message_ids 要填用户原话的消息 id 数组')
    const turn = this.dispatchTurn(project, key, agentId)
    const latest = turn.at(-1)
    if ((!latest && ids?.includes('latest')) || (latest === null && ids === undefined)) {
      throw new Error('这一轮里没有用户消息可供引用：「latest」只能指本轮已接收的原话。请核对收件箱的消息 id；不要猜最近的消息。')
    }
    const wanted = ids === undefined ? turn.map(m => m.id) : ids.map(id => id === 'latest' ? latest.id : id)
    const resolved = []
    let missing = 0
    for (const id of new Set(wanted)) {
      const message = project.messages.get(id)
      if (!message) { missing++; continue }
      if (!this.isPrincipal(message)) throw new Error((computer ? '用户没有在引用的原话里点名授权这台电脑。' : '') + '只能引用用户原话，助理、系统或其他资料不能作为用户指令')
      if (latest && message.seq > latest.seq) throw new Error('这条消息晚于本轮原话，不能提前派单，请等下一轮处理')
      resolved.push(message)
    }
    const kept = ids === undefined ? resolved.slice(-8) : resolved.slice(0, 8)
    const cited = kept.map(message => this.citationOf(project, message))
    const anchor = kept.reduce((last, m) => !last || m.seq > last.seq ? m : last, null)
    return { cited, anchor, cutoffSeq: anchor?.seq ?? latest?.seq ?? project.seq, missing,
      omitted: resolved.length - cited.length, automatic: ids === undefined, current: latest?.id === anchor?.id }
  }

  /** Recover only owner media near this main-chat anchor. Dispatch is by source, not by event time:
   * A can open after a later screenshot B queued. Consuming A must neither include nor consume B.
   * Multiple tasks from the same anchor deliberately share context. A withdrawn relay consumes nothing. */
  contextMaterials(project, { anchor, cited, current }) {
    if (!anchor || anchor.threadId !== null || anchor.handoff) return []
    const cue = anchor.typed ?? anchor.text ?? ''
    const recall = CONTEXT_MEDIA_CUE.test(cue) && /刚才|上次|之前|前面|刚发|那[份个张种]|原来|先前|previous|earlier|last /i.test(cue)
    if (/无关|不要带|不用[图附]|不看[图附]|不需要[图附]|另一个不相关/.test(cue)) return []
    const skip = new Set(cited.map(item => item.id))
    const consumed = new Set()
    let boundary = 0
    for (let i = project.events.length - 1; i >= 0; i--) {
      const event = project.events[i]
      if (event.removed) continue
      if (event.type === 'message.posted' && event.to?.some(key => key.startsWith('w:'))) skip.add(event.messageId)
      if (event.type !== 'thread.opened' && !(event.type === 'relay.sent' && event.toThreadId)) continue
      const sources = event.cited ?? []
      const seq = Math.max(0, ...sources.map(item => item.seq))
      if (seq === anchor.seq) continue
      if (seq < anchor.seq) boundary = Math.max(boundary, seq)
      for (const item of sources) consumed.add(item.id)
      for (const material of event.materials ?? []) consumed.add(material.messageId)
    }
    const pending = [], earlier = []
    let scanned = 0
    for (let i = project.chat.length - 1; i >= 0; i--) {
      const message = project.messages.get(project.chat[i])
      if (!this.isPrincipal(message) || message.seq >= anchor.seq || message.threadId !== null) continue
      if (++scanned > 24 || anchor.at - message.at > (recall ? 24 : 1) * 3600_000) break
      if (message.handoff || skip.has(message.id) || !(message.media?.length || message.attachments?.length)) continue
      if (message.seq > boundary && !consumed.has(message.id)) pending.push(message)
      else if (recall && !earlier.length) earlier.push(message)
    }
    return pending.length ? pending : earlier
  }

  dispatchMaterials(project, sources, includeContext) {
    const direct = this.materialsOf(project, sources.cited)
    const messages = includeContext && sources.cited.length > 0 ? this.contextMaterials(project, sources) : []
    const context = messages.slice(0, CONTEXT_MEDIA_MESSAGES_MAX).map(m => this.citationOf(project, m))
    const all = dedupeMaterials([...direct, ...this.materialsOf(project, context)], Infinity)
    const materials = dedupeMaterials(all)
    const extra = materials.slice(direct.length)
    return { materials, contextSourceIds: [...new Set(extra.map(m => m.messageId))],
      counts: { context: extra.length, omittedContext: messages.length - context.length, omittedMaterials: all.length - materials.length } }
  }

  /** The project file version a message pinned when it was sent. */
  fileVersion(project, item) {
    // Legacy attachments without a revision were pinned to revision 1; never resolve them to a newer version.
    const revision = Number.isSafeInteger(item?.revision) && item.revision > 0 ? item.revision : 1
    const file = [...(project.files?.values() ?? [])].find(entry => entry.id === item.fileId)
    return file?.versions?.find(version => version.revision === revision)
  }

  /** Every material the cited words carried, pinned to the version that was current when the task opened. */
  materialsOf(project, citations) {
    const list = []
    for (const citation of citations) {
      for (const media of citation.media ?? []) list.push({ ...media, messageId: citation.id })
      for (const item of citation.attachments ?? []) {
        const version = this.fileVersion(project, item)
        const material = sharedMaterial({ fileId: item.fileId, path: item.path, revision: item.revision,
          mime: version?.mime, size: version?.size }, citation.id)
        if (material !== null) list.push(material)
      }
    }
    return dedupeMaterials(list, Infinity)
  }

  // ------------------------------------------------------------- owner

  createProject({ name, instructions, cwd, workspaceMode = 'auto', gitlab: gitlabConfig, members }) {
    const raw = typeof cwd === 'string' && cwd.trim() ? cwd.trim() : undefined
    const folder = raw === '~' || raw?.startsWith('~/') ? join(homedir(), raw.slice(1)) : raw
    if (folder !== undefined && !(isAbsolute(folder) && statSync(folder, { throwIfNoEntry: false })?.isDirectory())) {
      throw new Error('项目目录要填 DSH 所在电脑上一个已存在文件夹的绝对路径')
    }
    if (workspaceMode === 'worktree' && folder === undefined) throw new Error('这个项目没有绑定目录，任务只能共用项目目录')
    const workspace = workspaceAt(folder, workspaceMode)
    const gitlab = normalizeGitlab(gitlabConfig)
    if (gitlab && workspace.mode !== 'worktree') throw new Error('GitLab 交付需要独立 worktree，请选择已有提交的 Git 项目')
    const event = this.store.createProject({
      name: text(name, '项目名', 80),
      instructions: typeof instructions === 'string' ? instructions.slice(0, MAX_TEXT) : '',
      cwd: folder,
      workspace,
      gitlab,
      ...(members ? { members } : {}),
    })
    return { projectId: event.projectId }
  }

  /**
   * The project's executor, made the first time a task needs it. One per project: the owner sees the model doing the
   * work, not a role. No config revision, so running sessions keep running. A removed executor stays removed; a new one
   * takes its place under a fresh id.
   */
  executorOf(project) {
    const live = project.members.find(m => m.kind === 'assistant' && m.role === 'worker' && m.active !== false && (m.id === EXECUTOR_ID || m.id.startsWith(EXECUTOR_ID + '_')))
    if (live) return live
    const taken = new Set(project.members.map(m => m.id))
    const id = taken.has(EXECUTOR_ID) ? `${EXECUTOR_ID}_${randomBytes(4).toString('hex')}` : EXECUTOR_ID
    const names = new Set(project.members.filter(m => m.active !== false).map(m => m.name))
    // A new executor starts on what the project assistant runs: after a one-switch model change, the next task must not
    // fall back to DSH's default (which may be a plan that ran out). Only a catalog-verified pick is inherited: a model
    // that has since left DSH must not become the first step of every new task. Unknown catalog means no inheritance.
    const source = project.members.find(m => m.id === COORDINATOR && m.active !== false)?.modelSelection ?? null
    let inherited = null
    if (source && this.driver.catalog) {
      try { inherited = pickModel(this.driver.catalog, source) } catch { inherited = null }
    }
    const member = { ...EXECUTOR_MEMBER, id, name: names.has(EXECUTOR_MEMBER.name) ? '默认执行者' : EXECUTOR_MEMBER.name, ...(inherited ? { modelSelection: inherited } : {}) }
    this.store.append(project.id, { type: 'member.added', member, by: { kind: 'system' } })
    return project.members.find(m => m.id === id)
  }

  async configureProject({ projectId, expectedRevision, name, instructions, members: input, workspaceMode, gitlab: gitlabConfig, teamPolicy: teamPolicyInput }) {
    const project = this.store.get(projectId)
    const checkRevision = () => {
      if (!Number.isInteger(expectedRevision) || expectedRevision !== (project.configRevision ?? 0)) throw new Error('项目配置已变化，请刷新设置后再保存')
    }
    checkRevision()
    const title = text(name, '项目名', 80).trim()
    if (typeof instructions !== 'string' || instructions.length > MAX_TEXT) throw new Error('项目说明最多 20000 字')
    const members = normalizeMembers(input, project.members)
    // A member run by Claude Code / Codex ignores this field; an old pick left behind must not block saving the project.
    // Only a changed selection is validated. An unchanged selection whose model/provider was removed from DSH is kept
    // as it was, so the owner can still save a name, persona or another member and then replace that stale pick; if the
    // owner does change it, the normal pickModel error says exactly what is unavailable.
    const previous = new Map(project.members.map(m => [m.id, m]))
    const selected = members
      .filter(m => m.active !== false && m.modelSelection && (m.runtimeSelection?.provider ?? 'dsh') === 'dsh')
      .filter(m => {
        const before = previous.get(m.id)
        // Switching an external executor back to DSH activates the model field it ignored until now; validate it even
        // when the stored selection itself did not change.
        const wasRunner = before?.runtimeSelection?.provider ?? 'dsh'
        const nowRunner = m.runtimeSelection?.provider ?? 'dsh'
        return wasRunner !== nowRunner || !sameModelSelection(before?.modelSelection ?? null, m.modelSelection)
      })
      .map(m => m.modelSelection)
    if (selected.length) {
      const catalog = await this.driver.modelCatalog()
      // Validates the model and, when one is named, that this model really offers that effort.
      for (const route of selected) pickModel(catalog, route)
    }
    checkRevision()
    const removed = project.members.filter(m => m.active !== false && !members.some(next => next.id === m.id && next.active !== false))
    for (const member of removed) {
      const threads = [...project.threads.values()].filter(t => t.assignee === member.id)
      if (threads.some(t => !t.resolved && t.state !== 'done')) throw new Error(`${member.name} 还有未完成线程，请先完成或归档`)
      if (threads.some(t => this.driver.status(project.id, workerKey(t.id)) !== 'idle' || this.store.unread(project, workerKey(t.id)).length)) throw new Error(`${member.name} 还有运行、排队或未读消息，请等处理结束`)
    }
    const keys = [...project.threads.values()].filter(t => !t.resolved && t.state !== 'done').map(t => workerKey(t.id))
    // What each new task gets is configuration too, but neither setting retargets a task already open: it keeps its
    // thread.workspace and its MR record, and its acceptance still lands that worktree.
    let workspace = project.workspace ?? { mode: 'shared' }
    if (workspaceMode !== undefined) {
      if (!project.cwd && workspaceMode !== 'shared') throw new Error('这个项目没有绑定目录，新任务只能共用项目目录')
      workspace = workspaceAt(project.cwd, workspaceMode)
    }
    let gitlab = project.gitlab ?? null
    if (gitlabConfig !== undefined) gitlab = normalizeGitlab(gitlabConfig)
    // How new tasks of this project start on 智能体团队协作. Omitted keeps the stored value, so a page that changed only a
    // name cannot roll back a policy changed meanwhile; an unknown value is refused instead of guessed.
    let teamPolicy = project.teamPolicy ?? 'auto'
    if (teamPolicyInput !== undefined) {
      if (!TEAM_POLICIES.includes(teamPolicyInput)) throw new Error('团队协作策略只能是跟随、自动、总是开启或总是关闭')
      teamPolicy = teamPolicyInput
    }
    if (gitlab && workspace.mode !== 'worktree') throw new Error('GitLab 交付需要独立 worktree，请选择「每个任务用自己的工作副本」')
    const currentWorkspace = project.workspace ?? { mode: 'shared' }
    const next = {}
    // Only write what changed; comparing the whole value also refreshes the shared-folder explanation when it no longer holds.
    if (JSON.stringify(workspace) !== JSON.stringify(currentWorkspace)) next.workspace = workspace
    if (JSON.stringify(gitlab) !== JSON.stringify(project.gitlab ?? null)) next.gitlab = gitlab
    if (teamPolicy !== (project.teamPolicy ?? 'auto')) next.teamPolicy = teamPolicy
    const event = this.commit(project.id, { type: 'project.configured', name: title, instructions, members, ...next, by: { kind: 'human', id: 'owner' }, to: ['coordinator', MIRA, ...keys] }, 'configuration')
    return { ok: true, configRevision: event.seq }
  }

  // ------------------------------------------------------------- v4 harness: who executes a task, and who is driving

  /** A task of an ordinary project (not the personal assistant's own), with its inbox key. */
  ownedTask(projectId, threadId) {
    const project = this.store.projects.get(projectId)
    const thread = project?.hub ? undefined : project?.threads.get(threadId)
    if (thread === undefined) throw new Error('没有这个任务')
    return { project, thread, key: workerKey(threadId), open: !thread.resolved && thread.state !== 'done' }
  }

  /** The executor a task's next round goes to: its own choice, else its member's default, else DSH. */
  runnerOf(project, key) {
    return this.driver.external?.provider(project, key) ?? 'dsh'
  }

  /**
   * What happened in a task after event `sinceSeq` and commit `sinceHead`: counted from the event log and from Git,
   * so the next one to hold the task is told facts, not a summary a model wrote.
   */
  handoffFacts(project, thread, sinceSeq, sinceHead) {
    const key = workerKey(thread.id)
    const later = project.events.filter(e => e.seq > sinceSeq)
    const posted = later.filter(e => e.type === 'message.posted' && e.threadId === thread.id)
    const directory = thread.workspace?.cwd ?? project.cwd
    return {
      sinceSeq,
      messages: posted.length,
      ownerMessages: posted.filter(e => e.author?.kind === 'human').length,
      turns: later.filter(e => e.type === 'turn.ended' && e.key === key).length,
      workspace: directory ? workspaceChanges(directory, sinceHead) : null,
    }
  }

  /**
   * Where the task's own workspace still holds exactly a delivered version, so DSH's document preview can read it
   * with that Session's file authorization instead of a copy.
   */
  async nativePreview({ projectId, threadId, fileId, revision } = {}) {
    const project = this.store.get(projectId), thread = project.threads.get(threadId)
    if (!thread) throw new Error('任务不存在')
    const binding = project.sessions.get(workerKey(thread.id))
    if (!binding?.sessionId || (binding.runtime ?? 'dsh') !== 'dsh') throw new Error('这个任务没有可用的 DSH 会话')
    if (!this.files) throw new Error('项目文件服务尚未就绪')
    const file = this.files.metadata(projectId, { file_id: fileId, ...(revision ? { revision: Number(revision) } : {}) })
    const path = await this.files.nativeSource(projectId, workerKey(thread.id), file)
    if (!path) throw new Error('工作区里没有与这版交付一致的文件，先下载再打开')
    return { sessionId: binding.sessionId, path }
  }

  /**
   * Where one delivered version can be shown in this machine's file manager. The page asks with ids only: the host
   * picks the path from the project's own records and keeps it inside the task's bound workspace — the exact copy
   * when it still holds those bytes, else the folder its path names, else the task's work folder. `kind` tells the
   * page which of the three answered, so it can say so when the exact file is not on this machine.
   */
  async revealFile({ projectId, threadId, fileId, revision } = {}) {
    const project = this.store.get(projectId)
    // A delivered file names its task; a file on the project's shared page does not, and the project folder answers.
    const thread = threadId ? project.threads.get(threadId) : undefined
    if (threadId && !thread) throw new Error('任务不存在')
    if (!this.files) throw new Error('项目文件服务尚未就绪')
    if (!this.reveal?.available?.()) throw new Error('当前环境打不开文件夹，先下载文件')
    const version = this.files.metadata(projectId, { file_id: fileId, ...(revision ? { revision: Number(revision) } : {}) })
    const rootPath = this.workspace(project, thread)
    let root
    try { root = realpathSync(rootPath) } catch { root = null }
    if (!root || !isDirectory(root)) throw new Error('它所在的文件夹不在本机（可能在远程或容器里），先下载文件')
    const source = await this.files.nativeSource(projectId, thread ? workerKey(thread.id) : 'owner', version)
    const exact = source ? insideWorkspace(root, source) : null
    if (exact && isFile(exact)) {
      await this.reveal.open(exact, { select: true })
      return { path: exact, kind: 'file', selected: true }
    }
    // This version came from a shared copy, or the workspace copy moved on: open the folder its path names — the
    // published-from folder first, then the folder the shared path mirrors — and the work folder when neither is here.
    for (const name of new Set([parentOf(version.sourcePath ?? ''), parentOf(version.path)].filter(Boolean))) {
      const folder = insideWorkspace(root, name)
      if (!folder || folder === root || !isDirectory(folder)) continue
      await this.reveal.open(folder)
      return { path: folder, kind: 'folder', selected: false }
    }
    await this.reveal.open(root)
    return { path: root, kind: 'workspace', selected: false }
  }

  /**
   * Change who executes one task: DSH, Claude Code or Codex. Unlike a member's default this is no project
   * configuration: no revision changes, no other task is woken, and a turn that is running finishes with the
   * executor it started with; the next round goes to the new one.
   */
  setTaskRunner({ projectId, threadId, provider }) {
    const { project, thread, key, open } = this.ownedTask(projectId, threadId)
    if (!Object.hasOwn(RUNTIME_LABELS, provider)) throw new Error('执行者只能是 DSH，或这台机器上装了的 Claude Code、Codex、Kimi Code 这类编程助手')
    const from = this.runnerOf(project, key)
    if (provider === from) return { ok: true, unchanged: true, runner: from }
    if (provider !== 'dsh') {
      if (isReadOnlyEnvelope(thread.envelope)) throw new Error('这是只读任务，外部执行者拥有原生文件与命令能力，无法保证只读；请在任务里允许修改工作区或保持 DSH 执行')
      if (!this.driver.external) throw new Error('当前环境未开启外部执行')
      const place = placeOf(project, key)
      if (place !== null) {
        const record = this.driver.computers?.get(place)
        if (!this.driver.computers?.info(place)?.executors[provider]) throw new Error(`「${record?.name ?? '那台电脑'}」上没有 ${RUNTIME_LABELS[provider]}`)
      } else if (!this.driver.external.available()[provider]) throw new Error(`这台机器没装 ${RUNTIME_LABELS[provider]}`)
    }
    // The incoming executor is told what happened since it last had this task; one that never had it, since the task began.
    const last = project.events.findLast(e => e.type === 'thread.runner' && e.threadId === threadId && e.from === provider)
    const facts = this.handoffFacts(project, thread, last?.seq ?? 0, last ? last.facts?.workspace?.head ?? null : thread.workspace?.baseCommit ?? null)
    const running = this.driver.status(projectId, key) === 'running'
    this.commit(projectId, { type: 'thread.runner', threadId, provider, from, facts, by: { kind: 'human', id: 'owner' }, to: open ? [key] : [] }, 'handoff')
    return { ok: true, runner: provider, from, running }
  }

  /**
   * Pick the model one task runs on when DSH executes it; `model: "default"` goes back to the member's model.
   * No wake: DSH reads the selection before every step, so a running round switches on its next step.
   */
  /** Record the files a task's session read (new ones only), so the task board can show its inputs. */
  noteInputs({ projectId, threadId, paths }) {
    const thread = this.store.get(projectId)?.threads.get(threadId)
    if (thread === undefined) return
    const seen = new Set(thread.inputs ?? [])
    const fresh = [...new Set(paths ?? [])].filter(path => typeof path === 'string' && path && !seen.has(path)).slice(0, Math.max(0, THREAD_INPUTS_MAX - seen.size))
    if (fresh.length) this.store.append(projectId, { type: 'thread.read', threadId, paths: fresh })
  }

  /**
   * DSH's 智能体团队协作 for one task, overriding its executor's setting. null goes back to following the executor.
   * No wake: a Session already running picks it up on its next step, like a model change.
   */
  async setTaskTeam({ projectId, threadId, enabled }) {
    const { project, thread, key } = this.ownedTask(projectId, threadId)
    if (enabled !== null && typeof enabled !== 'boolean') throw new Error('智能体团队协作只能是开启、关闭或跟随执行者')
    if (this.driver.teamAvailable && this.driver.teamAvailable() !== true) throw new Error('当前 DSH 没有开启智能体团队协作的服务，无法设置')
    // An outside runner has no DSH Session to switch, so a new pick would never apply. Clearing back to following the
    // executor stays allowed: a pick left behind when the task changed hands must not be stuck on with no way out.
    if (enabled !== null && this.runnerOf(project, key) !== 'dsh') throw new Error('这个任务由外部执行器运行，没有可切换的 DSH 会话；要开关智能体团队协作，先把执行方式改回 DSH')
    const before = thread.teamEnabled ?? null
    if (before === enabled) return { ok: true, unchanged: true, teamEnabled: before }
    this.store.append(projectId, { type: 'thread.team', threadId, enabled, by: { kind: 'human', id: 'owner' } })
    return { ok: true, teamEnabled: enabled }
  }
  async setTaskModel({ projectId, threadId, provider, model, reasoningEffort }) {
    const { thread } = this.ownedTask(projectId, threadId)
    let selection = null
    if (model !== 'default') {
      if (typeof provider !== 'string' || typeof model !== 'string' || !provider || !model) throw new Error('要选一个模型')
      const catalog = await this.driver.modelCatalog()
      // The action always states an effort: null means "the model's own default". The page sends it explicitly;
      // an older caller that omits it gets the same default rather than a stale effort from the previous model.
      selection = pickModel(catalog, { provider, model, reasoningEffort: reasoningEffort ?? null })
    }
    const before = thread.modelSelection ?? null
    if (sameModelSelection(before, selection)) return { ok: true, unchanged: true, modelSelection: before }
    this.store.append(projectId, { type: 'thread.model', threadId, modelSelection: selection, by: { kind: 'human', id: 'owner' } })
    return { ok: true, modelSelection: selection }
  }

  /**
   * Pick the model one task's outside runner uses, from that runner's menu; `model: "default"` goes back to the configured
   * one. Kept per runner, so switching runners keeps each one's pick. No wake: the runner's next round opens on it.
   */
  setTaskRunnerModel({ projectId, threadId, runner, model }) {
    const { project, thread, key } = this.ownedTask(projectId, threadId)
    if (!EXTERNAL_PROVIDERS.includes(runner)) throw new Error('这里只给外部执行者选模型')
    // The same runner on another computer is another installation with its own models, so its pick is kept apart.
    const place = placeOf(project, key), slot = runnerSlot(runner, place)
    let value = null
    if (model !== 'default') {
      const menu = this.driver.external?.modelMenu?.(runner, place)
      if (typeof model !== 'string' || !menu?.choices.some(choice => choice.id === model)) throw new Error(`${RUNTIME_LABELS[runner]} 没有这个模型：${model}`)
      value = model
    }
    if ((thread.runnerModels?.[slot] ?? null) === value) return { ok: true, unchanged: true, runner, model: value }
    this.store.append(projectId, { type: 'thread.runner_model', threadId, runner: slot, model: value, by: { kind: 'human', id: 'owner' } })
    // A switch of executor was just made and has not gone out yet: give the owner time for this choice too.
    this.driver.settle?.(projectId, key)
    return { ok: true, runner, model: value }
  }

  // ------------------------------------------------------------- v4 computers: where a task runs (computers.js)

  computersOnly() {
    if (!this.driver.computers) throw new Error('当前环境没有开启电脑')
    return this.driver.computers
  }

  /**
   * Which computer one task runs on: null is this machine. No wake: its next round goes there. A task that was waiting for
   * another computer is looked at again.
   */
  setTaskComputer({ projectId, threadId, computerId }) {
    const { project, thread, key } = this.ownedTask(projectId, threadId), computers = this.computersOnly()
    const next = typeof computerId === 'string' && computerId ? computers.owned(computerId).id : null
    if (thread.computer !== undefined && thread.computer === next) return { ok: true, unchanged: true, computerId: next }
    const from = placeOf(project, key)
    this.store.append(projectId, { type: 'thread.computer', threadId, computerId: next, from, by: { kind: 'human', id: 'owner' } })
    if (this.store.unread(project, key).length) this.driver.schedule(projectId, key, 'handoff')
    return { ok: true, computerId: next }
  }

  /** Whether a project may use a computer, and which of that computer's folders it works in (null: its own folder there). */
  setProjectComputer({ projectId, computerId, use, folderId }) {
    const project = this.store.get(projectId), computers = this.computersOnly()
    if (project.hub) throw new Error('没有这个项目')
    const record = computers.owned(computerId)
    if (use === false) {
      if (project.defaultComputer === computerId) this.store.append(projectId, { type: 'project.computer.default', computerId: null, by: { kind: 'human', id: 'owner' } })
      if (project.computers.has(computerId)) this.store.append(projectId, { type: 'project.computer', computerId, use: false, by: { kind: 'human', id: 'owner' } })
      return { ok: true }
    }
    const folder = typeof folderId === 'string' && folderId ? folderId : null
    if (folder !== null && !computers.info(computerId)?.folders.some(f => f.id === folder)) throw new Error(`「${record.name}」上没有这个文件夹`)
    const before = project.computers.get(computerId)
    if (before && before.folderId === folder) return { ok: true, unchanged: true }
    this.store.append(projectId, { type: 'project.computer', computerId, use: true, folderId: folder, by: { kind: 'human', id: 'owner' } })
    return { ok: true }
  }

  /** The computer a project's new tasks run on; null is this machine. Choosing one also opens it to the project. */
  setProjectDefaultComputer({ projectId, computerId }) {
    const project = this.store.get(projectId), computers = this.computersOnly()
    if (project.hub) throw new Error('没有这个项目')
    const next = typeof computerId === 'string' && computerId ? computers.owned(computerId).id : null
    if (next !== null && !project.computers.has(next)) this.setProjectComputer({ projectId, computerId: next, use: true })
    if ((project.defaultComputer ?? null) !== next) this.store.append(projectId, { type: 'project.computer.default', computerId: next, by: { kind: 'human', id: 'owner' } })
    return { ok: true, computerId: next }
  }

  /**
   * The computer an assistant asked a new task to run on. It needs a mark from the owner: the project is opened to that
   * computer, or one of the owner's own cited messages names it. A name in anyone else's text is not one.
   */
  computerFor(project, ref, cited) {
    const computers = this.computersOnly(), record = computers.find(ref)
    if (record === undefined) {
      const names = computers.view().map(c => c.name)
      throw new Error(names.length ? `没有这台电脑：${ref}；可选：${names.join('、')}` : '他还没有接上任何电脑：页面「助理设置 → 电脑」里可以添加')
    }
    const kind = (COMPUTER_PLATFORMS[record.platform] ?? '').toLowerCase(), only = computers.view().length === 1
    const named = cited.map(id => project.messages.get(id)).some(m => {
      if (m?.author?.kind !== 'human') return false
      const said = String(m.text ?? '').toLowerCase()
      return said.includes(record.name.toLowerCase()) || (kind && said.includes(kind)) || (only && said.includes('电脑'))
    })
    if (!named && !project.computers.has(record.id) && computers.here()?.computer?.id !== record.id) throw new Error(`他没有在引用的原话里点名「${record.name}」，现在也没在用它，这个项目也没有打开它。把他点名这台电脑的那句原话放进 cite_message_ids；没有这句话就不要派到他的电脑上，照常开任务。`)
    // The host (总台) is this machine. Return null explicitly so an open task overrides any project default elsewhere.
    return record.id === HOST ? null : record.id
  }

  /** An assistant puts a task on one of the owner's computers, or back on this machine. It is told, and its next round runs there. */
  moveTask(project, { threadId, computer, by }) {
    const thread = project.threads.get(threadId), computers = this.computersOnly()
    if (thread === undefined) throw new Error('没有这个任务')
    if (thread.resolved || thread.state === 'done') throw new Error('这个任务已经结束了，换不了地方。要接着做就新开一个任务')
    const key = workerKey(threadId), from = placeOf(project, key), record = computers.find(computer)
    if (record === undefined) throw new Error(`没有这台电脑：${computer ?? ''}；可选：${[...computers.view().map(c => c.name), ...(computers.host ? [computers.host.name] : [])].join('、')}`)
    if (!computers.allows(project, record.id)) throw new Error(`这个项目没有打开「${record.name}」。要用，请他在项目设置的「电脑」里打开`)
    const next = record.id === HOST ? null : record.id
    if (next === from) return { unchanged: true, name: record.name, computerId: next }
    this.commit(project.id, { type: 'thread.computer', threadId, computerId: next, from, by: { kind: 'assistant', id: by }, to: [key] }, 'computer')
    return { name: record.name, computerId: next }
  }

  /**
   * The owner takes the task: from now on nothing is dispatched to its executor, and what arrives waits in its inbox.
   * A turn already running is not cut off; `busy` says so, and it is the last one until the task is handed back.
   */
  holdTask({ projectId, threadId }) {
    const { project, thread, key, open } = this.ownedTask(projectId, threadId)
    if (!open) throw new Error('这个任务已经结束了，不用接手')
    const busy = this.driver.status(projectId, key) === 'running'
    if (thread.heldAt) return { ok: true, unchanged: true, busy }
    const directory = thread.workspace?.cwd ?? project.cwd
    this.store.append(projectId, { type: 'thread.held', threadId, head: directory ? workspaceChanges(directory, null)?.head ?? null : null, by: { kind: 'human', id: 'owner' } })
    return { ok: true, busy }
  }

  /** The owner hands the task back: its executor is woken with what was counted while the owner had it, and with whatever queued up. */
  releaseTask({ projectId, threadId }) {
    const { project, thread, key, open } = this.ownedTask(projectId, threadId)
    if (!thread.heldAt) return { ok: true, unchanged: true }
    const held = project.events.findLast(e => e.type === 'thread.held' && e.threadId === threadId)
    const facts = this.handoffFacts(project, thread, held?.seq ?? 0, held?.head ?? null)
    this.commit(projectId, { type: 'thread.released', threadId, runner: this.runnerOf(project, key), facts, by: { kind: 'human', id: 'owner' }, to: open ? [key] : [] }, 'handoff')
    return { ok: true }
  }

  /**
   * Claude Projects reopens a finished thread when someone writes in it. A done or archived task goes back to work when the
   * owner writes in it, when the project assistant or another task passes something to it, or when its own executor takes
   * it up again. Done still needs the owner's acceptance afterwards. A GitLab task whose MR is merged stays closed: its
   * branch is gone into the project, and the follow-up is a new task.
   */
  reopenable(project, thread) {
    return !(project.gitlab && thread.gitlab?.status === 'merged')
  }

  /** Build a reopen record without writing it, so the caller can commit it atomically with the message/update that caused it. */
  reopenDraft(project, threadId, by, why, { notifyWorker = why !== 'worker', cause } = {}) {
    const thread = project.threads.get(threadId)
    if (thread === undefined || (thread.state !== 'done' && thread.resolved !== true)) return null
    if (!this.reopenable(project, thread)) throw new Error(`任务「${thread.title.slice(0, 24)}」的改动已经合并，不能重新打开；后续请开新任务`)
    // Keep exactly what a withdrawable relay/message would have to put back. The store uses it only while this reopen
    // is still the latest surviving change; a later message or state transition means the task legitimately moved on.
    const restore = { state: thread.state, resolved: thread.resolved === true, blockedFrom: thread.blockedFrom ?? null, ...(typeof thread.updatedAt === 'number' ? { updatedAt: thread.updatedAt } : {}), ...(thread.workspace?.landed !== undefined ? { landed: thread.workspace.landed } : {}) }
    return {
      type: 'thread.reopened', threadId, from: thread.state, archived: thread.resolved === true, by, why, restore,
      ...(cause ? { cause } : {}),
      // The project assistant hears of it at once only when it did not do it itself. The executor is woken by another
      // person's message/relay; a worker reopening its own card must not wake itself. Native owner turns already reach
      // their DSH session directly, so that caller opts out rather than queueing a second wake beside the owner's turn.
      ...(by?.id === COORDINATOR ? {} : { digest: true }), to: notifyWorker ? [workerKey(threadId)] : [],
    }
  }

  reopenThread(project, threadId, by, why, options = {}) {
    const event = this.reopenDraft(project, threadId, by, why, options)
    if (event === null) return false
    this.commit(project.id, event, 'thread_state')
    return true
  }

  /**
   * An assistant asks to be woken later, as Claude can schedule its own check-in: after a delay or at a time, with a note
   * it will read then. Bounded so it cannot poll: at least WAKE_MIN_MS ahead, at most 30 days, three waiting at a time,
   * and no more than WAKE_DAILY fired for the same assistant in a day.
   */
  scheduleWake(project, key, { delay_minutes, at, note } = {}) {
    if (key !== COORDINATOR && !key.startsWith('w:')) throw new Error('只有项目助理和任务能给自己定提醒')
    const words = typeof note === 'string' ? note.trim() : ''
    if (!words || words.length > 200) throw new Error('note 写一句到时候要看什么，200 字以内')
    if ((delay_minutes === undefined) === (at === undefined)) throw new Error('delay_minutes 和 at 填一个')
    const now = Date.now()
    const dueAt = delay_minutes !== undefined ? now + Number(delay_minutes) * 60_000 : Date.parse(String(at))
    if (!Number.isFinite(dueAt)) throw new Error('时间看不懂：at 写成 2026-12-15T09:00:00+08:00 这样，或者用 delay_minutes')
    if (dueAt < now + WAKE_MIN_MS) throw new Error(`最早 ${WAKE_MIN_MS / 60_000} 分钟以后`)
    if (dueAt > now + WAKE_MAX_MS) throw new Error('最多定到 30 天以后')
    const mine = [...project.wakes.values()].filter(w => w.key === key)
    if (mine.filter(w => w.status === 'pending').length >= WAKE_PENDING) throw new Error(`已经有 ${WAKE_PENDING} 个提醒在等：先 cancel_wake 不要的那个`)
    if (mine.filter(w => w.status === 'fired' && w.closedAt > now - 24 * 3600_000).length >= WAKE_DAILY) throw new Error('今天给自己定的提醒已经够多了：别轮询，等事情有了动静你会被叫醒')
    const wakeId = 'k_' + randomUUID().replaceAll('-', '').slice(0, 10)
    this.store.append(project.id, { type: 'wake.scheduled', wakeId, key, threadId: key.startsWith('w:') ? key.slice(2) : null, dueAt, note: words, by: this.author(project, key), to: [] })
    return { wakeId, dueAt }
  }

  /**
   * A task (or any assistant) writes project memory itself, as a Claude Projects thread can: one note per subject. append
   * adds to it; replace and delete need the version the writer read, so two writers never silently overwrite each other.
   * The memory assistant's own sections are separate and untouched.
   */
  writeMemoryNote(project, key, { subject, text: body, mode = 'append', expected_version } = {}) {
    const name = typeof subject === 'string' ? subject.replace(/\s+/g, ' ').trim() : ''
    if (!name || name.length > 40) throw new Error('subject 写一个主题名，一行，40 字以内（比如「发布会安排」「代码约定」）')
    if (!['append', 'replace', 'delete'].includes(mode)) throw new Error('mode 只能是 append、replace 或 delete')
    const current = project.memoryNotes.get(name)
    const version = current?.version ?? 0
    if (expected_version !== undefined && expected_version !== version) throw new Error(`「${name}」已经是第 ${version} 版（别人刚改过）：先 memory_read 读最新的，合并后再写`)
    if (mode !== 'append' && expected_version === undefined) throw new Error(`${mode} 要带 expected_version（你读到的版本号，新主题填 0）`)
    const by = this.author(project, key)
    if (mode === 'delete') {
      if (!current) throw new Error('没有这个主题')
      this.store.append(project.id, { type: 'memory.note.removed', subject: name, version, by, to: [] })
      return { subject: name, version: 0 }
    }
    const words = typeof body === 'string' ? body.trim() : ''
    if (!words || words.length > NOTE_LIMITS.write) throw new Error(`text 一次最多 ${NOTE_LIMITS.write} 字`)
    const next = mode === 'append' && current ? `${current.text}\n${words}` : words
    if (next.length > NOTE_LIMITS.note) throw new Error(`「${name}」会超过 ${NOTE_LIMITS.note} 字：读出来精简合并后用 replace 重写`)
    if (!current && project.memoryNotes.size >= NOTE_LIMITS.subjects) throw new Error(`项目笔记已经有 ${NOTE_LIMITS.subjects} 个主题：写进相近的主题，或删掉过时的`)
    this.store.append(project.id, { type: 'memory.note.written', subject: name, text: next, version: version + 1, mode, by, to: [] })
    return { subject: name, version: version + 1 }
  }

  /** The assistant takes back its own wake; the owner may take back any. */
  cancelWake(project, by, wakeId, key) {
    const wake = project.wakes.get(wakeId)
    if (wake === undefined || wake.status !== 'pending') throw new Error('没有这个还在等的提醒')
    if (key !== undefined && wake.key !== key) throw new Error('只能取消你自己定的提醒')
    this.store.append(project.id, { type: 'wake.cancelled', wakeId, by, to: [] })
    return { ok: true }
  }

  ownerCancelWake({ projectId, wakeId }) {
    return this.cancelWake(this.store.get(projectId), { kind: 'human', id: 'owner' }, wakeId)
  }

  /** Called on a clock: every wake that is due goes into its assistant's inbox and wakes it. */
  fireDueWakes(now = Date.now()) {
    let fired = 0
    for (const project of this.store.projects.values()) {
      if (project.hub || !project.wakes) continue
      for (const wake of [...project.wakes.values()]) {
        if (wake.status !== 'pending' || wake.dueAt > now) continue
        this.commit(project.id, { type: 'wake.fired', wakeId: wake.id, key: wake.key, threadId: wake.threadId, note: wake.note, scheduledAt: wake.at, to: [wake.key] }, 'wake')
        fired++
      }
    }
    return fired
  }

  ownerPost({ projectId, threadId, text: body, file_paths = [], media, typed, interrupt = false }, context = {}) {
    const project = this.store.get(projectId)
    const pictures = Array.isArray(media) ? media.filter(item => item && typeof item.id === 'string').slice(0, 32) : []
    // Words are the normal case; a message the owner sent as pictures alone still belongs in the record.
    const content = pictures.length ? (typeof body === 'string' ? body.trim() : '') : text(body, '消息')
    // `typed`: the part of the text the owner typed themself. Only that part counts as their own words for memory
    // and the night review; a canned line or a handoff posted in their name carries none.
    const own = typeof typed === 'string' && typed.trim() !== '' && content.includes(typed.trim()) ? typed.trim() : undefined
    if (file_paths.length && !this.files) throw new Error('项目文件服务尚未就绪')
    const attachments = this.files?.attachments(projectId, file_paths) ?? []
    const thread = threadId ? project.threads.get(threadId) : undefined
    if (threadId && thread === undefined) throw new Error('没有这个线程')
    const mentions = this.store.mentions(project, content)
    // Chat goes to the coordinator, except a message that speaks only to Mira: that one is hers alone,
    // so the owner gets one answer instead of two. In a thread the assignee answers; the coordinator joins only when named.
    const onlyMira = mentions.length === 1 && mentions[0] === MIRA
    // bug ㉒ (cloud-run-14 #390): 「图片 evidence 这张我收了…@Mira 你那边还留着吗？」 spoke to Mira alone, so nobody relayed the
    // acceptance and the thread never reached done. A chat line that only @'s Mira still reaches the coordinator when it
    // carries an acceptance or a closing he must relay; the inbox item says Mira answers the memory part.
    const miraFirst = onlyMira && thread === undefined && (asksToClose(content) || asksToDrop(project, content))
    const retiredAssignee = thread && project.members.find(m => m.id === thread.assignee)?.active === false
    const messageId = this.store.newMessageId()
    // Build the reopen record but commit it together with the words below: a failed message write must never leave a
    // finished task reopened and its executor woken with nothing to do.
    const reopen = thread && !retiredAssignee && this.reopenable(project, thread)
      ? this.reopenDraft(project, thread.id, { kind: 'human', id: 'owner' }, 'owner_wrote', { cause: { kind: 'message', id: messageId } }) : null
    const to = retiredAssignee ? [COORDINATOR] : thread === undefined
      ? (onlyMira && !miraFirst ? [] : [COORDINATOR])
      : [workerKey(thread.id), ...(mentions.includes('coordinator') ? [COORDINATOR] : [])]
    // Mira is addressed, never a default recipient: she sees everything anyway.
    if (mentions.includes(MIRA)) to.push(MIRA)
    const post = {
      type: 'message.posted', messageId, threadId: thread?.id ?? null,
      author: { kind: 'human', id: 'owner' }, trust: 'principal', text: content, mentions, to, ...(miraFirst ? { miraFirst: true } : {}),
      // A redirect is a real inbox post, not an already-delivered mirror. Only the host can supply this identity.
      ...(typeof context.nativeId === 'string' ? { nativeId: context.nativeId } : {}),
      // Words to a task reach the project assistant too, in its next digest, unless it was named and gets them now.
      ...(thread && !to.includes(COORDINATOR) ? { digest: true } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(pictures.length ? { media: pictures } : {}),
      ...(context.handoff ? { handoff: context.handoff } : {}),
      ...(own ? { typed: own } : {}),
    }
    const reason = mentions.length > 0 ? 'mention' : 'message'
    const drafts = [...(reopen === null ? [] : [reopen]), post]
    if (context.deferDelivery) {
      const committed = typeof this.store.appendBatch === 'function'
        ? this.store.appendBatch(projectId, drafts)
        : drafts.map(event => this.store.append(projectId, event))
      const event = committed.find(item => item.type === 'message.posted')
      return { messageId, deliver: () => {
        for (const item of committed) {
          if ((item.to?.length ?? 0) === 0 && item.digest !== true) continue
          this.driver.deliver(item, item.type === 'thread.reopened' ? 'thread_state' : reason)
        }
      } }
    }
    const committed = this.commitBatch(projectId, drafts)
    const event = committed.find(item => item.type === 'message.posted')
    // Only the target whose run made the composer offer the choice: a mention elsewhere is not being replaced.
    // In the chat, an @'d Mira is a separate session, so the run to stop is still the chat's own coordinator.
    if (interrupt === true && !thread?.heldAt) {
      const target = thread === undefined ? COORDINATOR : to[0]
      if (target) this.driver.interrupt?.(projectId, target)
    }
    return { messageId: event.messageId }
  }

  /** The owner interrupts a running conversation and sends what they already queued for it. */
  async flushQueued({ projectId, threadId } = {}) {
    if (threadId === undefined || threadId === null) {
      const project = this.store.get(projectId)
      if (project === undefined || project.hub) throw new Error('没有这个项目对话')
      return this.driver.flushQueued(project.id, COORDINATOR)
    }
    const { project, thread, key, open } = this.ownedTask(projectId, threadId)
    if (!open) throw new Error('这个任务已经结束，没有在跑的轮次')
    if (thread.heldAt) throw new Error('你正在接手这个任务，先交还后再让 DSH 处理')
    if (this.runnerOf(project, key) !== 'dsh') throw new Error('这个任务现在不是由 DSH 在跑，不能在这里插话')
    return this.driver.flushQueued(project.id, key)
  }

  /** The chat or task whose DSH session holds the queued words. */
  queueTarget(projectId, threadId) {
    if (threadId === undefined || threadId === null) {
      const project = this.store.get(projectId)
      if (project === undefined || project.hub) throw new Error('没有这个项目对话')
      return { project, key: COORDINATOR, threadId: null }
    }
    const { project, thread, key } = this.ownedTask(projectId, threadId)
    if (this.runnerOf(project, key) !== 'dsh') throw new Error('这个任务现在不是由 DSH 在跑，不能在这里插话')
    return { project, key, threadId: thread.id }
  }

  /** Rewrite one message the owner queued while the conversation was busy; it runs with the new words. */
  async editQueued({ projectId, threadId, messageId, text: body } = {}) {
    const content = text(body, '消息'), target = this.queueTarget(projectId, threadId)
    await this.driver.editQueued(target.project.id, target.key, messageId, content)
    this.recordNativeEdit({ projectId: target.project.id, threadId: target.threadId, nativeId: messageId, text: content })
    return { ok: true }
  }

  /** Withdraw one queued message before DSH starts on it. */
  async removeQueued({ projectId, threadId, messageId } = {}) {
    const target = this.queueTarget(projectId, threadId)
    await this.driver.removeQueued(target.project.id, target.key, messageId)
    this.recordNativeRemoval({ projectId: target.project.id, threadId: target.threadId, nativeId: messageId })
    return { ok: true }
  }

  /**
   * A relay still waiting for its target session to read it. `senderKey` limits an agent to relays it sent itself;
   * the owner passes no sender and may correct any relay the target has not read.
   */
  pendingRelay({ projectId, relayId, threadId, senderKey } = {}) {
    if (typeof relayId !== 'string' || !relayId) throw new Error('没有这条排队消息')
    const project = this.store.projects?.get(projectId)
    if (project === undefined) throw new Error('没有这个项目')
    const relay = project.relayIndex?.get(relayId), event = project.relayEvents?.get(relayId)
    if (relay === undefined || event === undefined || event.removed === true) throw new Error('这条补充已经不在了')
    if (threadId !== undefined && threadId !== null && relay.toThreadId !== threadId) throw new Error('这条补充不属于这个任务')
    if (relay.toThreadId === undefined) throw new Error('这条补充不是发给任务的')
    if (senderKey !== undefined) {
      const own = senderKey === COORDINATOR
        ? relay.fromThreadId === undefined && relay.from?.id === COORDINATOR
        : senderKey.startsWith('w:') && relay.fromThreadId === senderKey.slice(2)
      if (!own) throw new Error('只能改你自己发出去的补充')
    }
    const key = workerKey(relay.toThreadId)
    const through = this.driver.readThrough?.(project.id, key) ?? project.cursors.get(key) ?? 0
    if (event.seq <= through) throw new Error('这条补充已经开始被读到，改不了了')
    return { project, relay, event, threadId: relay.toThreadId, key }
  }

  /** Rewrite one relay the target has not read yet; the executor will read the new words. */
  async editRelay({ projectId, relayId, threadId, text: body, senderKey } = {}) {
    const content = text(body, '消息'), found = this.pendingRelay({ projectId, relayId, threadId, senderKey })
    this.store.append(found.project.id, { type: 'relay.edited', relayId: found.relay.id, threadId: found.threadId, text: content })
    return { ok: true }
  }

  /** Withdraw one relay before its target reads it; no wake carries it afterwards. */
  async removeRelay({ projectId, relayId, threadId, senderKey } = {}) {
    const found = this.pendingRelay({ projectId, relayId, threadId, senderKey })
    this.store.append(found.project.id, { type: 'relay.removed', relayId: found.relay.id, threadId: found.threadId })
    return { ok: true }
  }

  /** Relays this session sent to a task that the task has not read yet. */
  outboundRelays({ projectId, key }) {
    const project = this.store.projects?.get(projectId)
    if (project === undefined || !(key.startsWith('w:') || key === COORDINATOR)) return []
    const own = relay => key === COORDINATOR
      ? relay.fromThreadId === undefined && relay.from?.id === COORDINATOR
      : relay.fromThreadId === key.slice(2)
    const out = []
    for (const relay of project.relayIndex?.values() ?? []) {
      if (!own(relay) || relay.toThreadId === undefined) continue
      const event = project.relayEvents?.get(relay.id)
      if (event === undefined || event.removed === true) continue
      const targetKey = workerKey(relay.toThreadId)
      const through = this.driver.readThrough?.(project.id, targetKey) ?? project.cursors.get(targetKey) ?? 0
      if (event.seq <= through) continue
      out.push({ kind: 'relay', id: relay.id, threadId: relay.toThreadId, threadTitle: project.threads.get(relay.toThreadId)?.title ?? relay.toThreadId, text: relay.text, at: relay.at })
    }
    return out.sort((a, b) => a.at - b.at)
  }

  /**
   * v4 harness (E2E #12): the owner typed into a task's DSH Session that no longer runs the task (it changed executor),
   * or stops running it at the next turn (a switch is waiting). Those words belong to whoever runs the task now: they
   * become the owner's message in the task, which wakes that executor. Null when the Session still runs the task, or the
   * task is over, so the caller lets the Session take the words as before.
   */
  redirectTyped({ sessionId, text: body, media, nativeId, typed, deferDelivery = false }) {
    const current = this.store.bySession(sessionId)
    const at = current ?? this.store.formerSession(sessionId)
    if (at === undefined || !at.key.startsWith('w:')) return null
    const project = this.store.get(at.projectId), thread = project?.threads.get(at.key.slice(2))
    if (thread === undefined || thread.resolved || thread.state === 'done') return null
    if (current !== undefined && this.runnerOf(project, at.key) === (project.sessions.get(at.key)?.runtime ?? 'dsh')) return null
    const target = { projectId: project.id, threadId: thread.id, runner: this.runnerOf(project, at.key) }
    const previous = this.nativeMessage(project, thread.id, nativeId)
    if (previous && !previous.native) return { ...target, messageId: previous.id }
    const posted = this.ownerPost({ projectId: project.id, threadId: thread.id, text: body, typed: typed === undefined ? body : typed, media }, { nativeId, deferDelivery })
    // A queued mirror may have been steered after a switch. Remove only that old, unaddressed record.
    if (previous) this.store.append(project.id, { type: 'message.removed', messageId: previous.id, threadId: thread.id, nativeId })
    return { ...target, ...posted }
  }

  /** The project message recorded for one native DSH message, if this project mirrored it. */
  nativeMessage(project, threadId, nativeId) {
    if (project === undefined || typeof nativeId !== 'string') return null
    const ids = threadId === null ? project.chat : project.threads.get(threadId)?.messageIds
    for (const id of ids ?? []) { const message = project.messages.get(id); if (message?.nativeId === nativeId) return message }
    return null
  }

  /** Whether one of the owner's native DSH messages was already recorded in this project conversation. */
  nativeMirrored({ projectId, threadId, nativeId }) {
    if (typeof nativeId !== 'string') return false
    return this.nativeMessage(this.store.projects?.get(projectId), threadId, nativeId) !== null
  }

  /** A queued native message now says something else, wherever the edit came from (this UI or DSH's own queue). */
  recordNativeEdit({ projectId, threadId, nativeId, text: body }) {
    const project = this.store.projects?.get(projectId), message = this.nativeMessage(project, threadId, nativeId)
    if (message === null || message.text === body) return false
    this.store.append(project.id, { type: 'message.edited', messageId: message.id, threadId, text: body, nativeId })
    return true
  }

  /** A queued native message was deleted before DSH read it; it never became part of the task. */
  recordNativeRemoval({ projectId, threadId, nativeId }) {
    const project = this.store.projects?.get(projectId), message = this.nativeMessage(project, threadId, nativeId)
    // Removing the original from an obsolete DSH inbox after redirect is not a user withdrawal.
    if (!message?.native) return false
    this.store.append(project.id, { type: 'message.removed', messageId: message.id, threadId, nativeId })
    return true
  }

  /**
   * v4: the owner typed straight into a task's DSH Session. The worker already has those words as an ordinary turn,
   * so nobody is woken (`to: []`); the thread records them so acceptance and the timeline see the owner's own words.
   */
  mirrorNativeMessage({ projectId, threadId, text: body, nativeId, media, attachments = [] }) {
    const project = this.store.get(projectId)
    if (!project?.threads.has(threadId)) return null
    // A picture sent on its own has no words: it is still the owner saying something, and the media are the message.
    const content = nativeText(body, media?.length ? media : attachments)
    const messageId = this.store.newMessageId()
    const reopen = this.reopenable(project, project.threads.get(threadId))
      ? this.reopenDraft(project, threadId, { kind: 'human', id: 'owner' }, 'owner_wrote', { notifyWorker: false, cause: { kind: 'message', id: messageId } }) : null
    const messageDraft = {
      type: 'message.posted', messageId, threadId,
      author: { kind: 'human', id: 'owner' }, trust: 'principal', text: content, mentions: [], to: [], native: true, digest: true,
      ...(media?.length ? { media } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(typeof nativeId === 'string' ? { nativeId } : {}),
    }
    const committed = this.commitBatch(projectId, [...(reopen === null ? [] : [reopen]), messageDraft])
    const event = committed.find(item => item.type === 'message.posted')
    return { messageId: event.messageId }
  }

  /**
   * v4: the owner typed straight into the project conversation, which is the project assistant's own DSH Session. The
   * assistant already has those words as an ordinary turn, so nobody is woken; the project chat records them so memory,
   * search and citations see the owner's own words.
   */
  mirrorNativeChat({ projectId, text: body, nativeId, media, attachments = [] }) {
    const content = nativeText(body, media?.length ? media : attachments)
    const event = this.commit(projectId, {
      type: 'message.posted', messageId: this.store.newMessageId(), threadId: null,
      author: { kind: 'human', id: 'owner' }, trust: 'principal', text: content, mentions: [], to: [], native: true,
      ...(media?.length ? { media } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(typeof nativeId === 'string' ? { nativeId } : {}),
    }, 'message')
    return { messageId: event.messageId }
  }

  /**
   * Files the owner attached to words typed straight into a DSH conversation (DSH keeps them in its own attachment store)
   * become project files under uploads/, so the message records them and a task the words are passed to can read them.
   * `hostPath(part)` gives DSH's file for one attachment part; parts it cannot place are skipped.
   */
  async importNativeFiles(projectId, parts, hostPath, onImported = () => {}, { current = () => true, onError } = {}) {
    if (!this.files?.blobs) return []
    const out = []
    for (const part of (Array.isArray(parts) ? parts : []).filter(p => (p?.type === 'file' || p?.type === 'image') && p.attachment).slice(0, 8)) {
      if (!current()) break
      try {
        if (part.attachment.bytes > MAX_FILE_BYTES) continue
        const where = hostPath(part)
        if (!where) continue
        const bytes = await readFile(where)
        if (!current()) break
        const sha256 = await this.files.blobs.put(projectId, bytes)
        if (!current()) break
        const raw = String(part.attachment.name || (part.type === 'image' ? 'image' : 'file')).split(/[\\/]/).pop().replace(/[\\/\u0000-\u001f]+/g, '_').replace(/^\.+/, '').slice(-80) || 'file'
        const ext = part.type === 'image' ? ({ 'image/webp': 'webp', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif' })[part.attachment.mediaType] : undefined
        const name = ext ? raw.replace(/\.[A-Za-z0-9]{1,5}$/, '') + '.' + ext : raw
        const stamp = new Date().toISOString().slice(0, 10)
        const path = `uploads/${stamp}/${sha256.slice(0, 8)}-${name}`
        const existing = this.store.get(projectId).files?.get(path)?.versions.at(-1)
        let file = existing
        if (existing?.sha256 !== sha256) {
          try {
            file = await this.files.publishBlob(projectId, 'owner', { path, sha256, expected_revision: existing?.revision ?? 0 })
          } catch (error) {
            // Another simultaneous upload of the very same bytes may have won publication.
            if (error?.code !== 'FILE_CONFLICT') throw error
            file = this.store.get(projectId).files?.get(path)?.versions.at(-1)
            if (file?.sha256 !== sha256) throw error
          }
        }
        out.push({ fileId: file.id, path: file.path, revision: file.revision })
        // Tell the caller which opaque attachment now has a durable project copy, so any sibling that could not be
        // imported (no host path, over the per-message cap, or another unsupported part) stays on the message as-is.
        onImported(part)
      } catch (error) {
        // A missing or corrupt file must not erase the successful imports on either side of it.
        if (!onError) throw error
        onError(error)
      }
    }
    return out
  }

  /**
   * v4: the project assistant answered in its own conversation, which is what the owner reads. The project chat records
   * the answer like a posted message, so memory and search see it; it is already shown, so nobody is woken.
   */
  mirrorAssistantText({ projectId, text: body }) {
    const project = this.store.get(projectId)
    const content = text(body, '消息')
    const event = this.commit(projectId, {
      type: 'message.posted', messageId: this.store.newMessageId(), threadId: null,
      author: { kind: 'assistant', id: COORDINATOR }, trust: 'relay', text: content,
      mentions: this.store.mentions(project, content), to: [], native: true,
    }, 'message')
    return { messageId: event.messageId }
  }

  /**
   * The executor answered in its own task conversation, which is what the owner reads there. The task records it like a
   * posted message, so other tasks (read_thread), memory and search see it; it is already shown, so nobody is woken.
   */
  mirrorWorkerText({ projectId, threadId, text: body }) {
    const project = this.store.get(projectId)
    if (!project?.threads.has(threadId)) return null
    const event = this.commit(projectId, {
      type: 'message.posted', messageId: this.store.newMessageId(), threadId,
      author: this.author(project, 'w:' + threadId), trust: 'relay', text: text(body, '消息'), mentions: [], to: [], native: true, digest: true,
    }, 'message')
    return { messageId: event.messageId }
  }

  /**
   * v4: personal Mira passes the owner's request on to one task. It is Mira's wording, so it is a relay, never the
   * owner's own words: it cannot serve as acceptance or as an answer to a decision.
   */
  miraRelay({ projectId, threadId, text: body, sourceRef }) {
    const project = this.store.get(projectId)
    const thread = project?.threads.get(threadId)
    if (thread === undefined) throw new Error('没有这个任务')
    // Validate everything before changing task state: a refused empty relay must not leave a finished task reopened.
    const content = text(body, '消息')
    if (project.members.find(member => member.id === thread.assignee)?.active === false) throw new Error('这位成员已移出项目，这条话没有转发；请新开线程交给在职成员')
    const messageId = this.store.newMessageId()
    // An owner asking the personal assistant to pass a follow-up to a finished task follows the same reopen rule as
    // a direct post or a coordinator relay. A merged task is still refused by reopenThread (its branch is final).
    const reopen = thread.resolved || thread.state === 'done'
      ? this.reopenDraft(project, threadId, { kind: 'assistant', id: MIRA }, 'relay', { cause: { kind: 'message', id: messageId } }) : null
    const messageDraft = {
      type: 'message.posted', messageId, threadId,
      author: { kind: 'assistant', id: MIRA }, trust: 'relay', text: content, mentions: [], to: [workerKey(threadId)],
      via: 'personal', ...(sourceRef ? { sourceRef } : {}),
    }
    const committed = this.commitBatch(projectId, [...(reopen === null ? [] : [reopen]), messageDraft])
    const event = committed.find(item => item.type === 'message.posted')
    return { messageId: event.messageId }
  }

  answerDecision({ projectId, decisionId, chosen }) {
    const project = this.store.get(projectId)
    const decision = project.decisions.get(decisionId)
    if (decision === undefined) throw new Error('没有这个决策')
    if (decision.withdrawn) throw new Error(`这条拍板已作废${decision.withdrawReason ? `（${decision.withdrawReason}）` : ''}，不用再选了`)
    if (decision.chosen !== null) throw new Error('这个决策已经答复过了')
    if (!Number.isInteger(chosen) || chosen < 0 || chosen >= decision.options.length) throw new Error('选项无效')
    const answered = this.commit(projectId, {
      type: 'decision.answered', decisionId, chosen, by: { kind: 'human', id: 'owner' },
      threadId: decision.threadId, to: [workerKey(decision.threadId)],
    }, 'decision')
    // Mira's "等你拍板" cards about this are done with.
    this.retireCards(project, { threadId: decision.threadId, seqs: [decision.seq], before: answered.at, sinceAt: decision.at }, '已拍板')
    return { ok: true }
  }

  /**
   * Delete a project: it leaves every list and its Sessions become ordinary DSH Sessions. Nothing is erased, so
   * restoreProject brings it back whole. Refused while one of its Sessions is in the middle of a turn.
   */
  async deleteProject({ projectId }) {
    const project = this.store.get(projectId)
    const keys = [COORDINATOR, MIRA, ...project.threadOrder.map(workerKey)]
    if (keys.some(key => this.driver.status(projectId, key) === 'running')) throw new Error('这个项目还有会话在跑，等它停下或先停掉再删')
    // A native schedule would keep firing into a project that is gone, so its automations are paused first.
    for (const task of project.automations.values()) {
      if (task.enabled && !['deleted', 'paused', 'complete', 'missing'].includes(task.status)) await this.automations.pause({ projectId, automationId: task.id })
    }
    this.store.append(projectId, { type: 'project.deleted', by: { kind: 'human', id: 'owner' } })
    return { ok: true, projectId, name: project.name }
  }

  /** The owner picks the project's emoji and colour; the model never picks again for it. */
  setProjectIcon({ projectId, icon, color }) {
    const project = this.store.get(projectId)
    if (project.hub) throw new Error('个人助理没有项目图标')
    const picked = ownerIcon({ icon, color })
    this.store.append(project.id, { type: 'project.icon', ...picked, by: { kind: 'human', id: 'owner' } })
    return { ok: true, ...picked }
  }

  /** Put a deleted project back. Its automations stay paused: whether they run again is the owner's call. */
  restoreProject({ projectId }) {
    const project = this.store.trashed(projectId)
    this.store.append(projectId, { type: 'project.restored', by: { kind: 'human', id: 'owner' } })
    return { ok: true, projectId, name: project.name, pausedAutomations: [...project.automations.values()].filter(task => task.status === 'paused').length }
  }

  ownerUpdateThread({ projectId, threadId, resolved, state, title, expectedTaskRevision }) {
    const project = this.store.get(projectId)
    if (!project.threads.has(threadId)) throw new Error('没有这个线程')
    const thread = project.threads.get(threadId)
    if (project.members.find(m => m.id === thread.assignee)?.active === false && (
      (state !== undefined && !['done', 'failed'].includes(state)) || (resolved === false && thread.state !== 'done')
    )) throw new Error('这位成员已移出项目；需要继续工作请新开线程交给在职成员')
    const patch = {}
    if (typeof resolved === 'boolean') patch.resolved = resolved
    // The owner may rename a task (Claude Projects: rename a thread). One line, at most 80 characters.
    if (title !== undefined) {
      const name = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim() : ''
      if (!name || name.length > 80) throw new Error('任务名要写一行字，最多 80 个字')
      if (name !== thread.title) patch.title = name
    }
    if (state !== undefined) {
      if (!THREAD_STATES.includes(state)) throw new Error('状态无效')
      patch.state = state
    }
    const accepting = patch.state === 'done' && thread.state !== 'done'
    this.checkTaskRevision(thread, expectedTaskRevision)
    if (patch.state && patch.state !== 'blocked' && this.store.pendingDecisions(project, threadId).length) throw new Error('还有未答的拍板，先处理拍板再改状态')
    if (accepting) {
      if (thread.state !== 'review_ready' || thread.resolved || thread.heldAt) throw new Error('只有已交付且待验收的任务才能验收')
      if (project.gitlab && thread.gitlab && thread.gitlab.status !== 'merged') throw new Error('请通过 GitLab 验收并合并当前版本')
    }
    const event = this.store.append(projectId, { type: 'thread.updated', threadId, patch, by: { kind: 'human', id: 'owner' } })
    if (patch.state === 'done' || patch.resolved === true) {
      const why = patch.resolved === true ? '线程已归档' : '线程已验收'
      this.retireDecisions(project, threadId, why, { kind: 'human', id: 'owner' })
      this.retireCards(project, { threadId, before: event.at }, why)
    }
    // Without GitLab, acceptance commits the task's worktree on its own branch (worktrees.js land).
    if (accepting) this.workspaces.land(project, thread)
    return { ok: true }
  }

  /** Owner explicitly changes whether a task may modify its working directory. Never changes the work category. */
  setTaskReadOnly({ projectId, threadId, readOnly, expectedTaskRevision }) {
    const project = this.store.get(projectId)
    const thread = project.threads.get(threadId)
    if (!thread) throw new Error('没有这个线程')
    if (typeof readOnly !== 'boolean') throw new Error('readOnly 必须是布尔值')
    if (thread.resolved || thread.state === 'done' || thread.state === 'failed') throw new Error('已完成、已失败或已归档的任务不能切换工作区权限')
    if (thread.heldAt) throw new Error('你正在接手任务，请先交还再切换工作区权限')
    const key = workerKey(threadId)
    const status = this.driver.status?.(projectId, key)
    if (status === 'running' || status === 'queued') throw new Error('任务正在执行或排队，请等这一轮结束再切换工作区权限')
    this.checkTaskRevision(thread, expectedTaskRevision)
    const mode = thread.envelope?.mode ?? 'execution'
    this.store.append(projectId, { type: 'thread.mode', threadId, mode, readOnly, by: { kind: 'human', id: 'owner' }, to: [] })
    return { ok: true, mode, readOnly, taskRevision: project.seq }
  }

  /** The owner asks Mira to tidy up now (or the host asks for the morning card). */
  miraRun({ projectId, reason = 'owner', note }) {
    const project = this.store.get(projectId)
    const why = reason === 'morning' ? 'morning' : 'owner'
    if (why === 'morning' && project.morningDay === dayKey(Date.now())) return { ok: true, skipped: 'today' }
    this.commit(projectId, {
      type: 'mira.requested', reason: why, note: typeof note === 'string' ? note.slice(0, 400) : undefined,
      by: { kind: why === 'morning' ? 'system' : 'human', id: why === 'morning' ? 'host' : 'owner' }, to: [MIRA],
    }, why)
    return { ok: true }
  }

  /** The owner acts on one of Mira's cards. Client-side actions are recorded too, so Mira learns what helps. */
  cardAction({ projectId, cardId, actionId }) {
    const project = this.store.get(projectId)
    const card = project.cards.get(cardId)
    if (card === undefined) throw new Error('没有这张卡')
    if (card.state !== 'open') throw new Error('这张卡已经处理过了')
    if (actionId === 'dismiss') {
      this.store.append(projectId, { type: 'card.dismissed', cardId, by: { kind: 'human', id: 'owner' } })
      return { ok: true }
    }
    const action = card.actions.find(a => a.id === actionId)
    if (action === undefined) throw new Error('这张卡没有这个动作')
    if (actionId === 'save_memory') {
      const fact = text(action.text ?? card.body ?? card.title, 'text', 200)
      if ((project.memoryForgotten ?? []).some(item => item.section === 'facts' && item.text === fact)) throw new Error('这条用户已经忘掉了，不要再记')
      if (!(card.evidence ?? []).length) throw new Error('这张卡没有依据，不能记成长期事实')
      const events = new Map(project.events.map(event => [event.seq, event]))
      const gone = (card.evidence ?? []).map(seq => events.get(seq)).some(event => event === undefined || (event.type === 'message.posted' && !project.messages.has(event.messageId)))
      if (gone) throw new Error('这张卡的依据已经不在了，不能再记')
      this.store.append(projectId, { type: 'memory.fact.added', text: fact, evidence: card.evidence, by: { kind: 'human', id: 'owner' } })
    }
    this.store.append(projectId, { type: 'card.acted', cardId, actionId, by: { kind: 'human', id: 'owner' } })
    return { ok: true, action }
  }

  memoryForget({ projectId, section, index, text: value }) {
    const project = this.store.get(projectId)
    if (!MEMORY_SECTIONS.includes(section)) throw new Error('没有这一栏')
    const list = project.memory[section]
    const indexed = Number.isInteger(index) && index >= 0 && index < list.length ? list[index] : undefined
    // The row the page showed wins when it still carries this text; otherwise fall back to the text, so a stale index
    // cannot delete a different line.
    const item = typeof value === 'string'
      ? indexed?.text === value ? indexed : list.find(entry => entry.text === value)
      : indexed
    if (item === undefined) throw new Error('没有这一条，可能已经被改写或忘掉了')
    this.store.append(projectId, { type: 'memory.item.removed', section, text: item.text, index: list.indexOf(item), by: { kind: 'human', id: 'owner' } })
    return { ok: true }
  }

  // ------------------------------------------------------------- assistants

  author(project, key) {
    if (key === COORDINATOR) return { kind: 'assistant', id: 'coordinator' }
    if (key === MIRA) return { kind: 'assistant', id: MIRA }
    const binding = project.sessions.get(key)
    const thread = project.threads.get(key.slice(2))
    return { kind: 'assistant', id: binding?.assignee ?? thread?.assignee ?? 'worker' }
  }

  assistantPost(project, key, body, options) {
    return this.commit(project.id, this.assistantMessage(project, key, body, options), 'message').messageId
  }

  assistantMessage(project, key, body, { file_paths = [], thread_id, wokenBy = [] } = {}) {
    const content = text(body, 'text')
    if (!Array.isArray(file_paths)) throw new Error('file_paths 必须是已发布路径数组')
    if (file_paths.length && !this.files) throw new Error('项目文件服务尚未就绪')
    const attachments = this.files?.attachments(project.id, file_paths) ?? []
    // Mira watches; she speaks in the chat only to answer an @Mira the owner wrote and she has not answered yet.
    // cloud-run-06 #246: woken as an observer by a message to the coordinator, she repeated its answer in the chat
    // and added a decision nobody had asked for (bug 17). The prompt said so already; now the platform does.
    if (key === MIRA && !(project.miraAskSeq > project.miraReplySeq)) {
      throw new Error('没被点名：只有用户在消息里 @记忆助理、而你还没回过的时候才能在群聊说话。要记的用 memory_write，要提醒用户的用 card_propose，否则 no_reply。')
    }
    const threadId = key === COORDINATOR || key === MIRA ? null : key.slice(2)
    // cloud-run-25 #14 / #70, cloud-run-26 #15 / #110 / #416 / #478 (r29): 「开了两条：…→ @工程师（t_32a328bd56）」. The owner
    // sees thread titles and 「#1」「#2」, never t_ ids; a chat line carrying one is debris. Thread messages are left alone.
    // A task link [title](https://task.local/t_…) shows only its title; the id in its address is for the page, not for reading.
    if (threadId === null && /\bt_[0-9a-f]{8,12}\b/.test(content.replace(/\]\(https:\/\/task\.local\/t_[0-9a-f]{8,12}\)/g, ']()'))) throw new Error('群聊里别写线程 id（t_…）：用户看到的是线程标题和「#1」「#2」，id 他看不到也用不上。说标题，或写成链接 [任务标题](https://task.local/线程id)，这条重发一遍。')
    // cloud-run-27 #536 → #539 (r30): 「这件事归 Mira 记，她已被点名。」 — the owner had @'d Mira; woken for an acceptance that was
    // not there, the coordinator announced her instead of keeping quiet. The protocol has said so since r26; now the platform
    // does, and only while the owner's latest chat line did @Mira — 「要 Mira 答得 @Mira」 for a line that did not is his job.
    if (key === COORDINATOR && /归\s*(?:Mira|记忆助理)|(?:Mira|记忆助理|她)\s*(?:已(?:经)?)?被(?:点|@)名?|得\s*@\s*(?:Mira|记忆助理)|(?:让|由|交给)\s*(?:Mira|记忆助理)\s*(?:来)?(?:答|记|回)/i.test(content) && this.lastOwnerChatMentionedMira(project)) {
      throw new Error('用户已经 @记忆助理了，她会答；「这归记忆助理、她已被点名」这句多余，还会让用户以为她没收到。这条消息里有归你管的（验收要转达、新活要派）就只说那部分，没有就 no_reply。')
    }
    // A coordinator post about one task carries it, so the chat shows that task above the words: the task the assistant named,
    // or, when it named none, the one task whose news woke the turn. Nothing is guessed beyond that.
    let about = null
    if (key === COORDINATOR) {
      if (thread_id !== undefined && thread_id !== null && thread_id !== '') {
        if (!project.threads.has(thread_id)) throw new Error('thread_id 必须是这个项目里的任务；讲的不是某一个任务就不填')
        about = thread_id
      } else if (Array.isArray(wokenBy) && wokenBy.length === 1 && project.threads.has(wokenBy[0])) about = wokenBy[0]
    }
    return {
      type: 'message.posted', messageId: this.store.newMessageId(), threadId,
      author: this.author(project, key), trust: 'relay', text: content,
      ...(about ? { about, aboutTitle: project.threads.get(about).title } : {}),
      ...(threadId !== null ? { digest: true } : {}),
      ...(attachments.length ? { attachments } : {}),
      mentions: this.store.mentions(project, content), to: [],
    }
  }

  react(project, key, messageId, emoji) {
    if (!project.messages.has(messageId)) throw new Error('没有这条消息')
    this.store.append(project.id, { type: 'reaction.added', messageId, emoji: text(emoji, 'emoji', 16), by: this.author(project, key) })
  }

  dispatchEnvelope(project, args, sources, contextSourceIds) {
    const scope = args.scope === undefined ? '' : text(plain(args.scope), 'scope', 2000).trim()
    const constraints = dispatchList(args.constraints, 'constraints')
    const acceptance = dispatchList(args.acceptance, 'acceptance')
    const dependencies = dispatchList(args.dependencies, 'dependencies')
    if (dependencies.some(id => !project.threads.has(id))) throw new Error('dependencies 只能填当前项目的任务 id')
    const objective = text(plain(args.objective ?? args.brief), 'objective').trim()
    const original = sources.cited.map(c => c.text).join('\n')
    const instructions = [args.title, objective, args.brief, args.note, scope, ...constraints].filter(Boolean).join('\n')
    const intent = dispatchIntent(original) ?? dispatchIntent(instructions)
    const requested = dispatchMode(args.mode === undefined ? (intent ?? (args.related_thread_id ? 'continuation' : 'execution')) : args.mode)
    const related = args.related_thread_id ? project.threads.get(args.related_thread_id) : undefined
    const inheritedReadOnly = isReadOnlyEnvelope(related?.envelope)
    const restricted = intent === 'analysis' || dispatchIntent(constraints.join('\n')) === 'analysis'
    const mode = (restricted || (inheritedReadOnly && intent !== 'implementation')) && !readMode(requested) ? 'analysis' : requested
    return { version: 1, mode, readOnly: readMode(mode), cutoffSeq: sources.cutoffSeq, objective, scope, constraints,
      acceptance, dependencies, sourceIds: sources.cited.map(c => c.id), contextSourceIds }
  }

  openThread(project, args, { agentId, callId } = {}) {
    let { title, brief, note, assignee, priority, cite_message_ids, related_thread_id, computer } = args
    const teamRequest = args.team === undefined ? 'auto' : args.team
    if (!TEAM_REQUESTS.includes(teamRequest)) throw new Error('team 只能是自动、开启或关闭')
    title = plain(title); brief = plain(brief); note = plain(note)
    if (related_thread_id !== undefined && !project.threads.has(related_thread_id)) throw new Error('来源线程必须属于当前项目')
    // An executor named on purpose (an older task's, or one the owner set up) still takes the task; otherwise the project's.
    const named = typeof assignee === 'string' && assignee.trim() !== ''
    const level = priority ?? 'P2'
    if (!PRIORITIES.includes(level)) throw new Error('priority 只能是 P0 到 P3')
    text(title, 'title', 80); text(brief, 'brief')
    const sources = this.citations(project, cite_message_ids, { agentId, computer })
    const { cited, missing, omitted, automatic } = sources
    const { materials, contextSourceIds, counts } = this.dispatchMaterials(project, sources, true)
    const envelope = this.dispatchEnvelope(project, args, sources, contextSourceIds)
    const { mode, objective, scope, dependencies, acceptance, constraints } = envelope
    // 智能体团队协作 for this new task: the dispatcher's own call, then the project policy, then how big the task is.
    // Decided once, here, and stored with the opening record so the card and the executor read the same reason.
    const team = decideTeam({
      policy: project.teamPolicy ?? 'auto',
      request: teamRequest,
      complexity: taskComplexity({ title, brief, note, scope, acceptance, constraints, dependencies, materials: materials.length, priority: level, mode }),
      available: this.driver.teamAvailable?.() === true,
    })
    const id = dispatchKey(cited, agentId, callId, ['open', title.trim(), brief.trim(), plain(args.note ?? '').trim(), priority, objective, mode, scope, dependencies, acceptance, constraints, related_thread_id, computer, assignee, teamRequest])
    const prior = id && project.events.findLast(e => e.type === 'thread.opened' && e.dispatchKey === id)
    const receipt = (event, repeated) => ({ threadId: event.threadId, ...dispatchReceipt(event, repeated),
      assignee: project.members.find(m => m.id === event.assignee)?.name ?? event.assignee, mode: event.envelope.mode,
      ...(event.computerId !== undefined ? { computer: this.driver.computers?.get(event.computerId)?.name ?? event.computerId } : {}),
      team: { enabled: event.teamEnabled ?? null, source: event.teamDecision?.source ?? null, note: event.teamDecision?.note ?? '' } })
    if (prior) return receipt(prior, true)
    // Which of the owner's computers this task runs on, if the caller asked for one and the owner's words allow it.
    const place = typeof computer === 'string' && computer.trim() !== '' ? this.computerFor(project, computer, cited.map(item => item.id)) : undefined
    let member
    if (named) {
      member = this.store.memberByName(project, text(assignee, 'assignee', 40))
      if (member === undefined || member.role !== 'worker') throw new Error('assignee 一般不填：任务会交给项目的执行者。填了就必须是已有执行者的名字')
    } else member = this.executorOf(project)
    const threadId = this.store.newThreadId()
    const cardMessageId = this.store.newMessageId()
    // r23 (cloud-run-20 #7 「@工程师 @工程师 接口这活是你的…」): the chat line already opens with the assignee's @; a note that
    // repeats it (or the id) loses that prefix once.
    const cleanNote = typeof note === 'string'
      ? note.trim().replace(new RegExp(`^(?:@${[member.name, member.id].filter(Boolean).map(n => String(n).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|@')})[\\s，,：:、]*`), '').trim()
      : ''
    const name = text(title, 'title', 80)
    const openedDraft = {
      type: 'thread.opened', threadId, envelope, dispatchKey: id, dispatchCounts: { missing, omitted, automatic, ...counts },
      title: name, brief: text(brief, 'brief'), note: cleanNote,
      assignee: member.id, priority: level, openedBy: { kind: 'assistant', id: 'coordinator' }, cited, materials, cardMessageId,
      repository: project.repository ?? null, repositoryBound: true,
      // The working copy this task was opened under: a later change to the project setting does not move it.
      workspacePlan: project.workspace ?? { mode: 'shared' },
      ...(related_thread_id ? { relatedThreadId: related_thread_id } : {}),
      ...(place !== undefined ? { computerId: place } : {}),
      teamEnabled: team.enabled, teamDecision: { policy: team.policy, request: team.request, level: team.level, score: team.score, source: team.source, note: team.note, reasons: team.reasons },
      to: [workerKey(threadId)],
    }
    const cardDraft = {
      type: 'message.posted', messageId: cardMessageId, threadId: null,
      author: { kind: 'assistant', id: 'coordinator' }, trust: 'relay',
      text: named ? (cleanNote ? `@${member.name} ${cleanNote}` : `开了线程，交给 @${member.name}。`) : (cleanNote || '开了任务。'),
      mentions: named ? [member.id] : [], card: { kind: 'thread', threadId }, to: [],
    }
    // The thread card and its opening record are one fact. Writing them atomically prevents a retry after a partial
    // failure from seeing thread.opened, skipping as repeated, and leaving either an orphan task or missing card.
    const committed = this.commitBatch(project.id, [openedDraft, cardDraft])
    const opened = committed.find(event => event.type === 'thread.opened')
    return receipt(opened, false)
  }

  /** Validate the entire handoff before publishing either half. Request ids belong to one task. */
  completeDelivery(project, key, args) {
    const thread = key.startsWith('w:') && project.threads.get(key.slice(2))
    if (!thread || !project.members.some(m => m.id === thread.assignee && m.active !== false)) throw new Error('只有本任务的在职执行者才能交付')
    const threadId = thread.id
    const summary = text(args.summary, 'summary', 280).trim()
    const message = text(args.message, 'message').trim()
    const checklist = args.checklist === undefined ? undefined : this.cardChecklist(args.checklist)
    if (args.file_paths !== undefined && !Array.isArray(args.file_paths)) throw new Error('file_paths 必须是已发布路径数组')
    const paths = [...new Set(args.file_paths ?? [])]
    const supplied = args.request_id === undefined ? undefined : text(args.request_id, 'request_id', 160).trim()
    const fingerprint = createHash('sha256').update(JSON.stringify({ summary, message, paths, checklist })).digest('hex')
    // Without an explicit key, retry only within the same task revision. A later rework may deliver identical words.
    const last = project.events.findLast(e => e.threadId === threadId && e.delivery && (supplied !== undefined
      ? e.delivery.requestId === supplied
      : e.delivery.fingerprint === fingerprint && (e.seq === thread.taskRevision || e.delivery.revision === args.expected_task_revision)))
    const receipt = (event, repeat) => ({ messageId: event.delivery.messageId, threadId, seq: event.seq, requestId: event.delivery.requestId, repeat })
    if (last && last.delivery.fingerprint !== fingerprint) throw new Error('相同交付 request_id 的内容已改变；新交付请换 request_id')
    if (last?.type === 'thread.updated') {
      const latestDelivery = project.events.findLast(e => e.threadId === threadId && e.delivery)
      const settled = latestDelivery === last && (thread.state === 'review_ready' || thread.state === 'done')
      if (settled) {
        // Complete any reminder withdrawals left behind if a non-batching store stopped between its appends.
        this.retireCards(project, { threadId, before: last.at, sinceAt: thread.leftReviewAt ?? 0 }, RETIRES_DECISIONS.review_ready)
        return receipt(last, true)
      }
      // An old request_id must not report its superseded receipt as the current delivery after rework or a newer version.
      if (supplied !== undefined) throw new Error('相同交付 request_id 属于已被后续返工或新交付取代的旧版本；请先用 read_thread 核对最新交付，新交付请换 request_id')
    }
    // A previous write may have persisted only the message. Reuse it, never send it twice or overwrite newer input.
    if (last) this.checkTaskRevision(thread, last.seq)
    else this.checkTaskRevision(thread, args.expected_task_revision)
    if (thread.heldAt || thread.resolved || thread.state === 'done' || thread.gitlab?.status === 'merged') throw new Error('暂停、归档或已完成的任务不能交付，请先核对任务状态')
    if (this.store.pendingDecisions(project, threadId).length) throw new Error('还有未答的拍板，先等用户选择；问题不再成立时用 withdraw_decision 写明原因')
    const items = checklist ?? thread.checklist ?? []
    if (items.some(item => !item.done) || (thread.checklist ?? []).some(item => !items.some(next => next.text === item.text))) throw new Error('交付不能漏掉或跳过清单项，先逐项核对；需求变更请先 update_card 更新清单')
    const post = last ? Object.fromEntries(Object.entries(last).filter(([k]) => !['seq', 'at', 'projectId'].includes(k))) : this.assistantMessage(project, key, message, { file_paths: paths })
    const previous = project.events.findLast(e => e.threadId === threadId && e.type === 'thread.updated' && e.patch?.state === 'review_ready')
    const fresh = new Set()
    for (let i = project.events.length - 1; i >= 0; i--) {
      const e = project.events[i]
      if (e.seq <= (previous?.seq ?? 0)) break
      if (e.type === 'file.published' && e.by?.threadId === threadId) fresh.add(e.path)
    }
    if (fresh.size && (!paths.length || (fresh.size <= 16 && [...fresh].some(path => !paths.includes(path))))) throw new Error('file_paths 请附上本次发布的成品；超过 16 份时选最关键的 16 份')
    for (const file of post.attachments ?? []) {
      const version = project.files.get(file.path)?.versions.at(-1)
      if (version?.by?.threadId !== threadId || version.revision !== file.revision) throw new Error('请先核对并发布本任务的最新成品，再附上交付路径')
    }
    const delivery = last?.delivery ?? { requestId: supplied ?? randomUUID(), fingerprint, messageId: post.messageId, revision: thread.taskRevision }
    const patch = { state: 'review_ready', summary, ...(checklist ? { checklist } : {}) }
    const update = { type: 'thread.updated', threadId, patch, by: post.author, delivery, to: [COORDINATOR] }
    const retired = []
    this.retireCards(project, { threadId, before: update.at ?? Date.now(), sinceAt: thread.leftReviewAt ?? 0, collect: retired }, RETIRES_DECISIONS.review_ready)
    const events = [...(last ? [] : [{ ...post, delivery }]), update, ...retired]
    const committed = this.store.appendBatch ? this.store.appendBatch(project.id, events) : events.map(e => this.store.append(project.id, e))
    const result = committed.find(e => e.type === 'thread.updated')
    for (const event of committed) this.driver.deliver(event, event.type === 'message.posted' ? 'message' : event.type === 'thread.updated' ? 'thread_state' : undefined)
    return receipt(result, false)
  }

  checkTaskRevision(thread, expected) {
    if (expected !== undefined && (!Number.isSafeInteger(expected) || expected < 1 || expected !== thread.taskRevision)) throw new Error('任务版本已变化，请先 read_thread 核对最新消息与状态再操作')
  }

  cardChecklist(items) {
    if (!Array.isArray(items) || items.length > 12) throw new Error('checklist 最多 12 项')
    return items.map(item => ({ text: text(item?.text, 'checklist.text', 120), done: item?.done === true }))
  }

  updateCard(project, key, args) {
    const threadId = key.slice(2)
    const thread = project.threads.get(threadId)
    if (thread === undefined) throw new Error('只有线程里的执行者能更新卡片')
    this.checkTaskRevision(thread, args.expected_task_revision)
    const patch = {}
    if (args.title !== undefined) patch.title = text(args.title, 'title', 80)
    if (args.summary !== undefined) patch.summary = String(args.summary).slice(0, 280)
    if (args.priority !== undefined) {
      if (!PRIORITIES.includes(args.priority)) throw new Error('priority 只能是 P0 到 P3')
      patch.priority = args.priority
    }
    if (args.checklist !== undefined) patch.checklist = this.cardChecklist(args.checklist)
    if (args.state !== undefined) {
      if (!THREAD_STATES.includes(args.state)) throw new Error(`state 只能是 ${THREAD_STATES.join(' / ')}`)
      patch.state = args.state
    }
    // While a question waits for the owner the thread reads 「等你」; a worker busy on other parts does not change
    // that (cloud-run-04 #130 / #153 / #167 flipped a thread with two open questions back to working; bug 16).
    // The dropped field stays on the record as `ignored`, so a run's event log shows the guard fired; cloud-run-05
    // left no trace of it and the behaviour had to be inferred from the state never flipping (r9).
    // Delivering is held the same way (bug 18): cloud-run-09 #102 set review_ready with the pagination question still
    // open, and the platform retired the question as 「线程已交付待验收」 — the owner never got to answer it, and the
    // engineer went on believing the card was still up (#154, #162). A worker who no longer needs the answer
    // withdraws the question first (withdraw_decision, with the reason), then delivers. done and failed still retire
    // what waits: the thread is over. `wanted` keeps the dropped state on the record for the timeline and the inbox.
    const ignored = []
    let wanted
    if ((patch.state === 'working' || patch.state === 'review_ready') && thread.state === 'blocked' && this.store.pendingDecisions(project, threadId).length > 0) {
      wanted = patch.state
      delete patch.state
      ignored.push('state')
    }
    // Since 2026-12-14 a closed thread is reopened above when its executor takes it up again (Claude Projects); what follows
    // is left for a GitLab task whose MR is merged, which stays closed. The history (cloud-run-23 #438): the coordinator relayed 「加 screenshot 字段…置回待验收」 into the
    // thread the owner had accepted at #401, the engineer set working → review_ready → done again, and the history read
    // one thread accepted twice while Mira's memory and the retired cards said it was over. Follow-up work on an accepted
    // or archived thread is a new thread for the same assignee; the dropped state stays on the record as `ignored` +
    // `closed` so the timeline, the inbox and the worker's tool result all say so. failed is not closed: a retry goes
    // back to work (r26).
    let closed = false
    const reopen = patch.state !== undefined && patch.state !== 'done' && (thread.state === 'done' || thread.resolved === true) && this.reopenable(project, thread)
      ? this.reopenDraft(project, threadId, this.author(project, key), 'worker') : null
    const reopening = reopen !== null
    const baseState = reopening ? 'working' : thread.state
    if (patch.state !== undefined && patch.state !== baseState && !reopening && (thread.state === 'done' || thread.resolved === true)) {
      wanted = patch.state
      delete patch.state
      ignored.push('state')
      closed = true
    }
    // Acceptance is an owner's action even without a repository. Never trust a relay or the worker's summary.
    let receipt
    if (patch.state === 'done' && thread.state !== 'done') {
      const evidence = this.acceptanceEvidence(project, thread, args.acceptance_message_id)
      const mr = project.gitlab && thread.gitlab
      const approved = args.acceptance_message_id === undefined && mr?.approvedSha && mr.approvedSha === mr.sha && mr.approvalSeq > this.reviewBoundary(project, thread)
      if (!evidence && !approved) throw new Error('只有用户针对本次交付明确验收后才能关单；请引用用户验收原话，或由用户点击「验收通过」')
      if (mr) {
        if (!this.gitlabWorkflow) throw new Error('GitLab 验收服务尚未就绪')
        const acceptance = evidence ? this.gitlabWorkflow.acceptMessage(project.id, thread.id, evidence.id) : this.gitlabWorkflow.accept(project.id, thread.id, mr.sha)
        return acceptance.then(() => {
          if (thread.state !== 'done') throw new Error('验收期间任务状态变化，请重新核对')
          const remaining = { ...patch }; delete remaining.state
          return { ...this.updateCard(project, key, remaining), state: 'done' }
        })
      }
      receipt = evidence.id
    }
    // The same held request again is the same fact, not a second one: cloud-run-21 #161 → #176 sent `state: working`
    // twice while one question waited, the timeline said 「保持等你」 twice and Mira read it as 「线程改回进行中」. The
    // event keeps `repeat`, and the timeline and the inboxes show the first row only. A state that moved, or a question
    // that was answered / withdrawn / asked in between, makes the next held request a fresh row (r24).
    let repeat = false
    if (ignored.length > 0) {
      for (let i = project.events.length - 1; i >= 0; i--) {
        const e = project.events[i]
        if (e.threadId !== threadId) continue
        if (typeof e.type === 'string' && e.type.startsWith('decision.')) break
        if (e.type !== 'thread.updated') continue
        if (e.patch?.state !== undefined) break
        if (Array.isArray(e.ignored) && e.ignored.includes('state')) { repeat = e.wanted === wanted; break }
      }
    }
    if (Object.keys(patch).length === 0 && ignored.length === 0) return patch
    const changedState = patch.state !== undefined && patch.state !== baseState
    const updateDraft = {
      type: 'thread.updated', threadId, patch, ...(receipt ? { acceptanceMessageId: receipt } : {}), ...(ignored.length ? { ignored, wanted, ...(repeat ? { repeat: true } : {}), ...(closed ? { closed: true } : {}) } : {}), by: this.author(project, key),
      to: changedState && NOTIFY_COORDINATOR.has(patch.state) ? [COORDINATOR] : [],
      ...(changedState && !NOTIFY_COORDINATOR.has(patch.state) ? { digest: true } : {}),
    }
    // A worker taking up a closed task reopens it and records the new state together; a failed update cannot leave a
    // reopened task with no change in it, and the wake only follows the complete batch.
    const committed = this.commitBatch(project.id, [...(reopen === null ? [] : [reopen]), updateDraft])
    const event = committed.find(item => item.type === 'thread.updated')
    // Delivered, finished or failed: nothing in this thread waits for the owner any more, and Mira's
    // cards about its earlier phase ("等你拍板", "卡住了") are out of date.
    if (changedState && RETIRES_DECISIONS[patch.state] !== undefined) {
      this.retireDecisions(project, threadId, RETIRES_DECISIONS[patch.state], this.author(project, key))
      // A delivery retires the "等交付" cards from the phase before it. When a delivered thread went back to work
      // (a decision, a rework) and delivers again, only cards from that later phase go; the review card written
      // while it first sat in review_ready still stands (cloud-run-01 #253 retired one and Mira had to re-propose).
      const sinceAt = patch.state === 'review_ready' ? (thread.leftReviewAt ?? 0) : 0
      this.retireCards(project, { threadId, before: event.at, sinceAt }, RETIRES_DECISIONS[patch.state])
    }
    // The owner said 验收通过 in the task conversation and the executor closed it: land it as the owner's button does.
    if (changedState && patch.state === 'done') this.workspaces.land(project, thread)
    return patch
  }

  // Reopening, asking another question or publishing a new version invalidates the earlier receipt.
  reviewBoundary(project, thread) {
    if (thread.state !== 'review_ready' || thread.resolved || thread.heldAt || this.store.pendingDecisions(project, thread.id).length) return Infinity
    const review = project.events.findLast(e => e.threadId === thread.id && e.type === 'thread.updated' && e.patch?.state === 'review_ready')
    if (!review) return Infinity
    const changed = project.events.findLast(e => (e.type === 'file.published' && e.by?.threadId === thread.id) || (e.threadId === thread.id && (
      e.type.startsWith('decision.') || e.type === 'thread.reopened' || e.type === 'mr.publish.started' || e.type === 'mr.published' ||
      (e.type === 'thread.updated' && (e.patch?.state || e.patch?.title || e.patch?.resolved !== undefined))
    )))
    return Math.max(review.seq, changed?.seq ?? 0)
  }

  /** Only the owner's latest relevant words can accept. Match the whole instruction, not a stray clause in a quote or condition. */
  acceptanceEvidence(project, thread, messageId) {
    const after = this.reviewBoundary(project, thread)
    const message = project.events.findLast(e => e.seq > after && !e.removed && e.type === 'message.posted' && e.author?.kind === 'human' && (
      e.threadId === thread.id || (e.threadId == null && (e.text ?? '').includes(thread.title))
    ))
    const source = project.messages.get(message?.messageId)
    if (!source || source.author?.id !== 'owner' || source.trust !== 'principal' || source.handoff || source.via) return null
    if (messageId !== undefined && source.id !== messageId) return null
    let words = (source.typed ?? source.text).trim()
    if (words.length > 1000) return null
    const quoted = /^[「『“"](.+?)[」』”"]/.exec(words)
    const named = quoted ? quoted[1] === thread.title : words.startsWith(thread.title)
    if (source.threadId === null && (!named || [...project.threads.values()].filter(t => t.title === thread.title && !t.resolved).length !== 1)) return null
    if (named) words = words.slice(quoted?.[0].length ?? thread.title.length).trim().replace(/^[，,:：]\s*/, '')
    // A narrowly scoped housekeeping request following the receipt does not negate it.
    words = words.replace(/[。！!]\s*@(?:Mira|记忆助理)\s*记一下[：:]这条验收过了，以后别再提醒我。?$/i, '')
    return /^(?:(?:我看了|看过了)[，,]\s*)?(?:(?:(?:这|那)(?:张|条|个|份)(?:卡片|线程|任务)?|(?:这|那)(?:版|版本)|本次)\s*(?:可以了|没问题|不错)?[，,]?\s*)?(?:我?(?:已经|刚才)?(?:验收通过(?:了)?|验过了|收(?:了|下了|下它))|我?收下这版)(?:[，,。.!！]?\s*把卡片关掉)?[。.!！]*$/.test(words) ? source : null
  }

  requestDecision(project, key, { question, options, recommended }) {
    const threadId = key.slice(2)
    const thread = project.threads.get(threadId)
    if (thread === undefined) throw new Error('只有线程里的执行者能发起决策')
    if (thread.state === 'done' || thread.resolved === true) throw new Error('这个任务已经完成或归档了，不能再发起拍板；有后续请让协调员重新打开或新开任务')
    const wasReview = thread.state === 'review_ready'
    if (!Array.isArray(options) || options.length < 2 || options.length > 4) throw new Error('options 需要 2 到 4 个')
    const clean = options.map(option => ({
      label: text(option?.label, 'options.label', 40),
      consequence: typeof option?.consequence === 'string' ? option.consequence.slice(0, 200) : '',
    }))
    // Owner 2026-12-01: no recommendation given means none. Defaulting to the first option made the card say 「推荐」
    // on an option nobody recommended: code must not make up what the model did not say.
    const best = Number.isInteger(recommended) && recommended >= 0 && recommended < clean.length ? recommended : null
    const decisionId = this.store.newDecisionId()
    const author = this.author(project, key)
    const messageId = this.store.newMessageId()
    const ask = text(question, 'question', 200)
    // A thread may hold several open questions: cloud-run-03 lost the owner's unanswered pagination card when the
    // engineer asked about time formats next (bug 15). Only the same question asked again replaces its older copy;
    // a question that no longer applies is the worker's to withdraw.
    const waiting = this.store.pendingDecisions(project, threadId)
    const twins = waiting.filter(d => sameQuestion(d.question, ask))
    for (const twin of twins) this.retireOne(project, twin, '被新的拍板替换', author)
    const replaced = twins.map(d => d.id)
    const pending = waiting.filter(d => !twins.includes(d)).map(d => d.id)
    this.store.append(project.id, {
      type: 'message.posted', messageId, threadId, author, trust: 'relay', text: ask,
      mentions: [], card: { kind: 'decision', decisionId }, to: [],
    })
    this.store.append(project.id, {
      type: 'decision.requested', decisionId, threadId, question: ask, options: clean, recommended: best, messageId, by: author,
    })
    // Mirror the card into the project chat so the owner sees it where they are.
    this.store.append(project.id, {
      type: 'message.posted', messageId: this.store.newMessageId(), threadId: null, author, trust: 'relay',
      text: ask, mentions: [], card: { kind: 'decision', decisionId, threadId }, to: [],
    })
    // cloud-run-28 R6 → R7 (r31): 「healthz 待验收」 stayed open after the engineer, asked for two more decisions, pulled the
    // delivered thread back to 「等你」 — and its summary kept saying 待验收. Nothing waits to be accepted while a question is
    // open: the review card goes (the other side of bug ⑬), and the worker is told to rewrite the summary.
    if (wasReview) this.retireCards(project, { threadId, kinds: ['next_step'] }, '线程回到「等你」：执行者又发了拍板')
    const hint = wasReview ? '线程从「待验收」回到了「等你」，记忆助理的「待验收」卡平台已撤；摘要还写着「待验收」的话，update_card 把它改成「在等你选 X；交付的东西原样放着」' : ''
    return { decisionId, replaced, pending, wasReview, hint }
  }

  /** A worker takes back a question that no longer applies: the plan changed, the options are gone. */
  withdrawDecision(project, key, { decision_id, reason }) {
    const threadId = key.slice(2)
    if (!project.threads.has(threadId)) throw new Error('只有线程里的执行者能作废拍板')
    const decision = project.decisions.get(decision_id)
    if (decision === undefined) throw new Error('没有这个决策')
    if (decision.threadId !== threadId) throw new Error('只能作废自己线程里的拍板')
    if (decision.withdrawn) throw new Error('这条拍板已经作废了')
    if (decision.chosen !== null) throw new Error('用户已经选过了，作废不了；按用户的选择继续，或者发一张新的拍板')
    this.retireOne(project, decision, text(reason, 'reason', 200), this.author(project, key))
    return decision.id
  }

  /** Withdraw every open decision of a thread; returns their ids. */
  retireDecisions(project, threadId, reason, by) {
    const open = this.store.pendingDecisions(project, threadId)
    for (const decision of open) this.retireOne(project, decision, reason, by)
    return open.map(d => d.id)
  }

  retireOne(project, decision, reason, by) {
    const event = this.store.append(project.id, {
      type: 'decision.withdrawn', decisionId: decision.id, threadId: decision.threadId, reason, by,
    })
    this.retireCards(project, { threadId: decision.threadId, seqs: [decision.seq], before: event.at, sinceAt: decision.at }, `拍板已作废：${reason}`)
  }

  /**
   * Close Mira's open cards that a later fact made moot: cards about `threadId` created between `sinceAt` and
   * `before`, or cards whose newest evidence is one of `seqs` (next_step / reminder / open_loop only; recaps and
   * captures stay). Two run-07/08 lessons narrow it: a card that only mentions one of `seqs` among older evidence is
   * about something later and stays (run-07: a designer card cited the engineer's decision); and when a decision is
   * settled, a card written before that decision existed (run-08: 「验收卡片流样式」 from before the 圆角 question)
   * is about the delivery, not the decision, and stays. Thread done/resolved passes no `sinceAt`: everything goes.
   * The owner sees them as 已过时 with the note; Mira sees nothing to withdraw by hand.
   */
  retireCards(project, { threadId, seqs = [], before = Infinity, sinceAt = 0, kinds, collect }, note) {
    for (const card of this.store.openCards(project)) {
      if (!STALE_KINDS.has(card.kind) || (kinds !== undefined && !kinds.includes(card.kind))) continue
      const cites = seqs.includes(Math.max(...card.evidence))
      const about = threadId !== undefined && card.threadId === threadId && card.at >= sinceAt && card.at <= before
      if (!cites && !about) continue
      const withdrawn = { type: 'card.withdrawn', cardId: card.id, reason: 'stale', note: String(note).slice(0, 120), by: { kind: 'system', id: 'host' } }
      if (collect) collect.push(withdrawn)
      else this.store.append(project.id, withdrawn)
    }
  }

  relayMode(target, key, mode, sources) {
    if (mode !== undefined) dispatchMode(mode)
    if (key !== COORDINATOR || !target) {
      if (mode !== undefined) throw new Error('只有协调员能根据新的用户原话变更任务模式')
      return
    }
    const { anchor, cutoffSeq, cited, current } = sources
    const plan = target.envelope
    const threshold = plan?.modeSeq ?? plan?.cutoffSeq ?? 0
    const freshWords = cited.filter(item => Number.isFinite(item.seq) && item.seq > threshold)
    // One turn may carry several cited messages; read-only intent can live in any fresh one, not only the last anchor.
    const intent = dispatchIntent((freshWords.length ? freshWords : cited).map(item => item.text).join('\n'))
    if (mode === undefined && intent !== 'analysis') return
    const fresh = anchor && (anchor.threadId === null || anchor.threadId === target.id)
      && cutoffSeq > threshold
    if (!fresh && mode === undefined) return
    if (!fresh) throw new Error('切换模式要引用本任务上次定下模式之后的新用户原话')
    if (mode === undefined) mode = 'analysis'
    // Only words newer than the mode being replaced can veto this upgrade; older cited read-only instructions are background.
    if (!readMode(mode) && (!current || intent !== 'implementation' || freshWords.some(c => dispatchIntent(c.text) === 'analysis'))) {
      throw new Error('切换到可写模式需要本轮明确要求实施的用户原话；转述、旧消息或仅说继续不算授权')
    }
    return { mode, readOnly: readMode(mode), sourceIds: [anchor.id], cutoffSeq }
  }

  relay(project, key, { toKey, text: body, cite_message_ids, mode }, { agentId, callId } = {}) {
    const from = this.author(project, key)
    // cloud-run-27 #276 (r30): Mira relayed the owner's chat question to the coordinator — who had read it himself — and the
    // relay went out as from_thread="ra" (her key sliced like a worker's). Mira watches and tells the owner; she asks nobody.
    if (key === MIRA) throw new Error('记忆助理不转话：用户在群聊里说的，协调员已经看到了，转一遍他会答两遍；执行者线程里的话他也能自己读。你看到的没收尾的事递 open_loop 卡（动作带 reply，text 写一句用户能直接发进群聊的「@协调员 新开一条给工程师：…」），要不要开新线程由用户定。')
    const fromThreadId = key.startsWith('w:') ? key.slice(2) : undefined
    const toThreadId = toKey === COORDINATOR ? undefined : toKey.slice(2)
    if (toThreadId !== undefined && !project.threads.has(toThreadId)) throw new Error('没有这个线程')
    const content = text(body, 'text')
    const sources = this.citations(project, cite_message_ids, { agentId, key })
    const { cited, missing, omitted, automatic } = sources
    const id = dispatchKey(cited, agentId, callId, ['relay', key, toKey, content.trim(), mode])
    const prior = id && project.events.findLast(e => e.type === 'relay.sent' && e.dispatchKey === id && !e.removed)
    if (prior) return { relayId: prior.relayId, ...dispatchReceipt(prior, true), mode: prior.modeChange?.mode }
    const target = project.threads.get(toThreadId)
    const followUp = key === COORDINATOR ? `请用 open_thread 新开后续任务，related_thread_id 填 ${toThreadId}` : `请用 message_coordinator 请协调员新开后续任务，并带上这个任务 id：${toThreadId}`
    if (target?.gitlab?.status === 'merged') throw new Error(`任务已经合并，不能重新打开。${followUp}`)
    if (target && project.members.find(m => m.id === target.assignee)?.active === false) {
      throw new Error(`这位成员已移出项目，这条话没有转发；${key === COORDINATOR ? `请用 open_thread 新开任务交给在职成员，related_thread_id 填 ${toThreadId}` : `请用 message_coordinator 请协调员新开任务交给在职成员，并带上这个任务 id：${toThreadId}`}`)
    }
    const modeChange = this.relayMode(target, key, mode, sources)
    const { materials, counts } = this.dispatchMaterials(project, sources, key === COORDINATOR && !!target)
    const relayId = this.store.newMessageId()
    const reopen = target?.state === 'done' || target?.resolved === true
      ? this.reopenDraft(project, toThreadId, from, 'relay', { cause: { kind: 'relay', id: relayId } }) : null
    const relayDraft = {
      type: 'relay.sent', relayId, from, fromThreadId, toThreadId, dispatchKey: id, dispatchCounts: { missing, omitted, automatic, ...counts },
      text: content, cited, materials, ...(modeChange ? { modeChange } : {}), to: [toKey],
    }
    // Reopen and delivered words are one transaction: neither a failed write nor a wake may leave a contentless reopen.
    const committed = this.commitBatch(project.id, [...(reopen === null ? [] : [reopen]), relayDraft])
    const event = committed.find(item => item.type === 'relay.sent')
    return { relayId, ...dispatchReceipt(event), mode: modeChange?.mode }
  }

  // ------------------------------------------------------------- Mira

  writeMemory(project, key, sections) {
    if (key !== MIRA) throw new Error('只有记忆助理能写记忆')
    const memory = {}
    const aliases = { open_loops: 'openLoops' }
    for (const section of MEMORY_SECTIONS) {
      const raw = sections[section] ?? sections[Object.keys(aliases).find(a => aliases[a] === section) ?? '']
      if (raw === undefined) { memory[section] = project.memory[section]; continue }
      if (!Array.isArray(raw) || raw.length > 12) throw new Error(`${section} 要是数组，最多 12 条`)
      memory[section] = raw.map(item => ({
        text: text(typeof item === 'string' ? item : item?.text, `${section}.text`, 120),
        evidence: seqList(typeof item === 'string' ? [] : item?.evidence_seq ?? item?.evidence, `${section}.evidence_seq`),
      }))
    }
    const forgotten = new Set((project.memoryForgotten ?? []).map(item => `${item.section}\u0000${item.text}`))
    let dropped = 0
    for (const section of MEMORY_SECTIONS) {
      const kept = memory[section].filter(item => !forgotten.has(`${section}\u0000${item.text}`))
      dropped += memory[section].length - kept.length
      memory[section] = kept
    }
    const missing = MEMORY_SECTIONS.flatMap(s => memory[s].filter(i => i.evidence.length === 0).map(i => i.text))
    if (missing.length > 0) throw new Error(`这些条目没有 evidence_seq，没有证据的不写：${missing.slice(0, 3).join('；')}`)
    const events = new Map(project.events.map(event => [event.seq, event]))
    for (const section of MEMORY_SECTIONS) for (const item of memory[section]) {
      // Keep unchanged legacy entries readable; do not block an unrelated cleanup or silently delete history.
      if (project.memory[section].some(old => old.text === item.text && JSON.stringify(old.evidence) === JSON.stringify(item.evidence))) continue
      const sources = item.evidence.map(seq => events.get(seq))
      if (sources.some(source => source === undefined)) throw new Error(`记忆「${item.text.slice(0, 30)}」引用了本项目不存在的 evidence_seq，请核对实际动态再写`)
      if (sources.some(source => source.type === 'message.posted' && !project.messages.has(source.messageId))) {
        throw new Error(`记忆「${item.text.slice(0, 30)}」引用的消息已经被删掉了，请引用现在还站得住的原话`)
      }
      if (section === 'facts' && !sources.some(source => FACT_EVIDENCE.has(source.type)
        || (source.type === 'thread.updated' && typeof source.patch?.summary === 'string' && source.patch.summary.trim())
        || (source.type === 'card.acted' && source.actionId === 'save_memory'))) {
        throw new Error(`长期事实「${item.text.slice(0, 30)}」不能只凭状态或会话记账事件写入；请引用用户原话、已选决定、项目说明或真实交付陈述。平台规则和推测不要写入 facts`)
      }
    }
    // r31: the event records that the loose-end reminder fired (`hinted`), so QA can see it without the tool's return text.
    const loose = this.looseEnds(project, memory.openLoops)
    this.store.append(project.id, { type: 'memory.updated', memory, by: this.author(project, key), ...(loose.length ? { hinted: loose.length } : {}) })
    const summary = MEMORY_SECTIONS.map(s => `${s} ${memory[s].length}`).join('，')
    const note = dropped ? `；有 ${dropped} 条是用户让忘掉的，没有写回` : ''
    return loose.length === 0 ? summary + note : `${summary}${note}。提醒：${loose.join('；')}`
  }

  /**
   * open_loops whose evidence sits in a thread accepted since, with no open_loop card on that thread and no sign the owner
   * deferred the thing himself. cloud-run-27 #412 (r30): Mira wrote 「翻页插卡三选一取舍待定，接口线程已关，要做得新开一条」 into
   * open_loops and went quiet — the owner never sees a memory row. Named back to her on the memory_write result, in the same turn.
   */
  looseEnds(project, loops) {
    const out = []
    for (const loop of loops) {
      if (/你说|用户(?:自己)?说|他说|先不选|下一版|以后再|之后再|暂缓|不做了|搁置/.test(loop.text)) continue
      const threads = new Set(loop.evidence.map((seq) => {
        const e = project.events.find(x => x.seq === seq)
        return e?.threadId ?? e?.toThreadId ?? e?.fromThreadId ?? undefined
      }).filter(id => typeof id === 'string'))
      for (const threadId of threads) {
        const thread = project.threads.get(threadId)
        if (thread === undefined || thread.state !== 'done' || thread.resolved === true) continue
        const carded = project.cardOrder.map(id => project.cards.get(id)).some(c => c.kind === 'open_loop' && c.threadId === threadId && !['stale', 'withdrawn', 'expired'].includes(c.state))
        if (carded) continue
        out.push(`「${loop.text.slice(0, 30)}」的依据在已关单的线程「${thread.title.slice(0, 24)}」里：没人在做、也没有拍板卡等用户，而用户看不到记忆里的这一行——这是没收尾的事，这一轮就递一张 open_loop 卡（thread_id 挂这条线程，动作带 reply，text 写一句用户能直接发进群聊的「@协调员 新开一条给工程师：…」）。用户自己说「先不选」「下一版再」的不算，那是他定的`)
      }
    }
    return out
  }

  /** Whether the owner's latest chat line @'d Mira — the case where the coordinator must not point at her (r30). */
  lastOwnerChatMentionedMira(project) {
    for (let i = project.events.length - 1; i >= 0; i--) {
      const e = project.events[i]
      if (e.removed === true) continue
      if (e.type === 'message.posted' && e.author?.kind === 'human' && !e.threadId) return Array.isArray(e.mentions) && e.mentions.includes(MIRA)
    }
    return false
  }

  /**
   * Why a card would be stale the moment it lands, or undefined. Mira acts on an inbox snapshot; by the time she
   * proposes, the decision she cites may be answered or withdrawn, or the thread accepted — the same facts that
   * retireCards() closes cards over a moment later. Refusing up front keeps a “等你拍板” for a settled decision out
   * of the owner's stack, and the error tells Mira what happened instead of leaving her to guess. Recaps and
   * captures describe the past, so they may cite anything.
   */
  mootCard(project, { kind, threadId, evidence, title, body }) {
    if (!STALE_KINDS.has(kind)) return undefined
    // The newest fact the card points at is a question that has since been settled: the card comes from a stale
    // snapshot. A card that also cites something newer (the delivery, the answer) is about that newer thing.
    const last = Math.max(...evidence)
    // The question is on the record three times: the thread message, the decision event, the chat mirror. cloud-run-24 #54
    // cited the mirror (#42) of a question answered at #47 and slipped past this check (r27).
    const cited = project.events.find(e => e.seq === last)
    const decision = [...project.decisions.values()].find(d => d.seq === last)
      ?? (cited?.type === 'message.posted' && cited.card?.kind === 'decision' ? project.decisions.get(cited.card.decisionId) : undefined)
    if (decision !== undefined) {
      const question = decision.question.slice(0, 40)
      if (decision.withdrawn) return `不用递：这张卡最新的依据 ${decision.seq} 是拍板「${question}」，它已作废（${decision.withdrawReason || '问题已经不成立'}）。重新 inbox_read 看现在的状态；要记就更新 memory。`
      if (decision.chosen !== null) return `不用递：这张卡最新的依据 ${decision.seq} 是拍板「${question}」，用户已经选了「${decision.options[decision.chosen]?.label ?? decision.chosen}」。要记就写进 memory 的 decisions。`
    }
    if (threadId !== undefined) {
      const thread = project.threads.get(threadId)
      if (thread?.resolved === true) return `不用递：线程「${thread.title.slice(0, 24)}」已经归档，关于它的 ${kind} 卡会立刻过时。`
      // cloud-run-25 #354 (r28): the engineer wrote 「错误码格式等用户之后定」, never put it to the owner, delivered, and the
      // thread was accepted — the loose end a closed thread leaves is exactly an open_loop, and nothing further happens
      // to a done thread that could make the card stale (archiving retires it). next_step / reminder about a done thread
      // still have nothing left for the owner to do.
      if (thread?.state === 'done' && kind !== 'open_loop') return `不用递：线程「${thread.title.slice(0, 24)}」已经完成，关于它的 ${kind} 卡会立刻过时${kind === 'next_step' ? '；它留下的尾巴（没定的事、没发的拍板）用 open_loop 递，动作带 reply 请协调员新开一条' : ''}。`
      // cloud-run-22 #44: 「接口可验收了 · 工程师已按你选的页码分页交付」 went up while the engineer was still reworking after
      // the answer (thread working); the platform retired it four seconds later as 「线程已交付待验收」. A delivery the owner
      // can act on exists once the thread waits on them (r25).
      if (kind === 'next_step' && thread?.state === 'working' && /验收|交付|做完|写完|可以看/.test(`${title ?? ''}${body ?? ''}`)) {
        return `不用递：线程「${thread.title.slice(0, 24)}」还在「进行中」，没到待验收——执行者置 review_ready 时你会收到通知，到时再递验收卡。`
      }
    }
    return undefined
  }

  proposeCard(project, key, { kind, title, body, thread_id, evidence_seq, actions, confidence }) {
    if (key !== MIRA) throw new Error('只有记忆助理能递卡')
    if (!CARD_KINDS.includes(kind)) throw new Error(`kind 只能是 ${CARD_KINDS.join(' / ')}`)
    const threadId = typeof thread_id === 'string' && thread_id ? thread_id : undefined
    if (threadId !== undefined && !project.threads.has(threadId)) throw new Error('没有这个线程')
    const evidence = seqList(evidence_seq, 'evidence_seq')
    if (evidence.length === 0 && kind !== 'morning') throw new Error('evidence_seq 不能为空：卡片里的事实要能指出来自哪条动态')
    const events = new Map(project.events.map(event => [event.seq, event]))
    const sources = evidence.map(seq => events.get(seq))
    if (sources.some(source => source === undefined)) throw new Error('evidence_seq 引用了不存在的动态')
    if (sources.some(source => source.type === 'message.posted' && !project.messages.has(source.messageId))) throw new Error('evidence_seq 引用的消息已经被删掉了')
    // cloud-run-24 #146 / #297 (r27): 「序号（seq）60 卡片流样式…」 went to the owner. seq is the platform's bookkeeping, not
    // something the owner can see or look up; the citation belongs in evidence_seq, the body names the thread and the speaker.
    if (/\bseq\b/i.test(`${title ?? ''}${body ?? ''}`)) throw new Error('标题和正文里别写 seq：用户看不到事件序号，也查不到。出处放 evidence_seq，正文说清是哪条线程、谁说的。')
    const moot = this.mootCard(project, { kind, threadId, evidence, title, body })
    if (moot !== undefined) throw new Error(moot)
    const clean = (Array.isArray(actions) ? actions : []).slice(0, 3).map((action) => {
      const id = typeof action === 'string' ? action : action?.id
      if (!CARD_ACTIONS.includes(id)) throw new Error(`actions 只能是 ${CARD_ACTIONS.join(' / ')}`)
      if (id === 'open_thread' && threadId === undefined) throw new Error('open_thread 需要 thread_id')
      const extra = typeof action === 'object' && typeof action?.text === 'string' ? { text: action.text.slice(0, 400) } : {}
      if ((id === 'reply' || id === 'copy_text') && extra.text === undefined) throw new Error(`${id} 需要 text`)
      return { id, ...ACTION_LABEL[id], ...extra }
    }).filter((action, i, all) => all.findIndex(a => a.id === action.id) === i) // one button per action: two “回一句” read as a glitch
    if (threadId !== undefined && !clean.some(a => a.id === 'open_thread')) clean.unshift({ id: 'open_thread', ...ACTION_LABEL.open_thread })
    const today = dayKey(Date.now())
    const cards = project.cardOrder.map(id => project.cards.get(id))
    // Cards the platform retired as stale, or Mira withdrew herself, give their slot back (run-08: three cards by
    // 18:00, one of them retired by a withdrawn decision, and Mira had no budget left to put the review card back).
    const todays = cards.filter(c => c.kind !== 'morning' && dayKey(c.at) === today && c.state !== 'stale' && c.state !== 'withdrawn')
    if (kind !== 'morning' && todays.length >= DAILY_CARDS) throw new Error(`今天已经发了 ${DAILY_CARDS} 张卡，把最重要的留到明天；可以用 card_withdraw 撤回一张再发`)
    const open = cards.filter(c => c.state === 'open')
    const twin = open.find(c => c.kind === kind && (threadId !== undefined ? c.threadId === threadId : c.title === title))
    const cardId = this.store.newCardId()
    const level = typeof confidence === 'number' && confidence >= 0 && confidence <= 1 ? confidence : undefined
    this.store.append(project.id, {
      type: 'card.proposed', cardId, kind, title: text(title, 'title', 24), body: typeof body === 'string' ? body.slice(0, 160) : '',
      threadId, actions: clean, evidence, confidence: level, by: this.author(project, key),
      ...(twin !== undefined ? { supersedes: twin.id } : {}),
    })
    // Keep the stack short: the oldest open card beyond the cap expires.
    const stillOpen = project.cardOrder.map(id => project.cards.get(id)).filter(c => c.state === 'open')
    for (const old of stillOpen.slice(0, Math.max(0, stillOpen.length - MAX_OPEN_CARDS))) {
      this.store.append(project.id, { type: 'card.withdrawn', cardId: old.id, reason: 'expired', by: { kind: 'system', id: 'host' } })
    }
    return { cardId, superseded: twin?.id }
  }

  withdrawCard(project, key, cardId, reason) {
    if (key !== MIRA) throw new Error('只有记忆助理能撤卡')
    const card = project.cards.get(cardId)
    if (card === undefined) throw new Error('没有这张卡')
    if (card.state !== 'open') throw new Error('这张卡已经不在了')
    this.store.append(project.id, { type: 'card.withdrawn', cardId, reason: typeof reason === 'string' ? reason.slice(0, 200) : '', by: this.author(project, key) })
  }
}

/** The same question asked twice, give or take punctuation and spaces. */
function sameQuestion(a, b) {
  const norm = q => String(q).toLowerCase().replace(/[\s，。？?！!、：:；;「」『』“”"'（）()【】\[\]]/g, '')
  return norm(a) === norm(b)
}
