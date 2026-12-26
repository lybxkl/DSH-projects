import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProjectStore, COORDINATOR, workerKey } from '../lib/store.js'
import { Actions } from '../lib/actions.js'
import { Driver } from '../lib/driver.js'
import { createTools } from '../lib/tools.js'
import { rolePrompt, projectLiveContext, taskPacket, renderCard, wakeText } from '../lib/protocol.js'
import { snapshot } from '../lib/http.js'
import { decideAgentMode, normalizeAgentModeRequest, AGENT_MODE_LABELS, AGENT_MODE_REQUESTS, AGENT_PRESET_IDS, agentModeOf, resolveAgentPreset } from '../lib/agent-mode.js'

const CATALOG = { default: { provider: 'ds', model: 'flash' }, groups: [{ id: 'ds', name: 'DeepSeek', models: [{ id: 'flash', name: 'V4.1-Flash' }] }] }

function setup(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mira-agent-mode-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = new ProjectStore(dir, { warn() {} }); store.load()
  const sent = []
  const baseDriver = { deliver(e) { sent.push(e) }, status: () => 'idle', memberModel: () => null, turnOf: () => undefined, catalog: CATALOG, async modelCatalog() { return CATALOG } }
  const actions = new Actions(store, baseDriver)
  const { projectId } = actions.createProject({ name: 'Agent 模式' })
  const project = store.get(projectId)
  const tools = createTools({ defineTool: d => d, store, driver: baseDriver, actions })
  const call = (name, args, callId) => tools.find(item => item.definition.name === name).definition.execute(args, { agent: { id: 'c' }, callId })
  store.append(projectId, { type: 'session.bound', key: COORDINATOR, sessionId: 'c', assignee: COORDINATOR })
  return { dir, store, projectId, project, actions, baseDriver, tools, call, sent }
}

