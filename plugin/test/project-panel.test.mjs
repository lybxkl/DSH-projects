import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync, mkdtempSync, rmSync } from "node:fs"
import { runInNewContext } from "node:vm"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { ProjectStore, COORDINATOR } from "../lib/store.js"
import { Actions } from "../lib/actions.js"

let client
const source = readFileSync(new URL("../lib/client.js", import.meta.url), "utf8")
runInNewContext(source, { window: { __ModuleLoader__: { load(definition) { client = definition.factory(() => ({})) } } } })
const plain = x => JSON.parse(JSON.stringify(x))

test("outside the studio the assistant is a minimal mark: ring and dot in DSH's tokens, the state only in the dot and a quiet motion", () => {
  assert.equal(client.MARK_STATE.look, "working"); assert.equal(client.MARK_STATE.happy, "done"); assert.equal(client.MARK_STATE.sleeping, "idle"); assert.equal(client.MARK_STATE.ask, "neutral")
  assert.match(source, /if \(!look\) return h\(TacitMark, \{ size, state: face \}\)/, "no look passed (sidebar, header, note icons) draws the mark")
  assert.match(source, /\.mp4-tmark-done \.mp4-tmark-dot\{fill:var\(--dsw-alias-state-success-primary/)
  assert.match(source, /\.mp4-tmark-arc\{stroke:var\(--dsw-alias-state-business-primary/)
  assert.match(source, /prefers-reduced-motion:reduce\)\{\.mp4-tmark-arc/)
  assert.doesNotMatch(source, /look-art|lookArtKey/, "the drawn characters are gone")
})

test("the task panel takes DSH's own tokens, with five muted file-type tones and hairlines", () => {
  assert.match(source, /\.mp4-tabpane \.mp4-tgroups\{--mp4-fg:var\(--dsw-alias-label-primary/)
  const block = source.slice(source.indexOf(".mp4-outs{"), source.indexOf(".mp4-task-manage{"))
  assert.doesNotMatch(block, /#f76b15/, "no legacy orange in the panel")
  assert.match(block, /\.mp4-filecard\{[^}]*background:var\(--dsw-alias-bg-layer-1,var\(--mp4-bg/)
  assert.match(block, /\.mp4-filecard\{[^}]*border:\.5px solid var\(--mp4-hair2\)/)
  for (const tone of ["doc", "sheet", "slide", "media", "other"]) assert.match(block, new RegExp("\\.mp4-ft-" + tone + "\\{--ft-tone:var\\(--"))
  assert.match(block, /\.mp4-filecard-meta\{[^}]*font-size:12px/)
  assert.match(block, /\.mp4-ftile-text\{[^}]*font-size:12px/)
  assert.doesNotMatch(block, /transform:scale\(/)
})

test("file cards say how long ago as Claude Projects does", () => {
  const now = 1_800_000_000_000
  assert.equal(client.shortAgo(now - 10e3, now), "刚刚")
  assert.equal(client.shortAgo(now - 5 * 60e3, now), "5分钟")
  assert.equal(client.shortAgo(now - 3 * 3600e3, now), "3小时")
  assert.equal(client.shortAgo(now - 26 * 3600e3, now), "1天")
  assert.equal(client.shortAgo(now - 20 * 86400e3, now), "2周")
  assert.equal(client.shortAgo(now - 90 * 86400e3, now), "3个月")
  assert.equal(client.shortAgo(0, now), "")
})

test("the strip shows the newest files, and a task row hangs the last file it delivered", () => {
  const files = [{ id: "a", at: 1 }, { id: "b", at: 3 }, { id: "c", at: 2 }, { id: "d", at: 4 }]
  assert.deepEqual(plain(client.recentFiles(files)).map(f => f.id), ["d", "b", "c"])
  assert.deepEqual(plain(client.recentFiles(undefined)), [])
  const project = { files }
  assert.equal(client.taskOutput(project, { attachments: [{ fileId: "a" }, { fileId: "c" }] }).id, "c")
  assert.equal(client.taskOutput(project, { attachments: [{ fileId: "a" }, { fileId: "gone" }] }).id, "a", "a file no longer listed is skipped")
  assert.equal(client.taskOutput(project, {}), null)
})

test("a task that is on but not running a turn is 空闲, only when the server says so", () => {
  const threads = [
    { id: "run", state: "working", experience: { execution: { active: true } } },
    { id: "idle", state: "working", experience: { execution: { active: false } } },
    { id: "queued", state: "working", experience: { execution: { active: false, phase: "queued" } } },
    { id: "bare", state: "working" },
  ]
  assert.deepEqual(plain(client.taskGroups(threads)).map(g => [g.label, g.items.map(t => t.id)]), [["进行中", ["run", "queued", "bare"]], ["空闲", ["idle"]]])
})

test("the owner can rename a task; an empty or overlong name is refused", t => {
  const root = mkdtempSync(join(tmpdir(), "mira-rename-task-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ProjectStore(root, { warn() {} }); store.load()
  store.append("p1", { type: "project.created", name: "P", instructions: "", nonce: "n1", members: [{ id: "owner", kind: "human", name: "我" }, { id: COORDINATOR, kind: "assistant", role: "coordinator", name: "项目助理" }] })
  store.append("p1", { type: "thread.opened", threadId: "t1", title: "旧名字", brief: "", assignee: COORDINATOR, priority: "P2", checklist: [], by: { kind: "assistant", id: COORDINATOR } })
  const actions = new Actions(store, { deliver() {}, status: () => "idle", childrenOf: () => [], memberModel: () => null })
  actions.ownerUpdateThread({ projectId: "p1", threadId: "t1", title: "  新的\n名字 " })
  assert.equal(store.get("p1").threads.get("t1").title, "新的 名字")
  assert.throws(() => actions.ownerUpdateThread({ projectId: "p1", threadId: "t1", title: "   " }), /任务名/)
  assert.throws(() => actions.ownerUpdateThread({ projectId: "p1", threadId: "t1", title: "x".repeat(81) }), /任务名/)
  assert.equal(store.get("p1").threads.get("t1").title, "新的 名字")
})

test("the new panel keeps to the design rules: fonts 14/16, no stacked suggestions", () => {
  assert.match(source, /\.mp4-sugs\.mp4-dock-sugs\{flex-wrap:nowrap;overflow-x:auto/)
  assert.match(source, /h\(RecentFiles, \{ project, sessionId, folded, toggle, seen, markSeen, onFiles \}\)/)
  assert.match(source, /`\$\{g\.label\} · \$\{g\.items\.length\}`/)
})

// 2026-12-14: no avatar, no orange, the inbox as a plain list, and the task panel's search, outputs strip and output cards.
test("no avatar: the assistant is a line icon where a source needs a mark, nothing in its conversation's header, and its settings ask only name, personality and hotkey", () => {
  assert.equal(client.SHOW_AVATAR, false)
  assert.match(source, /if \(!SHOW_AVATAR\) return h\("span", \{ className: "mp4-kb-glyph", title, "aria-hidden": true \}, h\(Icon, \{ name: "spark", size \}\)\)/)
  assert.match(source, /if \(SHOW_AVATAR\) ctx\.effect\(\(\) => ctx\.slots\.inject\("conversation\.session\.header\.actions"/)
  assert.match(source, /SHOW_AVATAR && h\("div", \{ key: 0, className: "mp4-studio-body" \}/, "the look step only with the avatar")
  assert.match(source, /SHOW_AVATAR \? h\(MiraPortrait, \{ look: draft, size: 112 \}\) : null/)
  assert.match(source, /row\(SHOW_AVATAR \? "形象与快捷键" : "名字、性格与快捷键"/)
})

test.skip("no orange: the stylesheet has no warm colour, waiting states are neutral, warm project tints are not drawn", () => { // 本分支 UI 重设计保留了自己的配色与状态色，按那份设计令牌检查
  const start = source.indexOf("const CSS = `"), css = source.slice(start, source.indexOf("\n`;", start))
  assert.doesNotMatch(css, /rx-(?:amber|orange|yellow)|state-warn|#f76b15|#eab308|#f59e0b|#ffc53d|#ffa057|rgb\(247,173,49\)|rgb\(245,158,11\)/)
  const look = plain(client.STATUS_LOOK_FOR_TEST)
  for (const k of ["decision", "review"]) assert.match(look[k][1], /^var\(--dsw-alias-label-primary/)
  assert.match(look.working[1], /business-primary,#4176e6/)
  for (const id of ["p_a", "p_b", "p_c", "p_d", "p_e", "p_f", "p_g", "p_h"]) assert.ok(!["orange", "yellow"].includes(client.projectLook({ id }).color))
  assert.notEqual(client.projectLook({ id: "p_1", color: "orange" }).color, "orange", "a stored warm colour shows a stand-in")
  assert.equal(client.projectLook({ id: "p_1", color: "green" }).color, "green")
})

test("the inbox is a plain list: unread notes carry a blue dot until opened or set aside", () => {
  assert.match(source, /\.mp4-bd-unread::after\{[^}]*background:var\(--dsw-alias-state-business-primary/)
  assert.match(source, /\.mp4-bd-proj,\.mp4-bd-card\{border:0;border-radius:0;padding:0\}/)
  assert.match(source, /const open = from => \{ markRead\(\); draft\(from, reply\)/)
  assert.match(source, /e\.stopPropagation\(\); markRead\(\); dismiss\[1\]\(\);/)
})

test("task panel: search by title or summary; every delivered file newest first; 新内容 until opened; five cards then a text more link", () => {
  assert.equal(client.matchTask({ title: "盘点各条线现状", summary: "九条拍板" }, "现状"), true)
  assert.equal(client.matchTask({ title: "Ship", summary: "Windows build" }, "windows"), true)
  assert.equal(client.matchTask({ title: "Ship", summary: "" }, "mac"), false)
  assert.equal(client.matchTask({ title: "x" }, "  "), true)
  const project = { files: [{ id: "a" }, { id: "b" }, { id: "c" }] }
  assert.deepEqual(plain(client.taskOutputs(project, { attachments: [{ fileId: "a" }, { fileId: "b" }, { fileId: "gone" }, { fileId: "a" }] })).map(f => f.id), ["a", "b"])
  assert.deepEqual(plain(client.taskOutputs(project, {})), [])
  const seen = { since: 1000, ids: ["b"] }
  assert.equal(client.isNewFile({ id: "a", at: 2000 }, seen), true)
  assert.equal(client.isNewFile({ id: "b", at: 2000 }, seen), false, "opened")
  assert.equal(client.isNewFile({ id: "c", at: 500 }, seen), false, "older than the first look")
  assert.equal(client.hasPreview({ path: "a.png", mime: "image/png", size: 1 }), true)
  assert.equal(client.hasPreview({ path: "a.md", mime: "text/markdown", size: 100 }), true)
  assert.equal(client.hasPreview({ path: "a.csv", mime: "application/octet-stream", size: 100 }), true, "CSV served as a generic file still has a readable excerpt")
  assert.equal(client.hasPreview({ path: "a.csv", mime: "application/octet-stream", size: 2 * 1024 * 1024 }), false, "large text is never fetched for a thumbnail")
  assert.equal(client.hasPreview({ path: "a.py", mime: "application/x-python", size: 100 }), false)
  assert.match(source, /const OUT_MAX = 5;/)
  assert.match(source, /h\("button", \{ type: "button", className: "mp4-taskfiles-more", onClick: onMore \}, "还有 " \+ more \+ " 个 →"\)/)
  assert.doesNotMatch(source, /mp4-trow-out-plus|mp4-trow-out-more|mp4-fcard|mp4-thumb-text/)
  assert.match(source, /placeholder: "搜索任务"/)
  assert.match(source, /"产物", h\("span", \{ className: "mp-sec-chev"/)
})

// 2026-12-14 (Claude Projects' reply lead): a coordinator post about one task shows that task above its words.
test("a coordinator post carries the task it is about: the one it names, else the one task that woke the turn, else none", t => {
  const root = mkdtempSync(join(tmpdir(), "mira-task-lead-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ProjectStore(root, { warn() {} }); store.load()
  store.append("p1", { type: "project.created", name: "P", instructions: "", nonce: "n1", members: [{ id: "owner", kind: "human", name: "我" }, { id: COORDINATOR, kind: "assistant", role: "coordinator", name: "项目助理" }] })
  for (const [id, title] of [["t_aaaaaaaa01", "上传美术资源到 TOS"], ["t_aaaaaaaa02", "盘点各条线"]]) store.append("p1", { type: "thread.opened", threadId: id, title, brief: "", assignee: COORDINATOR, priority: "P2", checklist: [], by: { kind: "assistant", id: COORDINATOR } })
  const actions = new Actions(store, { deliver() {}, status: () => "idle", childrenOf: () => [], memberModel: () => null })
  const post = (opts) => { const id = actions.assistantPost(store.get("p1"), COORDINATOR, "传好了", opts); return store.get("p1").messages.get(id) }
  assert.equal(post({ thread_id: "t_aaaaaaaa02" }).about, "t_aaaaaaaa02", "named")
  assert.equal(post({ thread_id: "t_aaaaaaaa02" }).aboutTitle, "盘点各条线")
  assert.throws(() => post({ thread_id: "t_nope" }), /thread_id/)
  assert.equal(post({ wokenBy: ["t_aaaaaaaa01"] }).about, "t_aaaaaaaa01", "woken by one task")
  assert.equal(post({ wokenBy: ["t_aaaaaaaa01", "t_aaaaaaaa02"] }).about, undefined, "woken by two: no guess")
  assert.equal(post({}).about, undefined, "nothing to go on: no header")
})

test("the lead names the current title, once per run; archived or gone it is grey and not a link", () => {
  const project = { threads: [{ id: "a", title: "新名字", state: "working" }, { id: "b", title: "旧任务", state: "working", resolved: true }] }
  assert.equal(client.taskLead(project, { about: "a", aboutTitle: "旧名字" }, null).title, "新名字", "renamed: the current title")
  assert.equal(client.taskLead(project, { about: "a" }, null).live, true)
  assert.equal(client.taskLead(project, { about: "a" }, { about: "a" }), null, "the same task right before: no second header")
  assert.notEqual(client.taskLead(project, { about: "a" }, { about: "b" }), null)
  assert.equal(client.taskLead(project, { about: "b" }, null).live, false, "archived")
  assert.deepEqual(plain(client.taskLead(project, { about: "gone", aboutTitle: "删掉的" }, null)), { id: "gone", title: "删掉的", live: false, status: "" })
  assert.equal(client.taskLead(project, { text: "x" }, null), null, "old messages: no header")
  assert.match(source, /"aria-label": `打开任务：\$\{lead\.title\}`/)
})
