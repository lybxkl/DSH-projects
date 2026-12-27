# DSH-projects 维护交接

更新时间：2026-12-27

## 1. 仓库与发布状态

- 当前版本：`0.1.28`（已发布到 `fork/main`，tag 与 Release 见下）
- 分支：`main`，跟踪 `fork/main`
- 最新发布：`v0.1.28`（tag 指向发布提交，见下）
- 最新 tag：`v0.1.28`
- Release：https://github.com/lybxkl/DSH-projects/releases/tag/v0.1.28
- 发布仓库：`lybxkl/DSH-projects`
- `origin` 仅作为只读参考仓库，日常发布以 `fork` 为准；本地 `main` 包含到 2026-12-24 为止的 `origin/main`（addc0ba）合并，但没有推送到 `origin`
- v0.1.28 内容：修复个人助理输入区上方的建议胶囊被压缩裁切：插件注入 DSH composer 输入区的建议、状态便签与待答卡根节点改为 `flex:0 0 auto`，不再被可收缩的纵向 flex 压成细条，超宽建议仍单行横向滚动；新增对应回归测试（见 2.33）
- v0.1.27 内容：任务看板进展摘要与项目速览、隐藏标签页轮询节流、纯文本模型看图防护；派单按任务选择 DSH Agent 模式（标准/创造/PTC，桌面控制优先 PTC）；角色提示词审计上限调整；并修复摘要撤回内容过滤、编辑指纹、速览刷新/清空、等待计数、规则版本失败计数与看图防护误拦等问题（见 2.31、2.32）
- v0.1.26 内容：兼容 DSH 0.4.0-alpha.1：两处 `package.json` 的 `engines.dsh` 更新为 `^0.4.0-alpha.1`，Cordis / DSH 相关 peerDependencies 对齐 0.4 安装版本；真实 0.4 隔离加载验证通过并重新启用 profile 中的插件（见 2.30）
- v0.1.25 内容：测试临时目录隔离与清理（每个测试进程独立沙盒、退出后自动清理，修复 computers 测试清理顺序与子进程残留，并清理本机 Temp 历史残留约 168 MB）；侧栏「最近」新增「查看更多（N）」，默认保留 5 条，展开后显示其余全部对话（见 2.28、2.29）
- v0.1.24 内容：任务会话尾部「交付文件（N）」从逐行完整路径改为紧凑文件标签：类型色图标 + 文件名，完整路径放进悬停提示；任务会话通过项目快照匹配已发布记录，点击标签可打开与右栏「交付」相同的预览（见 2.27）
- v0.1.23 内容：任务权限交还 DSH：去掉插件自管的只读/可写（不再固定/恢复会话权限预设、不再按任务模式拦写工具、任务右栏「工作区权限」切换删除，模式只表示任务目的），并修掉提到「只读」就把修复请求误派成只读的意图判定（见 2.26）
- v0.1.22 内容：修复任务会话结束后中间不显示交付正文：改为订阅 DSH 聊天快照，从 tool-call 节点（含 `run_code` 的 PTC 子调用）读取成功的 `post_message` / `complete_delivery`，显示在轮次尾部；失败、未确认和重复回执不显示（见 2.25）
- v0.1.21 内容：智能体团队协作开关：个人助理「助理与模型」与项目设置（成员/任务右栏）都能选跟随 DSH 默认/开启/关闭，按任务与成员真正写入 DSH `agentTeams`，宿主没有该服务时整块隐藏而不是保存失败；个人助理可用团队任务工具按开关门禁；新增 `hub_set_team`；派单可按项目策略与任务复杂度决定新任务是否开启（`auto` 只向上提升，不覆盖按助理设的开关），唤醒文本跟随当前开关（见 2.24）
- v0.1.20 内容：派单、任务上下文、交付验收与执行恢复全链路修复，以及连续第二轮、第三轮全方位复查：本回合引用与全量任务包、材料隔离、只读沙箱与权限恢复、跨项目共享目录串行租约、原子开单/重开/交付、失败保留未读与显式恢复、外部与远程同一规则、任务恢复界面与真实工具参数门禁、截止背景时间切面（见 2.21–2.23）
- v0.1.19 内容：修复项目会话鼠标移到文字上时下方消息上下跳动：移除把较早轮次原生尾行（用量、时间、操作按钮）折叠并在悬停时撑开的旧插件样式，恢复 DSH 原生尾行布局，悬停不再改变高度或间距（见 2.20）
- v0.1.18 内容：任务列表「产物」与任务附件改为精简文件卡片：五类类型色片、真实图片缩略图与可读文本摘录、两行文件名与一行元信息、流式两列/三列网格、悬停/键盘聚焦浮出预览/打开所在文件夹/下载，触屏常显；超出 6/5 个改为文字链接「查看全部 N 个 →」「还有 N 个 →」，独立项目视图同样可达；项目文件页与右栏交付文件复用同套缩略图；CSV 等文本行内预览一致可用；修复大小缺失误判、源码绕过、长扩展名截断及定位返回值防御（见 2.19）
- v0.1.17 内容：会话异常停止提醒：监听 DSH 的模型调用/切换失败与插件唤醒失败，在侧栏项目、最近任务、个人助理显示红色「异常停止」与真实错误，重启后保留，恢复或换会话后清除（见 2.18）
- v0.1.16 内容：工作台与任务体验更新：电脑作为执行位置、更多外部执行器、项目笔记、定时唤醒、任务重开、任务分组/搜索/输出与最近文件；保留思考强度、材料随任务、交付文件定位所在文件夹、工作台 UI 重构与派单上下文附件（见 2.14）
- 安装入口：`github:lybxkl/DSH-projects`
- v0.1.15 内容：修复项目派生子任务、向任务转达时只有文字而漏带此前截图/附件的问题：引用这一轮用户原话时，自动带上尚未派单的用户主对话图片、原生文件和固定版本的共享文件；锚点后排队消息不泄漏，无待派单材料时按文字回指回看旧附件。工具回执与提示同步，新增上下文材料与真实唤醒图片块测试（见 2.13）
- v0.1.14 内容：修复右侧栏操作按钮在 tab 体不继承 `.mp4-frame` token 时退化成裸文字甚至完全不可见的问题；`.mp4-btn` 补 host alias fallback，验收/查看交付/保存等 primary 固定品牌蓝，pill/link/back 同步补回退，并新增按钮回退回归（见 2.12）
- v0.1.13 内容：工作台 UI 重构（三层布局、统一页脚切换项目视图/官方会话页、自适应标签与单一提示、右栏折叠/标题/设置导航修复）；任务下发带上原生图片与材料清单，首轮唤醒可直接附图片块，模型不支持图片时回退材料工具；交付文件新增“打开所在文件夹”，按版本定位文件或目录并限制在任务工作区内（见 2.4、2.10、2.11）
- v0.1.12 内容：DSH 0.2.3-alpha.4 兼容（模型目录、原生工具根注册表、容器/Postgres 运行时、Cordis peer）；已下线模型不再阻塞项目设置保存，新执行者只继承目录里仍存在的模型；设置页并发保存不再回滚别处刚改的模型；模型目录失败时回退旧接口，空目录不再误判模型下线；容器原生工具白名单与原生根失败降级修正（见 2.9）
- v0.1.11 内容：项目设置、任务右栏与助理详情可选思考强度；个人助理「助理与模型」页可一键统一所有 DSH 助理的模型与强度，外部执行器跳过，可选清进行中任务自己的模型；修正旧配置换模型、外部执行器旧模型阻塞保存、失效强度无法清除、任务无法清回跟随执行者等问题，并让配置在每个 `agent/pre-step` 从下一步生效
- v0.1.10 内容：项目设置「高级」可改工作副本与 GitLab（只影响之后新开的任务，按任务固定工作副本计划；合并只认本任务的 MR，关闭 GitLab 后验收不再合并）；执行者提示、浮动看板与 Mira 验收说明同步
- v0.1.9 内容：侧栏折叠不活跃项目（含待处理汇总与当前项目保留）、成员/任务模型真正落到会话（会话内手动选择不被改回）

版本号需要同时存在于：

- `package.json`
- `plugin/package.json`

`package-root.test.mjs` 会校验两处版本、入口、导出和 peerDependencies 一致。

## 2. 最近维护内容

### 2.1 任务会话正文（历史；v0.1.16 合并后由 2.15 的单一出口规则取代）

提交：`64ee379 Show task deliveries as visible replies in the session`

DSH 会把完成回合里的工具调用折叠起来。原来的任务执行者只发 `post_message`，用户只能看到折叠后的过程，看不到交付文字。现在任务执行者：

- 先写任务记录消息；
- 再把同一段话作为本回合文字回复写出来；
- 有话说的一轮不用 `no_reply` 收尾。

任务详情和任务会话现在读同一段话，不写成两种说法。

### 2.2 多轮交付文件

提交：`a14050d Publish task files from every delivery round`

修复的问题：

- 首次交付后，后续轮次产出的文件只留在工作区；
- 消息里写了本地路径，但文件没有发布到项目共享库；
- 右侧「交付文件」只显示首次交付的几份。

现在明确：

- 每轮新做或更新的成品都要逐份 `artifact_publish` 或 `project_files_write`；
- 发布后文件就会进入右侧「交付文件」，不依赖消息附件；
- `post_message` 的 `file_paths` 只是消息里可点的附件；
- 单条消息最多附 16 份；超过 16 份时全部发布，消息只附最关键的 16 份；
- 如果因为路径未发布而失败，先补发布，再带同一批路径重发；
- 如果因为超过 16 份失败，只附关键 16 份，不要清空全部附件；
- 只发布要交给用户的成品，临时脚本、日志、底稿不发布。

### 2.3 记忆与队列加固

提交：`df4e68b Harden memory evidence and finish queued-session controls`

主要包括：

- 只引用仍然有效的用户原话；
- 消息被编辑或删除后，扫描游标回退，避免把已删除内容重新当作用户证据；
- 恢复和忘记记忆前先做预检，避免已删除内容被写回；
- 队列消息支持编辑、撤回和执行中断；
- 唤醒视图保持最新；
- 新版本 DSH 优先使用原生工具执行。

### 2.4 交付文件：打开所在文件夹

任务右栏「交付文件」与任务摘要「产出」的每一行，在预览和下载之间新增一个文件夹按钮，点击在系统文件管理器里定位这份文件：

- 工作区里仍有字节一致的副本（`files.nativeSource`）时，选中该文件本身：Windows 用 `explorer.exe /select,<路径>`，macOS 用 `open -R`；
- 这一版只在共享库里（`project_files_write`、artifact 上传，或工作区副本已被改动）时，打开它发布来源的文件夹；来源目录不在时，按共享路径对应的目录；
- 两者都不在本机时打开任务工作目录，并在行下用一行灰字说明「这一版不在工作区里」，不假装文件就在那里；
- 页面只发项目、任务、文件 id，路径由宿主按项目记录解析，并且必须落在绑定工作目录内；`..`、符号链接指向外面都拒绝；
- 没有桌面的宿主（容器、服务器）在快照里 `canReveal=false`，按钮不出现；命令启动失败时在行内给出中文原因。

代码：`plugin/lib/reveal.js`（桌面探测与启动）、`plugin/lib/actions.js` 的 `revealFile`、`plugin/lib/http.js` 的 `revealFile` 动作与 `canReveal` 能力位、`plugin/lib/client.js` 的 `DeliveredFile`。宿主代码需要重启 DSH 才生效，浏览器热更新只替换前端。

### 2.5 侧栏折叠不活跃项目

左侧栏「项目」不再无限拉长：

- 活跃度取「用户最后一次在项目或任务里发消息」的时间（`store.lastConversationAt`）。助手回复、后台任务、自动化、打开页面、查看交付都不算；还没聊过的新项目以创建时间起算；
- 满 72 小时的项目折进项目列表末尾的「查看更多（N）」，最近 3 个始终常驻，按同一时间倒序；
- 正在查看的项目（项目对话、任务的 DSH 会话、外部运行器任务、插件回退页面）临时留在外面，不占最近 3 个名额，也不刷新活跃度；
- 折叠入口汇总里面未归档任务里「待处理」的数量（口径与单个项目行一致：待验收、等你、失败）；
- 侧栏每 10 分钟复查一次（暂停后台后恢复可见时补查），不改变手动展开状态；关闭再打开侧栏（含 768px 以下的抽屉）重新默认收起；
- 这版不做手动置顶。

代码：`plugin/lib/store.js` 的 `lastConversationAt` 投影（含 `message.removed` 回退）、`plugin/lib/http.js` 快照新增 `createdAt` / `lastConversationAt` / `nativeSessionIds`、`plugin/lib/client.js` 的 `sidebarProjects`、`sidebarProjectLocation`、`WorkspaceProjects`。`docs/DESIGN.md` 第 5 节与决定记录 0008、0009 同步。

### 2.6 成员/任务模型真正落到会话

问题：项目设置里给执行者选了模型，派单后任务会话仍跑 DSH 默认模型。

原因：旧实现依赖 `installModelSelection(ctx, source)` 的第二个参数（`source.current`）。当前 DSH（0.2.3-alpha.4）的 `@deepseek-ai/dsh-agent` 只保留了一个参数，用它安装“模型切换提示”的 pre-step 监听，**不再读取任何来源对象**；会话真正使用的模型来自 Session 自身的 `modelSelection` 投影（`model/selection` 与 `request/header` 事件），没有记录时落到 `AgentOptions` 或 DSH 默认。于是成员选择只影响展示，不影响执行。

现在：

- `Driver.applyConfiguredModel(agent)` 把「任务自己的选择 ?? 该任务执行者的选择」通过宿主公开的 `agent.model.select()` 记到会话上；没配置就不动，宿主没有该 API 时静默跳过；
- 会话建立/恢复时（`registerScoped`）立即记录，**第一轮第一步就按配置的模型跑**；
- 每轮开始前（`agent/inbox/inserted` 顶部）再检查一次：设置改过才写，下一条消息就生效、不用重启；没改不重写；
- 不再经过 `sessionController.selectModel`，避免把成员模型写成全局默认。

边界：**在会话里手动换的模型归你，之后每一轮都不会被改回**（包括重启 DSH 之后）：插件在项目日志里记着自己最后写到会话上的模型，读回来发现会话跑的已经不是它，就认为是你在这里选的，不再覆盖。只有「设置变了」才会重新下发——改执行者的模型、或改这个任务右栏的模型（`thread.modelSelection`，优先级最高）；设置一直没变时，不会每轮重写。

如果保存的模型后来从网关下线，会话会按 DSH 的“模型不可用”报错停下，而不是悄悄退回默认；设置页不会被这个旧模型卡住，换成新模型或清回跟随默认即可恢复。失效模型的「思考强度」下拉会禁用，任务右栏和助理详情会提示先换模型。

升级说明：这次修复之前建立的会话没有“插件写过什么”的记录，第一次升级后会按项目设置补写一次模型；如果那个会话曾经被手动改过模型，这一次会被覆盖，之后不会再发生。

项目日志 `events.jsonl` 里新增一条记账事件 `model.applied`（含 `sessionId` 与写下的模型）。它**不改项目活跃度**（`store.apply` 对它跳过 `updatedAt`），也不进任何助理的收件箱（没有 `to`，且不在 `OBSERVABLE` 里），所以时间线、看板、侧栏都不受影响。

### 2.7 项目设置：工作副本与 GitLab 可以改

以前「共用项目目录，还是每个任务一个 Git 工作副本（worktree）」和「交付时是否在 GitLab 提合并请求」只在建项目时决定，设置页没有入口；选错只能重建项目。现在两者都在项目设置的「高级：工作副本与 GitLab」里。

规则：

- **只影响之后新开的任务。** 任务打开时把当时的完整计划钉在 `thread.workspacePlan` 里（共享目录，或仓库根、子目录与 worktree 方式）。之后切到共享目录，已开的任务照旧用它的 worktree 并在验收时提交分支；切回 worktree，之前在共享目录里开的任务仍然共用目录。打开时定为 worktree、还没分配的任务，第一次运行仍按打开时的仓库分配。任务不会因为设置变化被中途换目录。
- 已经在 GitLab 上的任务保留自己的 `thread.gitlab` 记录；关闭 GitLab 不会关闭已经提的 MR，验收改为只标记完成、不再合并。重新打开 GitLab 后，新任务照常提 MR。
- 校验：`worktree` 需要项目目录是一个已有提交的 Git 仓库（没有绑定目录的项目只能共享）；GitLab 必须配 worktree，切回共享目录前要先取消 GitLab。校验失败不会写入任何设置。
- 合并只在「项目开着 GitLab」且「这个任务有自己的 MR」时发生。共用目录里开的任务不会被补一个 MR（执行者也不会被告知有 MR）；已经在待验收、还没有 MR 的任务同样不补，验收按普通任务处理：有自己的 worktree 就提交在任务分支上，否则改动留在项目目录里。在有 GitLab 的项目里，执行者仍然不能用 `state: done` 自己关单，必须引用用户验收原话。
- GitLab 的 `url` / `project` / `targetBranch` / `tokenEnv` 可以改；保存时归一化（去掉末尾斜杠、默认 `origin` 与 `main`、校验变量名前缀）。

代码位置：`actions.js` 的 `configureProject`（校验与 `project.configured` 事件）、`worktrees.js` 的 `workspaceAt`（创建与设置共用同一套解析）与 `ensure`/`land`（按任务而不是按项目当前设置）、`store.js` 的 `project.configured` 投影、`http.js` 的 `updateThread` 路由与浮动看板的待验收按钮、`protocol.js` 的执行者提示、`personal.js` 的 `acceptTask`、`client.js` 的 `ProjectSettings`。

### 2.8 模型选择带思考强度，个人助理页可以一键统一

以前成员、任务和个人助理只记 `{provider, model}`，思考强度固定跟随会话或模型默认；套餐或额度变化时要逐个助理改模型。现在三处都能选强度，个人助理的「助理与模型」页顶部还可以一次把个人助理和所有项目的助理设成同一个模型与强度。

规则：

- `modelSelection = { provider, model, reasoningEffort? }`。`reasoningEffort` 是模型目录 `reasoning.efforts[].id`；显式 `null` 表示「模型默认」，和旧配置里没有这个字段不同：旧配置继续沿用会话当前强度（`driver.js` 的 `applyConfiguredModel`），显式 null 会真正把会话切回模型默认。空字符串 `''` 在成员归一化和动作入口都按 `null` 存，页面上清空下拉不会留下第三种写法。
- 强度必须属于所选模型；不在列表里会报「没有…这一档思考强度；可选：…」。项目设置保存、任务选择、单助理设置、一键统一都走同一套 `pickModel` 校验。旧配置换模型时，如果目录已经加载，会话原来继承的强度只在新模型也提供同 id 时才带过去；否则用新模型的默认，避免下一步被 DSH 拒绝。
- 界面：项目设置的成员行、任务右栏「执行」、助理详情各有一个「思考强度」下拉，第一项「模型默认」；换模型会把强度重置为模型默认，避免把旧模型的强度带过去。模型目录里已经没有的旧强度仍会显示为「…（已不在列表）」；模型本身还在目录里时下拉保持可用，可以选回「模型默认」。模型本身已下线时，强度下拉禁用并提示先换模型，模型下拉仍可改选或清回默认；项目设置保存只校验本次改动过的选择，旧模型不会卡住保存（见 2.9）。
- 外部执行器（Claude Code / Codex）的模型归它自己：项目设置、助理详情禁用模型与强度控件并说明；`personal.setModel` / `hub_set_model` 直接拒绝；`configureProject` 不校验外部执行器留下的旧模型（否则一个已经失效的旧模型会阻塞整个项目设置）；一键统一跳过并计数。
- 任务自己的模型选择可以清掉：任务右栏模型下拉在任务有自己选择时提供「跟随执行者」，服务端写 `thread.modelSelection: null`。任务自己的选择优先于成员；清掉后回到成员。
- 一键统一：`personal.setAllModels` / `hub_set_all_models` / 页面 `setAllModels`。覆盖个人助理 + 每个项目所有启用的助理；跳过外部执行器并在结果里列出；可选 `includeTasks` 把进行中任务自己的模型清回跟随执行者（已完成/已归档不动）。结果含更新、未变、跳过、失败；部分项目日志写失败时继续改其它项目并回报失败，`ok` 为 false。页面确认只统计 DSH 助理（外部执行器另计并说明会跳过）；结果有失败时显示「部分完成」。
- 批量写入的 `member.model` / `thread.model` 事件带调用来源：Mira 的工具写 `by: assistant` 和 `sourceMessageId`，页面写 `by: human`。
- 之后新建的**执行者**继承项目助理的模型与强度，避免套餐切换后新任务落回 DSH 旧默认；之后新建的**项目**不会自动继承，页面上再点一次即可（界面有说明）。
- 服务端不改 `project.configRevision`，所以已开的会话不被重建；`agent/inbox/inserted`、`agent/created` 和每个 `agent/pre-step` 都会在需要时把配置写到 Session，因此改动从下一步生效（同一轮的工具后续步骤也算），不必等下一次唤醒。旧的 `model.applied` 记录如果带着当时继承的强度，按 provider/model 路由识别，不会被误当成新指令去覆盖用户在会话里改的模型。

代码位置：`members.js` 的 `normalizeMembers`/`pickModel`/`sameModelSelection`/`selectionLabel`；`actions.js` 的 `setTaskModel`/`configureProject`/`executorOf`；`driver.js` 的 `applyConfiguredModel`/`watchModel`；`index.js` 的 `agent/pre-step` 应用；`personal.js` 的 `models`/`setModel`/`setAllModels`；`http.js` 的 `setTaskModel`/`setModel`/`setAllModels` 路由与 `taskModel`；`hub-tools.js` 的 `hub_set_model`/`hub_set_all_models`；`client.js` 的 `ProjectSettings`、`TaskRunner`、`AgentDetail`、`AgentModels` 与 `modelEfforts`/`effortTag`/`samePick`。

