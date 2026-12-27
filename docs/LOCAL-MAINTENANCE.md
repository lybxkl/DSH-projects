# dsh-mira-projects 本地维护手册

> 适用：本机 DSH Desktop 里的 `dsh-mira-projects`（侧栏「项目 / 个人助理」）。  
> 更新时间：2026-12-27。当前已发布版本：`0.1.28`。

## 1. 先看这里

| 项目 | 本机位置 / 值 |
| --- | --- |
| 插件仓库 | `F:/hovocope135-tech-DSH-Projects` |
| 入口 | `plugin/lib/index.js`；页面端 `plugin/lib/client.js` |
| 插件 ID / 版本 | `dsh-mira-projects` / `0.1.28` |
| 真实 DSH profile | `C:/Users/20182/.dsh/profiles/desktop`（link 到仓库 `plugin/`） |
| 适配的 DSH | `0.4.0-alpha.1`（`engines.dsh: ^0.4.0-alpha.1`） |
| 插件数据根 | `C:/Users/20182/.dsh/mira-projects` |
| DSH 原生会话 | `C:/Users/20182/.dsh/sessions/<工作目录编码>/<sessionId>/session.v4.jsonl.zstd` |
| 工作区索引 | `C:/Users/20182/.dsh/storages/workspace.json` |
| 发布仓库 | `fork` → `https://github.com/lybxkl/DSH-projects` |
| 上游参考 | `origin` → `https://github.com/hovocope135-tech/DSH-projects`，不直接推送 |

**当前工作区提醒**

- v0.1.28 发布后 `git status` 应干净：只剩原有的未跟踪 `docs/video-promo-plan.md`，不要顺手清掉或提交它。
- v0.1.28（2026-12-27）：修复个人助理输入区建议胶囊被压缩裁切（`plugin/lib/client.js` 的 `flex:0 0 auto` 与 `plugin/test/ui-polish.test.mjs` 回归测试，详见 `docs/HANDOFF.md` §2.33）；纯前端，页面热更新即可生效。

## 2. 插件在做什么

这是事件驱动、带多个 DSH 原生会话的项目工作层。

- **项目协调员**：接项目主对话，把要动手的工作开成任务。每个项目一个 `coordinator` 会话。
- **任务执行者**：`w:<threadId>` 会话。首轮拿原话、固定版本材料、角色提示和所选 DSH Agent 模式；通过任务工具读写卡片、交付文件、向项目群回报。
- **个人助理 Mira**：`_hub` 下的个人主会话，负责收件箱、决定、提醒、总管卡、记忆与助理模型设置。
- **后台记忆助理**：每个项目一个 `mira` 会话，安静整理项目记忆和建议卡。
- **文件与外部接入**：项目共享文件、版本与预览；GitLab、邮件/飞书只读接入；电脑执行端；外部执行器；定时唤醒。

### 2.1 源码地图

