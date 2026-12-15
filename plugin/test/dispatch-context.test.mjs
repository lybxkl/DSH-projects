import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ProjectStore, COORDINATOR, workerKey } from '../lib/store.js'
import { Actions } from '../lib/actions.js'
import { messageMedia } from '../lib/materials.js'
import { createTools } from '../lib/tools.js'

const sha = ch => 'sha256:' + ch.repeat(64)
const IMAGE_A = { type: 'image', attachment: { attachmentId: sha('a'), mediaType: 'image/png', bytes: 2048, width: 64, height: 32, name: 'dept-shot.png' } }
const IMAGE_B = { type: 'image', attachment: { attachmentId: sha('b'), mediaType: 'image/png', bytes: 4096, width: 128, height: 64, name: 'other-shot.png' } }

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'mira-context-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ProjectStore(root, { warn() {} })
  store.load()
  const claimed = new Map()
  let turn = 0
  const driver = {
    deliver() {}, status: () => 'idle', childrenOf: () => [], memberModel: () => null, turnOf: () => undefined,
    currentOwnerMessage: id => claimed.get(id) ?? null,
    async modelCatalog() { return { groups: [] } },
  }
  const actions = new Actions(store, driver)
  const { projectId } = actions.createProject({ name: '上下文材料' })
  store.append(projectId, { type: 'session.bound', key: COORDINATOR, sessionId: 'coord', node: 'local', assignee: 'coordinator', generation: 1 })
  const project = store.get(projectId)
  const native = (text, blocks = []) => {
    const nativeId = 'native-' + (++turn)
    const media = messageMedia({ content: blocks })
    const { messageId } = actions.mirrorNativeChat({ projectId, text, nativeId, media })
    return { nativeId, messageId }
  }
  const claim = (agentId, message) => {
    claimed.set(agentId, { projectId, messageId: message.nativeId })
    return message
  }
  const open = (args, agentId = 'coord') => actions.openThread(project, args, { agentId })
  return { root, store, driver, actions, projectId, project, native, claim, open }
}

function reload(f) {
  const again = new ProjectStore(f.root, { warn() {} })
  again.load()
  return again.get(f.projectId)
}

test('a text-only follow-up after an earlier native screenshot carries that screenshot into the new task', t => {
  const f = fixture(t)
  f.native('能出这种数据吗', [IMAGE_A])
  f.actions.mirrorAssistantText({ projectId: f.projectId, text: '能。dept_chain 最后一段就是所属部门。' })
  const follow = f.claim('coord', f.native('部门出单排名、部门销售单、部门销售台那些需要换成这种'))
  assert.equal(f.project.messages.get(follow.messageId).media, undefined, 'the follow-up itself is text-only')
  const res = f.open({ title: '改部门维度显示为所属部门', brief: '把部门出单排名等指标里的部门名换成截图里的所属部门写法', note: '先核对 dept_chain 和截图里所属部门的对应关系', cite_message_ids: ['latest'] })
  assert.deepEqual([res.cited, res.materials, res.context], [1, 1, 1])
  const thread = f.project.threads.get(res.threadId)
  assert.deepEqual(thread.cited.map(c => c.id), [follow.messageId])
  assert.deepEqual(thread.cited.map(c => c.text), ['部门出单排名、部门销售单、部门销售台那些需要换成这种'])
  assert.deepEqual(thread.materials.map(m => [m.kind, m.name, m.width, m.height]), [['image', 'dept-shot.png', 64, 32]])
  assert.equal(thread.materials[0].attachmentId, sha('a'))
  const opened = f.project.events.findLast(e => e.type === 'thread.opened' && e.threadId === res.threadId)
  assert.deepEqual(opened.materials, thread.materials)
  const again = reload(f)
  assert.deepEqual(again.threads.get(res.threadId).materials, thread.materials)
  assert.deepEqual(again.threads.get(res.threadId).cited, thread.cited)
})