### 2.9 DSH 0.2.3-alpha.4 兼容与失效模型恢复

DSH 0.2.3 把模型目录从 SessionController 移到 `modelController`，把工具执行器换成了根注册表。插件同步了两条调用链，并保留旧 API 回退：

- `driver.modelCatalog` 优先 `ctx.get("modelController").catalog()`；旧 `controller.modelCatalog` 作为回退，新服务抛错时也会落到旧接口。设置页、任务右栏、个人助理「助理与模型」的模型列表不再返回 503。
- 运行时用 `ctx.tools.setRoot(new NativeToolRegistry())` 安装原生根；工具清单用 `getAll(agent)`，注册表用 `registrations.getAll(agent)`，不再调用已移除的 `ctx.tools.schemas()` / `setExecutor()` / `presentAs()`。旧分支只给老宿主留着。
- 容器与 Postgres 运行时在创建 Agent 之前 `await warmNativeTools()`，避免快照创建时根注册表还没加载。
- 原生根没装上时运行时不再继续投递：Postgres 与容器都会报「原生工具根未安装」或「只有 PTC 的 run_code 根」，不会把 `run_code` 误报成预设越权。`setRoot` 失败时仍会尝试旧 `presentAs`/`setExecutor`；宿主对失败唤醒仍按原有 5 秒退避重试。
- 容器在 `hello.nativeExecution` 为真时保留 `read/read_image/write/edit/bash/grep/glob`，只拒绝预设之外继承来的工具；此前 `deniedNativeTools` 会把它们一起拒绝。
- 两处 `package.json` 的 `@deepseek-ai/cordis` peer 对齐到 `~4.2.0-alpha.3`。

宿主侧改动要重启 DSH 才生效；浏览器热更新只替换前端页面。

已知边界：会话里手动选过的模型优先；设置值没变时不会强行把会话拉回配置值（要恢复可先选另一个再选回）。设置页仍以整张成员表提交，另一页同时新增/移除成员时可能被旧快照覆盖；风险低于模型回滚，暂未单独加成员修订号。模型目录每次设置页刷新都会重建，尚未做服务端缓存。

已下线模型的恢复规则：

- 项目设置保存时只校验**这次改动过的** `modelSelection`。某个成员保留了已经下线、但这次没有改动的旧模型时，保存项目名、职责或别人的模型仍会成功；只有用户真的改这个旧选择时才报「模型不可用」。
- 失效模型的「思考强度」下拉禁用，并提示重新选择模型或选「跟随默认」；模型下拉仍保留「当前配置」一项，用户可以改选新模型，也可以清回跟随默认。清空是允许的变更。
- 任务右栏和助理详情用同一套判断：失效模型不能改强度，但仍能换模型或清回默认；项目设置不再因为另一个成员的旧模型而永远保存不了。
- `setTaskModel`、`personal.setModel`、`personal.setAllModels` 仍然按新选择走 `pickModel` 完整校验；一键统一可以直接把全部 DSH 助理从失效模型换成可用模型。
- 新执行者只继承**目录里仍然存在**的协调员模型（启动时会预热目录）；目录里没有或目录还没读到时留空，跟随 DSH 默认，不会把已下线的模型带进新任务。
- 项目设置保存时，页面把没改过的成员 `modelSelection` **省略**（`client.js` 的 `baseline`/`sameStoredSelection`），服务端 `normalizeMembers` 对省略的既有成员保留当前值；另一页刚改的模型不会被设置页的旧快照回滚。
- 模型目录返回 503 或 `groups: []` 时按“目录暂不可用”处理，不再把仍然有效的模型标成已下线；思考强度在目录不可用时仍禁用，等目录恢复后再判断。

### 2.10 项目会话图片随任务

原生 DSH 用户消息的 id 与项目记录的消息 id 不是同一个：镜像时项目记录生成 `m_` id，原生 id 存在 `nativeId`；`driver.currentOwnerMessage` 记录的是原生 id。`openThread` / `message_thread` 的 `latest` 只拿这个原生 id 去查 `project.messages`，查不到就把引用当不存在，协调员只能把文字写进 brief，原话里的图片自然丢失。

修复：`citations` 先把原生 id 解析成项目记录（`nativeId` 映射），再冻结引用；`openThread` 默认 `latest` 现在能带上原话里的 `media`。原生消息的图片/文件提取抽成 `materials.messageMedia`，`index.js` 与测试共用，纯图片消息（无文字）也能进入任务材料。

任务首轮不把图片只藏在材料清单里：
- `protocol.wakeText` 在唤醒通知里直接写出本轮用户材料的份数、图片/文件各几份和前几个名字，并明确要求「开工前先调用 project_materials 看清单，再用 project_material_read 读取图片和文件；不要只凭 brief 或文件名猜内容」。
- `protocol.projectLiveContext` 和 worker 角色提示都要求第一轮先读材料再动手。
- `driver.wakeImages` 在 `thread.opened` / `relay.sent` 带材料、或任务消息带 media 时，把这次事件里的图片作为 image block 直接附在唤醒消息里（最多 4 张）；只有当前路由声明 image 输入时才附，纯文本模型退回材料工具和明确的读取要求，不会因为拒收图片块而让任务失败。图片准备或宿主拒收时会退回纯文本唤醒，任务不会因为图片增强而死掉。
- 只按这次唤醒事件自己的 material/media id 选图，不在普通后续消息里重发任务以前带过的所有图片；`message.posted` 带的新图也会附。原生图片必须格式受支持、尺寸和大小齐全，缺字段或未知 MIME 不生成会被模型拒绝的图片块。
- 唤醒材料统计对格式错误的 event/materials/media 做空值和类型保护；材料名截断后转义，不会把畸形记录或超长文件名带进提示。
- 上述 image block 只走 DSH 本机会话。外部 Claude Code / Codex 执行器仍只拿文本唤起与 `project_materials` 工具，没有 image block；这是能力边界，不是静默丢失。

测试：`dispatch-materials` 22/22、`v4-native` 21/21、`protocol` 12/12（含首轮图片块、真实 Driver 投递、纯文本路由不附图、畸形材料事件、未知图片 MIME、任务消息共享附件、唤醒材料指令）；任务相关回归 67/67。图片修复随 v0.1.13 发布。

### 2.11 工作台 UI 重构

设计定稿在 `docs/ui-redesign-design.md`，`docs/DESIGN.md` 升级到 v0.3。主要改动集中在 `plugin/lib/client.js` 的 v2 样式覆盖层：12/13 辅助、14 正文、20/24 标题；一个 DSH 蓝交互强调色和四状态色；圆角 4/8/12/16、120/160ms 动效；宽屏固定三栏，窄于 1200px 时右栏改为覆盖抽屉。

- 左栏去掉重复的「个人助理 / 项目」面板入口，顶部并列个人助理与项目；项目行右键/键盘菜单保留设置、自动、文件、资料、归档、删除；不活跃项目折叠在「查看更多」。
- 任务列表与详情同栏：点击任务先看详情，顶部「‹ 全部任务」返回；详情按「状态 → 产出 → 怎么算完成 → 背景 → 进展 → 执行」排列，背景/进展/执行默认折叠；已完成任务折起。
- 右栏任务/资料/文件/设置/设备/自动分区；个人助理右栏为待你决定/时间线/项目与任务/模型。
- 个人助理设置分区导航（助理/来源/数据/高级）；项目设置分区导航（基本信息/助理/高级）与卡片。分区标签必须显式给高度，否则在宿主表单里会被压成 2px；深链、项目行、个人助理入口都会重新挂回插件左栏。
- 首次引导只留「名字 + 形象」一屏，标题「给你的助理起个名字」，完成按钮「开始使用」，跳过写入默认形象；引导卡使用统一的 16px 圆角与遮罩；只有一步时标题与关闭按钮之间补弹性占位，关闭按钮仍在右上。
- DSH 原生会话列表与项目左栏共用一个页脚切换按钮（取代原来的左栏「官方会话页」行）：项目视图时显示「官方会话页」，走 `shell.showNative()`；原生列表时显示「项目视图」，走 `shell.showNav()`；`navBus` 记录原生列表状态，切换时挂回/卸下 `sidebar.workspaces`。
- 按钮按宿主页脚实测空隙落位：读取 `button[aria-label="账号菜单"]` 的可见名字右缘和 `button[aria-label="新版本"]` 的左缘，算出 `left/top` 与可用宽度，两侧各留 10px；宽则完整标签（项目视图/官方会话页），窄则短标签（项目/官方），再窄退成返回箭头/面板图标，绝不覆盖原生控件或挤住版本按钮。
- 按钮用不透明的品牌实色（`#2d6cdf`，hover `#1f4fa8`，白字），不依赖页面样式表，宿主遮罩下也不会变透明。悬停提示只保留一个自绘深色气泡，且仅在标签缩短或图标态出现；不再设置原生 `title`，避免浏览器 title 与自绘提示叠成两个框。
- 右栏任务详情补标题；任务标签页自身已有 h3 时通过 `showTitle:false` 去重；交付标签也带任务名。项目设置不再隐藏「项目设置」h2，分区导航与标题同时可见。
- 第二遍审计补齐的路由/状态边：新建项目成功打开会话后清掉 `#mira-projects-new`；折叠组挂在 `<details ref>` 上，重开左栏时收起；外部执行者的任务详情用 `ownsSession`（`sessionId || dshSessionId`）判断「进入任务」和「回到这个任务的对话」，最近任务选中态同样识别外部会话；AgentsTab 主会话按 `dshSessionId` 回退；右栏 TaskPeek 不再重复标题；设置分区导航 sticky 并展开 `<details>`、带 `aria-selected`；面板标签恢复时按 `known` 过滤，坏标签回默认；项目详情载入失败显示错误与「重新加载」；删掉旧版 TaskSummary/ThreadPanel/ExecutionOverview 死代码。

- 第三遍窄屏审计（约 1013px 宽窗口、右栏 478px）：滚动 flex 列的子项不再参与收缩（`.mp4-tabpane>*`、`.mp4-panel-body>*`），否则任务详情的「背景」折叠会被压得比正文矮，正文压住「进展/执行」；折叠正文补 `box-sizing:border-box`/`max-width:100%`。`.mp4-mem-link` 补 `flex:none;white-space:nowrap`，长按钮不再一个字一行；排队列表、右键菜单项也不参与收缩。引用块长 URL 补 `overflow-wrap:anywhere`。

验证：`client-navigation`（含布局与页脚返回按钮回归）、`task-banner`、`package-root` 19/19；加上 `model-effort`、`protocol` 共 41/41；`node --check` 与 `git diff --check` 通过。已在 1440 宽、浅色/深色实机确认左栏去重、项目索引、任务列表/详情、设置分区、关闭/展开右栏；原生列表→「项目视图」→ 自定义左栏、以及左栏页脚→「官方会话页」→ 原生列表已实测往返；切换按钮落在账号名与「新版本」之间且经 accessibility click 实测可点；1013px 宽窗口右栏 478px 复现用户两张截图：任务「背景」展开不压叠、「资料」的「忘掉」不再竖排。768 宽、首次引导与新建项目空状态仍待逐页确认。UI 重构随 v0.1.13 发布。

### 2.12 右栏操作按钮回退

DSH 右侧栏的 tab 体不保证继承 `.mp4-frame` 上定义的 `--mp4-*` / `--rx-*` 变量。原来的 `.mp4-btn` 只有 `all:unset` + 变量驱动的 border/background/color，变量缺失时整颗按钮只剩裸文字；primary 的底和字色一起丢失，交付页的「验收通过」在部分宽度/主题下会完全看不见。

- 基础 `.mp4-btn` 现在自带边框、背景和文字色：优先取 DSH host alias，缺失时落到浅色 fallback。
- `.mp4-btn-strong`（验收通过、查看交付、保存等）改成不透明品牌蓝 `#2d6cdf`，不依赖任何变量；`.mp4-tabpane` 内再加一层同色覆盖。
- 同步补 `.mp4-pill-btn`、`.mp4-link-btn`、`.mp4-back-link` 的无作用域回退，避免同类「裸文字/看不见」。
- 回归：`client-navigation` 13/13（新增按钮回退断言）；本次相关 7 个测试文件合计 **85/85**；`node --check`、`git diff --check` 通过。实机交付页「验收通过」「查看交付」和任务详情「查看交付」已确认蓝底白字。按钮修复随 v0.1.14 发布。

### 2.13 派生子任务：文字跟进也带上之前的截图/附件（v0.1.15）

用户先发截图问「能出这种数据吗」，助理答疑后，用户再说「部门出单排名、部门销售单、部门销售台那些需要换成这种」，项目助理开的任务 brief 写着「截图里的所属部门怎么写」，但执行者读材料时只有 0 份。文字跟进本身没有 `media`，而旧逻辑只从被引用的当前原话取材料；原生消息的 `m_` id 又不暴露给协调员，无法手写引用上一张截图。

- `actions.openThread` / `actions.relay`（仅协调员向任务转达）在引用这一轮用户原话时（`"latest"`、省略 `cite_message_ids`，或唤醒回合里引用收件箱条目的原话 id），除当前原话自带的材料外，还会从 `project.chat` 取此前**尚未派单**的用户主对话消息里的图片、原生文件和共享文件附件。尚未派单的判定是：消息序号晚于锚点之前最近一次 `thread.opened`；同一轮连续开多个任务时沿用同一锚点，都能拿到同样的上下文。
- 当前回合的锚点仍由 `driver.currentOwnerMessage` 经 `nativeId` 映射到项目记录；锚点之后才排队的消息按 `seq` 排除，B 的截图不会漏进 A 的任务。
- 没有待派单材料时，若任务标题/brief/note（或转达文字）明确回指之前发过的截图、图片、文档、附件等，会再往前找最近几条带附件的用户消息；仍没有则不扩展。上下文按带附件消息最多 8 条、材料总数 32 份去重封顶，当前被引用的材料在前，其余按时间从新到旧。共享文件按发送时附件记录的 `fileId + revision` 固定，和原话材料一样写入 `thread.opened.materials` / `relay.sent.materials` 事件，重放一致。
- `tools.js` 的 `open_thread` / `message_thread` 回执会标明材料里有几份来自此前对话，工具说明和 `protocol.js` 提示同步；执行者首轮仍走 `driver.wakeImages` 直接看到图片块，文本模型走 `project_materials` / `project_material_read`。
- 边界：已经运行的旧任务不会自动回填材料；需要重启 DSH 让宿主侧代码生效，然后在项目对话里补一句（触发转达）或重新开任务，才会带上此前附件。容器/远程运行器仍遵循第 6 条的附件可见性限制。
- 测试：新增 `plugin/test/dispatch-context.test.mjs` 10 例（文字跟进带早期截图、省略/显式引用边界、同轮多任务、锚点后排队排除、已派单材料隔离与回指补找、8 条上限、共享文件版本固定、转达两场景、收件箱原话 id 引用、工具回执），`protocol.test.mjs` 新增首轮唤醒真实 Driver 附图片块 1 例；随 v0.1.15 发布。

### 2.14 工作台功能更新（v0.1.16）

本次把与 `origin/main`（addc0ba）分叉的 13 个提交合入本地，并逐项解决与本分支功能的冲突。合并提交位于本地 `main`，没有推送到任何远端，tag 与 Release 仍是 v0.1.15。

新能力：

- **电脑作为执行位置**：新增 `plugin/computer/*` 控制台程序与 `plugin/lib/computers.js`、`computer-tools.js`、`computer-program.js`、`computer-look.js`；项目设置与任务右栏可选择执行电脑，任务事件与 `http.js` 快照带上电脑状态，外部执行器可跑在用户电脑上。
- **更多外部执行器与连接器**：外部运行器接入 `@botiverse/oar`（`plugin/package.json` 新增依赖 `@botiverse/oar` 0.131.0 与 `zod` 4.6.7，`files` 增加 `computer`）；连接器认证支持 MSGraph 续期，新增 `connector-imap` 与 `gemini-search` 适配。
- **任务与记忆**：项目笔记 `memoryNotes`（任务摘要和记忆面板显示）；定时唤醒 `schedule_wake` / `cancel_wake` 进入协调员工具；任务可改名、归档、重开（`thread.reopen`）；任务列表按状态分组并支持搜索、最近文件与产物卡片；消息支持一轮多帖的增量视图。
- **界面**：默认隐藏助理头像与橙色系（`SHOW_AVATAR=false`），首次引导和 LookStudio 步骤随之调整；任务右栏加入执行位置、运行器模型菜单与等待文案。保留本分支的工作台 UI 重构（分组设置导航、MiraTrigger 唤醒内容面板、交付文件“打开所在文件夹”、项目索引折叠、思考强度选择、材料工具）。

合并时修复的衔接问题：

- `store.unread` 恢复 `e.removed !== true` 过滤，已删除的收件箱条目不会再算未读（修复 `relay-queue` 2 例）。
- `tools.js` 合并后曾丢失 `project_materials` / `project_material_read` 注册块，已恢复并保留在 `addComputerTools` 之前，材料工具与电脑工具同时可用。
- `actions.openThread` 同时接受 `computer` 位置与原有 `materials` 材料清单；`http.js` 的 state/action 同时保留 `canReveal` / `revealFile` / `nativePreview` 与新增的电脑、运行器路由；`index.js` 入库镜像同时保留附件导入与 `media` 路径。
- `protocol.js` 的协调员/执行者工具清单、唤醒文本和角色提示同时覆盖材料读取、单一回复出口（`post_message` 后 `no_reply`）与定时唤醒工具；`v4-native`、`protocol`、`parity` 的旧文案断言同步到新口径。
- Windows 兼容：`plugin/lib/files.js` 的 `deleteObject` 路径边界改用 `path.relative`，修复反斜杠下无法回收对象（`file-maintenance` 0/4 → 10/10）；`plugin/computer/paths.mjs` 在非 Windows 视图下改用 `path.posix.relative`，`computers.test` 的 paths 用例通过。
- 发布包衔接：根 `package.json`（`github:lybxkl/DSH-projects` 的安装入口）补齐了与 `plugin/package.json` 一致的 `dependencies`（`@botiverse/oar`、`zod`）和 `files` 中的 `plugin/computer`；否则从仓库根安装时缺依赖、缺 `../computer/*.mjs`，电脑工具与外部运行器无法加载。`package-root.test.mjs` 增加依赖一致与电脑目录存在断言。
- 依赖安装：`plugin` 目录需用 `npm install --ignore-scripts --no-audit --no-fund --legacy-peer-deps`（普通安装会被 cordis peer 冲突挡住）；`plugin/node_modules` 为本机 link 运行时依赖，已通过 `.gitignore` 排除提交，`plugin/package-lock.json` 已随版本更新为 0.1.16。

验证：合并后 `node --check` 覆盖全部 `plugin/lib/*.js` 与 `plugin/computer/*.mjs`，`git diff --check` 干净；核心 9 个文件 150/150，7 个 UI/调整文件 62 通过 / 2 设计跳过；除 `connectors`（本机跑完不退出）外的全量 87 个测试文件共 792 例：660 通过、123 失败、9 跳过，失败均为 Windows 本机环境限制（`EPERM: fsync` / symlink、POSIX 权限位 438≠384、Unix socket 不可用、缺 Claude Code、Windows 路径分隔符与 fake runner 假设）及既有 `hub` pcMinutes 差异。

### 2.15 两遍审计：合并回归、材料与 Windows 链路修复（v0.1.16）

2026-12-16 合并 origin/main 后做了两遍独立审计（全量测试基线 + 静态/定向探针），以下均为审计发现并修复的真实问题：

- **合并回归**：项目 `liveContext` 曾被电脑提示整个覆盖，现每轮组合最新项目名称/说明/成员/材料/交付统计与电脑提示；删除实时上下文里与单一出口冲突的“post_message 后再写字、不要 no_reply”旧要求；`open_thread` 只在省略 `cite_message_ids` 时自动取最近原话/本轮原话，显式 `[]` 保持无关；共享目录任务不再按项目 GitLab 开关被告知会有 MR，改用实际的 `gitlabTask`；成员保存接受 `EXTERNAL_PROVIDERS` 全部执行器（含 OAR），不再只认 DSH/Claude/Codex。
- **任务右栏与提交体验**：个人助理设置「电脑」入口改读全局快照，不再永远不显示；自动记忆只显示前三条且只确认真正显示的条目；右栏/任务页不再把已启动的 DSH 任务标成“还没开始执行”；`TaskQueueCard` 挂到任务右栏、项目右栏和任务会话页（立即发送、打断并发送、编辑、删除）；`TaskRunner` 读服务端已解析的 `thread.computer`，电脑任务不再永远显示总台。
- **消息与收件箱一致性**：`message.edited` 同步原始事件文本，`message.removed` 标记原始事件 `removed`；收件箱未读、`renderItem`、`read_thread`、`read_project_chat`、任务摘要、回复节奏与 `latest` 回退全部忽略或反映最新状态，已撤回消息不会继续计数或唤醒。
- **材料索引与回收**：新增 `addThreadMaterials/dropThreadMaterials` 来源账本，消息撤回、未读转达撤回只移除仅由它带来的材料；任务开局固定的材料、仍被别的消息/转达引用的材料保留，重放一致；任务自己的原生消息带共享附件也归入该任务；`messageAttachments` 统一解析固定版本，`projectMaterials/findMaterial/project_materials` 均能发现原生/项目聊天消息上的共享文件；协调员或 Mira 读材料只复制到项目工作区，不写进其他任务 worktree；任务重开事件会进入被通知执行者的收件箱（仅他人消息/转达重开或 ownerPost）；worker 自续做和原生直聊不额外排唤醒；个人助理转达已完成任务遵循同一重开规则，合并过的任务仍拒绝。
- **Windows 外部运行器**：本机桥改用命名管道并跳过 socket chmod；环境白名单大小写不敏感并保留 Path/SystemRoot/USERPROFILE/APPDATA/TEMP/PATHEXT/ComSpec 等必要系统变量（仍剔除服务自身密钥/CLAUDECODE 标记）；可执行文件查找支持绝对路径、PATHEXT 与 npm `.cmd` 垫片拆解，启动时解析出真实脚本并用 Node 启动；本机接管命令在 Windows 用 PowerShell `Set-Location -LiteralPath` 与单引号双写转义，POSIX 保持 cd 和 &&；MCP/电脑/OAR 返回工具文本统一解包 `{text}`。
- **电脑通道**：`open_thread` 显式点名总台映射为 null（覆盖项目默认电脑）；总台目录接受 Windows 绝对路径，总台平台随宿主；移除电脑清理各项目默认电脑与共享授权，显式指定该电脑的旧任务保留供主人改选；`list_computers` 只有总台不再误报为空；安装/配对命令用配置或实际监听端口（含临时端口回写）。电脑上执行者读材料时副本经现有 `put` 分块通道写入它所在电脑的 `.mira-materials/`（相对项目目录），不再把总台路径发给远程执行者。
- **只读、凭据与异步安全**：总目录只读或打码模式下超过 4MB 的 UTF-8 文本拒绝直接回原始字节；Windows 连接器、观察、来源保留的文件同步改用 `syncFile`（r+，兼容 fsync）；连接器刷新令牌成功后立即重读磁盘指纹，之后页面请求即使 401/429/网络失败，checkpoint/认证失败去重也基于新凭据，不每秒重试；IMAP 先取最旧 20 个新 UID 并保持未追平标志与搜索下限，UIDVALIDITY 变化且新邮箱为空时水位归零；个人助理原生白名单加入当前 DSH 的 `schedule_view`/`schedule_edit`（同时保留旧名兼容）；合入命令在 Windows 使用可粘贴的路径形式。