| 文件 / 目录 | 职责 | 改这里时注意什么 |
| --- | --- | --- |
| `plugin/lib/index.js` | Cordis 装配、注册路由和工具、监听原生消息、维护定时器 | 后端入口，改动需重启 DSH |
| `plugin/lib/store.js` | `events.jsonl` 事件投影；项目、线程、消息、决定、文件版本、异常状态 | 新增事件字段要兼容旧日志；重放必须确定 |
| `plugin/lib/driver.js` | 创建/绑定/唤醒 DSH 会话，模型与预设解析，首轮图片块，异常停止记录 | 不原地改已运行会话的预设；注意失败保留未读与恢复 |
| `plugin/lib/actions.js` | 开任务、转达、引用/材料快照、原生消息镜像、交付与重开 | 核心业务规则集中；改参数要同步 `tools.js` 校验、回执和测试 |
| `plugin/lib/agent-mode.js` | 任务选择标准 / PTC / 创造模式及回退 | 只启用 `standard`、`ptc`、`cordis`；见 §3 |
| `plugin/lib/protocol.js` | 协调员、执行者、记忆、个人助理提示词与唤醒文本 | 提示改动保持角色边界，避免互相矛盾 |
| `plugin/lib/materials.js` | 原生附件、共享文件版本快照、按需读取与副本 | 固定版本，不让旧图片/引用随编辑漂移 |
| `plugin/lib/tools.js`、`hub-tools.js` | 面向上层模型的工具定义、校验与回执 | 输入模式、动作执行和结果三处对齐 |
| `plugin/lib/http.js` | 插件页面 API、snapshot、action 路由 | 与 `client.js` 的 `act` / `call` 成对修改 |
| `plugin/lib/client.js` | React 页面、样式、侧栏、任务面板、个人助理与设置 | 单文件 800KB 左右；多数修改是前端热更新，注意 CRLF 与模板字符串 |
| `plugin/lib/personal.js`、`hub.js`、`mira.js` | 个人助理、团队记忆、对话唤醒、模型与数据操作 | 改模型选择时同时检查 `members.js` 与 `driver.js` |
| `plugin/lib/files.js`、`reveal.js` | 共享文件发布/读取/预览、打开所在文件夹 | 路径校验限制在工作目录/版本来源，防越界 |
| `plugin/lib/thread-progress.js` | 任务进展摘要、项目速览、冷却与指纹 | 后台 side call 失败保留旧值，不阻塞主流程 |
| `plugin/lib/anomaly.js` | 监听 DSH 模型错误/切换失败与唤醒失败，写异常停止 | 新回合开始/正常结束/换会话要清除 |
| `plugin/lib/external-runtime.js`、`runtime/` | 外部执行器、远程/容器/Postgres 运行时接入 | 与 DSH 原生执行能力有边界，别假设拥有全部工具 |
| `plugin/test/*.test.mjs` | Node 内置测试运行器测试 | 大多数需 `test/setup.mjs` 隔离真实 `.dsh` |
| `docs/HANDOFF.md` | 长期变更日志、架构决策、已知边界、发布步骤 | 历史章节有“模式五种”等旧描述；当前行为以源码和本手册为准 |

### 2.2 一条消息怎么流动

1. 用户在 DSH 原生会话发文本/图片/文件；插件在 `index.js` 监听，由 `actions.js` 镜像成项目事件（原生附件保留为材料）。
2. 协调员调用 `open_thread` / `message_thread`；`actions.js` 把引用绑定到本回合已入账的原话，并快照其文字、附件、共享文件版本。
3. `thread.opened` 等事件追加到项目 `events.jsonl`；`store.js` 投影出线程、材料、决定、领域状态；`http.js` 输出 snapshot。
4. `driver.js` 确保任务有对应 DSH 会话：解析 `agentMode` → 预设，创建/绑定，`session.bound` 落盘；唤醒时附文本，模型具备视觉能力时附当前轮图片块。
5. 执行者用 `read_thread`、`project_materials`、`project_material_read`、`artifact_publish`、`post_message`、`complete_delivery` 等工具行动；每次工具调用落事件。
6. `client.js` 读 snapshot 渲染侧栏、任务、交付与个人助理；页面写操作走后端 action，由插件校验权限和状态后再追加事件。
7. 交付文件用共享文件 ID + revision 固定；原生会话的展示另由 DSH 官方界面提供，插件不自造另一套会话日志。

### 2.3 本地数据布局

```text
C:/Users/20182/.dsh/mira-projects/
├─ p_<id>/events.jsonl      每个项目的追加式事件日志（唯一事实来源）
├─ _hub/                   个人助理、团队记忆/卡/决定、个人数据
├─ _files/                 项目共享文件与版本 blob
├─ _connector-state/       邮件等来源连接状态
├─ _observation-images/    观测截图等
└─ …                       其他个人助理索引/保留数据
```

