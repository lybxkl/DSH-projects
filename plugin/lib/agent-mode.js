/**
 * Choose the DSH Agent preset for a task at dispatch time.
 *
 * Only three of DSH's presets are offered here: standard (everyday work and benchmarks; also ordinary
 * exploration/prototyping and batch scripts), cordis (customizing DSH itself with plugins/presets), and
 * ptc (Programmatic Tool Calling: run_code programs that call tools through the generated SDK).
 * PTC is not a process-trace mode. minimal and chat are intentionally not integrated; requests naming
 * them are rejected and old stored values fall back to standard rather than silently creating a session
 * in a mode this plugin does not use.
 * Deciding before session creation, with a stored reason, keeps a task off the profile's default preset.
 */

export const AGENT_MODE_REQUESTS = ['auto', 'standard', 'ptc', 'cordis']
export const AGENT_PRESET_IDS = ['standard', 'ptc', 'cordis']
export const AGENT_MODE_LABELS = Object.freeze({
  standard: '标准模式', ptc: 'PTC 模式', cordis: '创造模式',
})
export const AGENT_MODE_HINTS = Object.freeze({
  standard: '日常默认：编程、文件处理、资料整理、调研写作、普通探索/多方案/做原型、写脚本批量处理、查或修 DSH 问题都可用；直接调用工具，也包含 Skills、计划、子 Agent、插件管理与 dsh-doc。',
  ptc: '程序化工具调用（Programmatic Tool Calling）：用 run_code 写 TypeScript，经生成的工具 SDK 组织循环、条件、错误处理与并发，在程序里筛选聚合大量工具返回数据；适合批量按规则校验配置、逐项读取生成结构化报告、汇总大量日志等。涉及用户电脑/桌面控制（指定 computer 在用户电脑上做，或看屏幕、操作鼠标键盘、点击输入、打开应用/窗口）也优先 PTC。普通脚本或批量任务标准模式也能做，不确定选标准。',
  cordis: '专注定制 DSH 本身：创建或修改 DSH 插件、工具、服务、界面入口，或创建/定制自定义预设与模式，并安装验证效果。普通业务项目的开发、探索多方案或做原型用标准。',
})

/** `auto` or one of the three integrated preset ids. Empty means auto; anything else is a caller bug. */
export function normalizeAgentModeRequest(value) {
  const raw = value === undefined || value === null ? 'auto' : String(value).trim().toLowerCase()
  if (raw === '') return 'auto'
  if (!AGENT_MODE_REQUESTS.includes(raw)) throw new Error('agent_mode 只能是 ' + AGENT_MODE_REQUESTS.join('、') + '（auto/standard/ptc/cordis）')
  return raw
}

export function agentPresetLabel(preset) {
  return AGENT_MODE_LABELS[preset] ?? preset ?? '未指定模式'
}

function inputText(input) {
  const value = item => Array.isArray(item) ? item.map(value).filter(Boolean).join('\n') : typeof item === 'string' ? item : ''
  const cited = Array.isArray(input.cited) ? input.cited.map(item => typeof item === 'string' ? item : item?.text ?? '') : []
  return [input.title, input.brief, input.note, input.scope, input.constraints, input.acceptance, input.citedText, ...cited]
    .map(value).filter(Boolean).join('\n')
}

const NEGATION_BEFORE = /(?:不要|别|不用|不使用|不需要|无需|禁止|避免|禁用|不是|并非|不采用|不走|不切到|不切换|不切成|不按|取消|没有|不做|不进行|不算)(?:给我|帮我|替我|继续|再|老是|总是)?\s*(?:使用|用|选|选择|走|按|切到|切换到|切成|采用|要|做|进行|需要)?\s*$/i
function negated(text, index, matchText) {
  const before = text.slice(Math.max(0, index - 16), index)
  if (NEGATION_BEFORE.test(before)) return true
  if (/(?:不|别|勿|未|免)\s*$/.test(before) && /^(?:使用|用|采用|走|按|切到|切换到|切成|选择|改为|改成|设为|做|进行|跑分|要用|需要|要求|必须用|必须使用|以)/.test(matchText)) return true
  const after = text.slice(index + matchText.length, index + matchText.length + 8)
  return /^\s*(?:不要|不用|别用|禁用|取消|不选|不采用|不需要)/.test(after)
}