test('omitting citations uses the same latest context; explicit citations keep exact intent', t => {
  const f = fixture(t)
  f.native('第一张截图', [IMAGE_A])
  f.claim('coord', f.native('就用刚才那张图做'))
  const auto = f.open({ title: '按图做', brief: '照图改' })
  assert.deepEqual([auto.cited, auto.materials, auto.context], [1, 1, 1])
  const second = f.open({ title: '再做一件', brief: '还是照图改' })
  assert.deepEqual([second.cited, second.materials, second.context], [1, 1, 1], 'a second task opened in the same turn still sees the same context')
  const explicitEmpty = f.open({ title: '另一件', brief: '与刚才无关', cite_message_ids: [] })
  assert.deepEqual([explicitEmpty.cited, explicitEmpty.materials, explicitEmpty.context], [0, 0, 0])
  assert.equal(f.project.threads.get(explicitEmpty.threadId).materials.length, 0)
  const old = f.project.events.find(e => e.type === 'message.posted' && e.text === '第一张截图').messageId
  const onlyOld = f.open({ title: '旧图', brief: '只用那张旧图', cite_message_ids: [old] })
  assert.deepEqual([onlyOld.cited, onlyOld.materials, onlyOld.context], [1, 1, 0])
  assert.deepEqual(f.project.threads.get(onlyOld.threadId).cited.map(c => c.text), ['第一张截图'])
})

test('messages queued after the current turn are not context for its task', t => {
  const f = fixture(t)
  f.native('之前的界面截图', [IMAGE_A])
  const current = f.claim('coord', f.native('把所属部门显示名改一下'))
  f.native('B 排队的新截图，不能带进这一单', [IMAGE_B])
  const res = f.open({ title: '改所属部门', brief: '只改显示名', cite_message_ids: ['latest'] })
  assert.deepEqual([res.cited, res.materials, res.context], [1, 1, 1])
  const thread = f.project.threads.get(res.threadId)
  assert.deepEqual(thread.cited.map(c => c.id), [current.messageId])
  assert.deepEqual(thread.materials.map(m => m.name), ['dept-shot.png'])
})

test('materials already handed to an earlier task stay out of unrelated new tasks but are recalled when the wording points back', t => {
  const f = fixture(t)
  f.claim('coord', f.native('这是旧截图', [IMAGE_A]))
  const first = f.open({ title: '先做一版', brief: '按这张图先做', cite_message_ids: ['latest'] })
  assert.deepEqual([first.cited, first.materials, first.context], [1, 1, 0])
  f.claim('coord', f.native('再开一个和图片无关的任务'))
  const second = f.open({ title: '整理接口说明', brief: '只整理文字说明', cite_message_ids: ['latest'] })
  assert.deepEqual([second.cited, second.materials, second.context], [1, 0, 0])
  assert.equal(f.project.threads.get(second.threadId).materials.length, 0)
  f.claim('coord', f.native('再照着之前那张截图做一项'))
  const third = f.open({ title: '再做一项', brief: '按之前那张截图里的所属部门列改', cite_message_ids: ['latest'] })
  assert.deepEqual([third.cited, third.materials, third.context], [1, 1, 1])
  assert.deepEqual(f.project.threads.get(third.threadId).materials.map(m => m.name), ['dept-shot.png'])
  assert.deepEqual(f.project.threads.get(third.threadId).cited.map(c => c.id), [f.project.events.findLast(e => e.type === 'message.posted' && e.threadId === null && e.author?.kind === 'human').messageId])
})

test('context takes at most the eight most recent owner attachment messages, newest first', t => {
  const f = fixture(t)
  for (let i = 1; i <= 10; i++) {
    const id = 'sha256:' + i.toString(16).padStart(2, '0').repeat(32)
    f.native('图 ' + i, [{ type: 'image', attachment: { attachmentId: id, mediaType: 'image/png', bytes: 1024 + i, width: 64, height: 32, name: 'shot-' + i + '.png' } }])
  }
  f.claim('coord', f.native('把最近这些图整理一下'))
  const res = f.open({ title: '整理最近截图', brief: '整理最近的截图', cite_message_ids: ['latest'] })
  assert.deepEqual([res.cited, res.materials, res.context], [1, 8, 8])
  assert.deepEqual(f.project.threads.get(res.threadId).materials.map(m => m.name), ['shot-10.png', 'shot-9.png', 'shot-8.png', 'shot-7.png', 'shot-6.png', 'shot-5.png', 'shot-4.png', 'shot-3.png'])
})

test('a shared file sent earlier rides as context pinned to the revision the owner attached', t => {
  const f = fixture(t)
  f.store.append(f.projectId, { type: 'file.published', fileId: 'f_1', path: 'docs/spec.md', revision: 1, sha256: 'd'.repeat(64), size: 12, mime: 'text/markdown', by: { kind: 'human', id: 'owner' } })
  f.store.append(f.projectId, { type: 'message.posted', messageId: f.store.newMessageId(), threadId: null, author: { kind: 'human', id: 'owner' }, trust: 'principal', text: '按这份文档做', mentions: [], to: [], attachments: [{ fileId: 'f_1', path: 'docs/spec.md', revision: 1 }] })
  f.store.append(f.projectId, { type: 'file.published', fileId: 'f_1', path: 'docs/spec.md', revision: 2, sha256: 'e'.repeat(64), size: 20, mime: 'text/markdown', by: { kind: 'human', id: 'owner' } })
  f.claim('coord', f.native('就用刚才那份文档里的口径'))
  const res = f.open({ title: '按文档改', brief: '按之前那份文档里的口径改接口', cite_message_ids: ['latest'] })
  assert.deepEqual([res.cited, res.materials, res.context], [1, 1, 1])
  const material = f.project.threads.get(res.threadId).materials[0]
  assert.deepEqual([material.source, material.kind, material.fileId, material.revision, material.name, material.bytes], ['shared', 'file', 'f_1', 1, 'spec.md', 12])
})