- 插件运行内存态由日志重放得到；**不要在插件启用时直接改 `events.jsonl`**。先备份，停用插件，改完再启用，让它重放。
- 原生会话的标题、模式、工具轨迹在 `.dsh/sessions`；不要把它和项目 `m_` 消息 ID 混为一谈。插件保存 `nativeId` 做映射。
- 模型提供商密钥、账户等归 DSH profile/凭据管理，不在本手册也不应写入仓库。
- 工作区归档状态、成员列表和标题索引在 `.dsh/storages/workspace.json`；DSH 运行时内存是权威，落盘可能延迟到下一次状态写入。

## 3. 任务模式（DSH Agent 预设）规则

只开放三种本地预设，旧任务未记录或旧会话为其他模式时按未设置处理：

| 请求值 | 名称 | 典型场景 |
| --- | --- | --- |
| `standard` | 标准模式 | 默认：编程、文件/资料处理、写作调研、普通探索、多方案、原型、脚本批处理、查或修 DSH 问题 |
| `ptc` | PTC 模式 | 程序化工具调用，把大量工具返回在代码里筛选/聚合/批量校验；涉及桌面控制优先 PTC |
| `cordis` | 创造模式 | 专注创建/修改/安装/验证 DSH 本身：插件、工具、服务、界面入口、自定义预设 |

选择顺序：用户明确指定 > 桌面控制优先 PTC > 跑分/基准一律标准 > DSH 本身定制 → 创造 > 程序化批量聚合 → PTC > 其余标准。`chat` / `minimal` 未启用，请求会被拒绝或回退；回退记录在任务与事件中。

任务模式创建时固定，`message_thread` 不能更换。执行者提示与任务卡只显示实际生效值，不声称未生效的模式。新任务默认不再沿用 profile 默认 PTC。

## 4. 日常操作

### 4.1 启用、停用与重载

- 图形界面：DSH 侧栏项目活动页；或让 DSH 调用 `plugin_manager`：
  - 停用：`set_plugin(target="include:mira-projects", enabled=false)`
  - 启用：`set_plugin(target="include:mira-projects", enabled=true)`
- 返回 `application: "applied"` 才算生效。
- **只改前端**：`plugin/lib/client.js` 在运行中的 DSH 可热更新，几秒后保存即可生效；若页面未更新，刷新 DSH WebView。
- **改后端**：`index.js`、`driver.js`、`actions.js`、`store.js`、`http.js`、工具注册等需要重启 DSH 才完整生效；热更新不能替代重启。
- 不要同时用两个维护会话修改同一份仓库或同一项目事件日志。

### 4.2 处理项目数据前的备份约定

1. 先暂停 DSH 指派该项目的后台任务或停用插件，确保没有写入者。
2. 备份目标项目 `events.jsonl`、受影响的 `_hub` 数据、`workspace.json`，写入带时间戳的 `.dsh/backups/` 目录，并在清单中记录原 sessionId/binding generation。
3. 只追加明确事件或重新绑定；不要重建整个文件丢掉并发新增记录。
4. 重启/重新启用后，从插件实时 `/api/mira-projects/state`（或页面）核对绑定、工作区成员和异常标记。

## 5. 会话与模式切换（本地数据）

DSH 已运行的会话锁定预设；插件不原地篡改日志头来切换模式。正确方式是新建原生标准会话并改插件绑定：

1. 停用项目插件，备份日志与工作区索引。
2. 让这个插件为旧绑定生成新一代真实会话。对项目协调员/个人助理可经正式 action；对后台 `mira` 绑定，本地维护时用 DSH 官方本地接口创建并命名空白标准会话，再追加真实 `session.bound`。
3. 绑定事件必须 `key` 正确、`generation = 旧 generation + 1`、`continuity: true`、保留 `configRevision`/既有签名、`seq = maxSeq + 1`，并附加原会话 ID 映射记录。
4. 标准会话建议用官方 `session/create` 的 `workspaceId`（不是只传 `cwd`）创建，确保加入所属工作区；随后 `session/rename` 恢复标题。只传 `cwd` 可能得到不归属工作区的会话，需要改用正式 `workspaceId`，不要带病绑定。
5. 旧 PTC 会话在官方工作区归档；归档不是删除。恢复归档会恢复 PTC 会话，不要随意重开旧会话。
6. 最终核验：每个绑定指向新会话；原生日志 `agentPreset == "standard"`、`cwd`/标题正确、无残留模型执行或失败维护轮次；插件实时状态匹配；旧会话、失败占位、无归属中间会话均已归档。

