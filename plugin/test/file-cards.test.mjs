import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import { setTimeout as wait } from "node:timers/promises"

let client
const source = readFileSync(new URL("../lib/client.js", import.meta.url), "utf8")
runInNewContext(source, { window: { __ModuleLoader__: { load(definition) { client = definition.factory(() => ({})) } } } })
function loadClient(globals = {}) {
  let api
  runInNewContext(source, { window: { __ModuleLoader__: { load(definition) { api = definition.factory(() => ({})) } } }, ...globals })
  return api
}

test("file cards classify images, sheets, slides, documents and other files into five tones with explicit extensions", () => {
  const info = file => JSON.parse(JSON.stringify(client.fileTypeInfo(file)))
  assert.deepEqual(info({ path: "docs/plan.md", mime: "text/markdown" }), { tone: "doc", icon: "note", label: "文档", ext: "MD", typeName: "MD 文档" })
  assert.equal(info({ path: "report.pdf", mime: "application/pdf" }).tone, "doc")
  assert.equal(info({ path: "data/orders.csv", mime: "application/octet-stream" }).tone, "sheet", "CSV arrives with a generic MIME")
  assert.equal(info({ path: "data/orders.csv", mime: "application/octet-stream" }).ext, "CSV")
  assert.equal(info({ path: "sheet.xlsx", mime: "application/octet-stream" }).tone, "sheet")
  assert.equal(info({ path: "deck.pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation" }).tone, "slide")
  assert.equal(info({ path: "pictures/cover.png", mime: "image/png" }).tone, "media")
  assert.equal(info({ path: "pictures/cover.png", mime: "image/png" }).icon, "image")
  assert.equal(info({ path: "clips/demo.mp4", mime: "video/mp4" }).icon, "video")
  assert.equal(info({ path: "voice/note.m4a", mime: "audio/mp4" }).tone, "media")
  assert.equal(info({ path: "archive.zip", mime: "application/zip" }).tone, "other")
  assert.equal(info({ path: "archive.zip", mime: "application/zip" }).ext, "ZIP")
  assert.equal(info({ path: "photo.JPEG", mime: "image/jpeg" }).ext, "JPG")
  assert.equal(info({ path: "README", mime: "" }).ext, "")
  assert.equal(client.hasPreview({ path: "report.html", mime: "text/html", size: 100 }), false, "HTML source is not a readable text excerpt")
  assert.equal(client.hasPreview({ path: "app.js", mime: "text/javascript", size: 100 }), false, "code source stays behind its type icon")
  assert.equal(client.hasPreview({ path: "app.log", mime: "application/octet-stream", size: 100 }), true)
  assert.equal(client.hasPreview({ path: "notes.txt", mime: "text/plain", size: 600 * 1024 }), false, "keep the 512KB excerpt budget")
  assert.equal(info({ path: "events.jsonl", mime: "application/octet-stream" }).ext, "JSONL", "five-letter extension is not cut to JSON")
  assert.equal(info({ path: "page.xhtml", mime: "application/xhtml+xml" }).ext, "XHTML")
  assert.equal(client.hasPreview({ path: "app.ts", mime: "text/plain", size: 100 }), false, "the files table maps .ts to text/plain; it is still source code")
  assert.equal(client.hasPreview({ path: "tool.py", mime: "text/plain", size: 100 }), false)
  assert.equal(client.hasPreview({ path: "README", mime: "text/plain", size: 100 }), true, "plain text with no extension stays readable")
  assert.equal(client.hasPreview({ path: "data.csv", mime: "text/csv", size: 100 }), true)
  assert.equal(client.hasPreview({ path: "blob.md", mime: "text/markdown" }), false, "missing size is unknown, not zero")
  assert.equal(client.hasPreview({ path: "blob.md", mime: "text/markdown", size: null }), false, "null size is unknown, not zero")
  assert.equal(client.hasPreview({ path: "blob.md", mime: "text/markdown", size: -1 }), false)
  assert.equal(client.hasPreview({ path: "blob.md", mime: "text/markdown", size: "100" }), false)
})