test('policy covers only the three integrated modes with the official scenarios: standard daily/exploration, cordis for DSH customization, ptc for programmatic tool calling', () => {
  assert.deepEqual(AGENT_MODE_REQUESTS, ['auto', 'standard', 'ptc', 'cordis'])
  assert.deepEqual(AGENT_PRESET_IDS, ['standard', 'ptc', 'cordis'])
  assert.deepEqual(Object.keys(AGENT_MODE_LABELS).sort(), ['cordis', 'ptc', 'standard'])
  assert.equal(decideAgentMode({ title: '整理项目周报' }).preset, 'standard')
  for (const title of ['对五个模型跑分对比', '做基准测试', '跑个分对比一下', '安排一组对照实验', '横评这几个模型谁更好', '对比这几个模型的输出质量', '分别用标准模式和创造模式跑同一份题']) {
    assert.equal(decideAgentMode({ title, mode: 'analysis' }).preset, 'standard', title + ' uses standard')
  }
  assert.equal(decideAgentMode({ title: '评测这个 PR 的安全性', mode: 'analysis' }).preset, 'standard')
  // Ordinary exploration, multiple approaches and prototypes are standard work, not Creator.
  for (const title of ['探索三种缓存方案，先做原型', '多方案尝试并比较思路', '先头脑风暴几个新功能点子', '尝试多种实现思路做两个版本对比', '开发普通业务系统的登录模块']) {
    assert.equal(decideAgentMode({ title, mode: 'implementation' }).preset, 'standard', title + ' is ordinary development/exploration')
  }
  // Creator is for customizing DSH itself: plugins, tools/UI entries and presets.
  for (const title of ['开发一个 DSH 插件', '帮我写一个 DSH 插件，在侧栏增加「项目笔记」入口，列出当前工作区的 Markdown 文件，点击后能预览内容。完成安装并验证页面能打开。', '为 DSH 添加一个工具读取测试报告并汇总失败用例', '基于标准模式创建「代码审查」模式，优先检查潜在错误和测试缺口，修改文件前先询问我。保存成可选择的预设。', '创建自己的模式', '定制一个 DSH 界面入口']) {
    assert.equal(decideAgentMode({ title }).preset, 'cordis', title + ' customizes DSH itself')
  }
  // Not Creator: fixing existing compatibility, unrelated projects, generic plugins, exploration.
  for (const title of ['修复 DSH 插件的兼容问题', '开发一个普通项目的浏览器插件', '写一个 TypeScript 插件处理图片', '给项目的登录模块加一个插件系统', '探索三种缓存方案，先做原型']) {
    assert.equal(decideAgentMode({ title }).preset, 'standard', title + ' is not DSH customization')
  }
  // PTC is Programmatic Tool Calling: run_code + generated tool SDK, loops/conditions/errors/concurrency, filtering or aggregating tool data in a program.
  for (const title of ['检查 configs/ 下所有 JSON 文件，按照 schema.json 找出缺失字段和不合法的值。每个问题写成 CSV 中的一行；读取失败的文件也记入报告，继续检查其余文件。保留原文件。', '分析 logs/ 下的日志，按服务和错误类型统计次数，列出出现最多的十类错误，每类保留一条示例。完整统计另存为 CSV。中间数据可以先在程序中聚合，再把汇总交给模型。', '用 run_code 写程序批量调用工具', '需要程序化工具调用，循环调用多个工具并聚合结果', '通过代码编排工具完成批量校验', '逐条检查所有 JSON 配置并汇总成报告']) {
    assert.equal(decideAgentMode({ title }).preset, 'ptc', title.slice(0, 28) + ' fits PTC')
  }
  // Not PTC: trace/留痕 is not its purpose, and ordinary scripts/batches/notes stay standard.
  for (const title of ['记录每一步工具调用，写评测报告', '需要过程式分步留痕', '写一个脚本批量处理所有文件', '批量处理文件', '帮我写个脚本统计今天的访问量', '帮我汇总这段会议记录', '纯聊天，陪我想想办法', '只是讨论一个想法，不要改文件', '帮我分析聊天记录并修改文件', '纯聊天顺便改文件', '纯聊天：帮我读一下 README 回答我', '只是讨论思路，不要改文件']) {
    assert.equal(decideAgentMode({ title, mode: 'implementation', materials: 1 }).preset, 'standard', title.slice(0, 24) + ' stays on standard')
  }
  // Naming a mode still wins explicitly, even a benchmark with PTC (only when the user asks for it).
  assert.equal(decideAgentMode({ title: '用 PTC 模式跑分对比并记录每一步' }).preset, 'ptc', 'explicitly named PTC beats the benchmark policy')
  for (const title of ['用极简模式做这个', '需要极简模式做这个', '切换到聊天模式', '用 chat mode 帮我整理']) {
    assert.equal(decideAgentMode({ title }).preset, 'standard', title + ' must not select a dropped mode')
  }
  assert.equal(agentModeOf({ agentMode: { preset: 'minimal', label: '极简模式' } }), null, 'old stored minimal is treated as unset')
  assert.equal(agentModeOf({ agentMode: { preset: 'chat', label: '聊天模式' } }), null, 'old stored chat is treated as unset')
  assert.equal(agentModeOf({ agentMode: { preset: 'cordis', label: '创造模式' } }).preset, 'cordis')
})