后台 `mira` 的本地切换不要靠发一条维护提示让模型确认，那会真实调用模型并消耗额度。可在插件停用时直接创建空白会话并绑定，再启用重放。

## 6. 测试与发布

### 6.1 环境

- Node：`D:/nodejs-npm/node.exe`。
- Git：`D:/software/Git/cmd/git.exe`（或 PATH 中 git）；发布用 `C:/Program Files/GitHub CLI/gh.exe`，本机登录账号应看到 `lybxkl`。
- 在仓库根运行 git/gh；运行测试可在 `plugin/` 或仓库根指定文件。PowerShell 下给路径加引号。

### 6.2 常用验证命令

```powershell
cd F:/hovocope135-tech-DSH-Projects/plugin

# 语法
& 'D:/nodejs-npm/node.exe' --check lib/client.js
& 'D:/nodejs-npm/node.exe' --check lib/index.js

# 前端/样式/导航相关（当前改动至少跑这组）
& 'D:/nodejs-npm/node.exe' --test test/ui-polish.test.mjs test/client-navigation.test.mjs test/navigation.test.mjs test/task-banner.test.mjs test/package-root.test.mjs

# 后端规则测试：必须加载隔离 setup
& 'D:/nodejs-npm/node.exe' --experimental-sqlite --import ./test/setup.mjs --test test/protocol.test.mjs test/dispatch-envelope.test.mjs test/driver-reliability.test.mjs

cd ..
git diff --check
```

- `package-root` 检查两处 `package.json` 版本、入口、导出、engines、peerDependencies 一致；升版只改一处会失败。
- 全量测试可能有已知环境失败：依赖真实 provider、Claude Code、symlink EPERM、Windows 路径/CRLF 等；测试还会起连接器定时器，必要时用 `--test-force-exit` 或定向文件。判断回归要对比改动前同组失败，不要用“全绿”假设。
- 测试不得使用真实 `.dsh` 数据；`test/setup.mjs` 隔离临时目录。新增后端测试用相同 fixture 模式并确认退出清理。
- 真实计费/额度相关测试不跑；诊断 quota/429 只用本地日志或 state。

### 6.3 发布流程（仅在用户明确要求发布后）

1. 确认预期 diff，无 `docs/video-promo-plan.md` 或本地数据/密钥；更新 `docs/HANDOFF.md` §1、§5 等。
2. 同步提升 **根 `package.json` 与 `plugin/package.json`** 版本，例如 `0.1.28`。
3. 跑相关测试、`node --check`、`git diff --check`、`npm pack --dry-run`（检查应打包文件与版本）。
4. 提交（本机历史用作者）：

```powershell
git add docs/HANDOFF.md docs/LOCAL-MAINTENANCE.md plugin/lib/client.js plugin/test/ui-polish.test.mjs package.json plugin/package.json
git -c user.name=saltice -c user.email=2017214546@qq.com commit -m "Fix personal assistant composer dock layout"
git tag -a v0.1.28 -m "v0.1.28: fix composer dock clipping"
```

5. **只推 fork**：`git push fork main`、`git push fork v0.1.28`。不要推 origin，除非用户明确改发布目标。
6. 创建 Release 并标 Latest，使用临时发布说明文件，创建后删除临时文件：

```powershell
gh release create v0.1.28 -R lybxkl/DSH-Projects --verify-tag --latest --title "v0.1.28" --notes-file .release-notes-v0.1.28.md
gh release view v0.1.28 -R lybxkl/DSH-Projects --json isLatest,isDraft,isPrerelease,publishedAt,url
```