验证（修复后）：核心及新增回归 18 个文件 **184/184**（含新增 `audit-regressions` 11 例、`dispatch-materials` 29 例、`v4-native` 23 例及修复后 `external-runtime` 6/6、`task-runner` 全量无失败）；扩展记忆、收件箱、任务、界面 19 个文件 **208 通过 / 1 失败 / 1 设计跳过**，唯一失败为既有 `hub` pcMinutes 0!==20 时区环境项；`worktrees` 11/14（共享目录不被 GitLab 提示、Windows 合入命令两例已通过；剩余为既有路径引号/symlink 环境项）；`connectors` 11/14（余下为本机 Windows 权限/子进程既有项，续期去重与 IMAP 分页新例通过）；全量 lib/computer `node --check`、`package-root`、`git diff --check` 通过。`computers.test` 本机存在不自动退出残留；其失败项经定向运行确认是既有 Windows 正则反斜杠和清理 EPERM，不是本轮回归。

### 2.16 第三轮多角度审计（v0.1.16）

2026-12-16 在 2.15 之后多了四个只读审计视角，重点查发布物、安全边界、撤回/重开状态机、远程运行生命周期和检索一致性；以下修复随 v0.1.16 发布。

- **发布阻断**：`scripts/pack-npm.sh` 原来只复制 `plugin/lib`，但入口与外部运行器都会加载 `../computer/*.mjs`，且脚本覆盖的 `files` 漏掉 `computer`。现在两处都包含电脑程序；实际用 Git Bash 构建临时 tgz 检查到 `package/computer/{main,system,hands}.mjs` 与 `lib/index.js` 均在包内。
- **电脑只读边界**：只读/打码的 `computer_look`（whole 或 mask）遇到大于 4MB 的文件时，原来只识别无 NUL 的 UTF-8，前置一个 NUL 或 UTF-16LE 日志会落到原始二进制流，密钥不打码。现在识别含 NUL 的合法 UTF-8（含 UTF-16LE ASCII）与可打印的 UTF-16LE/BE，文本类大文件一律拒绝并提示分片；普通二进制仍按原逻辑。电脑 `write/edit/run/put` 与被允许文件夹路径经过密钥保险库（`.ssh/.aws` 等）时也按密钥规则处理，`edit` 不再能对 `.env/.pem` 等文件做旧文匹配探测并改写；仅 `project_material_read` 带内部 `material:true` 标记写平台 `.mira-materials/<安全文件名>` 用户附件副本可带类密钥文件名，`computer_fetch/computer_copy` 没有该标记不能借道写凭据。`computer_fetch` 到普通路径仍受限 `put` 的密钥检查。
- **PowerShell 注入**：外部运行器的 `psQuote`、远程会话接管命令 `noteRemoteSession` 与 Windows 合入提示统一把直单引号及四种弯单引号（U+2018/2019/201A/201B）各自双写；合入命令只在纯盘符字母数字路径时裸露，含分号、`$`、反引号、括号、撇号等全部使用 PowerShell 单引号字面量，不能借目录名注入命令。
- **设备侧环境隔离**：`computer/system.mjs` 的 `childEnv` 从黑名单改为白名单，按平台大小写保留 PATH/HOME、Windows 系统变量、locale/XDG、代理/证书及仅运行器自己需要的提供商前缀（ANTHROPIC_/OPENAI_/CODEX_ 等），剔除 CLAUDECODE/DSH_ 与 AWS/GITHUB 等无关终端密钥；PATH 仍由电脑自己的 searchPath 设置统一重建。
- **刷新令牌失败与退避**：`Connectors.poll` 在首次启用没有 checkpoint 时，`accessTokenFor` 抛 invalid_grant 以前只写状态不落 `tokenHash`，去重永远失效，每秒重 POST 并重复写日志。现在认证失败先保存当前指纹再写一次 authentication-required；网络/中止/写盘等可重试续期错误写 error 状态并按 60s 翻倍退避（上限一小时），连续 tick 不再打 token 端点。
- **Windows 进程树**：外部运行器超时/无活动与 `stop()` 在 Windows 改走设备侧同一个 `killPid`（`taskkill /PID /T /F`）终止整棵树，不再只杀 runner 根进程留下构建或服务器；POSIX 保持进程组 SIGTERM→SIGKILL。
- **远程运行看门狗**：`runOnComputer` 原来在电脑还没出队时就固定 `timeoutMs+120s` 倒计时，电脑并发超过 4 个或前面任务较久时排队回合会被总台提前取消甚至误当续接失败重交。现在 `Computers.startRun` 的取消结果带 `cancelled:true`，总台只在电脑报告 `folder/session/started/tool` 后才启用看门狗；被取消/超时不触发“旧会话接不上”重试，仍由电脑自己的 turn 超时与断线回收负责。
- **IMAP 健壮性**：HTML 邮件的越界十进制/代理区数字实体（如 `&#99999999;`）原来让 `String.fromCodePoint` 抛 RangeError，旧游标卡在同一封邮件，后面全部新信无法同步；现在非法实体转 U+FFFD，且逐封解析失败隔离跳过，计划页与游标照常推进。
- **消息撤回/编辑的剩余消费者**：个人搜索索引的 metadata 加入编辑/撤回修订计数，触发全量对账更新 FTS；`searchable/materialize/source` 忽略 removed 消息，编辑后新词可命中、旧词消失，撤回后搜索为 0 且来源不可再取；`personal.post` 重试、`ownerWords/latest/mirrorReply`、`handoff` 重投不拿已撤回事件。电脑 AI 的 `computer_look(chat)`、今日页时间线/统计、总管 activity、Mira 近期事件、`next-steps`、`lastOwnerChatMentionedMira` 都跳过已撤回的原始事件，@Mira 守卫不再被撤回的话误触发。
- **状态机与旧数据**：`sharedMaterial/fileVersion` 统一把无 revision 的旧附件归一为第 1 版，id、mime、size 与 messageAttachments 一致，不再借用最新版；`requestDecision` 拒绝 done/resolved 线程，投影也不让滞后拍板事件把旧日志的关闭任务拉回等你；撤回未读 relay 或用户消息（`thread.reopened.cause` + 原 `restore` 现场）若该重开仍是最后一次有效变化，则恢复为原 state/resolved/blockedFrom/updatedAt/landed 并标记重开事件 removed，不再永久留在 working 或重复唤醒；之后已有新消息则任务继续推进，不误关。`miraRelay/relay` 先校验文本、引用、成员是否移出再决定重开，避免失败调用留下半开任务。
- **回收站与恢复**：移除电脑也清理回收站项目的默认电脑和共享授权（`ProjectStore.append` 仅额外放行这两类撤销事件写入已删除项目），恢复后继承默认电脑的任务不会永远等待一台已删除的机器。
- **唤醒卡片路由**：`http.snapshot` 项目摘要新增 `miraSessionId`；客户端在项目记忆助理 Session 中识别 `miraSessionId===onScreen` 并请求 key=`mira`，总管会话的 `project="总管"` 直接映射 `projectId=hub`，不再因项目名或会话键为空报“没有这个项目”。
- **外部运行器查找**：显式带 PATHEXT 扩展名（如 `claude.cmd`）或相对路径命令先按原样解析，再按扩展名补全；POSIX `available()` 恢复可执行位校验，非 X_OK 文件不再误报可用。
- **来源日志同步**：`syncFile` 增加 nofollow 选项，POSIX 的 `source-retention.sync` 继续使用 O_RDONLY|O_NOFOLLOW，Windows 用 r+ 兼容 fsync，不削弱防符号链接替换。

验证（第三轮修复后）：核心及新增回归 18 文件 **198/198**（`audit-regressions` 25 例、`dispatch-materials` 29 例、`v4-native` 23 例、`protocol` 13 例）；npm 预览包实际构建验证电脑模块齐全；定向电脑文件安全既有 5 例 4 过（唯一失败为既有 Windows 限制列表反斜杠路径断言），连接器/认证/外部运行器/唤醒接口 28 例 25 过（3 个为既有 Windows 权限/子进程环境项），`worktrees` 11/14 为既有路径引号/symlink 环境项；`personal-index` 新增撤回编辑用例通过，既有权限/清理/符号链接用例仍是本机 Windows 环境项。所有 JS/MJS `node --check`、`git diff --check` 通过。

### 2.17 工作台弹窗透明修复（v0.1.16）

2026-12-16 用户反馈「弹窗有问题，都变透明了」。在已登录的 DSH 桌面渲染进程里读取真实 CSSOM 后确认：`plugin/lib/client.js` 中 v2 主题的说明注释写了 `legacy mp-*/mp4-*`，其中 `*/` 提前结束了块注释。后面的残句让整条 `.mp4-frame, .mp4-index, .mp4-tabpane, .mp4-panel, … , .mp-handoff-dialog { … }` 主题变量声明被浏览器丢弃，`--mp4-bg-layer`、`--mp4-line`、`--mp4-radius-dialog` 等全部未解析；弹窗规则 `background:var(--mp4-bg-layer)` 因而变成透明，其余新工作台控件也同时缺少背景、边框、圆角和间距变量。

现在只把注释改为「legacy mp-* and mp4-* dialogs」，浏览器恢复解析整块主题变量。资料保留弹窗的计算背景从 `rgba(0,0,0,0)` 恢复为 `rgb(255,255,255)`，圆角 `16px`、边框和遮罩正常；活动与设备、邮件与飞书来源、今日看板等弹窗已实机逐一打开确认，右栏卡片与设置导航也恢复完整样式。`plugin/test/ui-polish.test.mjs` 新增两项回归：任何 CSS 块注释都必须在行尾闭合，主题背景/边框/圆角变量必须位于有效注释之外，且弹窗背景规则引用 `--mp4-bg-layer`。`ui-polish`、`client-navigation`、`package-root` 共 **18/18** 通过。

### 2.18 会话异常停止提醒（v0.1.17）

有些模型请求或模型切换失败后，DSH 把回合以 `turn/end` 的 `reason.kind === 'error'` 结束，但插件的驱动循环仍会正常收尾并记为普通的 `turn.ended`；原来的 `turn.failed` 只覆盖驱动自身抛错，所以侧栏完全看不到这类停止。现在把 DSH 的回合失败也记成项目日志里的异常停止，并在侧栏显示红色「异常停止」：

- **监听**：`plugin/lib/anomaly.js` 的 `observeTurnEvent` 只认 `session/event` 的 `turn/start` 与 `turn/end`；`turn/end` 且 `reason.kind === 'error'` 时写入 `turn.abnormal`，错误从 `error.failure`（LlmError / 序列化 LlmFailure）或普通 Error / 字符串归一为 `{message, code?, status?}`，去掉控制字符、压成单行并限制长度；普通完成/中止/阻塞/中断/上限/分叉都不算异常。`plugin/lib/index.js` 用 `{ global: true }` 监听全部会话，分别对项目/任务日志（主 `ProjectStore`）和个人助理日志（hub store）处理；未绑定到项目或总管的子代理会话自然忽略。
- **恢复**：同一个 Session 后再出现 `turn/start` 或非 error 的 `turn/end` 时写 `turn.recovered` 清掉提醒；`session.bound` 换到新 Session 时清掉旧 Session 的提醒，旧 Session 迟到的错误按 `bySession` 查不到而忽略。任务 `done` / `resolved` 时快照的 `activeStops` 过滤，重开且该 Session 真正重新开始前仍保留记录。
- **绑定归属**：一个 DSH Session 只能属于一个绑定。若同一 Session 被重绑到其他任务或项目，`store.js` 的 `session.bound` 在覆盖 `sessionIndex` 前清理旧绑定上的告警（否则新回合只清到新绑定，旧绑定会一直挂着过期红标）；`runtime/control.js` 的 `bindSession` 同时按 `projectId + key` 拒绝跨项目占用同一会话。
- **不会误清**：`turn.failed`（驱动唤醒失败）写 `source: 'wake'` 的提醒，`turn.ended` 只清 wake 类；模型类只能由 DSH 回合恢复或换 Session 清。`applyConfiguredModel` 在 `agent.model.select` 抛错时记 `source: 'model-switch'`，同一 Session、同一错误去重，仍保留原来的回退行为（继续用当前可用模型），下一轮开始即清。
- **持久化与最近**：`store.js` 在 `project.abnormal`（Map）投影 `turn.abnormal` / `turn.recovered`，重启从 `events.jsonl` 重放；异常/恢复不改变项目的 `updatedAt`（不把项目重新排到最上），但任务异常会把该任务 `thread.updatedAt` 提到事件时间，使其进入「最近」头部。
- **快照与页面**：`snapshot()` 给项目摘要 `abnormal: {count, ...stopView} | null`、导航任务 `abnormal`、完整任务卡与助理视图 `abnormal`，并在顶层加 `personalAbnormal`（来自 hub store，未传 hub 时为空）。侧栏在项目行（优先于「待处理/进行中」，tooltip 带真实错误与待处理数）、「最近」任务行、顶部「个人助理」后显示红色「异常停止」；「查看更多」折叠摘要显示停止项目计数（同时有待处理时写进 tooltip），展开后由各项目行展示。`--mp4-fail` 不存在时回退 DSH 错误色。

代码：`plugin/lib/anomaly.js`、`plugin/lib/store.js` 的 `turn.abnormal` / `turn.recovered` 投影、`plugin/lib/index.js` 的 `session/event` 监听、`plugin/lib/driver.js` 的 `applyConfiguredModel`、`plugin/lib/http.js` 的 `card()` / `assistant()` / `snapshot()`、`plugin/lib/client.js` 的 `abnormalTitle` / `WorkspaceProjects` 与对应 CSS；测试 `plugin/test/abnormal-stop.test.mjs`。宿主监听与快照字段需要重启 DSH 才生效，单独热更新前端看不到真实告警。

### 2.19 产物与任务附件重设计（v0.1.18，2026-12-16）

按 `docs/artifacts-redesign-design.md` 把工作台文件展示改成「精简文件卡片」，只改前端（`plugin/lib/client.js`），不动数据模型、宿主与接口。随 v0.1.18 发布。

- **统一视觉**：新增 `FileCard`、`FileThumb`、`fileTypeInfo`、`fileMetaItems`、`excerptOf` 与 `ICONS` 的 `sheet/slide/image/video/audio/eye`。顶部「产物」（`RecentFiles`）与任务行下「任务附件」（`TaskOutputs`）共用 `FileCard`；项目文件页和右栏交付文件（`DeliveredFile`）只把通用 `note` 图标换成同一个 `FileThumb`，其余完整名称、路径、大小、版本与常显操作保留。
- **布局**：`.mp4-outs`/`.mp4-trow-outs` 设 `container-type:inline-size`，文件网格按容器宽度给出三列（≥680px）、两列（<680px）、单列（<456px），不再横向滚动。产物最多 6 个，超出给文字按钮「查看全部 N 个 →」调用 `revealTabs(sessionId, ['mira-projects-project-files'])`；任务附件最多 5 个，超出给「还有 N 个 →」打开任务详情。`OUT_MAX = 5`、`RECENT_MAX = 6`。
- **预览**：图片用 `fileURL(project.id, file.id, file.revision)` 懒加载，失败回退类型图标。可读文本限定为 `TEXT_PREVIEW_EXT`（md/markdown/txt/csv/tsv/json/jsonl/log/yaml/yml）或 `TEXT_PREVIEW_MIME`（text/plain、text/markdown、text/csv、application/json）且 ≤512KB；HTML/JS/CSS 源码不读，避免把 `<ldoctype html>` 显示成摘录。`FileThumb` 用 IntersectionObserver（`rootMargin:120px`）进入视口时才调用 `thumbFor`，AbortController 8 秒超时，按 `projectId:fileId:revision` 缓存（上限 500），摘取前 3 行非空内容、去掉 Markdown 标记、最多 180 字，以 12px 直接显示，不再 `transform:scale(.5)`。
- **色标与元信息**：文档蓝（doc/docx/pdf/md/txt/Office 文档等）、表格绿（csv/tsv/xls/xlsx 等）、演示橙（ppt/pptx/key/odp）、媒体紫（图片/视频/音频）、其他灰蓝。只给 44px 的类型底片着色（`--ft-tone` 11% 背景，文字为 `--ft-tone` 55% + 主题前景 45%，五类在浅色下对比度均 ≥5.1:1）；卡片本体仍用主题背景。元信息 `fileMetaItems` 为「类型、大小、时间」独立 span，12px，用 1px 细竖线分隔，不用中点；大小用 `sizeLabel`，时间用 `shortAgo`。
- **快捷操作**：`FileCard` 的 DOM 是 `div.mp4-filecard > button.mp4-filecard-main + span.mp4-filecard-actions`，主按钮负责打开/预览；操作条只在 hover 或 `:focus-within` 时显示，含预览（`eye`）、打开所在文件夹（`folder`，仅 `canReveal === true`）、下载（`a[download]`）三个同级控件，绝不嵌套 button。触屏 `@media (hover:none),(pointer:coarse)` 操作条常显在卡片底部，`prefers-reduced-motion` 下取消过渡；`canReveal` 关闭时只隐藏文件夹按钮。点文件夹调用 `act('revealFile', {projectId, threadId: file.by?.threadId ?? null, fileId, revision})`，`folder`/`workspace` 降级或失败在卡片底部显示 4 秒提示。
- **新内容与本地状态**：新文件用标题前蓝色小圆点代替旧的蓝色文字角标（`title="新内容"` 与 `aria-label` 可读）；`useSeenFiles(projectId)` 读写本地偏好 `seen-files:<projectId>`（`since` + 最多 500 个已读 id），点开文件即写入，与旧逻辑一致。
- **顺带修复**：`DeliveredFile` 的 `readable` 原来只认 `text/*` 与 `application/json`，导致 `application/octet-stream` 的 CSV 在卡片有摘录却在交付行点不开；现在与卡片共用 `isTextPreview`，预览入口、行内展开和文档标签页对 CSV 等文本一致可用。
- **测试**：新增 `plugin/test/file-cards.test.mjs` **8/8**；更新 `plugin/test/project-panel.test.mjs` 中旧的「第五张 +N 假卡片/旧配色」断言为新的文本链接、五类色标令牌与 12px 摘录断言。8 个客户端/文件相关测试文件 **87 例，86 通过、1 既有跳过、0 失败**；另 9 个关联文件 79/90（11 失败全为 `mac-files` 在本机 Windows 上 `EPERM: symlink`，与本次仅改 `client.js` 无关）。实机验证两个列宽、缩略图、摘录、CSV 预览、HTML 回退图标、两个更多入口与右栏交付行，详见设计文档「实现记录」。

- **全面审计后的补充修复（2026-12-16，同日）**：用户要求「全方位多角度仔细检查一遍」后，逐行复核差异、CSS 作用域与真实 DOM，修了四处细节：
  1. `isTextPreview` 现在要求 `typeof file.size === 'number'`（缺失、`null`、字符串或负数一律不猜成 0 字节，也不抓取摘录）；新增 `CODE_PREVIEW_EXT`，`text/plain` 的 `.ts` 等源码与 HTML/JS/CSS 一样只显示类型图标（`.ts` 在 `files.js` 的 `mimeFor` 中被映射为 `text/plain`，此前会漏进摘录）。
  2. 类型片扩展名展示从 4 位放宽到 5 位：`JSONL`、`XHTML` 不再被截成 `JSON`/`XHTM`；44px 色片实测可容纳。
  3. `FileCard` 的打开文件夹对宿主返回值改用 `spot?.kind`：异常/空响应只走默认分支，不会把英文 `TypeError` 当成提示显示在卡片里。
  4. 独立项目页 `ProjectSession`（外部执行器任务或打开原生对话失败时的回退视图）原来不传 `sessionId`，顶部产物超过 6 个也不显示「查看全部」；`ProjectTasks` 新增可选 `onFiles`，`RecentFiles` 优先使用它，`ProjectSession` 与 `tabs.open('files') + setPanelOpen(true)` 绑定；会话内右栏仍走 `revealTabs(sessionId, ['mira-projects-project-files'])`，两个入口都确实可达。`open(f)` 在打开文档标签失败时也回退到同一入口。