test('policy honours explicit requests, named modes and negation instead of keyword traps', () => {
  assert.deepEqual(decideAgentMode({ title: '跑分对比', request: 'ptc' }), { preset: 'ptc', label: AGENT_MODE_LABELS.ptc, request: 'ptc', source: 'explicit', reason: '派单时指定', note: '派单时指定' })
  assert.equal(decideAgentMode({ title: '用创造模式做这个' }).preset, 'cordis')
  assert.equal(decideAgentMode({ title: '切换到创造模式' }).preset, 'cordis')
  assert.equal(decideAgentMode({ title: '需要 cordis 模式重构' }).preset, 'cordis')
  assert.equal(decideAgentMode({ title: '必须用 PTC 模式完成' }).preset, 'ptc')
  assert.equal(decideAgentMode({ title: '不要用 PTC，按日常标准修复这个 bug' }).preset, 'standard')
  assert.equal(decideAgentMode({ title: '不要用程序化工具调用，直接改文件' }).preset, 'standard')
  assert.equal(decideAgentMode({ title: '不做对照测试，直接整理文档' }).preset, 'standard')
  assert.equal(decideAgentMode({ title: '不需要 PTC，用标准模式' }).preset, 'standard')
  assert.equal(decideAgentMode({ title: '别给我用 PTC，直接整理文档' }).preset, 'standard')
  assert.equal(decideAgentMode({ title: '修复 PTC 模式下的工具加载' }).preset, 'standard', 'fixing PTC is daily work')
  assert.equal(decideAgentMode({ title: '修复 DSH 插件的兼容问题' }).preset, 'standard', 'fixing a plugin is not creating one')
  assert.equal(decideAgentMode({ title: '用标准模式跑个分对比' }).preset, 'standard', 'explicit standard wins')
  assert.equal(decideAgentMode({ title: '比较一下这两种方案的差别' }).preset, 'standard')
  assert.equal(decideAgentMode({ title: '先探索几种做法，再记录每一步工具调用' }).preset, 'standard', 'neither exploration nor tracing selects a special mode now')
  assert.equal(decideAgentMode({ title: '用程序化工具调用批量检查配置' }).preset, 'ptc')
  assert.throws(() => normalizeAgentModeRequest('fast'), /agent_mode 只能是/)
  assert.throws(() => normalizeAgentModeRequest('minimal'), /agent_mode 只能是 auto、standard、ptc、cordis/)
  assert.throws(() => normalizeAgentModeRequest('chat'), /agent_mode 只能是 auto、standard、ptc、cordis/)
  assert.equal(normalizeAgentModeRequest('PTC'), 'ptc')
  assert.equal(normalizeAgentModeRequest('cordis'), 'cordis')
  assert.equal(normalizeAgentModeRequest(undefined), 'auto')
})

test('resolveAgentPreset only ever returns one of the three integrated modes and ignores a minimal/chat host default', async () => {
  assert.deepEqual(await resolveAgentPreset(null, 'cordis'), { preset: 'cordis', fallback: false, service: false })
  const seen = []
  const presets = { defaultId: 'minimal', async resolve(id) { seen.push(id); if (id === 'ptc') return { id }; throw new Error('missing') } }
  assert.deepEqual(await resolveAgentPreset(presets, 'cordis'), { preset: 'ptc', fallback: true, service: true })
  assert.deepEqual(seen, ['cordis', 'standard', 'ptc'], 'never tries minimal, chat or the host default')
  const none = { defaultId: 'minimal', async resolve(id) { throw new Error('missing') } }
  await assert.rejects(resolveAgentPreset(none, 'standard'), /没有可用的 Agent 模式（标准、PTC 或创造）/)
})

test('open_thread stores the decision, receipt, snapshot and event replay agree, and retry is idempotent', async t => {
  const f = setup(t)
  const result = await f.call('open_thread', { title: '五个模型跑分对比', brief: '比较得分与耗时，写结论', mode: 'analysis' }, 'call-1')
  assert.match(result, /Agent 模式 标准模式（自动选择：跑分、基准或对照测试使用标准模式）/)
  const threadId = f.project.events.findLast(e => e.type === 'thread.opened').threadId
  const thread = f.project.threads.get(threadId)
  assert.equal(thread.agentMode.preset, 'standard')
  assert.equal(thread.agentMode.label, '标准模式')
  assert.equal(thread.agentMode.source, 'auto')
  assert.match(thread.agentMode.note, /跑分/)
  const repeat = await f.call('open_thread', { title: '五个模型跑分对比', brief: '比较得分与耗时，写结论', mode: 'analysis' }, 'call-1')
  assert.match(repeat, /已复用任务/)
  assert.equal(f.project.threads.size, 1, 'retry does not create a second task')
  const card = snapshot(f.store, f.baseDriver, f.projectId).project.threads[0]
  assert.equal(card.agentMode.preset, 'standard')
  const replay = new ProjectStore(f.dir, { warn() {} }); replay.load()
  assert.equal(replay.get(f.projectId).threads.get(threadId).agentMode.preset, 'standard')
  const packet = taskPacket(f.project, threadId)
  assert.match(packet, /agent_mode="standard"/)
  assert.match(packet, /<agent-mode preset="standard" label="标准模式" source="auto">/)
  assert.match(renderCard(f.project, thread), /agent_mode="standard"/)
})

