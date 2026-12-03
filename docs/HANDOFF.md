# DSH-projects 维护交接

更新时间：2026-12-03

## 1. 仓库与发布状态

- 当前版本：`0.1.8`
- 分支：`main`，跟踪 `fork/main`
- 最新提交：`v0.1.8` 的发布提交（见下面的 tag）
- 最新 tag：`v0.1.8`
- Release：https://github.com/lybxkl/DSH-projects/releases/tag/v0.1.8
- 发布仓库：`lybxkl/DSH-projects`
- `origin` 是上游仓库，当前没有同步推送；日常发布以 `fork` 为准
- 安装入口：`github:lybxkl/DSH-projects`

版本号需要同时存在于：

- `package.json`
- `plugin/package.json`

`package-root.test.mjs` 会校验两处版本、入口、导出和 peerDependencies 一致。

## 2. 最近维护内容

### 2.1 任务会话正文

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

### 2.4 交付文件：打开所在文件夹（未发布）

任务右栏「交付文件」与任务摘要「产出」的每一行，在预览和下载之间新增一个文件夹按钮，点击在系统文件管理器里定位这份文件：

- 工作区里仍有字节一致的副本（`files.nativeSource`）时，选中该文件本身：Windows 用 `explorer.exe /select,<路径>`，macOS 用 `open -R`；
- 这一版只在共享库里（`project_files_write`、artifact 上传，或工作区副本已被改动）时，打开它发布来源的文件夹；来源目录不在时，按共享路径对应的目录；
- 两者都不在本机时打开任务工作目录，并在行下用一行灰字说明「这一版不在工作区里」，不假装文件就在那里；
- 页面只发项目、任务、文件 id，路径由宿主按项目记录解析，并且必须落在绑定工作目录内；`..`、符号链接指向外面都拒绝；
- 没有桌面的宿主（容器、服务器）在快照里 `canReveal=false`，按钮不出现；命令启动失败时在行内给出中文原因。

代码：`plugin/lib/reveal.js`（桌面探测与启动）、`plugin/lib/actions.js` 的 `revealFile`、`plugin/lib/http.js` 的 `revealFile` 动作与 `canReveal` 能力位、`plugin/lib/client.js` 的 `DeliveredFile`。宿主代码需要重启 DSH 才生效，浏览器热更新只替换前端。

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
- **材料固定版本。** `materialsOf` 把共享文件钉在引用消息当时的 `fileId + revision`，结果存进 `thread.opened.materials`；`relay.sent` 的材料合并进目标任务。派单一次最多 32 份、按 id 去重；之后转达或发给任务的消息只追加，不会把任务打开时的材料挤掉。
- **发给任务的消息也算材料。** 消息的 `to` 里有某个任务时，它的图片和文件并进那个任务的材料（`store.js` 投影），执行者不用等引用就能在 `project_materials` 里看到。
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
| `plugin/lib/actions.js` | 引用解析、材料快照、原生消息镜像 |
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

- `npm run test:package`：通过
- 派单与材料：`dispatch-materials` 18/18（原生图片/文件、附件原文件名、共享文件版本与图片、缺尺寸不发图片块、缺文件服务/附件时给中文说明、`latest` 绑定、冻结引用与版本、转达带材料且消息删除后仍可读、发给任务的消息并入材料、跨任务副本落自己的目录、事件重放一致、页面路由、副本不进提交、缺失引用回执）、`protocol` 10/10、`v4-native` 20/20
- 收件箱与投递：`inbox`、`relay-queue`、`delivery-order`、`tool-masks`、`wake-view`、`task-banner`、`kanban` 与上面一起，核心 22 个文件合计 **211/224** 通过
- `mira`、`agent-profile`、`task-banner`、`delivery-order`、`tool-masks`、`wake-view`：58/58 通过
- `package.json` 与 `plugin/package.json` 版本一致
- `npm pack --dry-run` 包含 `plugin/lib` 下的相关文件

全量逐文件矩阵（73 个测试文件各自单独起 `node --experimental-sqlite --import ./test/setup.mjs --test-timeout=45000 --test <file>`，超时 120s 强杀）：

- 当前工作区：**491 通过 / 134 失败**（72 个文件产出摘要合计 491/611，`connectors.test.mjs` 另跑 `--test-force-exit` 为 0/14）
- HEAD（`a14050d`，临时 worktree）：同样 20 个文件失败，**逐文件通过数完全一致**，唯一差异是 `personal` 当前 10/16、HEAD 9/15（多出的 1 个用例是本次新增且通过）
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
git tag -a v0.1.8 -m "v0.1.8: <summary>"
git push fork main
git push fork v0.1.8
gh release create v0.1.8 -R lybxkl/DSH-projects --verify-tag --latest \
  --title "v0.1.8" --notes "<release notes>"
```

发布前确认：

- 版本号两处一致；
- 没有把本地数据目录、密钥、日志或个人任务 ID 写进仓库；
- 没有把 `origin` 误当成发布仓库；
- Release 的 tag 指向最新发布提交。