test('a coordinator text-only relay to a running task carries pending owner screenshots into that task', t => {
  const f = fixture(t)
  const first = f.open({ title: '做接口', brief: '先做接口', cite_message_ids: [] })
  f.native('界面上要改这里', [IMAGE_A])
  f.claim('coord', f.native('把刚才截图里那一列也改一下'))
  const sent = f.actions.relay(f.project, COORDINATOR, { toKey: workerKey(first.threadId), text: '用户说截图里的那一列也要改', cite_message_ids: ['latest'] }, { agentId: 'coord' })
  assert.deepEqual([sent.cited, sent.materials, sent.context], [1, 1, 1])
  const target = f.project.threads.get(first.threadId)
  assert.deepEqual(target.materials.map(m => m.name), ['dept-shot.png'])
  const relayEvent = f.project.events.findLast(e => e.type === 'relay.sent')
  assert.deepEqual(relayEvent.materials, target.materials)
})

test('a coordinator relay that points back to an old screenshot after a task already consumed it recalls that screenshot', t => {
  const f = fixture(t)
  f.claim('coord', f.native('旧截图', [IMAGE_A]))
  const first = f.open({ title: '先做一版', brief: '按这张图先做', cite_message_ids: ['latest'] })
  f.claim('coord', f.native('刚才那个界面再照着截图补一列'))
  const sent = f.actions.relay(f.project, COORDINATOR, { toKey: workerKey(first.threadId), text: '再把刚才截图里那一列补上', cite_message_ids: ['latest'] }, { agentId: 'coord' })
  assert.deepEqual([sent.cited, sent.materials, sent.context], [1, 1, 1])
  assert.equal(f.project.threads.get(first.threadId).materials.length, 1)
  assert.equal(f.project.events.findLast(e => e.type === 'relay.sent').materials[0].name, 'dept-shot.png')
})

test('a woken coordinator citing only the text follow-up by inbox id still carries the earlier pending screenshot', t => {
  const f = fixture(t)
  f.native('截图', [IMAGE_A])
  const follow = f.native('按这个截图把部门列改一下')
  // Woken turns have no native user message for this turn (currentOwnerMessage is null); the cited main-chat owner message is the anchor.
  const res = f.open({ title: '改部门列', brief: '按截图里的所属部门改部门列', cite_message_ids: [follow.messageId] })
  assert.deepEqual([res.cited, res.materials, res.context], [1, 1, 1])
  const thread = f.project.threads.get(res.threadId)
  assert.deepEqual(thread.cited.map(c => c.id), [follow.messageId])
  assert.deepEqual(thread.materials.map(m => m.name), ['dept-shot.png'])
})

test('open_thread and message_thread receipts account for context materials they brought', async t => {
  const f = fixture(t)
  const tools = createTools({ defineTool: d => d, store: f.store, driver: f.driver, actions: f.actions })
  const find = name => tools.find(tool => tool.definition.name === name).definition
  f.native('截图', [IMAGE_A])
  f.claim('coord', f.native('按截图改，先开任务'))
  const opened = await find('open_thread').execute({ title: '按图改', brief: '照截图改', cite_message_ids: ['latest'] }, { agent: { id: 'coord' } })
  assert.match(opened, /带上了 1 条用户原话和 1 份材料（其中 1 份来自此前对话里的图片或文件）/)
  const threadId = /已开任务 (t_[a-z0-9]+)/.exec(opened)[1]
  f.claim('coord', f.native('把截图里那种所属部门写法也补到另一个指标'))
  const relayed = await find('message_thread').execute({ thread_id: threadId, text: '再把刚才截图里那种写法补到另一个指标', cite_message_ids: ['latest'] }, { agent: { id: 'coord' } })
  assert.match(relayed, /带上了 1 条用户原话和 1 份材料（其中 1 份来自此前对话里的图片或文件）/)
})