test('explicit agent_mode wins among the three modes; invalid or dropped modes create nothing; different mode requests are distinct tasks', async t => {
  const f = setup(t)
  const before = f.project.threads.size
  for (const [mode, callId] of [['turbo', 'bad-turbo'], ['minimal', 'bad-minimal'], ['chat', 'bad-chat']]) {
    await assert.rejects(f.call('open_thread', { title: '尝试一下', brief: '试试', agent_mode: mode }, callId), /agent_mode 只能是/)
  }
  assert.equal(f.project.threads.size, before, 'invalid or dropped agent_mode creates no task')
  assert.equal(f.project.events.some(e => e.type === 'thread.opened'), false)
  const a = await f.call('open_thread', { title: '用标准模式跑分', brief: '对照测试', mode: 'analysis', agent_mode: 'standard' }, 'call-a')
  assert.match(a, /Agent 模式 标准模式（派单时指定）/)
  const b = await f.call('open_thread', { title: '用标准模式跑分', brief: '对照测试', mode: 'analysis', agent_mode: 'ptc' }, 'call-b')
  assert.match(b, /Agent 模式 PTC 模式（派单时指定）/)
  const c = await f.call('open_thread', { title: '用标准模式跑分', brief: '对照测试', mode: 'analysis', agent_mode: 'cordis' }, 'call-c')
  assert.match(c, /Agent 模式 创造模式（派单时指定）/)
  assert.equal(f.project.threads.size, 3, 'same words with another explicit preset do not reuse the first task')
  const first = [...f.project.threads.values()].find(thread => thread.agentMode.preset === 'standard')
  assert.equal(first.agentMode.request, 'standard')
})

test('desktop-control tasks prefer PTC unless a mode is explicitly named; ordinary UI coding stays standard', async t => {
  for (const title of [
    '用 computer_look 看屏幕，然后 computer_act 点击保存按钮',
    '打开记事本，在窗口里输入会议纪要并保存',
    '用鼠标拖拽窗口到右边，再双击桌面图标',
    '帮我在电脑上打开设置并关闭弹窗',
    '看看当前屏幕上有什么，然后点击确定',
    '打开浏览器登录后台并点击发布按钮',
    '在我的电脑上安装这个软件并打开它',
    '打开设置窗口，点击通用选项卡',
    '在微信里给张三发一条消息',
    '截图看看现在的桌面',
    '把当前窗口最大化，然后按 ctrl+s 保存',
    '在桌面上点击浏览器做五个模型跑分对比',
    '开发一个 DSH 插件并在桌面点击验证它的侧栏入口',
  ]) {
    const mode = decideAgentMode({ title })
    assert.equal(mode.preset, 'ptc', title + ' is desktop control and prefers PTC')
    assert.match(mode.note, /桌面控制，优先使用 PTC 模式/)
  }
  assert.equal(decideAgentMode({ title: '安装并打开软件', brief: '在用户电脑上安装完成后打开它', computer: true }).preset, 'ptc', 'an explicit computer target prefers PTC even without GUI words')
  for (const title of ['修复用户点击按钮后弹窗不显示的问题', '优化前端按钮样式和弹窗动画', '编写窗口管理模块的代码', '分析截图中的报错信息', '修复键盘快捷键失效的问题', '开发一个桌面应用的后端接口', '设计桌面图标并导出 PNG', '整理桌面的文件到文档目录', '修复鼠标驱动兼容性问题', '不要用鼠标点击，直接调用接口完成', '不需要操作电脑，直接调用 API 获取数据', '在浏览器里调试前端代码的样式问题']) {
    assert.equal(decideAgentMode({ title }).preset, 'standard', title + ' is ordinary coding or analysis, not desktop control')
  }
  assert.equal(decideAgentMode({ title: '用标准模式点击桌面按钮' }).preset, 'standard', 'explicitly named standard still wins over desktop priority')
  assert.equal(decideAgentMode({ title: '打开浏览器点击按钮', request: 'cordis' }).preset, 'cordis', 'explicit dispatch agent_mode still wins over desktop priority')
  assert.equal(decideAgentMode({ title: '在桌面上点击按钮', desktop: true }).preset, 'ptc')
  const f = setup(t)
  const pc = { id: 'pc_desktop', name: '我的电脑', platform: 'windows' }
  f.baseDriver.computers = { find: ref => ref === pc.name || ref === pc.id ? pc : undefined, view: () => [pc], get: id => id === pc.id ? pc : undefined, here: () => undefined }
  if (f.project.computers === undefined) f.project.computers = new Map()
  f.project.computers.set(pc.id, { folderId: null })
  const a = await f.call('open_thread', { title: '安装并打开软件', brief: '在用户电脑上安装完成后打开它', computer: '我的电脑' }, 'desktop-computer')
  assert.match(a, /Agent 模式 PTC 模式（自动选择：涉及桌面控制，优先使用 PTC 模式）/)
  const computerThread = [...f.project.threads.values()].find(thread => thread.title === '安装并打开软件')
  assert.equal(computerThread.agentMode.preset, 'ptc')
  assert.equal(computerThread.agentMode.source, 'auto')
  const b = await f.call('open_thread', { title: '打开设置窗口点击通用选项卡', brief: '在窗口里完成设置', mode: 'execution' }, 'desktop-text')
  assert.match(b, /Agent 模式 PTC 模式（自动选择：涉及桌面控制，优先使用 PTC 模式）/)
  const textThread = [...f.project.threads.values()].find(thread => thread.title === '打开设置窗口点击通用选项卡')
  assert.equal(textThread.agentMode.preset, 'ptc')
})