- **审计验证**：`file-cards.test.mjs` 增补异步行为测试（同项目/同版本共享一个进行中的 fetch；完成后命中缓存；同 id/revision 在不同项目间不串文本；新版本重新读取；HTTP 非 ok 或 8 秒超时 abort 都回退成空摘录且不反复重试）后 **10/10**；18 个客户端/文件/任务/包结构相关测试文件 **160 例：159 通过、1 既有跳过、0 失败**。真实渲染进程中读取 `运营` 项目的 DOM：63 张卡片均无嵌套按钮/链接，主按钮全部有含文件名的 `aria-label`，三处快捷操作名称齐全，产物网格 6 卡两列（230.75px × 2），任务附件 `还有 15 个 →` 与 `还有 3 个 →` 等计数正确，可见图片全部加载成功（滚动外图片保持 `loading=lazy` 未请求），文本色片 6 个全部 3 行截断，卡片元信息高度 18px 未换行，卡片名 40px 两行；`:focus-within` 选择器在文档失焦时仍匹配（DevTools 中 computed opacity 显示 0 是 DevTools 焦点夺走页面焦点所致，关闭调试窗口后实际截图确认操作条显示）。整段客户端 CSS 花括号平衡为 0。
- **此前未覆盖项的补测（2026-12-16 晚）**：①**深色**：在真实 DSH 渲染进程、运营项目上临时启用 DSH 自身深色主题属性，读取真实深色令牌（layer-1 `#232324`、label-primary `#f9fafb`、label-tertiary `#adb2b8`、business `#7aaaff` 等）并截图目检；实测卡片背景 `rgb(35,35,36)`、边框 `rgba(255,255,255,.12)`；文件名对比度 15.03:1、元信息 7.36:1，44px 色片文档/表格/演示/媒体/其他 8.09 / 7.96 / 8.21 / 8.42 / 8.39:1，12px 摘录 12.34:1；随后恢复浅色并确认背景回白。②**触屏**：无头 Chromium 加载由当前完整 CSS 与相同卡片 DOM、真实图标组成的夹具，以 CDP `Emulation.setTouchEmulationEnabled` 使 `hover:none`、`pointer:coarse` 真实成立（`setEmulatedMedia` 的 hover/pointer 在这版 Chromium 不生效）；等待 120ms 过渡后实测操作条 `static / opacity 1 / pointer-events auto / gap 8px / flex-end / 透明无阴影`，三按钮 32×32px，操作条 y=140 紧接主按钮底 y=140、位于卡内、互不重叠、无溢出，产物仍两列，卡片高 123px（原 83px）。③**独立项目页**：真实数据没有外部 runner 会话，所以在真实页面内存中只包装 `window.fetch`，给一个此前未加载、含 34 份文件的金融项目的单条任务注入 `runtime.provider='claude'` 并由项目任务路由进入 `.mp4-frame` 独立项目视图；点页内「任务」标签后确认 6 张产物卡与「查看全部 34 个 →」；用 CUA 真实点击该按钮中心，DOM 显示「共享文件」标签激活（`mp4-panel-tab-on`）、筛选框「筛选文件」、「文件 34」分组与 34 个交付行。之后恢复原生 fetch、history.back()、location.reload() 清空注入与缓存，主窗口回到当前对话；全程没有写接口调用，数据未变。仍无实体触屏设备，触屏结论来自 Chromium 触摸模拟。详见设计文档「覆盖补测」。

### 2.20 项目会话悬停文字不再上下跳动（2026-12-17，v0.1.19）

- **现象**：项目会话（DSH 原生消息流 + 插件唤醒提示和右栏）里，鼠标移到较早回复的文字上，其下方内容会突然下移，离开文字后又弹回；消息越长、轮次越多越明显。
- **根因在插件的全局 CSS，不在 DSH 原生消息流或数据层**：2026-12-10 的 `b91fd984` 为让项目会话更紧凑，在 `plugin/lib/client.js` 增加四条规则：把早先轮次的 `[data-chat-flow-kind="turn-tail"]`（用量、时间与操作按钮的原生尾行）设为 `opacity:0`、`max-height:0`、`margin-top:0!important`、`overflow:hidden` 并给三项属性加 150ms 过渡；当鼠标悬停 `assistant-step` 或 `turn-tail:hover/:focus-within` 时，又把该尾行改成 `max-height:48px;margin-top:12px!important`。它被 `.mp4-trig` 或 `.mp4-turnposts` 限定在项目会话中，其中 `:has(+ turn-tail)` 只隐藏后面还有其它尾行的旧轮次，最后一条仍显示，所以进入项目会话才复现。
- **位移解码**：尾行实际内容高 32px，展开后外边距多了 12px，总高因此从 0 变 44px。在真实 `运营` 项目会话点「加载更早」后，给一个可见、后续还有消息的 `assistant-step`（top 319、高 24px）重放这套 hover 的最终声明：其后 `turn-tail` 从 top 343、高 0 变为 top 355、高 32px，`margin-top` 12px；下方下一条可见回复从 top 594 变为 638，正好下移 44px；整个消息流高 3239→3283、滚动容器 `scrollHeight` 3401→3445（`scrollTop` 2665 不变），撤销后全部原值恢复。也就是说视觉上是「文字一碰，下面整片被推开／离开又回弹」，并非鼠标抖动或滚动位置自己变化。
- **修复**：删除这四条插件规则（包括旧尾行的透明度淡出与过渡），保留紧随其后的 `.mp4-row-progress` 等其它样式不动。没有任何替代折叠或 JS 状态；旧尾行交还 DSH 原生布局，每轮可见回复下方稳定显示原生尾行，原生自己在 hover 时只通过 `[data-actions-reveal="hover"]:hover ... {opacity:1}` 显隐操作按钮，不改高或外边距。未改 DSH 源码、未改服务端或数据流。
- **回归**：`plugin/test/ui-polish.test.mjs` 原先只检查「带 `.mp4-turnposts` 的尾行不被淡出/折叠」；现改为防回流回归：`plugin/lib/client.js` 不得再包含 `turn-tail`，且插件主样式表中任何以 `assistant-step`、`turn-tail`、`[data-chat-flow` 为目标的 `:hover` 规则只要声明 `max-height/height/margin*/padding*/display/overflow/position/top/bottom` 就失败，附注释记录此次 44px 位移的原因。
- **验证**：`plugin/test/ui-polish.test.mjs` **4/4** 通过；`turn-posts`、`wake-view`、`file-cards`、`project-panel`、`client-navigation`、`task-banner`、`parity`、`package-root` 连同 `ui-polish` 共 **66 例：65 通过、1 既有跳过、0 失败**；`node --check`、`git diff --check` 通过。真实 DSH 桌面进程热更新后读取样式表，含 `turn-tail` 的规则只剩 DSH 原生的 `.V4vHZW_flowItem[data-chat-flow-kind="turn-tail"] + .V4vHZW_running{display:none}`；全簿匹配 `assistant-step/turn-tail/data-chat-flow` 的 `:hover` 规则只剩 DSH 原生的 `opacity:1`。此时 `运营` 会话中 10 条可见回复对应 10 条可见尾行，可见尾行计算样式为 `display:block; max-height:none; margin-top:12px; opacity:1; height:32px`。该机系统指针注入的授权等待超时，未真正移动系统鼠标；位移结论来自原规则声明的实机重放，修复结论来自热更新后实机样式表与计算样式核对。

### 2.21 派单、任务包、交付验收与执行恢复全链路修复（2026-12-18，v0.1.20）

> 注（v0.1.23 起）：本节中插件自管任务只读权限的部分（固定/恢复 DSH 权限预设、只读工具门禁、任务右栏「工作区权限」切换）已在 2.26 整体移除，任务权限只跟随 DSH 自己的会话权限；本节其余内容仍适用。


针对审计报告列出的派单串单、模型错误吞消息、无验收交付、上下文断档、外部执行不一致与共享目录并发写等问题，按「一条事件链路、一个权威状态、失败可恢复」修复：

- **派单只认本回合原话，不再猜最近消息**：新增 `plugin/lib/dispatch-intent.js`。`open_thread` / `message_thread` 的引用绑定到本回合已认领的用户消息，`latest` 不再取项目里最后一条或 30 分钟内最近消息；跨回合排队消息不会串单。提交时把引用原话与所带共享文件版本、原生附件做成快照，随 `thread.opened` / `relay.sent` 落盘；同一请求重放幂等，冲突或过期返回明确原因。
- **任务有结构化信封和并发版本**：`thread.opened` 保存 `envelope`（mode、scope、constraints、acceptance、dependencies、cutoffSeq 等）与 `taskRevision`。任务自身事件推进版本；交付、改状态、改只读权限等写操作带 `expected_task_revision` 乐观锁，过期先刷新再合并。新增 `thread.mode` / `Actions.setTaskReadOnly`，模式与只读权限变更落盘可重放；只读任务不可被转述或旧记录放宽。
- **首轮直接拿到完整任务包**：`protocol.js` 为执行者生成 `taskPacket`，含完整 brief、原话与引用、约束、相关背景、开工时点 cutoff、材料索引、当前交付与检查点。首轮唤醒与外部/远程首轮都带同一任务包，不再只给最近 8 条摘要或截断到 4000 字；精简角色提示（协调员约 2.7k、执行者约 3.4k 字符），去掉重复的项目说明与互相冲突的收尾规则。保留「记忆助理（你以前的名字是 Mira）」「from="个人助理" 是转达，可执行但不能当作用户批准」等身份语义。
- **材料按任务归属隔离，只读自己开工可见范围**：`tools.js` 的 `project_materials` / `project_material_read` 对执行者只列本任务拥有的材料，不能借其他任务 id 读取他人材料；协调员/所有者按角色可见。`read_thread` 默认有界预览，`full:true` 无损读完整档案，`before_seq` 向前翻页；`read_project_chat` 按任务 cutoffSeq 截止并支持 `before_seq`，后续信息必须来自显式转达或新唤醒。原话附件仍按版本冻结，超限截断在回执中说明，撤回/编辑/转发更新材料归属。
- **交付与验收是两件事，一次原子落盘**：新增 `complete_delivery` 工具（`plugin/lib/tools.js` / `actions.js`），把交付说明、消息、交付卡片、任务状态 `review_ready` 与 `thread.delivery` 以 `store.appendBatch` 的 `__batch` 单行 JSONL 一次提交，进程中断不会留下半套状态；`request_id` 重放只返回同一结果，内容改变或版本过期拒绝。清单只允许勾选已完成项，未答拍板不能交付。只有用户明确验收才转 `done`：普通项目由任务页验收（必须处于待验收），个人助理 `acceptTask` 还要求最新交付后助手已说明且用户明确确认；归档不等于验收。验收会撤回该任务待答拍板与卡片，`update_card` 不能再绕过交付直接 done。
- **模型/执行失败不再丢未读**：`driver.js` 锁存真实失败原因（含原生 `turn/end error`、模型切换失败），保留未读游标与失败现场；自动循环不静默确认，用户点「重试」时按明确恢复流程重放未确认工作。失败后的补充唤醒有限补读，不无限自旋；原生 `whenIdle` 正常返回但存在模型失败时同样按失败处理。图片准备竞态、队列中撤回、`steer` 插话都有二次校验与确认；外部运行器只接受带回执的轮次。
- **原生附件与执行者切换保序**：新增 `plugin/lib/native-inbox.js`。原生消息到达先同步占位、异步导入附件后按原消息顺序回填，不因慢下载乱序；消息在导入期间被撤回、编辑或转成插话时丢弃过时结果；切换执行者时把尚未交付的图文上下文一并转交，不再只转文字。
- **共享目录写任务串行**：新增 `plugin/lib/workspace-lease.js`。同一业务目录的写任务由插件进程内队列串行，后到任务保留未读并标记等待，前一个释放后自动唤醒；只读任务、独立 worktree 或本任务子目录不占租约。这是防并发覆盖的保护，不改变任务材料与交付归属。
- **外部与远程执行同一套规则**：`external-runtime.js` / `external-mcp.js` 与 `runtime/*` 同步支持只读拒绝、按轮去重、任务包首轮注入、确认与回执校验；远程/容器里拿不到原话或文件能力时给中文能力说明，不假装可读。
- **界面补齐恢复入口与状态解释**：任务右栏和异常横幅显示真实失败原因与恢复按钮（调整模型后可重试），只读权限可由用户在任务中切换；任务详情展示结构化任务包与最新交付，而不只显示摘要。相关 HTTP 动作和客户端状态均在 `http.js` / `client.js`。

涉及模块：`actions.js`、`store.js`、`tools.js`、`protocol.js`、`driver.js`、`personal.js`、`index.js`、`http.js`、`client.js`、`external-runtime.js`、`external-mcp.js`、`runtime/*`，新增 `dispatch-intent.js`、`native-inbox.js`、`workspace-lease.js`。未修改用户真实项目数据；仅更新测试夹具与代码。

边界：租约只在当前插件进程内生效，且只管理本插件派发的任务；原生协调员、用户手动打开的终端、其他 DSH 实例或外部进程不经过该租约，不能保证跨进程互斥。已存在的运行中会话继续使用冻结的旧角色提示，新规则对新会话生效；任务包、材料隔离、交付与恢复逻辑对旧任务的新一轮唤醒立即生效。

验证见第 5 节 2026-12-18 记录。

### 2.22 全方位复查第二轮：只读沙箱、跨项目租约、首轮背景与版本锁一致性（2026-12-18，v0.1.20）

> 注（v0.1.23 起）：本节中插件自管任务只读权限的部分（固定/恢复 DSH 权限预设、只读工具门禁、任务右栏「工作区权限」切换）已在 2.26 整体移除，任务权限只跟随 DSH 自己的会话权限；本节其余内容仍适用。


针对上一轮修复后再做的全面复查，确认并修掉以下边界问题（发布前只在本地工作区验证，随 v0.1.20 发布）：

- **只读任务必须真正限制 `run_code`**：本机 DSH 0.3.0-rc.4 默认预设 `ptc` 的根工具是 `run_code`，模型可直接 `import('node:fs')` 或子进程绕过工具名单。现在 `driver.applyTaskSandbox` 在发车与每次 `pre-step` 前通过 `permissionPresets` 把只读任务会话切到 `read-only` 预设，让 DSH 的 `sandboxPolicy` 约束 PTC 子进程；新建会话在首轮前固定，首轮后不可换预设的旧会话同样会重新固定。宿主记录原权限预设供用户在任务右栏点「允许修改工作区」后恢复（支持原本已是只读默认的宿主）；`thread.sandbox` 运行事件持久记录 pin，重启后仍能按记录释放。无 `permissionPresets` 服务时，旧原生会话仍靠逐工具 guard，PTC 会话直接拒绝运行只读任务而不假装安全。`guardReadOnlyTools` 同时拒绝 `run_code` 的 `sandbox_permissions` / `justification` 提权参数。
- **客户端与服务器的只读判断同源**：`protocol.taskMode/taskPacket`、`actions.dispatchEnvelope`、`http.card`、`external-runtime.checkRunnerAccess` 和客户端任务右栏/信封视图全部用 `isReadOnlyEnvelope`：显式 `readOnly:false` 优先于 `mode:'analysis'`，旧记录缺标志才按模式推断。旧记录在界面能正确显示并携带相反方向的切换。
- **只读工具门禁补全**：原生写工具/命令执行/终端/定时计划/团队任务/目标/子代理派生/外部消息等（`pwsh`、`str_replace_editor`、`terminal_*`、`document_*`、`change_host`、`subagent*`、`send_message`、`job_kill` 等）列入只读拒绝；`computer_setup` 带 `what` 的修改形态拒绝、纯查询放行；`project_material_read` 对只读任务不写 `.mira-materials` 副本，读取范围校验在取字节/远程写之前。
- **共享目录租约跨项目互斥且不漏唤醒**：租约按真实业务目录 `realpath`（Windows 规范化小写）分组，远程优先按所选电脑的文件夹 id；同一任务跨目录/电脑变动时转移自己的租约，目标被占则等待。释放用 acquire 时记录的 owner→lease 身份，运行中切只读/改目录不会泄漏。释放后唤醒所有项目的等待任务，不再只看释放者所在项目。
- **驱动首轮背景与策略状态不丢**：`slot.needsBackground` 在首次/恢复/电脑重试时锁存，防抖窗口里后续 `relay/message` 覆盖原因后首轮仍带 `<project-context>`，成功轮后清除；桥接 `protocol.backgroundAt` 在部分决策已答复但仍有待答时保留原状态 `blockedFrom`，最后一张撤回时还原为 `review_ready` 而非一律 `working`。
- **交付幂等、材料版本和乐观锁闭环**：`complete_delivery` 的旧 `request_id` 仅在仍是该任务最新交付且状态为 `review_ready/done` 时返回重复成功回执；返工或新交付后旧编号明确拒绝，不覆盖当前交付。消息新增/异步回填/撤回材料时推进每个受影响任务的 `taskRevision`。`http.card` 输出 `taskRevision`，`updateThread`（含 GitLab 异步验收前校验）和 `setTaskReadOnly` 接受并转发乐观锁；客户端验收、归档、重开、改名、只读切换都带版本。
- **派单意图与提示词一致**：`dispatch-intent` 在判定前剥离「别只分析，直接修复」「不要仅仅审查，请直接实施」「not just analyze...」等否定只读短语，并把裸「直接改」识别为实施；worker/工具描述统一为交付时未完成清单必须先调整或标失败，不再指引带未完成项交付。

验证：全量插件测试 936 例 844 通过、83 失败、9 既有跳过；失败全部落在既有本机环境类（Windows 临时目录 EPERM/symlink、FTS/中文排序/SQLite、私有文件 mode 语义、缺外部 CLI、Windows CRLF 工作树、hub 时区断言等），本轮修改涉及的派单/协议/驱动/材料/目录租约/交付/界面测试全部通过。本轮新增用例覆盖只读沙箱固定/恢复/重载、无宿主机拒绝 PTC、`run_code` 提权拦截、新增写工具、只读材料不落盘、材料版本推进、跨项目租约和唤醒、首轮背景防抖、部分拍板撤回还原、旧交付编号拒绝。

### 2.23 第三轮全方位复查：真实工具参数、权限固定、原子写入与截止快照（2026-12-18，v0.1.20）

> 注（v0.1.23 起）：本节中插件自管任务只读权限的部分（固定/恢复 DSH 权限预设、只读工具门禁、任务右栏「工作区权限」切换）已在 2.26 整体移除，任务权限只跟随 DSH 自己的会话权限；本节其余内容仍适用。


对第二轮修复后的工作区再做多角度只读审计与复现，确认并修掉以下问题（发布前仅在本地工作区，未改任何真实项目数据；随 v0.1.20 发布）：

- **真实 DSH 工具参数与只读门禁**：DSH `ToolExecution` 用 `exec.arguments` 保存解析后的参数，原守卫读 `exec.args` 永远为 `undefined`。现读取 `exec.arguments`（仅兼容轻量测试桩的 `args`），所以 `run_code` 的 `sandbox_permissions` / `justification` 提权请求与 `computer_setup` 的修改形态在真实调用中确实被拦截。`NATIVE_WRITES` 补 `enter_worktree`、`exit_worktree` 与 `plugin_manager` 的变更动作；`plugin_manager` 的 `list_plugins` / `list_bundles` / `list_version_exemptions` 仍只读放行。插件工具拒绝表补 `task_computer`，只读任务不能迁移执行电脑或触发续跑。
- **只读权限钉住可恢复、最小权限回退**：`applyTaskSandbox` 先把 `{pinned:true, restore}` 持久化，再调用 `permissionPresets.set(...,'read-only')`；pin 写盘失败不切换，切换失败清除新建的 pin，失败经 `modelErrors` 锁存为可见可重试的回合失败，不再从 DSH `pre-step`/创建钩子抛出异常。若上次在两步之间崩溃，下次复用已有 pin 完成切换；`readOnly:false` 且无 pin 但会话仍卡在 `read-only` 的旧记录会恢复到可写预设。未知原权限的 fallback 顺序改为 `workspace-write` 优先，再考虑宿主默认/`danger-full-access`；原权限明确时仍恢复原预设。`protocol.js` 背景投影同步 `blockedFrom`，部分拍板撤回不再误回到错误状态。
- **驱动边界与并发**：电脑断线后第 6 次失败不再落进「确认成功」路径，而是记录失败、保留未读并停止自动重试。外部执行器在 `beforeDispatch` 写入 `turn.dispatched` 后才出的错误（包括 stale 切换）被视作结果不明，锁存失败并保留未读，不撤销 checkpoint、不自动重投；派发前失败才允许切换执行器继续。共享目录租约每轮按当前项目/电脑/文件夹重新判定，运行中迁机不会在 B 电脑无租约写作；成功 acquire 与显式重试会清除 `waitingWorkspace`，避免自己反复当等待者唤醒。`steerIn` 对已 steer 的序号幂等，并拒绝 `removed:true` 的消息，重放请求不会二次注入或发出已撤回的话。
- **投影版本与模式回滚**：多条待答拍板中答复或撤回非最后一条时也推进 `taskRevision`，同时保持 `blocked` 直到最后一条处理完。撤回任一转达的模式变更时，按仍在生效的顺序重算后续转达的 `previousEnvelope` 与目标 `envelope`；撤回所有模式转达回到首个转达之前的原模式，重载一致。`relayMode` 升级到可写只检查上次模式时间之后的新原话，旧只读引用只作背景不再误拒明确的新实施要求。
- **开任务、重开与消息原子落盘**：`Actions.commitBatch` 使用 `ProjectStore.appendBatch` 的单行 `__batch` 一次落盘，只给实际有收件人或 `digest` 的事件唤醒。`openThread` 把 `thread.opened` 与聊天卡片作为同一批，失败不留下半开任务，重试不返回缺少卡片的旧成功；`ownerPost`、`relay`、`mirrorNativeMessage`、`miraRelay`、`updateCard` 的自动重开都与导致重开的消息/转达/状态更新一起提交，成功后再投递；第二步写失败不再留下「已重开但无内容」或先唤醒后报错。`complete-delivery` 测试改为按原始 JSONL 行定位批次，适应开单本身也是批写。
- **意图判定收紧**：中文全局禁止只作用于整个代码/项目/仓库/工作区/实现，不以「项目名称」「文件权限」「代码逻辑」等局部对象触发只读；英文 `do not change ...` 同样只认整对象，不把 `the config`、`database.yml` 或局部权限当成全项目禁止。`只要…就…` 是条件而非「只检查」只读提示，条件通过后明确修复/实现按实施处理。「请修复…并确认是否…」「请修复…好吗？」等带明确请求标记的祈使句不被从属问句/礼貌问号吞掉；纯能力问句（「可以修复这个按钮吗？」）仍保持中立。
- **截止背景是真正的时间切面**：`store.js` 在实时投影覆盖原 `message.posted` / `relay.sent` / `thread.reopened` 前保留不可枚举的 append-only 快照与撤回序号；`protocol.backgroundAt` 按 `seq <= cutoffSeq` 重放原始发布、编辑、附件回填、附件更新、撤回与重开撤销，并从可见消息重建 `chat`，不再读取被后续事件改写的 live 原始对象或已 splice 的 `project.chat`。在开单时点之后发生的编辑、附件和删消息不会泄漏进任务背景；重启重放保持同一结果。