test("file metadata keeps type, size and time as separate runs, and omits unknown values", () => {
  const now = Date.now()
  const plain = value => JSON.parse(JSON.stringify(value))
  assert.deepEqual(plain(client.fileMetaItems({ path: "data/orders.xlsx", mime: "", size: 1536, at: now })), ["XLSX 表格", "2 KB", "刚刚"])
  assert.deepEqual(plain(client.fileMetaItems({ path: "archive.zip", mime: "" })), ["ZIP 文件"])
  assert.deepEqual(plain(client.fileMetaItems({ path: "notes.txt", mime: "text/plain", size: 4, at: now - 3 * 3600e3 })), ["TXT 文档", "4 B", "3小时"])
})

test("text excerpts are real, readable first lines with markdown noise removed and a hard three-line cap", () => {
  const raw = "\n# 标题\n\n- **重点** 内容 [链接](https://example.test)\n第二行\n> 第三行\n第四行不会出现\n"
  assert.equal(client.excerptOf(raw), "标题\n重点 内容 链接\n第二行")
  assert.equal(client.excerptOf("  \n\n"), "")
  assert.equal(client.excerptOf("x".repeat(500)).length, 180)
})

test("the two task-list file areas share one compact card: six products, five attachments, then real text links", () => {
  assert.match(source, /const RECENT_MAX = 6;/)
  assert.match(source, /const OUT_MAX = 5;/)
  assert.match(source, /function FileCard\(\{ project, file, onOpen, isNew = false, role \}\)/)
  assert.equal((source.match(/h\(FileCard, \{ key: f\.id, role: "listitem", project, file: f, isNew: isNewFile\(f, seen\), onOpen: \(\) => (?:open|openFile)\(f\) \}\)/g) || []).length, 2)
  assert.match(source, /@container \(max-width:679px\)\{\.mp4-filegrid\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}\}/)
  assert.match(source, /@container \(max-width:455px\)\{\.mp4-filegrid\{grid-template-columns:1fr\}\}/)
  assert.match(source, /className: "mp4-filegrid mp4-product-grid", role: "list"/)
  assert.match(source, /className: "mp4-filegrid mp4-task-grid", role: "list"/)
  assert.match(source, /const allFiles = onFiles \|\| \(sessionId \? \(\) => revealTabs\(sessionId, \["mira-projects-project-files"\]\) : null\);/, "inside a conversation open DSH's files tab; the standalone project view supplies its own in-page tab")
  assert.match(source, /className: "mp4-outs-more", onClick: \(\) => allFiles\(\) \}, "查看全部 " \+ all\.length \+ " 个 →"/)
  assert.match(source, /h\(ProjectTasks, \{ project, onOpen: openThread, activeId: peek, onFiles: \(\) => \{ tabs\.open\("files"\); setPanelOpen\(true\); \} \}\)/, "the standalone project view wires 查看全部 instead of hiding it without a sessionId")
  assert.match(source, /all\.length > files\.length \? h\("button", \{ type: "button", className: "mp4-outs-more"/)
  assert.match(source, /className: "mp4-taskfiles-more", onClick: onMore \}, "还有 " \+ more \+ " 个 →"/)
  assert.doesNotMatch(source, /mp4-trow-out-plus|mp4-trow-out-more|mp4-fcard|mp4-thumb-text|mp4-fcard-all/)
  assert.doesNotMatch(source, /\d+ 个假文件/, "just a sanity guard against placeholder cards")
})