function hasPositive(text, pattern) {
  const re = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g')
  for (let match = re.exec(text); match !== null; match = re.exec(text)) {
    if (!match[0]) { re.lastIndex++; continue }
    if (!negated(text, match.index, match[0])) return true
  }
  return false
}

const NAMED_RE = new RegExp(
  '(?:切换到|切换成|切到|切成|改用|改成|改为|设为|指定(?:为|成)?|需要|要求|必须用|必须使用|要用|使用|采用|选择|用|走|按|以|选|switch\\s+to|switch|choose|pick|use)\\s*(?:DSH\\s*(?:的|\'s)?\\s*)?' +
  '(标准|创造|PTC|standard|cordis|ptc)(?:\\s*(?:模式|mode))?' +
  '(?=$|[\\s，,。；;、.!！？?：:]|做|跑|来|执行|试|干活|处理|完成|方式|进行|的活|点|按|拖|滚|输|开|关|切|截|访问|打开|关闭|切换)', 'gi')
const MODE_TOKEN = { 标准: 'standard', standard: 'standard', 创造: 'cordis', cordis: 'cordis', ptc: 'ptc' }

function namedMode(text) {
  const found = new Set()
  for (let match = NAMED_RE.exec(text); match !== null; match = NAMED_RE.exec(text)) {
    if (negated(text, match.index, match[0])) continue
    const token = String(match[1]).toLowerCase()
    const preset = MODE_TOKEN[match[1]] ?? MODE_TOKEN[token]
    if (preset) found.add(preset)
  }
  return found.size === 1 ? [...found][0] : null
}