新增/扩展回归：`audit3-regressions`（6 例：原子开单、失败不重开消息/转达、新原话升级、乱序撤回模式、非最后拍板推进版本、编辑/附件/撤回的截止快照与重载）、`driver-reliability` 增 6 例（第 6 次断线失败、派发后外部不确定失败与显式重试、steer 幂等/撤回、等待标志清除、pin 写盘/切换失败、旧只读恢复与最小权限）、`task-access` 增真实 `exec.arguments`、`plugin_manager`、worktree、`task_computer`；`dispatch-envelope` 扩展中英文限定对象、`只要`、从属问句、能力问句；`complete-delivery` 原始行索引适配原子开单。验证数字见第 5 节。

边界补充：只读沙箱 pin 依赖项目日志可写；写盘失败或宿主不提供可用权限预设时会明确失败并保留锁存原因，不降级为裸跑。外部派发后的不确定失败必须由用户核对副作用后手动重试，不会自动再投一次。原子批写依赖真实 `ProjectStore.appendBatch`；只有不具备该方法的轻量测试替身才走逐条兼容回退，不承诺测试替身崩溃原子性。

### 2.24 智能体团队协作开关与按复杂度派单（2026-12-21，v0.1.21）

DSH 0.3.0-rc.4 自带 `@deepseek-ai/dsh-agent-team`（服务名 `agentTeams`，默认加载）与 `@deepseek-ai/dsh-tool-agent-team`（团队任务工具按根代理的开关动态注册）。原生界面只在会话模型菜单里给根代理一个「开启智能体团队协作」开关。本项目把它接到两处设置，并按任务/成员真正落到 DSH 会话：

- **落盘字段**：`member.team`（`{member, enabled}`，成员级默认，`enabled:null` 表示跟随 DSH 默认）与 `thread.team`（任务级覆盖，`thread.opened` 默认 `null`）。`thread.team` 走 `bumpTask` 推进 `taskRevision`，`member.team` 不动 `configRevision`（与 `member.model` 一致，避免并发保存互相顶）。
- **生效优先级**：任务自己的 `thread.teamEnabled` → 执行该任务的成员 `teamEnabled` → `null` 表示不改动，跟随 DSH 默认（`defaultEnabled`，本机为关闭）。
- **新任务先按策略与复杂度定一次**（`plugin/lib/team-policy.js`）：项目设置 `teamPolicy` 是 `auto`（默认）/`always`/`never`/`inherit`；`open_thread` 另有 `team` 参数 `auto`/`on`/`off`，默认 `auto`。判定顺序是派单指定 → 项目策略 → 复杂度：`taskComplexity` 给任务打分（说明长度、验收条数、约束数、依赖数、材料数、重构/迁移/联调这类词、范围里是否多件事、P0），只读模式恒为 0 分。`auto` **只向上判定**：`high` 存 `true`（大活值得拆），其余存 `null` 跟随执行者，这样按助理设的开关仍然有效，不会被每次派单覆盖。结果写进 `thread.opened` 的 `teamEnabled` 与 `teamDecision`（含 policy/request/level/score/source/note/reasons），任务右栏与任务页显示**当前**开关加派单时的原因（两者不一致时写明「派单时 X」），回执里带一句。宿主没有该服务时一律存 `null`（`source: 'unavailable'`），不承诺一个切不动的模式。策略只影响之后新开的任务，已开的任务保持自己的 `teamEnabled`。
- **提示词同步**：协调员提示词写明 `team` 默认 auto、什么算大活、判断明显不同才覆盖；执行者唤醒文本读**当前** `thread.teamEnabled`（业主可能派单后在右栏改过，写派单时的决策会与实际相反），开启时说明可以拆给队友、关闭时说明自己做完不要调团队工具，`null` 不提；执行者角色提示补团队工具的使用与「与 subagent 的区别」。`driver.applyConfiguredTeam(agent)` 在 `agent/created` 与每次 `agent/pre-step` 调用，`service.isEnabled(agent)` 与期望一致时不写，避免每步都 flush 会话日志。
- **失败可见、可退出**：`setEnabled` 抛错（非根代理 `TEAM_LEAD_REQUIRED`、投影损坏、写日志失败）记进 `driver.teamErrors` 弱表，`run()` 与本轮 `failureNow` 一并抛出，任务显示红色异常停止；不会静默当成功。显式重试会在 `run()` 里重新尝试切换，选「跟随默认」或把成员设置清空会直接清掉锁存——否则一次失败会让任务永远停在异常状态。`registerScoped` 里的首次切换走 `.catch(logger.warn)`，不产生未处理拒绝。
- **能力降级**：`driver.teamAvailable()` 要求 `ctx.get("agentTeams")` 同时有 `setEnabled` 与 `isEnabled`（与 `applyConfiguredTeam` 需要的形状一致；只有一半的服务会让开关看起来能点却永远失败，所以整块隐藏）。
- **切换是串行的**：`applyConfiguredTeam` 按 Session 串行——创建时 `registerScoped` 先发起、首次 `agent/pre-step` 再 await 同一个 Promise。两路同时 `setEnabled` 会各自读到旧值再各写一条模式，最终停在没人选过的设置上；串行后只写一次，飞行中的切换结束后再按最新设置对齐。
- **外部执行器不切换**：任务或成员交给 Claude Code / Codex 后没有 DSH 回合可切，`applyConfiguredTeam` 直接跳过并清掉锁存（旧会话还挂着也不该拦一个没人跑的任务）；`setTaskTeam` / `setTeam` 拒绝新的开启/关闭选择，但允许清回「跟随」，否则改执行方式前留下的选择会永远关不掉；三处界面在外部执行器下只保留「跟随」可选。宿主没有该服务（旧 DSH、容器、远程宿主）时，快照与卡片输出 `teamAvailable:false`，客户端三处开关整块不渲染；直接调 `setTaskTeam` / `setTeam` 返回中文错误「当前 DSH 没有开启智能体团队协作的服务，无法设置」，不写一条永远不生效的事件。
- **个人助理**：`personal.setTeam` 落 `member.team`，`models()` 行带 `team` 与顶层 `teamAvailable`，`agent-profile` 同样输出；客户端「助理与模型」每个助理行有团队开关，并可用 `hub_set_team` 由个人助理代用户改某个项目助理。Mira 的角色提示（`hubRolePrompt`）与 `hub_models` 说明都写明这个开关和它的降级方式，避免用户让她改时她不知道有这个工具。
- **团队工具门禁**：`TEAM_TOOL_NAMES`（`team_task_create/list/get/update`）并入个人助理允许集合，但 `tools.guard` 按 `agentTeams.isEnabled(agent) === true` 放行，未开启时给中文拒绝；否则会出现「开关是关闭但工具还能派团队任务」的不一致。
- **UI**：任务右栏执行方式区在只读开关后加「智能体团队协作」（跟随执行者/开启/关闭；换成外部执行器时「开启/关闭」置灰，仍可清回「跟随」）；项目设置每个成员在思考强度前加同名三选项，并在高级区加「团队协作策略」四档下拉；「助理与模型」助理详情与列表行同步显示。改动走既有乐观锁（`expectedTaskRevision` / `expectedRevision`），未改动字段不提交，服务端保留原值。

边界：开关只作用于本插件管理的任务与成员默认值，不接管用户在 DSH 原生会话里手动切换的模式；插件写的 `team/mode` 是同一份 DSH 投影，用户在原生界面改了之后，下一次 `agent/pre-step` 会按配置再对齐（配置为 `null` 时不干预）。

新增回归 `team-mode`（22 例）：事件落盘与重放、`normalizeMembers` 三态校验、`setTaskTeam` 幂等/无服务拒绝/清回跟随、成员与任务优先级、真实写 DSH 模式且不重复写、失败锁存、无服务时快照/卡片/HTTP 一致降级、客户端三处 `=== true` 门禁与动作、个人助理团队工具门禁、`hub_set_team`、只有一半能力的服务不显示开关、Mira 提示词与 `hub_models` 教会她这个开关、创建与首步并发只写一次模式、外部执行器跳过切换且仍可清回跟随、个人助理自己的会话按设置切换、项目策略落盘与校验、复杂度自动判定（小改/大活/只读/手动覆盖）、无服务时存跟随、提示词与设置页接线、唤醒跟随当前开关而非派单时决策。验证数字见第 5 节。

### 2.25 任务会话结束后不显示交付正文（2026-12-21，v0.1.22）

现象：任务结束、右栏「交付」已显示待验收，但会话面板中间只有折叠的「已完成」过程行，看不到交付说明。

根因：`plugin/lib/client.js` 的 `TurnPostsTail` 只从 `turn.steps[].data.get('assistant-step').blocks` 找 `post_message` / `complete_delivery`。DSH 0.3 的 `assistant-step.blocks` 只有原始内容块（`{kind:'tool-call', callId, name, argsRaw}`），工具结果和 PTC 子调用都不在这里：

- 默认 PTC 预设下，模型顶层调用的是 `run_code`，`post_message` / `complete_delivery` 是 `tool/ptc-dispatch` 记录的嵌套子调用（`root.subCalls`），按名字在 assistant-step 里永远找不到；
- 即使非 PTC 顶层调用 `complete_delivery`，assistant-step 块里也没有结果回执（`content` / `isError`），`deliveryPost` 不能确认成功，尾部仍为空；
- 于是 `TurnPostsTail` 返回 null，DSH 把整轮折叠，只剩右栏的交付状态。

修复（仅前端 `plugin/lib/client.js`）：

- `shell.uiConversation = ctx.uiConversation`；`TurnPostsTail` 的注册补 `inject: (sessionId) => ({ sessionId })`，拿到当前 Session；
- 订阅 `ctx.uiConversation.binding(sessionId).target('chat')`，从 `ChatSnapshot.locations.getTurn(turn)` 取该轮 chat 节点，遍历 `kind === 'tool-call'` 的 `data.root` 及其递归 `subCalls`（`collectToolBlocks`），再用原有 `postMessagePost` / `deliveryPost` 判定：成功的 `post_message`、有回执或显式成功的 `complete_delivery` 才显示，失败/未确认不显示，`request_id` / 消息编号去重照旧；
- 快照不覆盖该轮（未加载或不可用）时回退旧的 `turn.steps` 读取；已覆盖该轮但没有工具结果时返回空，不让未确认的 assistant-step 块泄漏成已发送；
- `useTurnPosts` 记忆上一份 posts 数组，流式更新没有改变该轮文字时不重渲染已完成轮次的尾部；
- 未改提示词：工具仍是唯一出口，交付正文由尾部渲染，不要求模型再写一遍纯文本。

测试：`turn-posts` 由 2 例增至 **6/6**（真实 DSH 0.3 形状的 run_code 嵌套交付、进度与交付顺序及失败/重复过滤、快照缺失回退与已覆盖无结果不泄漏、接线断言）；客户端相关 15 个测试文件 **138/138** 通过。

### 2.26 任务权限交还 DSH：去掉插件自管的只读/可写（2026-12-22，v0.1.23）

起因：用户反馈项目派发的子任务「权限全是只读，还修改不了」，随后明确要求「直接跟随 DSH 自己的权限即可，不用我们自己还指定会话权限，过于麻烦」。排查发现两层问题，一并处理：

1. **派单意图误判（已修）**：`plugin/lib/dispatch-intent.js` 的 `READ_ONLY_CUE` 原来把任何出现的「只读」/`read-only` 都当指令。说「修好项目派发子任务的只读权限问题」「把只读改成可写」「解除只读」时，任务反被派成 `analysis`（只读），而且 `actions.dispatchEnvelope` 的 `restricted` 会覆盖协调员显式传的 `implementation`。现在裸词拆成 `READ_ONLY_DIRECTIVE`，只在祈使语境生效（`只读`、`只读查看/检查/分析/审查/排查`、`设为/保持/改为/恢复只读`、`只读一下`、`read-only, analyze only`、`keep it read-only` 等）；描述、提问、作为修改对象的「只读」不再触发。实施动词补了 `解除/取消/去掉/允许/恢复`。复查又补了 `请先只读检查一下`、`麻烦先只读看一下`、`先只读吧`、`please read only`、`only read the code, do not change it` 等礼貌/口语祈使；随只读检查一起变空的 `external-runtime.js` 的 `checkRunnerAccess` 已删除。
2. **插件不再管理任务会话权限（按用户决定移除）**：

- `driver.applyTaskSandbox` 整段删除，`applyConfiguredModel` 不再调用 `permissionPresets.set`，也不再写 `thread.sandbox`；插件从不切换/恢复 DSH 的权限预设。旧日志中的 `thread.sandbox` 事件重放时被忽略，旧 `sandboxPin` 字段不再投影。
- `actions.setTaskReadOnly`、HTTP 的 `setTaskReadOnly` 路由与 `canSetReadOnly` 能力位、客户端任务右栏「工作区权限」切换、`taskReadOnlyBlocker`、`envelopeReadOnly` 全部删除。任务右栏「执行」卡片不再有这一行；权限只在 DSH 会话自己的权限选择里改。
- 任务页 `taskEnvelopeView` 只显示模式（分析/实施/审查…），不再追加「（只读）」「（允许修改）」；旧 envelope 里的 `readOnly` 字段重放时原样保留但不再生效、不展示给模型（`rolePrompt` 的 planLine 会剔除它）。
- `protocol.js`：`taskMode`、`taskPacket`（去掉 `read_only` 属性和 `safeEnvelope.readOnly`）、worker 角色提示、`runtime/wake.js` 的 `runtimePrompt` 都改为「文件与命令权限以 DSH 会话的权限设置为准，本插件不另设只读或可写」。协调员规则同步：mode 只表示任务目的，不改变权限。
- 插件工具门禁删除：`tools.guardReadOnlyTools`、`NATIVE_WRITES`、`READ_ONLY_DENIED`、`isReadOnlyTask`、`computer_setup` 的只读拒绝；`index.js` 不再注册 guard。`project_material_read` 对所有任务按环境写副本（不再因只读跳过）。
- 运行时实验环境（`runtime/control.js`、`runtime/device-broker.js`、`runtime/wake.js`）不再按 envelope 拦写工具，只保留平台自身能力限制（无本机调度器时禁用 `schedule_wake`/`cancel_wake`）。
- `workspace-lease.js` 不再因 analysis/review/research 跳过共享目录租约：除独立 worktree 外，所有任务在共享目录时都串行（是否可写由 DSH 权限决定，插件无法从 mode 推断）。
- 外部执行器不再拒绝「只读」任务；`external-runtime.js` 删除相关检查。
- 新 envelope 不再写 `readOnly` 字段（`dispatchEnvelope` 与 `relay.modeChange` 都没有）；`thread.mode` 旧事件重放只更新 mode。`relayMode` 简化为只在协调员显式传 `mode` 且引用了新原话时改标签，不再自动降级或检查「可写模式」。
- `dispatchEnvelope` 仍会在原话明显是只分析时把请求模式归为 `analysis`，但只影响任务标签与提示，不再限制任何工具。`team-policy.js` 仍不对分析/审查/调研类任务自动开启团队（与权限无关）。

测试更新：`dispatch-envelope` 10、`task-access` 4、`task-recovery-ui` 9、`driver-reliability` 17、`audit3-regressions` 6、`runtime-protocol` 8、`workspace-lease` 5、`prompt-audit` 10 等改为验证「插件不设权限、只跟随 DSH」：analysis 任务的 envelope 不含 `readOnly`、插件工具/原生工具不被插件按只读拦截、driver 不调用 permissionPresets、旧 `readOnly`/`thread.sandbox` 数据被忽略且不展示。

### 2.27 交付正文里的文件列表改为紧凑文件标签（2026-12-22，v0.1.24）

现象：任务会话尾部的「交付文件（N）」把 `file_paths` 原样逐行打印，4 个文件把相同的 `deliverables/…/` 目录前缀重复 4 遍，又长又难扫。

改动（只改 `plugin/lib/client.js` 的渲染与样式，后端数据不变）：
- `DeliveredFiles` 改为每个文件一个圆角标签：按扩展名显示五类低饱和色（文档蓝、表格绿、演示橙、媒体紫、其他灰蓝）的类型图标 + 只显示文件名（basename），完整相对路径保留在 `title` 提示里；「交付文件（N）」作为标签组的小标题独占一行。
- 任务会话尾部的 `TurnPostsTail` 通过 `useTaskOf(sessionId)` 拿到已加载的项目快照，把 `project` 传给标签；`deliveredFileRecord(path, project)` 先规范化斜杠、`./`、首尾空白，再按 `revision` 取同路径最新已发布记录。匹配到记录的标签是可访问的 `<button>`，点击走 `openDocTab(project.id, file)` 打开与「交付」页相同的预览（失败回退到文件 URL）；项目快照未加载或查不到记录时仍是带完整路径提示的 `<span>`，不伪造链接。
- `CompleteDeliveryView` 里折叠工作内的副本共用 `DeliveredFiles`，没有项目信息时同样显示文件名标签；会话尾部存在时它仍按原规则隐藏。
- CSS：`.mp4-posted-files` 换行排列标签，`.mp4-posted-file` 单行胶囊（`inline-flex`、8px 圆角、半像素描边、类型色图标），文件名超长省略并保留 tooltip；按钮有 hover 描边/背景与 `focus-visible` 焦点环，沿用已定义的 `--ft-tone` 五类颜色。
- 数据流：交付事件的 `file_paths` 仍是路径字符串，不新增或改写任何项目事件/文件；标签的点击能力只依赖已存在的 `project.files`（`id`/`revision`/`path`），不改变交付、验收或预览接口。
- 新增 `plugin/test/posted-files.test.mjs` 4 例：截图中的 4 个文件只显示文件名且完整路径在 `title`、类型色/图标正确、重复目录不出现在可见文字中；匹配记录变按钮、未知记录保持 span；路径规范化与取最新 revision；源码/CSS 规则与尾部传参。

验证：`posted-files` 4/4、`turn-posts` 6/6；客户端相关 10 个文件 **76/76**；`node --check plugin/lib/client.js`、`git diff --check` 通过。随 v0.1.24 发布；仅客户端改动，热更新或刷新页面即可生效，无需重启后端。

### 2.28 测试临时目录隔离与历史残留清理（2026-12-23，v0.1.25）

现象：Windows 系统临时目录（`C:\Users\20182\AppData\Local\Temp`）下累积了 4,630 个 `mira-*` / `dshc-*` 测试夹具、日志与脚本，约 168 MB，导致临时目录膨胀。

原因：
- 多个测试文件的 helper 只 `mkdtempSync`、未登记清理；另有 helper 把目录清理登记在关闭 SQLite / 客户端之前，Windows 上文件仍被占用时 `rmSync` 失败或只删掉一部分。
- `computers.test.mjs` 的 `world()` 先登记根目录 `rmSync`、用例后登记子进程 `kill`，清理顺序导致根目录删除失败并使测试进程不退出；遗留的 `computer/main.mjs mcp` 子进程继续以 `ai-work` 为 cwd，锁住目录，也解释了 EPERM/EBUSY。
- `task-access.test.mjs` 删除根目录后，未停止的 Driver 异步回调重新创建项目事件目录，形成空壳夹具。
- 此前超时或后台运行的测试进程未被完整终止，历次运行的残留持续累积。

修复：
- `plugin/test/setup.mjs`：每个测试子进程把 `TMPDIR` / `TEMP` / `TMP` 指向真实系统临时目录下的独立 `mira-test-run-*` 沙盒；所有测试夹具、临时文件和子进程临时数据都落入该沙盒，正常退出时先尝试同步删除。
- `plugin/test/temp-cleanup.mjs`：setup 同时启动 detached 清理助手，等测试进程真正退出（释放 SQLite / 文件句柄）后再删沙盒，覆盖 `rmSync` 因打开句柄失败的场景；强制退出或崩溃也能清理，且不会阻止测试进程退出。
- `plugin/test/computers.test.mjs`：`world()` 用 `keep(child)` 跟踪它启动的子进程，after 钩子先 `SIGKILL` 这些子进程，再带重试删除根目录，消除清理顺序造成的失败与挂起。
- 已清理本机系统临时目录下 4,630 个历史测试残留（约 168 MB），并终止 21 棵此前遗留的插件测试进程树（共 60 个进程）；真实插件数据与运行时目录未动。