7. 核对 tag 指向发布提交、Release Latest 且非 draft/prerelease、工作区无多余改动。告知用户：**后端改动需重启 DSH，前端热更新只覆盖页面**。
8. 回滚未提交工作用 `git diff` 审查后按文件恢复；不要对用户其他未跟踪文件执行 `git clean -fd`。已发布错误用新提交修复或回退 Release，不改写远端历史。

## 7. 常见故障排查

| 现象 | 先查 | 处理 |
| --- | --- | --- |
| 刷新后新功能/控件未出现 | 是否只改前端、HMR 是否生效、是否需要重启后端 | 前端等热更新；后端重启 DSH；改的是本地插件 link 不是远端包 |
| 插件升级 DSH 后不加载/disabled | `plugin_manager list_plugins` 的版本/peer 错误 | 对照实装 DSH peer/engines 更新两处 package.json，做隔离 profile 启动验证，不加无根据宽豁免 |
| 页面红色「异常停止」 | 项目事件尾部 `turn.abnormal` / `turn.ended` 的 error | 看真实原因（429/额度、模型失效、网络）；换会话/新回合正常结束可清；不要把上游额度误判成插件崩溃 |
| 模型调用 429 / GoUsageLimitError | 上游 provider | 等待额度或调整账户/模型；插件不绕过额度。维护迁移避免试探模型调用 |
| 修改模型/强度不生效 | `modelSelection` 是否字段缺失/显式 null；任务是否外部执行器 | DSH 模型选择含 `reasoningEffort`；显式 null=模型默认；外部执行器由自身 CLI 配置，不适用 |
| snapshot 某字段 undefined | 前端是否比后端新或旧；后端是否重启 | 前端缺字段应容忍旧快照；新字段上线通知重启 |
| 新会话找不到 workspace | 创建参数用了 `cwd` 还是 `workspaceId`；归档列表 | 用官方接口/界面创建，并核对 `workspace.sessionIds`；不要制造无归属会话 |
| dock/浮层被裁切或不可见 | 浏览器实算 computed style/祖先 flex/overflow、是否只在 `.mp4-frame` 作用域生效 | 插件注入 DSH 的节点要考虑宿主容器；例如输入区 dock 根节点必须 `flex:0 0 auto`，不要用默认可收缩值 |

## 8. 已知边界（维护时不要误判为 bug）

- DSH 原生会话锁定预设；旧任务会话、已归档 PTC 会话不会因改绑定自动转标准，也不会自动回填历史。
- 桌面/容器/远程执行能力不同：容器或远程宿主可能读不到原生图片本体、看不到宿主文件系统或不能使用 `latest` 引用；要读共享/文本材料并明确失败。
- 外部执行器（Claude Code/Codex 等）不使用 DSH 的 Agent 模式、统一模型批量切换、原生图片唤醒等 DSH 专属能力，UI 要如实标注。
- Windows 沙箱权限依赖 DSH permission presets/系统 ACL，隔离并非完整安全沙箱；网络等限制按 DSH 实现。
- 文件和项目状态修改需考虑并发：同一项目日志/工作区由单写者维护；维护脚本失败时先看是否已部分落盘，别盲目重复追加。
- 状态里的异常停止是真实模型/唤醒失败，不是可随意隐藏的装饰；清理只在核实为无效维护记录并恢复完整事件后做，最终保留真实故障历史。

## 9. 本次本机迁移记录（2026-12-27）

### 9.1 已切换到标准模式的助手（共 27 个）

