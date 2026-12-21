import { randomBytes } from 'node:crypto'
import { EXTERNAL_PROVIDERS } from './external-runtime.js'

const FIELDS = new Set(['id', 'name', 'role', 'persona', 'modelSelection', 'runtimeSelection', 'teamEnabled'])
const RESERVED = new Set(['owner', '我', '用户', 'user'])
/** Provider, model and effort ids share one conservative shape; anything else is refused, never guessed. */
const MODEL_ID = /^[a-zA-Z0-9][a-zA-Z0-9_./:@+-]{0,159}$/

export function normalizeMembers(input, previous) {
  // v4: executors are added per task, so a project may have none yet.
  if (!Array.isArray(input) || input.length < 2 || input.length > 12) throw new Error('成员需要包含项目助理和记忆助理，最多 12 位助理')
  const ids = new Set(), names = new Set(), old = new Map(previous.map(m => [m.id, m]))
  const members = input.map(raw => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('成员格式无效')
    for (const key of Object.keys(raw)) if (!FIELDS.has(key)) throw new Error(`成员不接受 ${key} 字段`)
    const existing = raw.id ? old.get(raw.id) : null
    if (raw.id && (!existing || existing.kind !== 'assistant' || existing.active === false)) throw new Error('不存在或已移除的成员不能覆盖；请添加新成员')
    const id = existing?.id ?? 'a_' + randomBytes(5).toString('hex')
    if (ids.has(id)) throw new Error('成员 id 不能重复')
    const role = existing?.role ?? 'worker'
    if (raw.role !== undefined && raw.role !== role) throw new Error('成员职责不能更换；新增成员只能是执行者')
    if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 40 || /[@\r\n<>]/.test(raw.name)) throw new Error('成员名需要 1–40 字，不含 @、换行或尖括号')
    const typed = raw.name.trim(), name = id === 'mira' && typed === 'Mira' ? existing.name : typed, normalized = name.toLowerCase()
    if (RESERVED.has(normalized) || names.has(normalized)) throw new Error('成员名不能重复或使用用户名称')
    if (id === 'mira' && name !== existing.name) throw new Error('记忆助理的名称不能改')
    if (typeof raw.persona !== 'string' || raw.persona.length > 4000) throw new Error('成员职责说明最多 4000 字')
    // An omitted modelSelection means "leave this member's stored pick alone": a settings page can send only what its
    // owner changed without rolling back a model picked meanwhile on the assistant page. New members start with null;
    // an explicit null is still a request to clear the pick.
    let modelSelection = existing?.modelSelection ?? null
    if (raw.modelSelection !== undefined) {
      if (raw.modelSelection === null) modelSelection = null
      else {
        const value = raw.modelSelection
        if (typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !['provider', 'model', 'reasoningEffort'].includes(k))) throw new Error('模型配置只接受 provider、model 和 reasoningEffort')
        for (const key of ['provider', 'model']) if (typeof value[key] !== 'string' || !MODEL_ID.test(value[key])) throw new Error('模型配置需要有效的 provider 和 model')
        // An effort is a catalog id or null: null says "the model's own default" out loud, which is different from an
        // old selection that never named one (that one keeps whatever effort the conversation already runs with).
        let effort
        const hasEffort = Object.prototype.hasOwnProperty.call(value, 'reasoningEffort')
        if (hasEffort) {
          const named = value.reasoningEffort
          // '' is accepted as the model default too: the action paths already read it that way, and a page that
          // clears a select can send it. It is stored as null so every reader sees one spelling.
          if (named !== null && named !== '' && (typeof named !== 'string' || !MODEL_ID.test(named))) throw new Error('思考强度需要是模型目录里的 id，或 null（模型默认）')
          effort = named === '' ? null : named
        }
        modelSelection = { provider: value.provider, model: value.model, ...(hasEffort ? { reasoningEffort: effort } : {}) }
      }
    }
    // Whether this assistant's Sessions run DSH's agent-team mode. An omitted field keeps the stored value, so a
    // settings page that only changed a name cannot flip a switch another page just moved; null follows DSH's default.
    let teamEnabled = existing?.teamEnabled ?? null
    if (raw.teamEnabled !== undefined) {
      if (raw.teamEnabled !== null && typeof raw.teamEnabled !== 'boolean') throw new Error('智能体团队协作只能是开启、关闭或跟随默认')
      teamEnabled = raw.teamEnabled
    }
    let runtimeSelection = null
    if (raw.runtimeSelection !== null && raw.runtimeSelection !== undefined) {
      const value = raw.runtimeSelection
      if (typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !['provider', 'deviceId'].includes(k))) throw new Error('运行配置只接受 provider 和 deviceId')
      if (value.provider !== 'dsh' && !EXTERNAL_PROVIDERS.includes(value.provider)) throw new Error(`运行方式不可用：${String(value.provider)}；请从页面列出的执行器中选择`)
      if ((value.deviceId ?? 'local') !== 'local') throw new Error('外部 runtime 目前只能放在 DSH 所在机器')
      if (role !== 'worker' && value.provider !== 'dsh') throw new Error('只有执行者可以切换外部 runtime')
      if (value.provider !== 'dsh') runtimeSelection = { provider: value.provider, deviceId: 'local' }
    }
    ids.add(id);names.add(normalized)
    return { ...existing, id, kind: 'assistant', role, name, persona: raw.persona.trim(), modelSelection, teamEnabled, runtimeSelection, active: true }
  })
  if (!members.some(m => m.id === 'coordinator' && m.role === 'coordinator') || !members.some(m => m.id === 'mira' && m.role === 'memory')) throw new Error('必须保留项目助理和记忆助理')
  if (members.some(m => members.some(other => other.id !== m.id && other.id.toLowerCase() === m.name.toLowerCase()))) throw new Error('成员名不能与其他成员的 id 冲突')
  // Keep historical names and identities; removed workers cannot be addressed or reassigned.
  return [previous.find(m => m.id === 'owner'), ...members, ...previous.filter(m => m.kind === 'assistant' && !ids.has(m.id)).map(m => ({ ...m, active: false }))].filter(Boolean)
}