验证：`task-access` 4/4（此前每次新增 4 个残留）；带未关闭 SQLite 句柄的最小用例退出后沙盒也被删除；`computers` 52 例（41 通过、4 个既有环境失败、7 跳过）正常退出且无残留；`protocol` 13/13、`hub` 13/14、`hub-about` 16/16、`mira` 37/37、`personal` 10/16、`observation-client` 2/20、`device-sources` 8/11、`files` 10/13、`personal-index` 12/15 全部正常退出，失败与本机既有环境基线一致。全部运行结束后 Temp 中无 `mira-*`、`dshc-*`、`dispatch-envelope-*` 残留，也无 `mira-test-run-*` 沙盒。`node --check` setup / temp-cleanup / computers.test 通过，`git diff --check` 干净。随 v0.1.25 发布。

### 2.29 「最近」对话支持查看更多（2026-12-23，v0.1.25）

现象：侧栏「最近」只渲染前 5 个未结束的任务，第 6 个以后没有任何入口可看。

改动（`plugin/lib/client.js`）：
- `recentTasks(snap, limit = 5)` 增加可选上限参数（默认仍为 5，保持既有导出行为）；侧栏先取全部未结束任务排序，前 5 条直接显示，其余放进与「项目」同款的 `<details class="mp-workspace-more mp-workspace-recent-more">` 折叠区。
- 折叠区标题为 `查看更多（N）`，展开后显示全部剩余对话；展开时标题切换为「收起旧对话」，再次点击收起；不足 6 条时折叠区隐藏。
- 复用 `recentRow` 渲染，展开后的对话仍有相同的状态图标、项目/状态提示与异常停止徽标，点击直接打开对应任务；实时更新时折叠区保持挂载以保留展开状态。

验证：`client-navigation`/`ui-polish`/`turn-posts`/`task-banner` 共 **29/29** 通过（含新增的使用 `Infinity` 取出全部排序结果、5 条默认上限与折叠区渲染断言）；`node --check plugin/lib/client.js`、`git diff --check` 通过。只改前端与测试，随 v0.1.25 发布。

### 2.31 派单按任务选择 DSH Agent 模式：只启用标准、创造、PTC（v0.1.27）

背景：DSH 0.4 有五种内置 Agent 预设（standard 标准、chat 聊天、ptc PTC、minimal 极简、cordis 创造）。项目的任务会话此前创建时从不传 `agentPreset`，会继承 profile 的 `selectedDefault`（本机是 `ptc`），导致信息整合等日常任务也跑在 PTC 上。按用户最终要求，本插件**只集成三种**：`standard`、`cordis`、`ptc`；极简（minimal）和聊天（chat）不在可选值、工具 schema 或可推荐范围里，用户点名时明确说明未启用。

模式定位调研（已安装 DSH 0.4.0-alpha.1，只读官方说明与源码）：
- 依据 `@deepseek-ai/dsh-sdk-preset/presets/{standard,cordis,ptc,minimal,chat}.patch.yml`（实际挂载的工具/插件组合）和 `@deepseek-ai/dsh-client-ui-agent-preset/src/client/guide-locales.ts` 的 `guideZh`（DSH 界面自带的三种模式帮助原文）；`@deepseek-ai/dsh-web-app/README.zh.md` 说明 per-session preset、创造模式角色句和 PTC 的 `run_code`；`@deepseek-ai/dsh-tool-registry-ptc/README.zh.md` 与 `dsh-ptc-runtime-node/README.zh.md` 说明 PTC 的 TypeScript 程序、生成 SDK、循环/条件/错误处理/并发及结果处理。
- **standard（标准模式）**：日常默认。直接向模型提供文件、终端、搜索、Skills、计划、目标、子 Agent、插件管理、只读运行时检查、上下文压缩等；也能写脚本、批量处理文件。日常编程、文件处理、资料整理、调研写作、普通探索/多方案/做原型、写脚本批量处理都用它；查 DSH 文档、用插件管理、排查或修复现有 DSH 插件兼容问题也按标准。批量任务不是 PTC 专属。
- **cordis（创造模式）**：专注定制 DSH 本身。角色设定额外写明帮助用户定制 DeepSeek Harness；用于写/改 DSH 插件（添加工具、服务、界面入口等）、创建并保存自定义预设、安装并验证效果。普通业务项目的功能开发、普通插件/扩展开发、探索多方案或做原型都不是创造模式；标准模式也有 dsh-doc 和插件管理。
- **ptc（PTC 模式）**：PTC = Programmatic Tool Calling（程序化工具调用），**不是过程留痕/步骤日志模式**。Agent 用 `run_code` 写 TypeScript，通过生成的工具 SDK 调用工具；程序可组织循环、条件、错误处理、并发调用，工具返回数据先在程序中筛选、计算、合并，再把结果交给模型；嵌套工具调用仍被记录且受权限约束。适合任务核心是程序化工具编排或大量中间数据处理的场景：按 schema 校验 `configs/` 所有 JSON 并写成 CSV、单项失败也继续；汇总 `logs/` 大量日志按服务和错误类型统计并另存 CSV。标准模式也能编程、写脚本、批量处理；普通批量、脚本、工具调用多、任务长或想记录每一步不应自动选 PTC；速度和 token 用量取决于任务与结果处理方式，不保证更优；不确定选标准。
- **桌面控制任务（用户补充要求，优先 PTC）**：任务涉及在用户电脑上做（open_thread 传了 `computer`），或需要看屏幕、操作鼠标/键盘、点击输入、打开应用/窗口、切换窗口、使用 `computer_look`/`computer_act` 等桌面 GUI 操作时，**优先选 `ptc`**，除非用户明确指定其他模式；桌面控制优先于跑分标准规则、定制 DSH 规则和一般程序化数据规则。PTC 的 `run_code` 可以经生成的工具 SDK 调用插件提供的 `computer_*` 工具，便于连续观察和操作。普通前端按钮样式/弹窗动画、窗口管理代码、截图内容分析、修鼠标键盘驱动、复现“用户点击按钮后弹窗不显示”的 bug 等只描述界面行为、不实际操作桌面的开发任务仍按标准。

实现与数据流：
- 新增 `plugin/lib/agent-mode.js`：`AGENT_MODE_REQUESTS` 只有 `auto/standard/ptc/cordis`，`AGENT_PRESET_IDS` 只有 `standard/ptc/cordis`，`AGENT_MODE_LABELS` 只有标准模式、PTC 模式、创造模式；`AGENT_MODE_HINTS` 使用上述官方定位并补充桌面控制优先 PTC。`normalizeAgentModeRequest()` 拒绝 fast/minimal/chat 等其余值并报中文错误。`decideAgentMode()` 顺序：派单显式 `agent_mode`（三种之一或 auto）> 任务文本明确点名标准/创造/PTC（中英文、需要/必须用/要用/切换到等动词，带否定识别，支持“用标准模式点击…”等后接动作）> **`input.computer`/`input.desktop` 为真或文本命中 `DESKTOP_CONTROL`（桌面控制）→ `ptc`** > 跑分/基准/对照测试/多模型横评评测 → `standard` > 明确是定制 DSH 本身（`DSH_CUSTOM`：写/改/安装 DSH 插件、工具、服务、界面入口或自定义预设）→ `cordis` > 明确程序化工具调用（`run_code`、程序化工具调用、通过代码/程序编排工具）或同时具备批处理数据线索与筛选聚合/结构化输出线索 → `ptc` > 默认 `standard`。**不再**把普通探索/多方案/原型判为创造，**不再**把“过程式留痕/记录每一步”判为 PTC；普通脚本、批量处理保持标准；普通 UI 开发 bug 不会被桌面控制规则误判。`agentModeOf()` 只认三种，旧记录里的 minimal/chat 或畸形值按未设置处理；`legacyAgentMode()` 和 `fallbackAgentMode()` 只产出三种。`resolveAgentPreset()` 只按「请求的 → standard → ptc → cordis」查找，绝不把宿主默认 preset（可能是 minimal/chat）当回退候选；全不可用抛中文错误，不绑定死任务。
- `plugin/lib/actions.js` `openThread()`：校验 `args.agent_mode`（非法值在写入前失败、不建任务），把 `computer: typeof computer === "string" && computer.trim() !== ""` 传给 `decideAgentMode()`，使指定在用户电脑上做的任务自动优先 PTC；生成 `agentMode={preset,label,request,source,reason,note}` 写入 `thread.opened`，回执带 `agentMode`；`dispatchKey` 把 `agent_mode` 请求纳入幂等键，显式指定不同模式不会被当成同一派单；回执取当前线程的 `agentMode`，重试时也能反映已发生的回退。
- `plugin/lib/protocol.js`：协调员规则第 8 条只作指引，独立「派单时选 DSH Agent 模式」章节写明只启用三种、极简/聊天未集成且禁止填写；逐条说明标准（日常默认/普通探索原型/脚本批量）、创造（定制 DSH 本身：插件/工具/界面/预设，普通项目开发与探索不算）、PTC（程序化工具调用，不是过程留痕；`run_code` + 工具 SDK，循环/条件/错误/并发、程序内筛选聚合；也优先用于桌面控制：任务指定了 computer 在用户电脑上做，或需要看屏幕、操作鼠标键盘、点击输入、打开应用/窗口等 GUI 操作）；选择顺序：明确指定 > 桌面控制优先 ptc（除非明确指定其他模式）> 跑分/基准/对照测试 → standard > 定制 DSH 本身 → cordis > 程序化工具调用/大量中间数据 → ptc > 其余 standard；并保留不得因 profile 默认 PTC/任务长/批量/脚本/工具多选 PTC、创建后固定、外部执行器只记录、回退如实转告、旧任务不编造、禁止 minimal/chat 等边界。2026-12-26 用户要求角色提示词预算全部翻倍，并精简补全模式章节：`plugin/test/prompt-audit.test.mjs` 上限先改为协调员 `< 9000`、执行者 `< 12000`、记忆助理 `< 7000` 字符，随后按用户要求将协调员再翻倍到 `< 18000`；测试夹具实测 **5201 / 3975 / 1766**，模式章节 **2299** 字符（原 1575），补回任务性质与执行模式区分、平台自动判定读取的输入（标题、brief、note、scope、constraints、acceptance、引用原话）、standard 完整工具能力（含 Skills/计划/目标/子 Agent/插件管理/只读运行时检查/上下文压缩）、cordis 定制范围与普通项目排除项、PTC 的 run_code + TypeScript + 生成 SDK + 循环/条件/错误/并发 + 程序内筛选聚合 + 图片另行附加 + 调用仍记录并受权限约束 + 配置校验/日志汇总示例 + 速度/token 不保证更优、桌面控制优先 PTC 的完整触发条件与 GUI 代码排除项、六步选择顺序、不得因 profile 默认或任务长/批量/脚本/工具多选 PTC、模式创建后固定、外部执行器仅记录、回执/回退/旧任务边界。任务包 `<agent-mode>`、卡片 `agent_mode` 属性、每轮实时上下文和任务详情展示实际模式与原因。
- `plugin/lib/tools.js`：`open_thread` 的 `agent_mode` 枚举来自 `AGENT_MODE_REQUESTS`（auto/standard/ptc/cordis），参数描述嵌入三种模式的准确场景与选择顺序，明确桌面控制（填了 computer 或需要看屏幕/操作鼠标键盘/点击输入/打开应用/窗口/弹窗/切换窗口等 GUI 操作）优先 ptc、除非明确指定其他模式；同时明确 PTC 是程序化工具调用不是留痕、标准也能编程/脚本/批量、探索/原型不是创造、极简/聊天未启用禁止填；`computer` 参数说明补充“这种任务 agent_mode 优先填 ptc（用户明确指定其他模式除外）”；`mode` 与 `message_thread.mode` 说明它不是执行模式、不能中途更换。`execute` 调 `driver.prepareTaskAgentMode()` 做开单前预检，回执给出回退后的实际模式；三者都不可用时返回带 threadId 的中文可操作提示而不抛出。
- `plugin/lib/store.js`：`thread.opened` 投影 `agentMode`；`thread.agent_mode` 事件记录旧任务补记或宿主预设缺失的回退，重放一致；`session.bound` 记录实际 `agentPreset`。
- `plugin/lib/driver.js`：新增 `prepareTaskAgentMode()`，未绑定会话的新任务在 `open_thread` 返回前预检并写回退事件（只写一次）；首次创建 DSH 会话前由 `agentPresetChoice()` 解析实际 preset 传给 `sessionController.create({ agentPreset })`；回退只按标准 → PTC → 创造查找，失败报错且不绑定；已存在的任务 DSH 会话保持原会话预设；旧任务没有 `agentMode`（或其值已被停用）的新建会话默认 `standard` 并补记，不继承 profile 默认的 PTC；项目/个人助理自己的会话不受影响；外部执行器不使用 DSH 模式，界面标注“仅 DSH 使用”。
- `plugin/lib/http.js` + `plugin/lib/client.js`：任务快照与卡片下发 `agentMode`（实际生效的模式）；任务摘要与「执行」面板显示模式、来源（派单指定/自动选择/自动回退/旧任务默认）与原因，悬停看完整说明；界面不提供极简/聊天选项。
- 边界：`agent_mode` 在任务创建时固定，`message_thread` 不提供中途切换；用户明确要换执行方式时由协调员用 `open_thread(..., related_thread_id, agent_mode)` 新开后续任务；外部运行器（Claude Code/Codex 等）不支持 DSH 模式，由外部执行器决定。

验证（2026-12-26，v0.1.27 发布前）：`plugin/test/agent-mode.test.mjs` **13/13** 通过（三模式枚举/标签、官方场景：日常/探索/多方案/原型/脚本批量落标准、创造仅定制 DSH 插件/工具/界面/预设、修复现有插件兼容与非 DSH 插件开发回落标准、PTC 的官方配置校验与日志汇总示例及程序化工具调用、过程留痕/普通脚本/普通批量不选 PTC；**新增桌面控制场景：computer_look/computer_act、打开记事本窗口输入、鼠标拖拽/双击、电脑上打开设置关闭弹窗、看屏幕、打开浏览器点击、安装软件、设置窗口点击、微信发消息、截图看桌面、窗口最大化/快捷键、桌面跑分、DSH 插件桌面验证均优先 PTC；普通 UI bug、按钮样式、窗口代码、截图分析、键盘/鼠标驱动修复、否定鼠标操作、浏览器样式调试保持标准；显式点名标准/创造仍覆盖桌面优先；open_thread 传 computer 与文本自动识别的回执/落盘均为 PTC 并记录原因**；否定与误判边界、显式请求与非法/停用值拒绝、`resolveAgentPreset` 不尝试 minimal/chat/宿主默认且全不可用报错、开单落盘/重放/幂等、提示词与工具 schema 只教三模式且旧场景措辞清除、驱动创建传参与绑定、缺失回退标准且不绑死任务、开单前预检回退只记一次、`projectLiveContext`/`taskPacket`/`wakeText` 一致、全不可用返回可操作回执、旧任务/已停用值默认标准且项目助理不受影响、界面接线）；相关 20 个测试文件 `agent-mode`、`protocol`、`dispatch-envelope`、`dispatch-context`、`dispatch-materials`、`task-model`、`team-mode`、`driver-reliability`、`task-recovery-ui`、`task-runner`、`client-navigation`、`ui-polish`、`task-banner`、`snapshot-feed`、`prompt-audit`、`parity`、`external-runtime`、`v4-native`、`native-inbox`、`package-root` 共 **241/241** 通过；全部改动文件 `node --check`、`git diff --check` 通过。

### 2.32 任务进展摘要、项目速览与看图防护（v0.1.27）

2026-12-26 为任务看板新增由模型生成的进展摘要与项目速览，并补充隐藏标签页轮询节流与看图防护。相关实现随 v0.1.27 发布。

实现内容：
- **任务进展摘要与项目速览**：新增 `plugin/lib/thread-progress.js`，用侧调用模型（`sideCall("mira-thread-progress", 3000)`）为任务生成一句话进展、是否等你处理、下一步与 3–5 条带记录时间的里程碑，并生成每个项目一句话速览；带指纹与冷却（2 分钟/项目速览 10 分钟等），失败保留旧摘要，校验长度并禁止泄露路径、文件名、编号。新增 `thread.progress` / `project.progress` 事件；`store.js` 投影且不因它们重排 `updatedAt`；`today.js` 不把进度事件当日常动态；`index.js` 构造 `hub.threadProgress` 并每 60 秒 tick；`http.js` 卡片/快照下发 `progress`（含 `current`）；`client.js` 新增任务行进展、等你处理、清单进度条与可折叠时间线，以及项目列表顶部的项目速览。
- **隐藏标签页轮询节流**：`client.js` 新增 `pageHidden` / `whenShown`、读取节流与共享 feed 的 stale 机制，降低页面在后台时的快照请求。
- **纯文本模型看图防护**：`computer_look` 在实际模型路由不支持图片（`driver.imageSupport` 调用 `llm.resolveModelInfo(inputModalities)`）或 provider 命中显式配置 `textOnlyProviders` 时拒绝截图，并提示换支持图片的视觉模型（例如 Gemini 3.8 Flash）；能力未知或查询失败时保持放行。`index.js` 从配置生成 `hub.computers.textOnly`，`tools.js` 传入 `modelOf` 与 `modelSupport`。

兼容适配：
- `client.js`：`ProjectTasks` 的 `onFiles` 参数与进展展开状态并存；`RecentFiles` 保留 `onFiles` 并加入 `ProjectGlance`；CSS 同时保留进展摘要样式与既有响应式规则。
- `store.js`：`updatedAt` 排除列表包含 `model.applied`、`turn.abnormal`、`turn.recovered`、`thread.sandbox`、`thread.progress`、`project.progress`。
- `today.js`：保留 `e.removed !== true` 过滤并排除进度事件；`thread-progress.test.mjs` 的源码正则已适配。
- `tools.js`：保留材料相关代码块并加入 `modelOf` / `modelSupport`。

复核与优化（2026-12-26）：
- **摘要输入剔除已撤回内容**：`records()` 跳过 `e.removed === true` 的消息/转达事件；已撤回的拍板不再作为 `问他` 记录；决策卡消息不再与 `decision.requested` 重复进入摘要，撤回问题后卡片文本也不会误导模型。
- **指纹覆盖真实变更**：任务指纹纳入 `taskRevision`、标题、负责人、清单每项文本/勾选状态（保留原状态/消息数/等待数/转达数/摘要字段）；消息编辑、清单改字、标题修改会触发摘要更新，写进度事件本身不会改变 `taskRevision`。
- **项目速览可靠刷新与清理**：每次 `tick()` 重新考虑所有非 hub 项目，不再只限本轮成功写入任务摘要的项目；任务摘要失败耗尽重试后，速览仍按自身冷却更新。速览指纹覆盖项目名、目标、任务更新时间/进展时间/状态/归档/等待标记；等待任务数统计全部合格任务而非只统计前 12 条；没有近期合格任务时清空旧速览（`tried: 0`，不阻塞之后新任务），`http.js` 对空文本返回 `null`。
- **规则版本与失败计数绑定**：任务与速览的失败记录带 `PROGRESS_RULES`，规则升级后旧失败计数不再阻塞重试；`http.card` 的 `progress.current` 同时校验规则版本与指纹。`one()` 把 `material()` 异常纳入单任务失败处理，不中断整批；`tick()` 清理已删除任务/项目的 `seen`/`failed`/`overviewFailed` 内存记录。
- **看图防护自动识别实际路由**：`driver.imageSupport(agent)` 复用会话当前/请求模型与 `llm.resolveModelInfo(inputModalities)`；`computer_look` 在实际路由确认不支持 `image` 时直接拒绝截图并提示换视觉模型（例如 Gemini 3.8 Flash），未知或查询失败不拦截；仍保留 `textOnlyProviders` 显式 provider 列表作为强制覆盖，且当 `modelOf` 回退到全局默认模型、实际路由已是视觉模型时不再误拦截。
- **客户端小修**：隐藏标签页首次订阅 `sharedFeed` 不再立即请求（只记 stale，等可见再读）；已归档任务不再显示进行中清单进度条、下一步或「等你」。

验证（2026-12-26，v0.1.27 发布前）：`thread-progress` + `look-guard` **16/16** 通过（覆盖撤回过滤、编辑指纹、摘要失败后速览刷新、无近期任务清空、全部任务等待计数、归档展示、实际路由看图能力/未知回退/全局默认不误拦）；24 个相关测试文件 **282/282** 通过；`computers.test.mjs` 52 例 **41 通过 / 7 跳过 / 4 既有环境失败**（均为既有 Windows 路径正则、路径分隔符、symlink EPERM 与 WSL 环境问题）；`node --check`、`git diff --check` 通过。


### 2.30 兼容 DSH 0.4.0-alpha.1（2026-12-24，v0.1.26）

现象：DSH 升级到 `0.4.0-alpha.1` 后，`plugin_manager list_bundles` 中 `dsh-mira-projects 0.1.25` 为 `enabled:false`，错误码 `incompatible-version`：`runtimeVersion: 0.4.0-alpha.1`，未满足 `engines.dsh: >=0.2.0 <0.3.0`。peerDependencies 也过旧：`@deepseek-ai/cordis ~4.2.0-alpha.3` 不匹配实装的 `4.2.2-alpha.3`，`dsh-agent` / `dsh-llm` / `dsh-tools` 的 `<0.3.0` 拒绝 0.4。