- 13 个项目的协调员 + 1 个个人助理：第一轮通过插件正式 action 生成新标准原生会话并绑定。
- 13 个项目的后台记忆助理：创建归属各自原 workspace 的空白标准原生会话，恢复原标题/目录，插件日志只追加真实 `session.bound`。没有调用模型用于这些最终会话。
- 现有任务会话、外部执行器、项目内容与历史日志未改；原 PTC 会话全部归档（未删除）。
- 第一轮备份：`C:/Users/20182/.dsh/backups/20261227-local-standard-1798300935273`（原始项目/hub 日志、workspace.json、`new-bindings.json`、`migration.json`）。
- 第二轮备份：`C:/Users/20182/.dsh/backups/20261227-memory-standard-1798302182383`（原始项目日志、workspace.json、`final-standard-sessions.json`、`new-bindings.json`、`final-verification.json`）。目录里另有 `standard-sessions.json`/`unattached-standard-sessions.json` 是中间非归属会话清单，最终均归档；不要把它们当成当前绑定。
- 迁移中一次维护试跑的 429 失败记录已从项目日志回退，失败占位会话已归档；最终 13 个新记忆会话日志为 5 个基础事件、无 turn/request/model 记录，插件实时状态 27 个绑定匹配且当时无异常标记。

### 9.2 本次 UI 修复（已随 v0.1.28 发布）

- 文件：`plugin/lib/client.js`、`plugin/test/ui-polish.test.mjs`、`docs/HANDOFF.md` §2.33；已随 v0.1.28 发布。
- 根因：DSH 输入区 `composerStack` 为可收缩纵向 flex；个人助理大标题、工作区行、插件 dock、输入卡片一起分配高度。建议条根节点默认 `flex:0 1 auto`，被压到外高约28px，胶囊需要33px，因此被自身滚动容器裁切只露底部。
- 修复：`.mp4-dock-sugs,.mp4-dock-notes,.mp4-dock-asks{flex:0 0 auto}`；长建议仍单行横向滚动。
- 验证：`ui-polish` 5/5，连同 `client-navigation`、`navigation`、`task-banner`、`package-root` 共30/30；实机确认建议条高53px、胶囊33px、中心可点击、与输入框间距8px；临时增宽建议仅横向溢出。
- 发布：v0.1.28 已提交并打 tag，只推 fork（lybxkl/DSH-Projects），建 Release 并标 Latest。

### 9.3 当前维护会话说明

这段长维护对话 `session-860a9a32-4cd9-4a9b-b599-d0e3d987d625` 是已运行的 PTC 会话，**不能原地改预设**。为了保留上下文，已在会话里生成本手册；切换到新标准会话时复制下方提示词即可，新会话不需要继承 58MB 的旧上下文。

已通过 DSH 官方本地接口在默认工作区准备好空白标准会话 **「项目管理插件（标准模式续接）」**（`session-d77f3553-9da1-438a-afbb-02c2b6bd7b5b`，目录与旧会话相同，原生 header 为 `standard`，无模型调用）。打开官方会话页 → `default-workspace` → 该标题即可续接；发送 §10 提示词开始维护。旧 PTC 会话在本回合结束时仍保留未归档，确认新会话可用后，在官方会话页对旧会话右键「归档会话」即可；归档不是删除，需要旧上下文时可再恢复查看。

## 10. 新会话开场提示词（直接复制）

```text
请先读 F:/hovocope135-tech-DSH-Projects/docs/LOCAL-MAINTENANCE.md，以及 docs/HANDOFF.md 的 §1、§5、§7。
我们在维护 F:/hovocope135-tech-DSH-Projects 的 dsh-mira-projects 插件，当前已发布 0.1.28 到 fork lybxkl/DSH-Projects。先只读检查 git status / git diff；不要动 docs/video-promo-plan.md 或其他未跟踪文件。
v0.1.28 已发布的输入区 dock 修复（client.js 的 flex:0 0 auto、ui-polish 回归测试、HANDOFF §2.33）已实机验证；发布后工作区应干净。
接下来请先帮我核对本地状态并告诉我下一步建议；未经我明确要求不要提交、推送、发 Release 或修改真实项目数据。涉及数据操作先备份并说明回滚路径；改代码后跑相关测试并实机确认。
我这次想让你继续做的事：……
```