test('coordinator prompt, tool schema and task packet teach and carry only the three modes with desktop-control priority', async t => {
  const f = setup(t)
  const prompt = rolePrompt(f.project, COORDINATOR)
  for (const word of ['只启用三种 DSH Agent 执行模式', '标准模式', '程序化工具调用', '专注定制 DSH 本身', '极简 minimal 和聊天 chat 未集成', '不要填写', '用户点名时如实说明只支持这三种', '任务性质 mode（analysis、implementation、document 等）不是执行模式', '平台会读取标题、brief、note、scope、constraints、acceptance 和引用的用户原话', 'standard（标准模式，日常默认）', '直接向模型提供文件、终端、搜索、Skills、计划、目标、子 Agent、插件管理、只读运行时检查和上下文压缩', '标准模式也能编写脚本、批量处理，批量任务不是 PTC 专属', 'cordis（创造模式）', '专注定制 DSH 本身，角色设定会要求帮助用户定制 DeepSeek Harness', '普通业务项目的功能开发、普通插件/扩展开发、普通探索多方案或做原型不是创造模式', 'ptc（PTC 模式，Programmatic Tool Calling / 程序化工具调用）', '不是“过程式分步留痕/步骤日志”模式', '用 run_code 写 TypeScript，通过生成的工具 SDK 调用工具', '循环、条件判断、错误处理、并发调用', '工具返回的数据先在程序中筛选、计算、合并，再把结果交给模型（图片另行附加）', '程序中的工具调用仍会被记录，也仍受工具权限约束', '按 schema 校验 configs/ 下所有 JSON 文件并写成 CSV', '单项读取失败也记入报告并继续', '汇总 logs/ 下大量日志，按服务和错误类型统计后另行保存 CSV', '速度和 token 用量取决于任务与结果处理方式，不能保证更快或更省', '桌面控制任务优先 PTC', '填了 computer（在用户电脑上做）', '看屏幕、截取屏幕、操作鼠标键盘、点击/双击/右键/拖拽/滚动、输入文字或快捷键、打开或切换应用、窗口、弹窗等桌面 GUI 操作', '用程序连续调用', 'computer_look、computer_act', '仅描述界面行为或修改界面代码', '修复“用户点击按钮后弹窗不显示”', '不算桌面控制，仍用标准', '选择顺序（同时命中按此顺序）', '标准→standard', 'PTC→ptc', '创造→cordis', '涉及桌面控制（填了 computer，或需要屏幕、鼠标键盘、点击输入、打开应用或窗口等操作）→ ptc，除非①明确指定其他模式', '跑分、基准、对照测试、多个模型横评/评测 → standard', '任务核心是定制 DSH 本身（写/改/安装/验证 DSH 插件、工具、服务、界面入口或自定义预设/模式）→ cordis', '任务核心是程序化工具调用，或大量工具返回数据需在程序里批量筛选、计算、聚合 → ptc', '其余日常干活、分析、写作、资料整理、探索多方案、做原型、写脚本批量处理默认 standard', '不要因为你自己的会话或 DSH profile 默认是 PTC 就填 PTC', '不要因为任务长、批量、脚本或工具调用多就选 PTC', '涉及桌面控制除外，优先 ptc', 'message_thread 不能中途切换', '外部执行器（Claude Code / Codex 等）不使用 DSH Agent 模式', '界面标注“仅 DSH 使用”', '以回执和任务卡上的实际 Agent 模式为准', '实际模式不可用或失败，如实告诉用户实际结果', '旧任务没有模式记录时不编造']) assert.ok(prompt.includes(word), 'prompt mentions ' + word)
  const tool = f.tools.find(item => item.definition.name === 'open_thread').definition
  assert.deepEqual(tool.parameters.agent_mode.enum, ['auto', 'standard', 'ptc', 'cordis'])
  const description = tool.parameters.agent_mode.description
  assert.match(description, /只集成三种/)
  assert.match(description, /极简 minimal 和聊天 chat 未启用，禁止填写/)
  assert.match(description, /日常默认：编程、文件处理、资料整理、调研写作、普通探索\/多方案\/做原型、写脚本批量处理/)
  assert.match(description, /PTC 是 Programmatic Tool Calling（程序化工具调用），不是过程留痕模式/)
  assert.match(description, /标准模式也能编程、写脚本和批量处理/)
  assert.match(description, /不要因为项目助理自己用 PTC、任务长、批量、脚本或工具多就选 ptc/)
  assert.match(description, /普通项目开发、探索或原型不是创造模式/)
  assert.match(description, /任务核心是定制 DSH 本身（编写\/创建\/修改\/安装\/验证 DSH 插件、工具、服务、界面入口，或创建保存自定义预设\/模式）用 cordis/)
  assert.match(description, /任务核心是程序化工具调用（PTC），或大量工具返回数据需在程序中批量筛选、计算、聚合用 ptc/)
  assert.match(description, /涉及桌面控制（open_thread 填了 computer 在用户电脑上做，或任务需要看屏幕、操作鼠标键盘、点击输入、打开应用\/窗口\/弹窗、切换窗口等桌面 GUI 操作）优先 ptc，除非①明确指定其他模式/)
  assert.match(description, /涉及桌面控制时优先 ptc/)
  assert.match(description, /速度\/token 也不保证更优/)
  assert.doesNotMatch(description, /过程式分步留痕|一律 minimal|才 chat|纯聊天、只讨论|探索、多方案尝试或开发 DSH 插件/)
  const computerTools = createTools({ defineTool: d => d, store: f.store, driver: f.baseDriver, actions: f.actions, computers: {} })
  const computerTool = computerTools.find(item => item.definition.name === 'open_thread').definition
  assert.match(computerTool.parameters.computer.description, /agent_mode 优先填 ptc（用户明确指定其他模式除外）/)
  assert.match(tool.parameters.mode.description, /不是 DSH Agent 执行模式/)
  const messageTool = f.tools.find(item => item.definition.name === 'message_thread').definition
  assert.match(messageTool.parameters.mode.description, /不是 DSH Agent 执行模式/)
  assert.match(messageTool.parameters.mode.description, /不能在这里更换/)
  const result = await f.call('open_thread', { title: '开发一个 DSH 侧栏入口插件', brief: '写一个 DSH 插件在侧栏增加入口并验证', mode: 'implementation', agent_mode: 'auto' }, 'creative')
  assert.match(result, /Agent 模式 创造模式/)
  const thread = [...f.project.threads.values()][0]
  assert.equal(thread.agentMode.preset, 'cordis')
  assert.match(taskPacket(f.project, thread.id), /<agent-mode preset="cordis" label="创造模式"/)
  const live = projectLiveContext(f.project, workerKey(thread.id))
  assert.match(live, /DSH Agent 模式：创造模式/)
})

