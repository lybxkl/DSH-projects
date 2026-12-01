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

test('recent conversations stay ordered and capped at five', () => {
  const snap = { projects: [{ id: 'p_1', threads: Array.from({ length: 7 }, (_, i) => ({ id: `t_${i}`, state: 'working', updatedAt: i })) }] }
  assert.deepEqual(client.recentTasks(snap).map(({ t }) => t.id), ['t_6', 't_5', 't_4', 't_3', 't_2'])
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
