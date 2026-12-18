import { DELIVERED, NUDGE, UNANSWERED, rolePrompt, wakeText } from '../protocol.js'

const writes = new Set(['write', 'edit', 'bash', 'device_fs_write', 'device_exec'])

export function isReadOnly(project, key) {
  const plan = key.startsWith('w:') && project.threads.get(key.slice(2))?.envelope
  if (typeof plan?.readOnly === 'boolean') return plan.readOnly
  return ['analysis', 'review', 'research'].includes(plan?.mode)
}

export function allowedTool(project, key, name) {
  // The lab has no local scheduler. A host cannot upload the node's workspace by path either.
  if (name === 'schedule_wake' || name === 'cancel_wake') return false
  return !writes.has(name) || !isReadOnly(project, key)
}

export function runtimePrompt(project, key, allowed) {
  return [rolePrompt(project, key, { platformOnly: true }),
    '## 本次运行环境（以实际工具清单为准）',
    '这是平台唤醒，不是原生对话。纯文本不会送达用户；需要回复请用 post_message，确实不用回复才用 no_reply。',
    isReadOnly(project, key) && '只读任务：不改工作目录或业务文件，不执行命令、不写设备；可用消息交付分析，工具清单有 project_files_write 时可显式发布报告到共享库。',
    !allowed.has('read') && '没有本机文件或命令工具。不能假定能操作工作区、Git 或用户电脑。',
    !allowed.has('artifact_publish') && '无法从工作目录发布文件；仅使用实际可用的项目工具。',
    '材料通道仅传文本，不能保证能打开图片、二进制附件或本机副本。不可读时说明限制，不要猜测。',
  ].filter(Boolean).join('\n')
}

// Ephemeral receipts needed by the next tool in the same wake. Never trust these to authorize an action.
export function turnState(turn) {
  return { ...(turn.published === true ? { published: true } : {}),
    ...(Number.isSafeInteger(turn.lastPostSeq) ? { lastPostSeq: turn.lastPostSeq } : {}),
    ...(turn.delivery && typeof turn.delivery === 'object' ? { delivery: turn.delivery } : {}),
    ...(turn.deliveryFailed ? { deliveryFailed: true } : {}) }
}

// Tool calls run in separate transactions. Keep only the successful receipts for this wake.
export async function trackTool(turn, name, invoke, exec) {
  let value
  try { value = await invoke() } catch (error) {
    if (name === 'complete_delivery') turn.deliveryFailed = true
    throw error
  }
  if (name === 'inbox_read') {
    turn.readThrough = Math.max(turn.readThrough ?? 0, value.readThrough ?? 0)
    return value.text
  }
  turn.platform ||= value.platform;turn.replied ||= value.replied;turn.published ||= value.published
  if (value.delivery && typeof value.delivery === 'object') turn.delivery = value.delivery
  if (Number.isSafeInteger(value.lastPostSeq)) turn.lastPostSeq = value.lastPostSeq
  if (name === 'complete_delivery' || name === 'post_message') turn.deliveryFailed = false
  if (value.concluded) exec.concludeTurn?.()
  return value.result
}

export async function deliverWake(project, key, unread, reason, continuity, turn, deliver) {
  const addressed = unread.some(e => e.type === 'message.posted' && e.author?.kind === 'human' && e.to?.includes(key))
  const pending = () => (turn.readThrough ?? 0) < (unread.at(-1)?.seq ?? 0)
  const needsReply = () => (addressed || turn.published) && !turn.replied
  await deliver(wakeText(project, key, unread, reason, continuity, { platformOnly: true }))
  const reminders = []
  if (pending()) reminders.push('先调用 inbox_read（不要用 peek），有未读就继续分页读完；不要重复已经成功的操作。')
  if (turn.deliveryFailed) reminders.push('交付未成功；核对原错误后重新提交，不能宣称已交付。')
  else if (!turn.platform) reminders.push(NUDGE)
  else if (needsReply()) reminders.push(turn.published ? DELIVERED : UNANSWERED)
  if (reminders.length) await deliver(reminders.join('\n'))
  if (pending()) throw new Error('本次唤醒的收件箱尚未读完，未确认消息')
  if (turn.deliveryFailed || !turn.platform || needsReply()) throw new Error('本轮未成功回复或交付，未确认消息')
  return { silent: false, nudged: reminders.length > 0, unanswered: false }
}