改动（只改版本兼容声明，业务代码与数据未动）：
- `package.json` 与 `plugin/package.json`：版本升到 `0.1.26`；`engines.dsh` 改为 `^0.4.0-alpha.1`；peerDependencies 对齐 `@deepseek-ai/cordis: ^4.2.2-alpha.3`、`@deepseek-ai/dsh-agent: ^0.4.0-alpha.1`、`@deepseek-ai/dsh-llm: ^0.4.0-alpha.1`、`@deepseek-ai/dsh-tools: ^0.4.0-alpha.1`，两处保持一致。

兼容核对：
- 对照实装 0.4.0-alpha.1 自带的 `docs/upgrade-guide/v0.3.0-rc.4`：涉及的 Agent factory/start、`agent/request-finish`、compaction、credentials、CUA、forge 工作树、`/client/directories`、SessionPersistence、SSH、子代理 `outputSchema`、旧 tool-registry selector 均未被本插件使用；直接导入的 `defineTool`、`createUserMessage`、`BlockAssembler`、`installModelSelection`、`NativeToolRegistry`、`ToolExecutionPipeline` 均可解析，`ctx.agents.get` / `withoutInitiator` 与 `subagents.listChildren` 仍存在。`v0.4.0-alpha.1` 指南描述该版之后的变化，当前目标版本无需应用。
- 在系统临时目录复制插件副本（仅在副本中放宽 `engines.dsh`）并挂到独立 `DSH_HOME` 的临时 profile，用真实 0.4.0-alpha.1 启动 `--profile probe --no-open --port 0`：插件成功初始化并写入隔离 hub 事件；`GET /api/mira-projects/state` 与 `GET /api/mira-projects/models` 均返回 200；启动 HTML 的 `__DSH_BOOT__` 枚举到 `dsh-mira-projects`，客户端脚本 URL 返回 200（783,351 字节）。隔离副本、profile 与进程随后全部清理，未动真实数据。
- 声明更新后，在真实 desktop profile 调用 `plugin_manager set_bundle(dsh-mira-projects, enabled:true)` 返回 `application:"applied"`；最新 `list_plugins` 中 `include:mira-projects` 为 `enabled:true`、`fiberPhase:"active"`，profile 的 bundle 列表已包含 `dsh-mira-projects`。

验证（2026-12-24）：`package-root` 1/1 通过（两处版本 0.1.26、engines、peerDependencies、入口与导出一致）；`npm pack --dry-run` 117 个文件、版本 0.1.26；`git diff --check` 干净。随 v0.1.26 发布。
### 2.33 修复个人助理输入区建议胶囊被压缩裁切（2026-12-27，v0.1.28）

现象：个人助理会话输入区上方只露出建议胶囊底部一小条，文字被裁掉。DSH 的 composerStack 是纵向可收缩 flex 列；个人助理欢迎标题、工作区行、插件 dock 与输入卡片共同参与分配，插件的建议条为默认 `flex:0 1 auto`，被压到内容高约 8px、外高约 28px，而胶囊本身需要 33px，因此被自身的横向滚动容器纵向裁切。

改动：`plugin/lib/client.js` 的 CSS 增加 `.mp4-dock-sugs,.mp4-dock-notes,.mp4-dock-asks{flex:0 0 auto}`，让插件注入 `conversation.input.dock` 的建议、状态便签和待答卡根节点保持固有高度；超宽建议仍由既有 `nowrap` + `overflow-x:auto` 单行横向滚动。没有改动数据结构、接口或宿主代码。

验证（2026-12-27）：`plugin/test/ui-polish.test.mjs` 新增输入区 dock 不得被压缩的回归断言；`ui-polish` 5/5，连同 `client-navigation`、`navigation`、`task-banner`、`package-root` 共 30/30；`node --check`、`git diff --check` 通过。DSH 个人助理实机（浅色、右栏展开、确认临时调试样式已移除）建议条高 53px，两枚胶囊各高 33px 且中心可点击命中，与输入卡片间距 8px；临时追加长建议后高度仍为 53px、仅横向溢出滚动。

## 3. 关键数据流

### 3.1 交付文件

```
artifact_publish / project_files_write
  -> file.published
  -> store.project.files（每个路径保留版本数组）
  -> HTTP snapshot（每条路径只取最新版本）
  -> client.deliveredFiles
  -> 任务页「交付文件 N」
```

`deliveredFiles` 的过滤条件是：文件最新版本的 `by.threadId` 等于当前任务线程。因此：

- 只有本任务发布的文件才计入本任务的交付列表；
- 文件被其他任务更新后，最新版本归属会转走，本任务列表会少一份；
- 同一路径的多个版本只算一份；
- 消息附件失败不影响已经发布成功的文件进入列表。

代码入口：

- `plugin/lib/files.js`：发布、附件解析、错误提示
- `plugin/lib/store.js`：`file.published` 投影
- `plugin/lib/http.js`：snapshot 取最新版本
- `plugin/lib/client.js`：`deliveredFiles` 和「交付文件」面板

### 3.2 任务提示分层

- 冻结的角色提示：会话创建时固定，修改 `rolePrompt` 不会影响已经运行的会话；
- 每轮实时上下文：`projectLiveContext`，每回合重新计算，适合放会变化的状态和提醒；
- 唤醒文本：`wakeText`，每次唤醒都会带上；
- 外部运行时：Claude Code / Codex 通过 MCP 说明和执行提示获得同样的交付规则。

因此修改提示时要判断：只改冻结角色提示，老会话不会生效；需要立即影响运行中的会话时，必须同时改实时上下文或唤醒文本。

### 3.3 附件上限

- 发布数量不设 16 份限制；
- `post_message` 的附件数组最多 16 个唯一路径；
- 附件必须是已经发布的项目共享路径，不能是本地绝对路径或带反斜杠的工作目录路径；
- 附件失败的错误信息会区分“未发布”和“超过 16 份”两种恢复方式。

### 3.4 任务下发：原话、冻结引用与材料

派单（`open_thread`、`message_thread`、`message_coordinator`）现在带三样东西：原话、材料清单、任务说明。

- **原话是冻结快照。** `cite_message_ids` 在派单当刻解析成引用记录（`actions.js` 的 `citations` / `citationOf`），随 `thread.opened` / `relay.sent` 落库，包含 id、时间、作者、trust 和当时的正文。之后编辑或删除那条消息都不影响任务里读到的原话；`protocol.cited()` 同时兼容旧日志里的 id 数组。
- **`latest` 只指这一轮的用户消息。** `driver.currentOwnerMessage` 由 `agent/inbox/claimed` 记录（session → 这条用户消息）。回答 A 时 B 才排队进来，带进任务的仍是 A；这一轮没有用户消息时 `latest` 报错，而不是悄悄引用空。`open_thread` / `message_thread` 省略 `cite_message_ids` 时自动引用这一轮的用户消息。
- **图片和文件随原话过去。** `index.js` 从原生消息里取出 `file`/`image` 块（`attachmentMaterial`），存成 `message.media`（只有 attachmentId 等不透明引用，不存宿主路径）；只有图片没有文字的消息也会镜像，正文为空。个人助理转交（`personal.handoff`）把媒体一起带进项目消息。
- **早期截图作为上下文补带。** 用 `latest`（或省略引用）时，`actions.contextMaterials` 从锚点之前尚未派单的用户主对话消息里取带图片/文件/共享附件的材料；当前引用材料在前，其余最多 8 条带附件消息、总数去重封顶 32，写进同一个 `materials` 字段。锚点之后排队的消息不参与。无待派单材料且任务文字明确回指旧截图/文档时，再向更早的带附件消息回看。
- **材料固定版本。** `materialsOf` 把共享文件钉在引用消息当时的 `fileId + revision`，结果存进 `thread.opened.materials`；`relay.sent` 的材料合并进目标任务。派单一次最多 32 份、按 id 去重；之后转达或发给任务的消息只追加，不会把任务打开时的材料挤掉。
- **发给任务的消息也算材料。** 消息的 `to` 里有某个任务时，它的图片和文件并进那个任务的材料（`store.js` 投影），执行者不用等引用就能在 `project_materials` 里看到。
- **首轮直接把图送到眼前。** 任务首轮唤醒（`thread.opened`）或转达带材料（`relay.sent`）时，`driver.wakeImages` 会把这次事件的图片作为 image block 附在唤醒消息里；只有当前模型路由声明 image 输入时才附（最多 4 张），否则唤醒文字明确要求先读材料。普通后续消息只在带新图时附图，不重发旧图。
- **读材料。** 执行者用 `project_materials` 看清单、`project_material_read` 读：
  - 附件名保持 DSH 存储时的那一个：文件存储按 digest + name 解析，重新清洗过的名字会指到从未发布过的路径；
  - 文本按 `offset/limit` 分页（单份 ≤ 2MB）；
  - 图片在 DSH 会话里直接作为图片块返回（模型声明了 image 输入、且记录里有尺寸时），否则给副本路径或一句可执行的说明；
  - 图片/文件在 `.mira-materials/` 留副本（落盘时才清洗文件名），该目录会写进仓库的 `info/exclude`，不会进提交；
  - 容器和远程宿主也注册了这两个工具，调用转发到控制面执行；控制面读不到原生附件、也没有图片副本时，提示让协调员用文字补充，不抛英文异常。
- **个人助理转交纯图片消息。** `quote` 可以留空，但 `note` 必填（作为「助理补充」）；改写过的 `quote` 仍会被拒，用户的话不会让位给助理的转述。
- **转达到群聊的材料也读得到。** 转达记录自己保留材料，引用消息被删后协调员仍能按 id 打开（`findMaterial` / `projectMaterials` 扫描转达记录）。
- **副本写入不跟随符号链接。** 先写临时文件再 rename，仓库里预置的同名链接不会被顺着写；文件名按码点截断、去掉结尾的点/空格、避开 Windows 设备名。
- **引用对不上会说。** 开任务/转达的回执会指出没找到的原话 id 和超过 8 条未带上的部分，不再只报一个总数。

页面：消息下方有图片/文件 chip，任务「背景」里有材料清单，走 `/api/mira-projects/material`。

## 4. 关键代码位置

| 文件 | 维护点 |
| --- | --- |
| `plugin/lib/protocol.js` | 角色提示、实时上下文、唤醒文本、任务交付口径、冻结引用与材料条目 |
| `plugin/lib/materials.js` | 材料记录（原生附件 / 共享文件版本）、读取、副本落盘与 git exclude |
| `plugin/lib/actions.js` | 引用解析、材料快照、原生消息镜像、Agent 模式派单决策 |
| `plugin/lib/agent-mode.js` | 五种 DSH Agent 模式的自动选择策略、否定识别与预设回退 |
| `plugin/lib/driver.js` | 创建任务 DSH 会话时解析/传入实际预设并记录回退 |
| `plugin/lib/index.js` | 原生 file/image 块 → 材料、claim 记录本轮用户消息 |
| `plugin/lib/tools.js` | `post_message`、`artifact_publish`、`update_card` 的工具说明 |
| `plugin/lib/files.js` | 文件发布、附件解析、可恢复错误 |
| `plugin/lib/store.js` | 事件投影和文件版本 |
| `plugin/lib/http.js` | 页面 snapshot |
| `plugin/lib/client.js` | 「交付文件」展示与排序 |
| `plugin/lib/external-runtime.js` | Claude Code / Codex 执行提示 |
| `plugin/lib/external-mcp.js` | 外部 MCP 初始化说明 |

## 5. 验证状态

已验证：
- 2026-12-27（个人助理输入区建议胶囊被压缩裁切，v0.1.28 发布前）：`ui-polish` **5/5**（新增 dock 防收缩断言）；连同 `client-navigation`、`navigation`、`task-banner`、`package-root` 共 **30/30**；`node --check plugin/lib/client.js`、`git diff --check`、`npm pack --dry-run` 通过；实机确认建议条及胶囊完整显示、无重叠，多枚长建议时单行横向滚动。随 v0.1.28 发布。
- 2026-12-26（任务进展摘要、项目速览与看图防护，v0.1.27 发布前）：`thread-progress` 与 `look-guard` **16/16**；连同本地模式/派单/材料/驱动/UI/审计测试 24 个文件 **282/282** 通过；`computers.test.mjs` 52 例 **41 通过 / 7 跳过 / 4 既有环境失败**（均为既有 Windows 路径正则、路径分隔符、symlink EPERM 与 WSL 环境问题）；`node --check`、`git diff --check` 通过。
- 2026-12-26（派单 Agent 模式，v0.1.27 发布前，按官方定位校准为仅标准/创造/PTC 三模式，桌面控制任务优先 PTC；角色提示词审计上限翻倍为 18000/12000/7000 字符，夹具实测 5201/3975/1766）：`agent-mode` **13/13**；相关 20 个测试文件 **241/241** 通过（`agent-mode`、`protocol`、`dispatch-envelope`、`dispatch-context`、`dispatch-materials`、`task-model`、`team-mode`、`driver-reliability`、`task-recovery-ui`、`task-runner`、`client-navigation`、`ui-polish`、`task-banner`、`snapshot-feed`、`prompt-audit`、`parity`、`external-runtime`、`v4-native`、`native-inbox`、`package-root`）；改动文件 `node --check`、`git diff --check` 通过。未提交、未升版。
- 2026-12-24（DSH 0.4.0-alpha.1 兼容，v0.1.26 发布前）：两处 `package.json` 均为 0.1.26、`engines.dsh: ^0.4.0-alpha.1`、peer 依赖对齐 0.4 实装版本；`package-root` 1/1、`npm pack --dry-run` 117 个文件 / 0.1.26、`git diff --check` 通过；真实 0.4.0-alpha.1 隔离服务加载成功（state / models 路由 200、客户端 bundle 200），真实 desktop profile 启用结果 `applied`，插件行 `enabled:true` / `fiberPhase:active`。
- 2026-12-23（v0.1.25 发布前）：相关 6 个测试文件 **34/34** 通过（`client-navigation` 13、`ui-polish` 4、`turn-posts` 6、`task-banner` 6、`task-access` 4、`package-root` 1）；两处 `package.json` 均为 0.1.25；`npm run test:package` 1/1；`npm pack --dry-run` 117 个文件、版本 0.1.25；`node --check`（`client.js`、`setup.mjs`、`temp-cleanup.mjs`、`computers.test.mjs`）通过；`git diff --check` 干净；测试后 Temp 无 `mira-*` / `dshc-*` / `dispatch-envelope-*` 残留。
- 2026-12-23（最近对话查看更多，随 v0.1.25 发布）：`client-navigation`、`ui-polish`、`turn-posts`、`task-banner` **29/29** 通过；`node --check plugin/lib/client.js`、`git diff --check` 通过。
- 2026-12-23（测试临时目录隔离与清理，随 v0.1.25 发布）：`task-access` 4/4；带未关闭 SQLite 句柄的用例、`computers`（41 通过 / 4 既有环境失败 / 7 跳过）、`protocol` 13/13、`hub` 13/14、`hub-about` 16/16、`mira` 37/37、`personal` 10/16、`observation-client` 2/20、`device-sources` 8/11、`files` 10/13、`personal-index` 12/15 均正常退出；结束后 Temp 无 `mira-*` / `dshc-*` / `dispatch-envelope-*` 与 `mira-test-run-*` 沙盒残留；`node --check` 三个改动文件与 `git diff --check` 通过。
- 2026-12-22（交付正文文件标签，随 v0.1.24 发布）：新增 `posted-files` **4/4**；连同 `turn-posts` 6、`ui-polish` 4、`client-navigation` 13、`parity` 12、`snapshot-feed` 5、`task-recovery-ui` 9、`live-reply` 12、`file-cards` 10、`package-root` 1，共 10 个文件 **76/76** 通过；`node --check plugin/lib/client.js`、`git diff --check` 干净。无头 Chrome 离线截图未能出图（环境限制），真实 GUI 的视觉效果以用户刷新后的实际界面为准；后端未改、不新增或改写项目数据。
- 2026-12-22（v0.1.23 发布前）：相关 30 个测试文件 **283/283** 通过（`dispatch-envelope` 10、`task-access` 4、`task-recovery-ui` 9、`driver-reliability` 17、`audit3-regressions` 6、`runtime-protocol` 8、`workspace-lease` 5、`prompt-audit` 10、`protocol` 13、`team-mode` 22、`dispatch-materials` 31、`task-experience` 12、`complete-delivery` 7、`turn-posts` 6、`live-reply` 12、`ui-polish` 4、`client-navigation` 13、`parity` 12、`snapshot-feed` 5、`inbox` 11、`kanban` 2、`delivery-order` 4、`execution-view` 2、`task-banner` 6、`task-groups` 4、`task-model` 21、`members` 10、`model-effort` 10、`package-root` 1、`external-runtime` 6）；两处 `package.json` 均为 0.1.23；`node --check` 15 个改动 JS 文件通过；`git diff --check` 干净；`npm pack --dry-run` 117 个文件、版本 0.1.23。
- 2026-12-22（任务权限交还 DSH，随 v0.1.23 发布）：相关 30 个测试文件 **283/283** 通过（29 个核心相关文件 **277/277**：`dispatch-envelope` 10、`task-access` 4、`task-recovery-ui` 9、`driver-reliability` 17、`audit3-regressions` 6、`runtime-protocol` 8、`workspace-lease` 5、`prompt-audit` 10、`protocol` 13、`team-mode` 22、`dispatch-materials` 31、`task-experience` 12、`complete-delivery` 7、`turn-posts` 6、`live-reply` 12、`ui-polish` 4、`client-navigation` 13、`parity` 12、`snapshot-feed` 5、`inbox` 11、`kanban` 2、`delivery-order` 4、`execution-view` 2、`task-banner` 6、`task-groups` 4、`task-model` 21、`members` 10、`model-effort` 10、`package-root` 1；另 `external-runtime` 6/6）；`task-runner` 9/9、`v4-native` 23/23、`navigation` 5/5、`mira` 37/37、`dispatch-context` 10/10、`native-inbox` 6/6、`reveal` 5/5。全量 `--test-force-exit --test-concurrency=4 test/`：**973 例，881 通过、83 失败、9 跳过**；83 个失败按文件与 v0.1.22 基线完全一致（`computers` 5、`connectors` 3、`device-sources` 3、`files` 3、`gitlab` 1、`hub` 1、`mac-files` 11、`observation-client` 18、`observations` 1、`personal-index` 3、`personal` 6、`repositories` 10、`runtime-takeover` 2、`shots` 1、`source-retention` 12、`worktrees` 3），均为本机既有环境项。全部改动文件 `node --check` 通过；`git diff --check` 干净。
- 2026-12-21（v0.1.22 发布前）：相关 16 个测试文件 **139/139** 通过（`turn-posts` 6、`live-reply` 12、`task-recovery-ui` 10、`ui-polish` 4、`client-navigation` 13、`parity` 12、`snapshot-feed` 5、`inbox` 11、`kanban` 2、`delivery-order` 4、`execution-view` 2、`task-banner` 6、`task-groups` 4、`team-mode` 22、`audit-regressions` 25、`package-root` 1）；`node --check` 改动文件通过；`git diff --check` 干净；`npm pack --dry-run` 117 个文件、版本 0.1.22。
- 2026-12-21（任务会话结束后不显示交付正文，随 v0.1.22 发布）：`turn-posts` **6/6**；客户端相关 15 个文件 **138/138**（turn-posts、live-reply、task-recovery-ui、ui-polish、client-navigation、parity、snapshot-feed、inbox、kanban、delivery-order、execution-view、task-banner、task-groups、team-mode、audit-regressions）；`node --check plugin/lib/client.js` 通过。