function driverSetup(t, presets) {
  const f = setup(t)
  const created = [], warnings = []
  const ctx = {
    logger: { warn: (...args) => warnings.push(args) },
    agents: { get: () => undefined },
    get(name) { return name === 'agentPresets' ? presets : undefined },
  }
  const driver = new Driver(ctx, f.store, content => ({ content }), {})
  const controller = {
    async create(request) { created.push(request); return { sessionId: request.sessionId } },
    async resolveAgent(id) { return { agent: { id, status: 'idle', session: { id }, ctx: {} } } },
  }
  driver.controller = controller
  driver.repositories = { async ensureThread() { return true } }
  return { ...f, driver, ctx, controller, created, warnings }
}

test('the driver creates a task Session with the stored preset, not the profile default, and records it on the binding', async t => {
  const presets = { defaultId: 'minimal', async resolve(id) { if (['standard', 'ptc', 'cordis'].includes(id)) return { id }; throw new Error('unknown') } }
  const f = driverSetup(t, presets)
  const { threadId } = f.actions.openThread(f.project, { title: '开发一个 DSH 插件', brief: '给 DSH 写一个工具插件并安装验证', mode: 'implementation' })
  const { agent } = await f.driver.ensureAgent(f.project, workerKey(threadId))
  assert.equal(agent.id, f.created[0].sessionId)
  assert.equal(f.created[0].agentPreset, 'cordis')
  assert.equal(f.project.sessions.get(workerKey(threadId)).agentPreset, 'cordis')
  assert.equal(f.project.threads.get(threadId).agentMode.preset, 'cordis')
  assert.equal(f.project.events.some(e => e.type === 'thread.agent_mode'), false, 'available preset needs no fallback event')
})