const BENCHMARK = /跑分|跑(?:一下|个)?分|benchmark|基准(?:测试|评测|对比|跑分)|对照(?:测试|实验|组)|对比(?:测试|实验|评测)|A\s*\/\s*B\s*(?:测试|对比|实验)?|消融(?:测试|实验)|同题(?:测试|对比)|分别用.{0,24}(?:模式|标准|创造|PTC)|模型(?:横评|评测|测评|对比)|(?:横评|评测|测评).{0,8}(?:几个|多个|两个|三|五)?模型|对比(?:一下)?(?:这几个|多个|几个|两个)?模型|baseline\s+(?:test|comparison|benchmark)/i
// DSH customization itself (Creator preset): plugins/tools/UI/preset work, not ordinary project development or exploration.
const DSH_CUSTOM = /(?:开发|编写|写|创建|制作|新增|添加|改造|定制|扩展|做|搭).{0,24}(?:DSH|dsh|DeepSeek\s*Harness).{0,24}(?:插件|预设|模式|工具|界面|入口|扩展)|(?:为|给|帮)\s*(?:DSH|dsh|DeepSeek\s*Harness).{0,20}(?:写|做|开发|编写|制作|新增|添加|定制|扩展).{0,10}(?:一个|个|套)?(?:插件|预设|模式|工具|界面|入口)|(?:开发|编写|写|创建|制作|新增|添加|改造|定制|扩展|做)(?:一个|个)?(?:DSH|dsh|DeepSeek\s*Harness)(?:的)?(?:自定义)?(?:插件|预设|模式|工具|界面|入口|扩展)|(?:创建|新建|新增|定制|制作|做|保存成|做成|生成|导出)(?:一个|个|套|自己的)?(?:可选择|可选|可复用|自定义|Agent|DSH)?的?(?:预设|Agent\s*模式)|创建自己的(?:模式|预设)|(?:基于|参考|照着).{0,16}模式.{0,12}(?:创建|新建|定制|做).{0,12}模式|(?:create|build|write|develop|make|add|customize).{0,24}(?:DSH|DeepSeek Harness).{0,24}(?:plugin|preset|mode|extension|tool|UI|entry)|(?:create|build|define|customize).{0,20}(?:plugin|preset|mode).{0,12}(?:for|in)\s+DSH/i
// PTC is Programmatic Tool Calling: a run_code program using the generated tool SDK, typically looping over many
// items/tools and filtering or aggregating tool results before returning a concise summary or structured file.
const PTC_EXPLICIT = /程序化(?:的)?工具调用|programmatic\s+tool\s+calling|\brun_code\b|(?:通过|用|使用)\s*(?:程序|代码|TypeScript|TS)\s*(?:来)?(?:调用|编排)[^\n。；;]{0,10}工具/i
const PTC_SCALE = /(?:批量|逐个|逐条|逐项|遍历|循环|并发|检查|校验|验证|扫描|分析|读取|处理).{0,20}(?:所有|全部|多份|大量|一批|每个|每一项|几十|上百|\d+\s*[个份条]|configs?|logs?).{0,20}(?:文件|配置|日志|JSON|记录|目录|数据|接口|条目)|(?:所有|全部|多份|大量|一批|每个|每一项|几十|上百|\d+\s*[个份条]).{0,12}(?:文件|配置|日志|JSON|记录|目录|接口|条目).{0,20}(?:检查|校验|验证|扫描|分析|读取|汇总|统计|处理)/i
const PTC_DIGEST = /(?:筛选|过滤|聚合|汇总|统计|去重|合并|分类|分组|排序|计算).{0,24}(?:结果|数据|日志|记录|文件|条目|配置|输出|次数|数量|分布|报告)|(?:按|按照).{0,12}(?:服务|类型|类别|字段|目录|格式|错误类型).{0,12}(?:统计|分类|分组|汇总)|(?:输出|生成|写成|保存|另存|写入|汇总成|整理成|形成).{0,20}(?:CSV|表格|报告|JSONL|JSON)/i
const PTC_CUE = /(?:所有|全部|多份|多个|大量|一批|批量|逐个|逐条|逐项|遍历|循环|并发|配置|日志|CSV|JSON|表格|目录|每(?:个|份|条|类)|\d+\s*[个份条类])/i
// Desktop control on the owner's computer (screen, mouse/keyboard, GUI apps) — prefer PTC for these tasks.
const DESKTOP_CONTROL = /(?:操作|控制|接管|模拟|查看|观察).{0,12}(?:电脑|桌面|屏幕|鼠标|键盘|窗口|界面|弹窗|对话框|菜单)|(?:电脑|桌面|屏幕).{0,6}(?:控制|操作|点击|输入|截屏|截取)|截屏|截取屏幕|屏幕截图|(?:看看|看一下|查看|获取|截取).{0,8}屏幕|屏幕.{0,8}(?:现在|显示|上有什么|内容)|截图.{0,10}(?:桌面|屏幕|窗口|看看|看一下|查看)|(?:用|使用|操作|控制|移动|点击|单击|双击|右键|拖拽|拖动|滚动|按下|松开|敲击|敲|输入).{0,8}(?:鼠标|键盘|按键|快捷键)|(?:鼠标|键盘).{0,8}(?:点击|单击|双击|右键|移动|拖拽|拖动|滚动|按下|松开|输入|操作|控制)|(?:在|用|打开).{0,8}(?:应用|软件|程序|窗口|界面|弹窗|对话框|菜单|浏览器|电脑|桌面|屏幕|微信|QQ|钉钉|飞书|Excel|Word|PPT|记事本|客户端).{0,14}(?:点击|单击|双击|右键|输入|填写|选择|切换|打开|关闭|拖拽|拖动|滚动|安装|卸载|登录|发布|查看|操作|控制|发|发送|回复|消息)|(?:打开|启动|关闭|切换|激活).{0,12}(?:应用|软件|浏览器|记事本|计算器|设置页|设置窗口|文件管理器|文件资源管理器|终端窗口|桌面|窗口|客户端|微信|QQ|Excel|Word|PPT|Chrome|Edge|VSCode|VS Code|安装包)|(?:点击|单击|双击|右键|拖拽|拖动|滚动).{0,12}(?:屏幕|窗口|桌面|图标|任务栏|滑块)|(?:在|到).{0,8}(?:我(?:的)?|用户(?:的)?|他(?:的)?)?(?:电脑|桌面|屏幕).{0,10}(?:上)?(?:操作|控制|打开|点击|输入|安装|卸载|登录|发布|设置|看看|查看|装)|(?:窗口|应用|软件).{0,8}(?:最大化|最小化|还原|全屏)|(?:按|按下|发送|组合).{0,8}(?:快捷键|ctrl|cmd|alt|shift|enter|esc|tab|win)|computer_(?:look|act|setup)|screenshot|screen capture|desktop control|control (?:the |my )?(?:computer|desktop|screen)|(?:use|using|move|click|double[- ]?click|right[- ]?click|drag|scroll|type|press|operate|control).{0,20}(?:mouse|keyboard|screen|desktop|window)|(?:mouse|keyboard).{0,20}(?:click|move|drag|scroll|type|press)|open (?:the )?(?:app|application|browser|window|settings)|GUI automation/i