- 2026-12-21（v0.1.21 发布前）：相关 20 个测试文件 **233/233** 通过（`team-mode` 22、`protocol` 13、`prompt-audit` 10、`task-model` 21、`members` 10、`model-effort` 10、`dispatch-envelope` 9、`driver-reliability` 19、`task-recovery-ui` 10、`package-root` 1、`dispatch-materials` 31、`v4-native` 23、`workspace-lease` 5、`task-access` 5、`complete-delivery` 7、`native-inbox` 6、`runtime-protocol` 8、`audit3-regressions` 6、`client-navigation` 13、`ui-polish` 4）；仓库根 `package-root` 1/1；`node --check` 全部改动模块通过；`git diff --check` 干净；`npm pack --dry-run` 117 个文件、含 `plugin/lib/team-policy.js`。发布提交 `afccf67`，tag `v0.1.21`，只推 `fork`，`origin` 未动。
- 2026-12-20（智能体团队协作开关与按复杂度派单，随 v0.1.21 发布）：新增 `team-mode` **22/22**（落盘与重放、三态校验、任务/成员优先级、串行切换、外部执行器跳过并可清回跟随、个人助理自己的会话、无服务降级、Mira 提示词、项目策略 `auto/always/never/inherit`、复杂度自动判定只向上提升且小任务跟随执行者、手动 `team` 覆盖、唤醒跟随当前开关而非派单时决策、提示词与设置页接线）；模型与成员 5 文件 **59/59**；派单/提示词/界面 16 文件 **215/215**；收尾复跑 14 文件 **201/201**、9 文件 **107/107**。全量 `node --experimental-sqlite --import ./test/setup.mjs --test --test-force-exit --test-concurrency=4 test/`：**972 例，880 通过、83 失败、9 跳过**，83 个失败与 v0.1.20 基线逐文件一致（`computers` 5、`connectors` 3、`device-sources` 3、`files` 3、`gitlab` 1、`hub` 1、`mac-files` 11、`observation-client` 18、`observations` 1、`personal-index` 3、`personal` 6、`repositories` 10、`runtime-takeover` 2、`shots` 1、`source-retention` 12、`worktrees` 3），均为本机 Windows EPERM/symlink/FTS/缺外部 CLI/CRLF 类；本轮改动模块 0 失败。`node --check` 全部改动模块、`git diff --check`、`npm run test:package` 通过；临时回归日志已删除。
- 2026-12-18（第三轮全方位复查，随 v0.1.20 发布）：先定向验证新增回归 `audit3-regressions`、`dispatch-envelope`、`driver-reliability`、`task-access`，**39/39** 通过；随后把 `complete-delivery` 两处旧「按已展开事件数当 JSONL 行号」的测试定位改为读取原始记录（开单现在是批写，会影响原始行号），再跑最终相关 10 个文件 `complete-delivery`、`audit3-regressions`、`dispatch-envelope`、`driver-reliability`、`task-access`、`task-recovery-ui`、`workspace-lease`、`protocol`、`dispatch-materials`、`v4-native`，**128/128** 通过。最终全量 `node --experimental-sqlite --import ./test/setup.mjs --test --test-force-exit --test-concurrency=4 test/*.test.mjs`：**950 例，858 通过、83 失败、9 跳过**；83 个失败与此前基线同属既有本机环境类（`computers` 5、`connectors` 3、`device-sources` 3、`files` 3、`gitlab` 1、`hub` 1、`mac-files` 11、`observation-client` 18、`observations` 1、`personal-index` 3、`personal` 6、`repositories` 10、`runtime-takeover` 2、`shots` 1、`source-retention` 12、`worktrees` 3），本轮改动与新增回归所在的模块 0 失败；全新用例 13 个全部通过。`node --check`（actions/store/protocol/driver/tools/dispatch-intent 等）、`git diff --check`、`npm run test:package` 通过；临时日志已清理。
- 2026-12-18（全方位复查第二轮，随 v0.1.20 发布）：核心相关 16 个文件 **153/153**（首次 152/153，唯一失败为新增测试污染共享夹具，已修为克隆夹具并单独复测 `workspace-lease` 5/5；包含 `complete-delivery` 7/7、`dispatch-envelope` 9/9、`dispatch-materials` 31/31、`driver-reliability` 13/13、`protocol` 13/13、`prompt-audit` 10/10、`task-access` 4/4、`workspace-lease` 5/5 及相邻交付/界面/运行时测试）。全量 `node --experimental-sqlite --import ./test/setup.mjs --test --test-force-exit --test-concurrency=4 test/*.test.mjs`：**936 例，844 通过、83 失败、9 跳过**；83 个失败均为既有环境类（`computers/connectors/device-sources/files/gitlab/hub/mac-files/observation*/personal*/repositories/runtime-takeover/shots/source-retention/worktrees`），无失败落在本轮改动模块的测试；与上一轮全量 830/87 比，新增/修正测试通过且既有环境失败未增加。`node --check`、`git diff --check`、`npm run test:package` 均通过。临时测试日志已清理，无真实项目数据改动。
- 2026-12-18（派单与执行全链路修复，随 v0.1.20 发布）：新增与定向测试：`dispatch-envelope` 9/9、`complete-delivery` 6/6、`native-inbox` 6/6、`task-recovery-ui` 9/9、`runtime-protocol` 8/8、`prompt-audit` 9/9、`driver-reliability` 10/10、`workspace-lease` 3/3、`task-access` 4/4。核心 23 个测试文件首轮 259 例 255 过，4 个失败中 1 个为导航夹具缺 `workerKey`（已修为 `w:` 前缀）并通过，3 个为既有 `worktrees` Windows CRLF 失败。全量（98 文件，`--test-force-exit --test-concurrency=4`）926 例：830 通过、87 失败、9 跳过；失败中 4 个本次接入回归已修复并定向复测通过：`task-experience` 原生轮次精简存储夹具（`driver.nativeRoute` 兼容 `store.projects` 缺失并回退 `store.get`）、`rename` 两例（恢复提示词旧名字与个人助理转达语义）、`device-bridge` 归档夹具（改为 `resolved:true`，不绕过待验收交付门禁）。修复后 `task-experience` + `driver-reliability` + `workspace-lease` + `task-access` **29/29**，`rename` + `device-bridge` + `protocol` + `prompt-audit` **36/36**。剩余失败为既有 Windows 环境项：临时目录 `EPERM`/symlink/跨实例文件锁、SQLite FTS、缺外部 CLI、CRLF/路径分隔符与既有 `hub` 时区断言；其中 `source-retention` 12 例失败在未修改的 `HEAD`（9416ded）独立工作树逐项复现，非本次回归。修复后最终相关回归矩阵（30 个测试文件，含新增 10 个与核心/客户端/模型/交付/恢复）**314/314** 通过、0 失败、0 跳过；`node --check` 全部改动模块、`git diff --check`、`npm run test:package` 通过。
- 2026-12-17（项目会话悬停文字上下跳动修复，随 v0.1.19 发布）：在真实 DSH `运营` 项目会话展开较早消息后重放旧 hover 最终声明，确认鼠标所在回复后面的旧尾行从高 0 展开为高 32px + 上边距 12px，下方回复下移 44px、消息流与滚动内容高各 +44px，撤销后恢复。删除四条折叠/展开 CSS 后：`ui-polish` **4/4**；消息流、卡片、导航、包结构等 9 个相关测试文件 **66 例：65 通过、1 既有跳过、0 失败**；`node --check`、`git diff --check` 通过。热更新后的实际页面样式表只余 DSH 原生 opacity-only 的 hover 规则，10 条可见回复各带 1 条可见原生尾行（计算样式无 max-height/opacity 折叠、高 32px、margin-top 12px）。系统输入授权超时，悬停位移用浏览器内临时重放原规则最终声明验证，修复后未再做真实系统指针注入。

- 2026-12-16（产物重设计 · 未覆盖项补测）：真实 DSH 深色令牌下截图与计算对比度（文件名 15.03:1、元信息 7.36:1、五类色片 7.96–8.42:1、12px 摘录 12.34:1）；Chromium CDP 触摸模拟下 `hover:none`/`pointer:coarse` 成立，操作条常显、三按钮 32×32、间距 8px、不重叠不溢出（卡片 83→123px）；真实页面运行时注入外部运行时标记进入独立项目视图，CUA 点击「查看全部 34 个 →」成功切到页内「共享文件」并列出 34 行。测试后已恢复主题、fetch 与路由并 reload，无持久化改动。
- 2026-12-16（产物与任务附件重设计 · 全面审计后，随 v0.1.18 发布）：修复 `size` 缺失被当成 0、`.ts` 等 `text/plain` 源码漏进摘录、长扩展名截断、`revealFile` 空返回值显示英文 TypeError、独立项目视图缺少「查看全部」入口；新增异步行为测试覆盖共享读取/缓存/跨项目与跨版本隔离/HTTP 失败/8 秒超时 abort。`file-cards` **10/10**；18 个客户端/文件/任务/包结构测试文件 **160 例：159 通过、1 既有跳过、0 失败**；真实渲染进程 DOM 核对 63 张卡片的标签、无障碍名称、可见图片加载、文本三行截断、单行元信息与两列网格均正常，CSS 花括号平衡；`node --check`、`git diff --check` 通过。详见设计文档「审计复核补充」。
- 2026-12-16（产物与任务附件重设计，随 v0.1.18 发布）：新增 `file-cards` **8/8** 通过；`project-panel` 13 例（12 过、1 既有 skip）、`ui-polish` 4/4 通过；与 `client-navigation`、`file-preview`、`mira`、`navigation`、`reveal` 合计 **87 例：86 通过、1 既有跳过、0 失败**。实机 DSH 桌面验证产物/任务附件两列网格、图片缩略图、真实文本摘录、CSV 绿色类型片与行内预览、HTML 回退类型图标、「查看全部 34 个 →」跳项目文件页、「还有 15 个 →」进入任务详情、右栏交付行统一缩略图；临时挂载容器测到 900px→3 列、600px→2 列、440px→1 列。另 9 个关联文件 79/90，11 失败均在 `mac-files` 的 Windows `EPERM: symlink`，本次未改任何服务端文件。
- 2026-12-16（会话异常停止提醒及专项审计，随 v0.1.17 发布）：新增 `abnormal-stop` **11/11** 通过，覆盖模型回合错误落盘/重放、任务卡与最近、项目/个人助理聚合、多会话聚合与逐个恢复、Session 换绑到其他任务/项目清旧告警、正常结束与各种非 error 结束、换 Session 忽略迟到错误、done/resolved 过滤与重开、wake 与 model 恢复互不误清、模型切换抛错去重与恢复、错误归一化与侧栏标题。相关 21 个测试文件合计 **184/191**，7 个失败为已知本机环境项（`personal` 6 个 EPERM 临时目录清理/symlink，`hub` 1 个既有 pcMinutes 时区 0!==20）；改动收尾后定向 7 文件 **75/75**（abnormal-stop、ui-polish、client-navigation、model-effort、task-model、protocol、reveal，当时 9 例版本）。`node --check` 与 `git diff --check` 通过。实际 DSH 渲染进程内以仅临时包装 state 响应的方式注入合成告警，确认项目、最近任务、个人助理三处红色徽标与 tooltip 渲染正常，随后恢复原生 fetch 并确认页面回到真实快照（0 个合成徽标）；真实后端监听仍需重启后生效。
- 2026-12-16（异常停止提醒专项审计）：核对 DSH 0.2.3-alpha.4 的 `turn/end`、LlmError→failure、`llm-retry` 步骤内重试与 `session/event` 派发；修复同一 Session 被重绑到其他绑定后旧告警残留，并收紧控制面 `bindSession` 的跨项目冲突校验；`abnormal-stop` 新增两例后 11/11，相关 21 文件 184/191（同上 7 个既有环境失败）。
- 2026-12-16（v0.1.16 发布前）：`npm run test:package` 通过；`ui-polish`、`client-navigation`、`audit-regressions`、`dispatch-materials`、`dispatch-context`、`v4-native`、`protocol`、`reveal`、`task-model`、`members`、`model-effort` 合计 **163/163** 通过；`node --check`、`git diff --check` 通过。此前同批的两遍审计、第三轮多角度审计和实机弹窗验证见 2.15–2.17。
- 2026-12-16（弹窗透明修复，随 v0.1.16 发布）：`ui-polish`、`client-navigation`、`package-root` 共 **18/18** 通过；实际 DSH 渲染进程中确认修复前资料保留弹窗计算背景透明、修复后为不透明白色，并实机打开资料保留、活动与设备、邮件与飞书来源、今日看板确认正常；详见 2.17。
- 2026-12-16（两遍审计后，随 v0.1.16 发布）：核心及新增回归 184/184；扩展关联 208/209 通过（1 例既有 hub pcMinutes 时区项）+1 设计跳过；`external-runtime` 6/6、`task-runner` 全量通过、`worktrees` 共享目录与 Windows 合入命令用例通过；`connectors` 续期令牌指纹与 IMAP 分页新例通过；全部 lib/computer `node --check`、`package-root`、`git diff --check` 通过。详细修复与边界见 2.15。
- 2026-12-16（0.1.16 合并验证）：核心 9 个文件 **150/150**（v4-native、protocol、dispatch-materials、dispatch-context、members、model-effort、task-model、reveal、mira）；合并适配后的 7 个文件 64 例 62 通过 / 2 设计跳过；`package-root` 通过；除 `connectors` 外的全量 87 个文件 792 例 **660 通过 / 123 失败 / 9 跳过**，失败逐类为 Windows `EPERM: fsync`/symlink、POSIX 权限位、Unix socket、缺 Claude Code、路径分隔符与 fake runner 假设及既有 `hub` pcMinutes 差异；`node --check`、`git diff --check`、`npm pack --dry-run` 通过
- `npm run test:package`：通过
- 派单与材料：`dispatch-materials` 18/18（原生图片/文件、附件原文件名、共享文件版本与图片、缺尺寸不发图片块、缺文件服务/附件时给中文说明、`latest` 绑定、冻结引用与版本、转达带材料且消息删除后仍可读、发给任务的消息并入材料、跨任务副本落自己的目录、事件重放一致、页面路由、副本不进提交、缺失引用回执）、`protocol` 10/10、`v4-native` 20/20
- 收件箱与投递：`inbox`、`relay-queue`、`delivery-order`、`tool-masks`、`wake-view`、`task-banner`、`kanban` 与上面一起，核心 22 个文件合计 **211/224** 通过
- `mira`、`agent-profile`、`task-banner`、`delivery-order`、`tool-masks`、`wake-view`：58/58 通过
- `package.json` 与 `plugin/package.json` 版本一致
- `npm pack --dry-run` 包含 `plugin/lib` 下的相关文件
- 2026-12-15（v0.1.14）：右栏操作按钮回退修复；`client-navigation` 13/13，本批相关 7 个测试文件 **85/85**；`node --check`、`git diff --check` 通过。
- 2026-12-15（v0.1.15，派单上下文附件）：`dispatch-context` 10/10、`dispatch-materials` 22/22、`protocol` 13/13、`v4-native` 21/21，加上 `task-model`、`members`、`model-effort`、`package-root` 共 **107/107** 通过；`node --check`、`git diff --check`、`npm pack --dry-run` 通过。
- 2026-12-14（v0.1.13）：工作台 UI 重构、任务图片/材料与交付文件定位文件夹合入发布；`client-navigation`/task-banner/package-root/model-effort/protocol 合计 41/41，`dispatch-materials` 22/22，`v4-native` 21/21，`package-root` 1/1；`node --check`、`git diff --check` 通过。
- 2026-12-11（项目会话图片随任务）：`dispatch-materials` 22/22、`v4-native` 21/21、`protocol` 12/12；核心 14 个文件合计 **133/133**。
- 2026-12-11（DSH 兼容与失效模型，两遍审计后）：`task-model`/`members`/`model-effort`/`native-tools`/`v4-native` 合计 **65/65** 通过；新增用例覆盖模型目录新服务与旧接口回退（含新服务抛错）、未改动失效模型不阻塞保存、改动失效模型仍拒绝、外部执行器切回 DSH 时校验旧模型、设置页并发保存不回滚别处刚改的模型、新执行者不继承已下线模型、原生根注册与旧 presentation 回退、容器原生工具白名单、按 Agent 读工具清单。核心 14 个测试文件回归 **130/130**；`package-root` 1/1。联合跑 `personal` 时 6 例失败为本机既有 `EPERM` 临时目录清理与 symlink 限制，与本次改动无关。

2026-12-07（设置页可改工作副本与 GitLab）：

`worktrees` 14 例中 10 过（新增 4 例全过：切到共享后老任务仍用 worktree 并在验收时提交分支、切回 worktree 只影响新任务、GitLab 开关与无 MR 验收、共享目录里开的任务不会被告知 GitLab；4 例失败是 Windows 行尾与路径引号，HEAD 逐例复现）；`gitlab` 17 例中 16 过（新增「无 MR 任务由用户验收、执行者不能自己关单」通过，合并成功的任务不再重复记一次提交；1 例 symlink 为 HEAD 同样失败）。两遍审计后 12 个核心文件合计 **157 通过 / 162**（含 `v4-native` 20/20、`protocol` 10/10、`dispatch-materials` 18/18），5 例失败全部是既有 Windows 环境问题，HEAD 逐例复现。

2026-12-10（思考强度与一键统一）：

`task-model` 19/19、`members` 9/9、`model-effort` 5/5、`v4-native` 20/20，四个模型相关文件合计 **53/53**；审计前相关 8 个文件为 **81/81**。核心 19 个文件此前的基线是 **200 通过 / 222**，22 例失败与 HEAD 同类：`hub` 的 computer context 1 例（HEAD 工作树复现）、`personal`/`personal-index` 的 FTS 与 EPERM、`task-runner` 缺 Claude Code、`workers-view` 的 fsync EPERM；本轮只改模型链路并新增/调整模型用例，未重跑全量（`connectors` 在本机跑完用例后进程不退出）。`npm run test:package` 通过。

全量逐文件矩阵（73 个测试文件各自单独起 `node --experimental-sqlite --import ./test/setup.mjs --test <file>`，超时 90s 强杀）：

- 当前工作区（2026-12-04，含侧栏折叠与模型下发）：**502 通过 / 120 失败**（72 个文件摘要合计 502/622）
- `connectors.test.mjs` 在本机跑完用例后进程不退出（`WaitForExit` 90s 超时强杀），HEAD 上同样如此，属既有环境问题，单独跳过
- 与上一轮 HEAD 矩阵（`a14050d`，同样 20 个文件、逐文件通过数完全一致）对照：失败面没有扩大；本次新增的 11 个用例全部通过（`client-navigation` 10/10、`navigation` +1、`task-model` 13/13）
- 失败集中在 20 个文件：`observations` 0/14、`source-retention` 0/15、`repositories` 0/10、`runtime-takeover` 0/4、`observation-client` 2/20、`computer-history` 1/7、`task-runner` 1/9、`external-runtime` 1/3、`workers-view` 1/4、`mac-files` 10/21、`files` 10/13、`personal` 10/16、`personal-index` 10/14、`file-maintenance` 6/10、`worktrees` 6/10、`device-sources` 7/11、`shots` 7/8、`hub` 13/14、`gitlab` 15/16、`next-steps` 4/5、`connectors` 0/14

已知失败，均不是本次改动引入（HEAD 逐项复现）：

- Windows 环境 `EPERM: symlink` / `EPERM: fsync`：文件系统权限限制（`connectors` 全 14 例都因 `lib/connectors.js:59` 的 `fsync` 失败）
- 观察、连接器、外部 runner、Git bundle 等用例需要本机没有的运行时夹具

## 6. 已知边界与后续事项

1. 已经运行中的长任务不会自动补发历史工作区文件。  
   工作区里已存在但从未发布过的成品，需要任务再执行一轮“逐份发布 + 交付消息”才会进入「交付文件」。不要自动扫描工作区发布，避免把临时文件、日志和底稿带进去。

2. 单个任务可能有几十份成品。  
   目前每份文件需要一次 `artifact_publish`；发布数量没有 16 份限制，但调用次数会比较多。消息附件只附关键 16 份，其余靠交付列表展示。

3. “交付文件”是任务归属视图。  
   如果一份文件由 A 任务发布、随后被 B 任务更新，最新版本归 B，A 的交付列表不再显示它。这是当前展示语义，不是数据丢失。

4. 运行中的会话使用冻结角色提示。  
   新规则已经放进实时上下文和唤醒文本；角色提示的新文案只对之后创建的会话生效。

5. `origin` 未推送。  
   发布和安装都以 `fork` 的 `lybxkl/DSH-projects` 为准，不要未经确认把 `origin` 也更新。

6. 容器运行时看不到原生附件本体。  
   共享文件在控制面可读，原生图片和文件只在 DSH 本机会话里可读；材料工具会说明这一点，并提示由协调员在任务里用文字补充，不会静默失败。

7. 容器和远程宿主里的 `latest` 不可用。  
    这些会话的工具在控制面执行，拿不到容器内这一轮的用户消息认领；`latest` 会明确报错并要求改用消息 id。执行者本来就从 `inbox_read` 的条目拿 id，不受影响。

8. 设置里的工作副本/GitLab 改动不追溯已开的任务。
    要换已经在跑的任务的目录只能新开任务；已经提的 MR 不会因为关闭 GitLab 而被关闭，需要到 GitLab 里自己处理。

9. 已下线的模型不会自动清掉。
    设置页允许保留未改动的旧选择，避免阻塞其它修改；正在按该模型跑的会话仍会报「模型不可用」。要让该助理恢复，换一个目录里的模型或清回跟随默认，改完从下一步生效。

10. 0.1.16 的运行条件。
    新增 `@botiverse/oar`、`zod` 依赖需在 `plugin` 目录安装（`--legacy-peer-deps`）；本机已装好并保留 `plugin/node_modules`。电脑与 OAR 外部运行器需要重启 DSH 并在设置里配置执行电脑/运行时；本机未配置相应环境时 `oar-runtime` 3 例、`computers` 中依赖真实网络/子进程的用例失败属于环境限制。发布与安装以 `fork` 的 `lybxkl/DSH-projects` 的 `main` 与 tag 为准，`origin` 未推送。

11. 共享目录写租约只在插件进程内生效，只串行插件派发的写任务；原生协调员、手动终端、其他 DSH 实例或外部程序不受锁保护。跨进程协作仍需用户避免同时写入同一目录。
12. 任务包与恢复规则对新一轮唤醒立即生效，但已经运行中的会话仍使用创建时冻结的角色提示；新角色提示只对新会话生效。旧任务不会回填历史交付状态，也不应绕过 `review_ready` 直接验收。
13. 任务权限完全跟随 DSH 自己的会话权限：插件不再固定/恢复 DSH 权限预设，不再按任务模式（analysis/review/research 等）拦截写工具、设备写操作或材料副本（见 2.26）。`mode` 只表示任务目的；旧 envelope 里的 `readOnly` 字段重放时被忽略、不展示给模型。DSH 沙箱/权限预设的实际覆盖以 DSH 为准（本机 Windows ACL 沙箱为部分边界，不等同完整无网络/无副作用的容器）；要在某个任务会话里收放权限，用 DSH 会话自己的权限选择。

## 7. 下次发布步骤

1. 修改两处版本号并保持一致；
2. 运行 `npm run test:package` 和相关测试；
3. 提交并推送 `fork/main`；
4. 创建并推送 tag；
5. 创建 GitHub Release 并标记为 Latest。

参考命令：

```sh
git add <files>
git commit -m "<message>"
git tag -a v0.1.10 -m "v0.1.10: <summary>"
git push fork main
git push fork v0.1.10
gh release create v0.1.10 -R lybxkl/DSH-projects --verify-tag --latest \
  --title "v0.1.10" --notes "<release notes>"
```

发布前确认：

- 版本号两处一致；
- 没有把本地数据目录、密钥、日志或个人任务 ID 写进仓库；
- 没有把 `origin` 误当成发布仓库；
- Release 的 tag 指向最新发布提交。
