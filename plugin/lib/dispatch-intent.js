/** Shared task-mode vocabulary and conservative intent detection. */
export const DISPATCH_MODES = ['analysis', 'implementation', 'review', 'research', 'document', 'execution', 'continuation']
export const READ_ONLY_MODES = ['analysis', 'review', 'research']
export const readOnlyMode = mode => READ_ONLY_MODES.includes(mode)

// 只(要)…就… is a condition, not “only inspect”; 只(有)…才… stays conservative through the final analysis check.
// “只读”/“read-only” only asks for a read-only task when it is used as a directive (“只读查看”“设为只读”
// “read-only, analyze only”). A bare mention is often the subject of the request — “为什么全是只读”
// “修好只读权限问题”“把只读改成可写” — and must not force the fix itself to be read-only.
const READ_ONLY_DIRECTIVE = new RegExp([
  "(?:^|[，。！；\\s])(?:(?:请|帮我|帮忙|麻烦|你|先|现在|就|直接|务必|最好)\\s*){0,3}(?:以)?只读(?:模式|方式)?(?:地)?(?:查看|检查|审查|分析|审计|评审|调研|研究|排查|浏览|打开|访问|读取|阅读|看|查|了解|处理|运行|执行|评估|诊断)",
  "(?:设为|设置为|设成|改成|改为|恢复|切换(?:到|为|成)?|保持|使用|用|按|处于)只读(?:模式|权限|状态)?(?=$|[，。！；,.!;\\s]|就好|即可|就行|查看|检查|分析|审查)",
  "^(?:(?:请|帮我|帮忙|麻烦|你|先|现在|就|直接|务必|最好)\\s*){0,3}只读(?:模式|状态)?(?:吧|啊|就行|即可|就好)?(?:$|[，。！；,.!;\\s])",
  "^只读(?:一下|下)",
  "只读(?:模式|状态)?[，,]?\\s*(?:不要|别|不改|不动|不修改|不编辑|就好|即可|就行)",
  "^\\s*(?:please\\s+)?read[ -]?only(?:\\s+please)?\\s*$",
  "^\\s*(?:just|only)\\s+read\\b(?:[^,.;!?]{0,40})?$",
  "\\b(?:in|as|for|using|use)\\s+read[ -]?only(?:\\s+(?:mode|review|analysis|inspection|access|check|audit|research))?\\b",
  "\\b(?:keep|make|set|switch(?:\\s+to)?|stay|remain|turn)\\b[^,.;!?]{0,24}\\bread[ -]?only\\b",
  "\\bread[ -]?only\\s+(?:review|check|inspection|analysis|audit|research|explore|look|pass|mode)\\b",
  "\\bread[ -]?only\\s*[,.;:!]?\\s*(?:analy[sz]e|review|research|only|please|just)\\b",
].join('|'), 'i')
const READ_ONLY_CUE = /\b(?:analysis|review|research)\s+only\b|\bonly\s+(?:analy[sz]e|review|research|investigate|explain)\b|(?:只(?!要)|仅|仅仅)(?:想|需要|让(?:你)?|做|进行|去)?(?:分析|审查|审计|评审|调研|研究|检查|排查|解释|评估|诊断|给(?:出)?(?:建议|意见|方案)|出方案|看看|看一下|查一下|了解)/i
// Modifying the whole codebase/project is a read-only request. “不要改其他文件” or
// “不要修改配置” is a scoped boundary for an implementation task, not a read-only task.
const PROHIBITION_PREFIX = '(?:(?:请|麻烦|你)?(?:先|暂时?|目前)?)?(?:千万)?(?:不要|不用|不得|不允许|不准|禁止|不能|不可以|不可|请勿|别|勿|无需|不必|不需要|暂不|先不)'
const QUALIFIER = '(?:再|继续|擅自动手|擅自|直接|实际|动手|进行|去|做)?'
const WHOLE_OBJECT = '(?:任何|整个|全部)?(?:现有(?:的)?|当前(?:的)?|已有(?:的)?|原(?:有|来)?(?:的)?)?(?:项目文件|源代码|代码库|源码|实现|代码|文件|项目|仓库|工作区)'
// A prohibition scoped to a part (“项目名称”, “文件权限”, “代码里的样式”) is not a ban on all implementation.
const OBJECT_PART = '(?:里|中|里面)?(?:的)?(?:名称|名字|权限|内容|版本|标题|描述|说明|注释|备注|格式|样式|配置|设置|结构|细节|逻辑|行为|表现|外观|布局|大小|颜色|图标|文字|文案|翻译|语言|依赖|路径|编号|属性|字段|接口|签名)'
const SCOPED_SUFFIX = '(?!\\s*(?:(?:以外|之外|外|其他|其它|别的|无关|额外|非必要|不相关|范围外)|' + OBJECT_PART + '))'
const PROHIBIT_WHOLE = new RegExp('^' + PROHIBITION_PREFIX + QUALIFIER + '(?:修改|改动|更改|编辑|改|动|写入|写|修复|实施|执行|落地)' + WHOLE_OBJECT + SCOPED_SUFFIX)
const PROHIBIT_BARE = new RegExp('^' + PROHIBITION_PREFIX + '(?:再|继续|直接|实际|动手|进行|去|做)?(?:(?:修改|改动|更改|编辑|写入|写|改|动|修复|实施|执行|落地)(?:任何(?:修改|改动|变更|编辑)?|修改|改动|变更)?)' + '[。.!！\\s]*$')
const NEGATIVE = /(?:不要|不用|不得|不允许|不准|禁止|不能|不可以|不可|请勿|勿|无需|不必|不需要|暂不|先不|别再|别去|别动|别改|不(?:做|进行|直接|实际|动手)?(?:修改|改动|改|动|修复|实施|执行))/
const ENGLISH_PROHIBIT = /\b(?:do not|don't|dont|must not|should not|shouldn't|never|without|no need to|avoid)\s+(?:(?:directly|actually|really)\s+)?(?:chang(?:e|ing)|modif(?:y|ying)|edit(?:ing)?|writ(?:e|ing)|implement(?:ing)?|fix(?:ing)?|touch(?:ing)?)\b/i
// Only the whole codebase/project counts as asking to stay read-only. A named file, config value or button is a scoped boundary.
const ENGLISH_WHOLE = /^\s+(?:(?:the|any|this|that|these|those|our|your|existing|current|entire|whole|all|of)\s+)*(?:code(?:base)?|source(?:\s+code)?|files?|project|repo(?:sitory)?|workspace|implementation|program|app(?:lication)?|anything)(?=$|[\s.,;:!?])(?!\s+(?:else|other|others|additional|further|unrelated|outside|beyond)\b)(?!['’]s\b)(?!\s+(?:permissions?|names?|contents?|versions?|titles?|descriptions?|format(?:ting)?|styles?|structure|settings?|config(?:uration)?)\b)/i
const ENGLISH_BARE = /\b(?:no|not any)\s+(?:code\s+|file\s+)?changes?\b/i
const IMPLEMENT = /(?:^|[，。！、,;；\s])(?:好[的了]?|请|帮我|帮忙|麻烦|现在|可以|开始|直接|继续|马上|立刻|立即|赶紧|尽快|务必|按(?:照)?(?:上面|这个|原|该|之前|刚才)?(?:的)?(?:方案|计划|要求|步骤)?|动手|去|就|先|然后|随后|接着|最后|再|并|并且|需要你?){0,5}(?:(?:刚才|上面|之前|现有|相关)(?:的)?)?(?:把[^，。！？]{1,40}?)?(?:实施|实现|执行|落地|修复|修好|改代码|修改|改动|动手改|改吧|改成|写入|创建|生成|更新|部署|重构|优化|调整|开发|新增|添加|删除|移除|解除|取消|去掉|允许|恢复|改(?:一下|掉|完)?(?=$|\s|代码|文件|按钮|这个|那个|它|配置|逻辑|实现|函数|接口|文案|样式|这段|那块)|编写)|^(?:please |now |go ahead and |just |can you |could you |would you )?(?:implement|execute|fix|apply|edit|modify|make the changes|refactor|build|add|remove|update)\b/i
const IMPL_AFTER_CONNECTOR = /(?:分析|审查|审计|评审|排查|调研|研究|评估)(?:一下|下|完|清楚)?(?:之后|以后|后)?(?:再|并|并且|然后|随后|接着|最后|就|直接|开始|继续)+(?:把[^，。！？]{1,40}?)?(?:实施|实现|执行|落地|修复|修好|改代码|修改|改动|动手改|改吧|改成|写入|创建|生成|更新|部署|重构|优化|调整|开发|新增|添加|删除|移除|解除|取消|去掉|允许|恢复|编写)/
// “只要检查通过就修复按钮” is a conditional instruction to implement, not a request to only inspect.
const CONDITIONAL_IMPERATIVE = /(?:只要|一旦|如果|假如|当|等到?)[^，。！？;；]{1,60}?(?:就|便|再)(?:请|直接|马上|立刻|赶紧|帮我|帮忙)?(?:把[^，。！？]{1,30}?)?(?:实施|实现|执行|落地|修复|修好|改代码|修改|改动|动手改|改吧|改成|写入|创建|生成|更新|部署|重构|优化|调整|开发|新增|添加|删除|移除|解除|取消|去掉|允许|恢复|编写)/
const ANALYSIS = /分析|审查|审计|评审|排查|调研|研究|为什么|什么原因|解释|给出?建议|\b(?:analyze|analyse|investigate|review|research|explain)\b/i
const CONDITIONAL = /(?:如果|假如|是否|能否|可否|何时|什么时候|怎么|如何|为什么|先等|等我|批准后|确认后|同意后|通过后|暂不|别再|等(?:我|你)?确认)/
// “别只分析，直接修复” negates analysis; it is not itself a request to stay read-only.
const NEGATED_READ_ONLY = /(^|也|并|并且|但|但是|而|还是|千万)\s*(?:不是|并非|不用|不必|不需要|无需|别|不要|勿|不只|不仅仅|不仅|不能只|不能仅仅)\s*(?:(?:仅|仅仅|只|只是|光是|光)\s*)?(?:做)?(?:只读|(?:是)?读|分析|审查|审计|评审|调研|研究|检查|排查|解释|评估|诊断)(?:一下|下)?/g
const NEGATED_READ_ONLY_EN = /\b(?:not|don't|do not|never)\s+(?:just|only|merely)\s+(?:analy[sz]e|analyse|review|investigate|research|read)\b/gi

function globalProhibition(clause) {
  if (PROHIBIT_WHOLE.test(clause) || PROHIBIT_BARE.test(clause) || ENGLISH_BARE.test(clause)) return true
  const english = ENGLISH_PROHIBIT.exec(clause)
  if (english) {
    const after = clause.slice(english.index + english[0].length)
    if (ENGLISH_WHOLE.test(after)) return true
  }
  return false
}

/** Explicit restrictions take precedence over a coordinator summary. “不要改其他文件” is a
 * scoped constraint, not a read-only task; a status question or “继续” cannot lift a read-only mode. */
const INTERROGATIVE = /是否|能否|可否|怎么|如何|为什么|为何|多久|多少|何时|什么时候|哪天|哪个|哪里|谁|[吗呢]/i
const EXPLICIT_REQUEST = /请|帮我|帮忙|麻烦|务必|\bplease\b/i

export function dispatchIntent(words) {
  const said = String(words ?? '').trim()
  if (!said) return undefined
  const parts = said.split(/([，,。;；!！?？\n]+)/)
  const clauses = []
  for (let i = 0; i < parts.length; i += 2) {
    const clause = parts[i].trim().replace(NEGATED_READ_ONLY, '$1').replace(NEGATED_READ_ONLY_EN, '').trim()
    if (!clause) continue
    clauses.push({ text: clause, question: /[?？]/.test(parts[i + 1] ?? '') || INTERROGATIVE.test(clause) })
  }
  let readOnly = false, firmImplement = false
  for (const clause of clauses) {
    if (READ_ONLY_CUE.test(clause.text) || READ_ONLY_DIRECTIVE.test(clause.text) || globalProhibition(clause.text)) readOnly = true
    if (NEGATIVE.test(clause.text) || /[\u4e00-\u9fff]?(?:是什么|有哪些|是多少|需要多久|多久能|多少钱)/.test(clause.text)) continue
    if (!(IMPLEMENT.test(clause.text) || IMPL_AFTER_CONNECTOR.test(clause.text) || CONDITIONAL_IMPERATIVE.test(clause.text))) continue
    // “请修复…并确认是否通过 / 好吗？” carries an explicit request even though it asks for a check;
    // a bare capability question (“可以修复吗？”) still stays neutral until the owner gives an instruction.
    if (!clause.question || EXPLICIT_REQUEST.test(clause.text)) firmImplement = true
  }
  if (readOnly) return 'analysis'
  if (firmImplement) return 'implementation'
  if (/[?？]/.test(said) || clauses.some(clause => clause.question) || CONDITIONAL.test(said)) return undefined
  if (ANALYSIS.test(said)) return 'analysis'
  return undefined
}