test('a missing preset falls back visibly to standard, survives replay, never picks minimal/chat, and never binds a dead task', async t => {
  const presets = { defaultId: 'ptc', async resolve(id) { if (id === 'standard') return { id }; throw new Error('gone') } }
  const f = driverSetup(t, presets)
  const { threadId } = f.actions.openThread(f.project, { title: '过程式留痕任务', brief: '记录每一步工具调用', mode: 'analysis', agent_mode: 'ptc' })
  assert.equal(f.project.threads.get(threadId).agentMode.preset, 'ptc')
  await f.driver.ensureAgent(f.project, workerKey(threadId))
  const saved = f.project.threads.get(threadId).agentMode
  assert.equal(f.created.at(-1).agentPreset, 'standard')
  assert.equal(saved.preset, 'standard')
  assert.equal(saved.source, 'fallback')
  assert.equal(saved.requestedPreset, 'ptc')
  assert.equal(saved.requestedLabel, 'PTC 模式')
  assert.match(saved.note, /没有可用的PTC 模式.*改用标准模式/)
  const replay = new ProjectStore(f.dir, { warn() {} }); replay.load()
  assert.deepEqual(replay.get(f.projectId).threads.get(threadId).agentMode, saved)
  const broken = driverSetup(t, { defaultId: 'minimal', async resolve(id) { if (id === 'standard') return { id, broken: 'activation failed' }; throw new Error('missing') } })
  const second = broken.actions.openThread(broken.project, { title: '整理资料', brief: '汇总', mode: 'analysis' }).threadId
  await assert.rejects(broken.driver.ensureAgent(broken.project, workerKey(second)), /没有可用的 Agent 模式（标准、PTC 或创造）/)
  assert.equal(broken.created.length, 0, 'host default minimal is never created as a fallback')
  assert.equal(broken.project.sessions.has(workerKey(second)), false, 'failed preset resolution does not leave a bound session')
})