/** An active assistant of a project, by id or by name (either case). */
export function findAssistant(project, ref) {
  const wanted = String(ref ?? '').trim().toLowerCase()
  const active = project.members.filter(m => m.kind === 'assistant' && m.active !== false)
  const found = active.find(m => m.id.toLowerCase() === wanted || m.name.toLowerCase() === wanted)
  if (!found) throw new Error(`没有这个成员：${ref ?? ''}；可选：${active.map(m => m.name).join('、')}`)
  return found
}

/**
 * A model DSH offers, from its model catalog: `default` (or nothing) follows DSH's default; otherwise a model id,
 * with the provider when more than one provider offers that id. Anything else is refused, never guessed.
 */
export function pickModel(catalog, { provider, model, reasoningEffort } = {}) {
  const wanted = typeof model === 'string' ? model.trim() : ''
  if (wanted === '' || wanted === 'default') return null
  const groups = (catalog?.groups ?? []).filter(g => (!provider || g.id === provider) && g.models.some(m => m.id === wanted))
  if (groups.length === 0) throw new Error(`模型不可用：${provider ? provider + '/' : ''}${wanted}；只能从 DSH 已接入的模型里选`)
  if (groups.length > 1) throw new Error(`${wanted} 在多个服务商下都有，请写明 provider：${groups.map(g => g.id).join('、')}`)
  const group = groups[0], entry = group.models.find(m => m.id === wanted)
  // undefined leaves the key out (an old caller that never named an effort); null says "model default" explicitly.
  const hasEffort = reasoningEffort !== undefined
  let effort = null
  if (hasEffort && reasoningEffort !== null && reasoningEffort !== '') {
    if (typeof reasoningEffort !== 'string') throw new Error('思考强度需要是模型目录里的 id，或 null（模型默认）')
    const efforts = entry.reasoning?.efforts ?? []
    if (!efforts.some(e => e.id === reasoningEffort)) {
      const choices = efforts.map(e => e.name || e.id).join('、')
      throw new Error(choices ? `模型 ${wanted} 没有「${reasoningEffort}」这一档思考强度；可选：${choices}` : `模型 ${wanted} 不支持设置思考强度`)
    }
    effort = reasoningEffort
  }
  return { provider: group.id, model: wanted, ...(hasEffort ? { reasoningEffort: effort } : {}) }
}

/** A model's display name from the catalog, falling back to its ids. */
export function modelLabel(catalog, selection) {
  if (!selection) return 'DSH 默认模型'
  const group = (catalog?.groups ?? []).find(g => g.id === selection.provider)
  const model = group?.models.find(m => m.id === selection.model)
  return model ? (model.name || model.id) : `${selection.provider}/${selection.model}`
}

/** The effort a selection names, as people read it; empty when it names none (model default or an old selection). */
export function effortLabel(catalog, selection) {
  if (!selection?.reasoningEffort) return ''
  const model = (catalog?.groups ?? []).find(g => g.id === selection.provider)?.models.find(m => m.id === selection.model)
  const effort = (model?.reasoning?.efforts ?? []).find(e => e.id === selection.reasoningEffort)
  return effort ? (effort.name || effort.id) : selection.reasoningEffort
}

/**
 * Whether two stored selections are the same instruction. An absent effort and an explicit null are different: the
 * first keeps the effort a conversation already runs with, the second asks for the model's own default.
 */
export function sameModelSelection(a, b) {
  if (a === b) return true
  if (!a || !b) return false
  if (a.provider !== b.provider || a.model !== b.model) return false
  const left = Object.prototype.hasOwnProperty.call(a, 'reasoningEffort'), right = Object.prototype.hasOwnProperty.call(b, 'reasoningEffort')
  return left === right && (left ? (a.reasoningEffort ?? null) === (b.reasoningEffort ?? null) : true)
}

/** "V4-Pro（高强度）" for messages and rows that must say both. */
export function selectionLabel(catalog, selection) {
  const effort = effortLabel(catalog, selection)
  return effort ? `${modelLabel(catalog, selection)}（${effort}）` : modelLabel(catalog, selection)
}
