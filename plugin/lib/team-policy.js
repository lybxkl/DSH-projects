/**
 * 智能体团队协作 for a new task: the project's policy, the dispatcher's request, and how complex the task is.
 *
 * DSH's team mode is one switch per root Session. Turning it on for every task costs nothing when a task is small,
 * but it changes how the executor works (it may split the job and wait for teammates), so the default is a judgement
 * about the task itself. Everything here is deterministic and explainable: the same task always gets the same answer,
 * and the receipt says which rule decided it.
 */

export const TEAM_POLICIES = ['auto', 'always', 'never', 'inherit']
export const TEAM_REQUESTS = ['auto', 'on', 'off']
/** Score at which a task is treated as big enough to be worth splitting. */
export const TEAM_SCORE_THRESHOLD = 4

const BIG_WORDS = /重构|重写|迁移|全量|批量|端到端|多个模块|多处|并行|同时改|拆分|架构|联调|回归|测试覆盖|前后端|接口契约|数据库|部署|上线|性能优化|安全审计|兼容/gi
const READ_ONLY = new Set(['analysis', 'review', 'research'])

const textOf = value => typeof value === 'string' ? value : Array.isArray(value) ? value.join('\n') : ''

/**
 * How much work one dispatch describes, as a small explainable score.
 * An analysis, review or research task never counts: it inspects and reports, so a team would only duplicate the reading.
 */
export function taskComplexity(input = {}) {
  const mode = typeof input.mode === 'string' ? input.mode : ''
  const reasons = []
  if (READ_ONLY.has(mode)) return { score: 0, level: 'low', reasons: ['分析、审查或调研类任务，一个人读完就够'] }
  let score = 0
  const body = [textOf(input.title), textOf(input.brief), textOf(input.note), textOf(input.scope)].join('\n').trim()
  const chars = [...body].length
  if (chars >= 400) { score += 2; reasons.push('任务说明很长，含多处要求') }
  else if (chars >= 150) { score += 1; reasons.push('任务说明不算短') }
  const acceptance = Array.isArray(input.acceptance) ? input.acceptance.filter(item => textOf(item).trim()) : []
  if (acceptance.length >= 3) { score += 2; reasons.push(`验收条件 ${acceptance.length} 条`) }
  else if (acceptance.length === 2) { score += 1; reasons.push('验收条件 2 条') }
  const constraints = Array.isArray(input.constraints) ? input.constraints.filter(item => textOf(item).trim()) : []
  if (constraints.length >= 2) { score += 1; reasons.push('有明确的边界与禁止项') }
  const dependencies = Array.isArray(input.dependencies) ? input.dependencies.filter(Boolean) : []
  if (dependencies.length >= 1) { score += Math.min(dependencies.length, 2); reasons.push(`依赖 ${dependencies.length} 个已有任务`) }
  const materials = Number.isSafeInteger(input.materials) ? input.materials : 0
  if (materials >= 3) { score += 1; reasons.push(`带 ${materials} 份材料要一起看`) }
  const words = [...new Set((body.match(BIG_WORDS) ?? []).map(word => word.toLowerCase()))]
  if (words.length >= 3) { score += 2; reasons.push(`涉及${words.slice(0, 3).join('、')}`) }
  else if (words.length >= 1) { score += 1; reasons.push(`涉及${words[0]}`) }
  const scopeText = textOf(input.scope)
  if (scopeText.includes('、') || (/(?:和|与|以及|\/)/.test(scopeText) && [...scopeText].length >= 20)) { score += 1; reasons.push('范围里有好几件事') }
  if (input.priority === 'P0') { score += 1; reasons.push('最紧急的一档') }
  const level = score >= TEAM_SCORE_THRESHOLD ? 'high' : score >= 2 ? 'medium' : 'low'
  return { score, level, reasons: reasons.length ? reasons : ['这是一件单点的小事'] }
}

/**
 * The team mode a new task starts with.
 *
 * `request` is the dispatcher's own call (auto/on/off); `policy` is the project setting. An explicit request wins,
 * then the policy; 自动 only lifts a big task up to 开启 and otherwise stores 跟随执行者, so a small task still honours
 * the per-assistant switch. `enabled: null` means 跟随 DSH 默认, which is also what a host without the service gets:
 * storing true there would promise a mode nothing can switch.
 */
export function decideTeam({ policy = 'auto', request = 'auto', complexity, available }) {
  const base = { policy, request, score: complexity.score, level: complexity.level, reasons: complexity.reasons }
  if (!available) return { ...base, enabled: null, source: 'unavailable', note: '这台 DSH 没有智能体团队协作服务，任务按默认运行' }
  if (request === 'on') return { ...base, enabled: true, source: 'request', note: '派单时指定开启' }
  if (request === 'off') return { ...base, enabled: false, source: 'request', note: '派单时指定关闭' }
  if (policy === 'always') return { ...base, enabled: true, source: 'policy', note: '项目设置：新任务总是开启' }
  if (policy === 'never') return { ...base, enabled: false, source: 'policy', note: '项目设置：新任务总是关闭' }
  if (policy === 'inherit') return { ...base, enabled: null, source: 'inherit', note: '跟随执行者的设置' }
  // 自动 only decides the upward case: a big task gets a team even if its executor's default is off. A small task is
  // left to follow the executor (null), so the per-assistant switch stays meaningful instead of being overwritten by
  // every dispatch. With DSH's default off that is the same as 关闭, and an executor the owner explicitly turned on
  // keeps it.
  if (complexity.level === 'high') return { ...base, enabled: true, source: 'auto', note: `按复杂度自动开启（${complexity.reasons.slice(0, 2).join('，')}）` }
  return { ...base, enabled: null, source: 'auto', note: `任务不复杂，跟随执行者的设置（${complexity.reasons.slice(0, 2).join('，')}）` }
}