function decision(preset, request, source, reason) {
  const label = agentPresetLabel(preset)
  const note = source === 'explicit'
    ? (request === 'auto' ? '任务说明明确指定' : '派单时指定')
    : `自动选择：${reason}`
  return { preset, label, request, source, reason, note }
}

/**
 * Deterministic policy over the three integrated modes. The dispatcher's explicit `agent_mode` wins;
 * otherwise wording naming a mode is honoured with simple negation checks. Desktop-control tasks prefer
 * PTC (unless a mode is explicitly named). Benchmarks use standard. Creating/customizing DSH itself uses cordis; explicit Programmatic Tool Calling or a data-heavy
 * batch/aggregation task that fits PTC uses ptc; ordinary work, exploration, prototypes and batch
 * scripts stay on standard. Uncertain cases stay on standard.
 */
export function decideAgentMode(input = {}) {
  const request = normalizeAgentModeRequest(input.request)
  if (request !== 'auto') return decision(request, request, 'explicit', '派单时指定')
  const text = inputText(input)
  const named = namedMode(text)
  if (named) return decision(named, request, 'explicit', '任务说明指定')
  const desktop = input.computer === true || input.desktop === true || hasPositive(text, DESKTOP_CONTROL)
  if (desktop) return decision('ptc', request, 'auto', '涉及桌面控制，优先使用 PTC 模式')
  if (hasPositive(text, BENCHMARK)) return decision('standard', request, 'auto', '跑分、基准或对照测试使用标准模式')
  if (hasPositive(text, DSH_CUSTOM)) return decision('cordis', request, 'auto', '任务核心是定制 DSH 本身（插件、工具、界面或预设）')
  if (hasPositive(text, PTC_EXPLICIT) || (hasPositive(text, PTC_DIGEST) && hasPositive(text, PTC_CUE))) return decision('ptc', request, 'auto', '任务核心是程序化调用工具并批量处理、筛选聚合数据')
  return decision('standard', request, 'auto', '日常任务默认使用标准模式')
}


/** The stored decision for a task, or null on records that predate Agent-mode dispatch or name a mode this plugin does not integrate. */
export function agentModeOf(thread) {
  const mode = thread?.agentMode
  return mode && typeof mode === 'object' && AGENT_PRESET_IDS.includes(mode.preset) ? mode : null
}

/** Old tasks never recorded a mode: a new session starts in standard rather than inheriting the profile's PTC default. */
export function legacyAgentMode() {
  return { preset: 'standard', label: AGENT_MODE_LABELS.standard, request: 'auto', source: 'legacy', reason: '旧任务没有记录执行模式，默认使用标准模式', note: '旧任务默认：标准模式' }
}

/** Keep the original intent visible when the requested preset is missing or broken on this host. */
export function fallbackAgentMode(previous, actual, reason) {
  const preset = AGENT_PRESET_IDS.includes(actual) ? actual : 'standard'
  const label = agentPresetLabel(preset)
  const from = previous?.preset && previous.preset !== preset ? previous.preset : undefined
  return {
    preset, label, request: previous?.request ?? 'auto', source: 'fallback', reason,
    note: `自动回退：${reason}，改用${label}`,
    ...(from ? { requestedPreset: from, requestedLabel: previous?.label ?? agentPresetLabel(from) } : {}),
  }
}

/**
 * Pick the first usable preset among the three integrated modes: requested, then standard, PTC, cordis.
 * The host's own default preset is deliberately not a candidate: it may be minimal/chat, which this
 * plugin does not integrate. Without a preset service this returns the requested id unchanged; older
 * DSH hosts ignore it.
 */
export async function resolveAgentPreset(presets, requested) {
  const wanted = AGENT_PRESET_IDS.includes(requested) ? requested : 'standard'
  if (!presets || typeof presets.resolve !== 'function') return { preset: wanted, fallback: wanted !== requested, service: false }
  const candidates = [...new Set([wanted, 'standard', 'ptc', 'cordis'].filter(id => AGENT_PRESET_IDS.includes(id)))]
  for (const id of candidates) {
    try {
      const info = await presets.resolve(id)
      if (info?.broken === undefined) return { preset: id, fallback: id !== requested, service: true }
    } catch { /* try the next usable preset */ }
  }
  throw new Error('这台 DSH 当前没有可用的 Agent 模式（标准、PTC 或创造），无法开始任务；请先在 DSH 设置里确认至少有一个可用模式')
}