test("a compact card separates its one open button from sibling quick actions and never nests buttons", () => {
  const card = source.slice(source.indexOf("function FileCard("), source.indexOf("const RECENT_MAX = 6;"))
  assert.match(card, /h\("div", \{ className: "mp4-filecard mp4-ft-" \+ info\.tone, role \},/)
  assert.match(card, /h\("button", \{ type: "button", className: "mp4-filecard-main"/)
  assert.match(card, /h\("span", \{ className: "mp4-filecard-actions" \},/)
  assert.match(card, /className: "mp4-filecard-act", title: "预览"/)
  assert.match(card, /canReveal \? h\("button", \{ type: "button", className: "mp4-filecard-act", title: "打开所在文件夹"/)
  assert.match(card, /className: "mp4-filecard-act", href: fileURL\(project\.id, file\.id\), download: true, title: "下载"/)
  assert.match(card, /const canReveal = useSnapshot\(\)\.canReveal === true;/)
  assert.match(card, /act\("revealFile", \{ projectId: project\.id, threadId: file\.by\?\.threadId \?\? null, fileId: file\.id, revision: file\.revision \}\)/)
  assert.match(card, /这一版不在工作区里，已打开它所在的文件夹/)
  assert.match(card, /if \(spot\?\.kind === "folder"\)/, "an unexpected reply must not surface an English TypeError in the card")
  const mainAt = card.indexOf("mp4-filecard-main"), actionsAt = card.indexOf("mp4-filecard-actions")
  assert.ok(mainAt >= 0 && actionsAt > mainAt, "actions are siblings rendered after the main button")
})

test("thumbnails load real images or deferred text excerpts and fall back to a type icon, never a scaled-down screenshot", () => {
  const thumb = source.slice(source.indexOf("function FileThumb("), source.indexOf("function FileCard("))
  assert.match(thumb, /isImagePath\(file\.path, file\.mime\)/)
  assert.match(thumb, /IntersectionObserver/)
  assert.match(thumb, /rootMargin: "120px"/)
  assert.match(thumb, /loading: "lazy", onError: \(\) => setBroken\(true\)/)
  assert.match(thumb, /readable && text \? h\("span", \{ className: "mp4-ftile-text" \}, text\)/)
  assert.match(thumb, /h\("span", \{ className: "mp4-ftile-ext" \}, info\.ext \|\| info\.label\)/)
  assert.match(source, /new AbortController\(\)/)
  assert.match(source, /setTimeout\(\(\) => ctl\.abort\(\), 8000\)/)
  assert.match(source, /if \(thumbText\.size > 500\) thumbText\.delete\(thumbText\.keys\(\)\.next\(\)\.value\)/)
  assert.match(source, /\.mp4-ftile-text\{[^}]*font-size:12px/)
  assert.match(source, /\.mp4-ftile-text\{[^}]*overflow:hidden/)
  assert.match(source, /\.mp4-ftile\{[^}]*width:44px;height:44px/)
  assert.ok(source.includes("background:color-mix(in srgb,var(--ft-tone) 11%,transparent)"))
  assert.ok(source.includes("color:color-mix(in srgb,var(--ft-tone) 55%,var(--mp4-fg"))
})

test("project files page and the task delivery panel keep their full row and actions while using the same thumbnail", () => {
  const delivered = source.slice(source.indexOf("function DeliveredFile("), source.indexOf("function handoffNote("))
  assert.match(delivered, /h\(FileThumb, \{ project, file \}\),/)
  assert.doesNotMatch(delivered, /h\(Icon, \{ name: "note", size: 16 \}\),/)
  assert.match(delivered, /className: "mp4-dfile-main"/)
  assert.match(delivered, /\|\| isTextPreview\(file\);/, "a CSV that shows an excerpt can also be opened and previewed")
  assert.match(delivered, /className: "mp4-dfile-dl", title: "打开所在文件夹"/)
  assert.match(delivered, /className: "mp4-dfile-dl", href: fileURL\(project\.id, file\.id\), download: true, title: "下载"/)
  assert.match(source, /\.mp4-dfile-main>\.mp4-ftile\{flex:none\}/)
})

test("quick actions appear on hover or keyboard focus, with a non-hover touch fallback and reduced-motion respect", () => {
  assert.match(source, /\.mp4-filecard:hover \.mp4-filecard-actions,\.mp4-filecard:focus-within \.mp4-filecard-actions\{opacity:1;pointer-events:auto;transform:none\}/)
  assert.match(source, /@media \(hover:none\),\(pointer:coarse\)\{/)
  assert.match(source, /@media \(hover:none\),\(pointer:coarse\)\{[\s\S]*?\.mp4-filecard-actions\{position:static;opacity:1;pointer-events:auto;transform:none/)
  assert.match(source, /@media \(prefers-reduced-motion:reduce\)\{[\s\S]*?\.mp4-filecard-actions\{transform:none\}/)
})

test("thumbnail text reads are shared per project and revision, cached, and never leak across projects", async () => {
  const calls = []
  let release = null
  const raw = "# 标题\n\n第一行正文\n第二行正文\n第三行正文\n第四行不应出现"
  const api = loadClient({
    URLSearchParams,
    fetch: url => {
      calls.push(String(url))
      if (calls.length === 1) return new Promise(resolve => { release = () => resolve({ ok: true, text: async () => raw }) })
      return Promise.resolve({ ok: true, text: async () => "另一个项目的文本\n第二行" })
    },
  })
  const file = { id: "f1", revision: 2, path: "docs/a.md", mime: "text/markdown", size: 100 }
  const first = api.thumbFor("p1", file), second = api.thumbFor("p1", { ...file })
  assert.equal(calls.length, 1, "a pending read is shared")
  assert.match(calls[0], /projectId=p1/, "the request names the owning project")
  assert.match(calls[0], /revision=2/, "the request pins the revision the card shows")
  release()
  assert.equal(await first, "标题\n第一行正文\n第二行正文")
  assert.equal(await second, "标题\n第一行正文\n第二行正文")
  assert.equal(await api.thumbFor("p1", file), "标题\n第一行正文\n第二行正文")
  assert.equal(calls.length, 1, "a finished read is cached")
  assert.equal(await api.thumbFor("p2", { ...file }), "另一个项目的文本\n第二行", "another project never reuses this text")
  assert.equal(calls.length, 2)
  assert.equal(await api.thumbFor("p1", { ...file, revision: 3 }), "另一个项目的文本\n第二行", "a new revision is read again")
  assert.equal(calls.length, 3)
})

test("a failed or timed-out text read resolves empty so the card falls back to its type icon", async () => {
  let calls = 0, aborted = false, delays = []
  const api = loadClient({
    URLSearchParams, AbortController,
    fetch: (url, opts) => {
      calls += 1
      if (calls === 1) return Promise.resolve({ ok: false, text: async () => { throw Error("must not read a failed response") } })
      return new Promise((resolve, reject) => opts.signal.addEventListener("abort", () => { aborted = true; reject(Object.assign(new Error("The operation was aborted"), { name: "AbortError" })) }))
    },
    setTimeout: (fn, ms) => { delays.push(ms); return setImmediate(fn) },
    clearTimeout: timer => clearImmediate(timer),
  })
  const file = { id: "f1", revision: 1, path: "notes.md", mime: "text/markdown", size: 100 }
  assert.equal(await api.thumbFor("p1", file), "", "HTTP failure shows a type icon")
  assert.equal(calls, 1)
  const slow = { ...file, id: "f2" }
  const value = await Promise.race([api.thumbFor("p1", slow), wait(500).then(() => "STILL_PENDING")])
  assert.equal(value, "", "timeout resolves empty instead of hanging the card")
  assert.equal(aborted, true, "the timeout aborts the slow request")
  assert.deepEqual(delays, [8000, 8000], "the excerpt request is bounded to 8 seconds")
  assert.equal(calls, 2)
  assert.equal(await api.thumbFor("p1", slow), "", "a failed read stays silent")
  assert.equal(calls, 2, "and is not repeated on every render")
})
