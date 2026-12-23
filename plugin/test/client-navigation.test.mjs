import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

let client
runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
  window: { __ModuleLoader__: { load(definition) { client = definition.factory(() => ({})) } } },
  document: { baseURI: 'https://dsh.test/app/' },
  URL,
})

test('recent conversations hide accepted and archived tasks even before the resolved flag is written', () => {
  const snap = { projects: [{ id: 'p_1', threads: [
    { id: 'done', state: 'done', resolved: false, updatedAt: 400 },
    { id: 'resolved', state: 'working', resolved: true, updatedAt: 300 },
    { id: 'working', state: 'working', updatedAt: 200 },
    { id: 'review', state: 'review_ready', updatedAt: 100 },
  ] }] }
  assert.deepEqual(client.recentTasks(snap).map(({ t }) => t.id), ['working', 'review'])
})

test('recent conversations stay ordered, show five by default, and disclose all the rest on request', () => {
  const snap = { projects: [{ id: 'p_1', threads: Array.from({ length: 7 }, (_, i) => ({ id: `t_${i}`, state: 'working', updatedAt: i })) }] }
  assert.deepEqual(client.recentTasks(snap).map(({ t }) => t.id), ['t_6', 't_5', 't_4', 't_3', 't_2'])
  assert.deepEqual(client.recentTasks(snap, Infinity).map(({ t }) => t.id), ['t_6', 't_5', 't_4', 't_3', 't_2', 't_1', 't_0'])
  assert.deepEqual(client.recentTasks(snap, 2).map(({ t }) => t.id), ['t_6', 't_5'])
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(source, /const recentAll = recentTasks\(snap, Infinity\)/)
  assert.match(source, /const recent = recentAll\.slice\(0, 5\), olderRecent = recentAll\.slice\(5\)/)
  assert.match(source, /className: "mp-workspace-more mp-workspace-recent-more", hidden: olderRecent\.length === 0/)
  assert.match(source, /查看更多（\$\{olderRecent\.length\}）/)
  assert.match(source, /收起旧对话/)
  assert.match(source, /olderRecent\.map\(recentRow\)/)
})

const day = 24 * 60 * 60_000
const now = 30 * day
const projectsAt = ages => ages.map((age, index) => ({
  id: String(index), createdAt: day, lastConversationAt: now - age, updatedAt: now + index,
}))
const ids = rows => Array.from(rows, p => p.id)

test('the sidebar shows every project inside 72 hours and folds the rest by conversation time', () => {
  const projects = projectsAt([5 * day, 3 * day - 1, 0, 3 * day, day, 2 * day])
  const { shown, tucked } = client.sidebarProjects(projects, now)
  assert.deepEqual(ids(shown), ['2', '4', '5', '1'])
  assert.deepEqual(ids(tucked), ['3', '0'])
  assert.deepEqual(ids(projects), ['0', '1', '2', '3', '4', '5'])
})

test('the sidebar keeps at least the three most recent projects even when all are idle', () => {
  const projects = projectsAt([5 * day, 4 * day, 8 * day, 7 * day, 6 * day])
  const { shown, tucked } = client.sidebarProjects(projects, now)
  assert.deepEqual(ids(shown), ['1', '0', '4'])
  assert.deepEqual(ids(tucked), ['3', '2'])
  assert.equal(client.sidebarProjects(projects.slice(0, 2), now).shown.length, 2)
  assert.equal(client.sidebarProjects([], now).shown.length, 0)
})

test('new projects get a grace window, and time or a new user message moves rows across the divider', () => {
  const projects = projectsAt([day, day, day, 3 * day - 1, 8 * day])
  projects[4].lastConversationAt = null
  projects[4].createdAt = now
  assert.deepEqual(ids(client.sidebarProjects(projects, now).shown), ['4', '0', '1', '2', '3'])
  assert.deepEqual(ids(client.sidebarProjects(projects, now + 10 * 60_000).tucked), ['3'])
  projects[3].lastConversationAt = now + 11 * 60_000
  assert.deepEqual(ids(client.sidebarProjects(projects, now + 10 * 60_000).shown), ['3', '4', '0', '1', '2'])
  const legacy = [{ id: 'older-host', updatedAt: now }]
  assert.deepEqual(ids(client.sidebarProjects(legacy, now).shown), ['older-host'])
})

test('an idle current project stays visible without displacing the recent three or changing their order', () => {
  const projects = projectsAt([6 * day, 5 * day, 4 * day, 8 * day, 9 * day])
  const pastThreshold = now + 10 * 60_000
  const times = projects.map(p => p.lastConversationAt)
  assert.deepEqual(ids(client.sidebarProjects(projects, pastThreshold, '4').shown), ['2', '1', '0', '4'])
  assert.deepEqual(ids(client.sidebarProjects(projects, pastThreshold, '3').shown), ['2', '1', '0', '3'])
  assert.deepEqual(ids(client.sidebarProjects(projects, pastThreshold, '2').tucked), ['3', '4'])
  assert.deepEqual(ids(client.sidebarProjects(projects, pastThreshold).tucked), ['3', '4'])
  assert.deepEqual(projects.map(p => p.lastConversationAt), times)
})

test('the foldout counts unresolved waiting tasks in hidden projects only, including new delivery', () => {
  const projects = projectsAt([day, 2 * day, 3 * day, 4 * day, 5 * day])
  projects[0].threads = [{ state: 'review_ready' }]
  projects[3].threads = [{ state: 'blocked' }, { state: 'failed' }, { state: 'failed', resolved: true }]
  projects[4].threads = [{ state: 'working' }, { state: 'done' }]
  assert.equal(client.sidebarProjects(projects, now).tuckedWaiting, 2)
  projects[4].threads[0].state = 'review_ready'
  assert.equal(client.sidebarProjects(projects, now).tuckedWaiting, 3)
  assert.equal(client.sidebarProjects(projects, now, '4').tuckedWaiting, 2)
  assert.equal(client.sidebarProjects(projects, now, '3').tuckedWaiting, 1)
  assert.equal(client.sidebarProjects(projects.slice(0, 3), now).tuckedWaiting, 0)
})