test('open_thread checks a new task preset before returning its receipt, reports the fallback, and does not record it twice', async t => {
  const presets = { defaultId: 'ptc', async resolve(id) { if (id === 'standard') return { id }; throw new Error('missing') } }
  const f = driverSetup(t, presets)
  const tools = createTools({ defineTool: d => d, store: f.store, driver: f.driver, actions: f.actions })
  const tool = tools.find(item => item.definition.name === 'open_thread').definition
  const output = await tool.execute({ title: '开发一个 DSH 侧栏插件', brief: '写一个 DSH 插件在侧栏增加入口并验证', mode: 'implementation', agent_mode: 'cordis' }, { agent: { id: 'c' }, callId: 'preflight-fallback' })
  assert.match(output, /已开任务/)
  assert.match(output, /Agent 模式 标准模式（自动回退：这台 DSH 没有可用的创造模式，改用标准模式）/)
  const thread = [...f.project.threads.values()][0]
  assert.equal(thread.agentMode.preset, 'standard')
  assert.equal(thread.agentMode.source, 'fallback')
  assert.equal(thread.agentMode.requestedPreset, 'cordis')
  assert.equal(f.project.sessions.has(workerKey(thread.id)), false, 'preflight does not create a Session')
  await f.driver.ensureAgent(f.project, workerKey(thread.id))
  assert.equal(f.created.at(-1).agentPreset, 'standard')
  assert.equal(f.project.events.filter(e => e.type === 'thread.agent_mode').length, 1, 'fallback event is recorded once')
  assert.match(projectLiveContext(f.project, workerKey(thread.id)), /DSH Agent 模式：标准模式（自动回退：这台 DSH 没有可用的创造模式，改用标准模式）/)
  assert.match(taskPacket(f.project, thread.id), /<agent-mode preset="standard" label="标准模式" source="fallback">自动回退：/)
  const wake = wakeText(f.project, workerKey(thread.id), [f.project.events.find(e => e.type === 'thread.opened')], 'message')
  assert.match(wake, /agent_mode="standard"/)
  assert.match(wake, /<agent-mode preset="standard" label="标准模式" source="fallback">/)
})

test('open_thread reports an actionable dead-end instead of a dead task when none of the three presets is usable', async t => {
  const presets = { defaultId: 'minimal', async resolve() { throw new Error('missing') } }
  const f = driverSetup(t, presets)
  const tools = createTools({ defineTool: d => d, store: f.store, driver: f.driver, actions: f.actions })
  const tool = tools.find(item => item.definition.name === 'open_thread').definition
  const output = await tool.execute({ title: '整理资料', brief: '汇总', mode: 'analysis' }, { agent: { id: 'c' }, callId: 'preflight-none' })
  assert.match(output, /已开任务/)
  assert.match(output, /但当前没有可用的 Agent 模式/)
  assert.match(output, /标准、PTC 或创造/)
  assert.equal(f.project.sessions.size, 1, 'only the coordinator binding exists; no task session was created')
})

test('old tasks without a stored mode or with a dropped stored mode start in standard when a new Session is needed; project assistants are untouched', async t => {
  const presets = { defaultId: 'ptc', async resolve(id) { return ['standard', 'ptc', 'cordis'].includes(id) ? { id } : Promise.reject(new Error('missing')) } }
  const f = driverSetup(t, presets)
  const threadId = 't_legacy'
  f.store.append(f.projectId, { type: 'thread.opened', threadId, title: '旧任务', brief: '整理', assignee: 'engineer', openedBy: { kind: 'human', id: 'owner' }, at: Date.now() })
  await f.driver.ensureAgent(f.project, workerKey(threadId))
  assert.equal(f.created.at(-1).agentPreset, 'standard')
  const mode = f.project.threads.get(threadId).agentMode
  assert.equal(mode.preset, 'standard'); assert.equal(mode.source, 'legacy')
  const droppedId = 't_dropped'
  f.store.append(f.projectId, { type: 'thread.opened', threadId: droppedId, title: '旧草稿极简任务', brief: '跑分', assignee: 'engineer', openedBy: { kind: 'human', id: 'owner' }, at: Date.now(), agentMode: { preset: 'minimal', label: '极简模式', request: 'minimal', source: 'explicit', reason: '派单时指定', note: '派单时指定' } })
  await f.driver.ensureAgent(f.project, workerKey(droppedId))
  assert.equal(f.created.at(-1).agentPreset, 'standard')
  assert.equal(f.project.threads.get(droppedId).agentMode.preset, 'standard')
  assert.equal(f.project.threads.get(droppedId).agentMode.source, 'legacy')
  // Project assistant Sessions keep following their own existing configuration (no task preset forced here).
  f.project.sessions.delete(COORDINATOR)
  await f.driver.ensureAgent(f.project, COORDINATOR)
  assert.equal('agentPreset' in f.created.at(-1), false)
})

test('the task UI receives agentMode and renders it in both the task detail and execution panel', () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(source, /Agent 模式：/);
  assert.match(source, /row\("agent-mode", "Agent 模式"/)
  assert.match(source, /thread\.agentMode\.note|agentMode\.note \|\| agentMode\.reason/)
  assert.match(source, /仅 DSH 使用/)
})