test('current project follows live and old DSH conversations, tasks, and plugin fallback routes', () => {
  const projects = [{ id: 'a', chatSessionId: 'chat', chats: [{ id: 'old-chat' }], threads: [
    { sessionId: 'worker', nativeSessionIds: ['old-worker'], resolved: true },
    { sessionId: 'outside', dshSessionId: 'previous-dsh' },
  ] }, { id: 'b', chatSessionId: 'chat-b' }]
  const resolve = (...args) => {
    const result = client.sidebarProjectLocation(projects, ...args)
    return result ? [result.id, result.inTask] : null
  }
  for (const id of ['chat', 'old-chat']) assert.deepEqual(resolve(id), ['a', false])
  for (const id of ['worker', 'old-worker', 'previous-dsh']) assert.deepEqual(resolve(id), ['a', true])
  assert.deepEqual(resolve('chat-b', { projectId: 'a' }), ['b', false])
  assert.deepEqual(resolve(null, { projectId: 'a', threadId: 'outside-task' }), ['a', false])
  assert.deepEqual(resolve(null, { projectId: 'a' }), ['a', false])
  assert.equal(resolve('unrelated', { projectId: 'a' }), null)
  assert.equal(resolve(null, null), null)
})

test('the two standalone views open inside the app instead of through window.open', () => {
  assert.equal(client.pageViewURL('today'), 'https://dsh.test/app/api/mira-projects/today/view')
  assert.equal(client.pageViewURL('workers'), 'https://dsh.test/app/api/mira-projects/workers/view')
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /window\.open\(["']api\/mira-projects\/(?:today|workers)\/view/)
  assert.match(source, /h\(EmbeddedPageDialog, \{ page: dialog/)
})

test('a project row menu exposes settings, automations, files, memory, archiving and deletion', () => {
  const full = { name: '运营', files: [], chats: [
    { id: 'chat-1', generation: 1, current: false },
    { id: 'chat-2', generation: 2, current: true },
  ], threads: [
    { state: 'done', resolved: false },
    { state: 'done', resolved: true },
    { state: 'working' },
  ] }
  assert.deepEqual([...client.projectContextItems(full)].filter(item => !item.separator).map(item => item.label),
    ['打开项目', '会话历史', '项目设置', '自动任务', '共享文件', '项目记忆', '归档已完成的 1 个任务', '删除项目…'])
  const bare = { name: '新项目', threads: [{ state: 'working' }] }
  assert.deepEqual([...client.projectContextItems(bare)].filter(item => !item.separator).map(item => item.label),
    ['打开项目', '项目设置', '自动任务', '项目记忆', '删除项目…'])
  const currentOnly = { name: '新项目', chats: [{ id: 'chat-1', current: true }], threads: [{ state: 'working' }] }
  assert.equal(client.projectContextItems(currentOnly).some(item => item.id === 'history'), false)
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(source, /onContextMenu: e => openMenu\(e, p\)/)
  assert.match(source, /className: "mp4-context-menu"/)
  assert.match(source, /shell\.workspace\.openSession\(sessionId\)/)
})

test('right-panel scroll columns keep their rows whole: no compressed details, wrapped memory actions or clipped queue rows', () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(source, /\.mp4-tabpane>\*,\.mp4-panel-body>\*\{flex:0 0 auto\}/)
  assert.match(source, /\.mp4-setfold-body\{[^}]*box-sizing:border-box[^}]*max-width:100%\}/)
  assert.match(source, /\.mp4-mem-link\{[^}]*flex:none;white-space:nowrap/)
  assert.match(source, /\.mp4-queue-list>\*\{flex:none\}/)
})

test('right-panel action controls keep visible chrome outside the .mp4-frame token scope', () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  // A tab body can render outside .mp4-frame. The base control must carry its own
  // background, border and label colour instead of depending on inherited tokens.
  assert.match(source, /\.mp4-btn\{[^}]*background:var\(--dsw-alias-bg-layer-1,#fff\)[^}]*color:var\(--dsw-alias-label-primary,#202020\)/)
  assert.match(source, /\.mp4-btn\.mp4-btn-strong\{background:#2d6cdf;border-color:#2d6cdf;color:#fff\}/)
  assert.match(source, /\.mp4-tabpane \.mp4-btn\.mp4-btn-strong\{background:#2d6cdf/)
  assert.match(source, /\.mp4-pill-btn\{background:var\(--dsw-alias-bg-layer-1/)
  assert.match(source, /action: canAccept \? h\("button"[^\n]*acceptLabel/)
})

test('both navs share one footer switch that measures the real gap instead of covering the version pill', () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(source, /button\[aria-label="账号菜单"\]/)
  assert.match(source, /button\[aria-label="新版本"\]/)
  assert.match(source, /const full = hidden \? "项目视图" : "官方会话页"/)
  assert.match(source, /const target = hidden \? \(\) => shell\.showNav\?\.\(\) : \(\) => shell\.showNative\?\.\(\)/)
  assert.match(source, /name: hidden \? "back" : "panel"/)
  assert.match(source, /hover && label !== full/)
  assert.doesNotMatch(source, /className: "mp-native-sessions"/)
  assert.doesNotMatch(source, /title: "回到项目视图"/)
  assert.match(source, /background: "#20242b"/)
})
