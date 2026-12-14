import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ProjectStore, COORDINATOR, MIRA, workerKey } from '../lib/store.js'
import { Actions } from '../lib/actions.js'
import { Materials, attachmentMaterial, dedupeMaterials, findMaterial, materialId, messageMedia, projectMaterials } from '../lib/materials.js'
import { createTools } from '../lib/tools.js'
import { renderItem } from '../lib/protocol.js'
import { registerRoutes, MATERIAL_PATH } from '../lib/http.js'

const sha = ch => 'sha256:' + ch.repeat(64)
const IMAGE = { type: 'image', attachment: { attachmentId: sha('a'), mediaType: 'image/png', bytes: 2048, width: 64, height: 32, name: 'shot.png' } }
const FILE = { type: 'file', attachment: { attachmentId: sha('b'), name: 'brief.md', bytes: 5 } }

/** A project with one open task, an owner message carrying a picture and a file, and the tools wired the real way. */
function fixture(t, { workspace } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mira-materials-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ProjectStore(root, { warn() {} })
  store.load()
  const claimed = new Map()
  const llm = { inputModalities: ['image'], async resolveModelInfo() { return { inputModalities: this.inputModalities } } }
  const driver = {
    deliver() {}, status: () => 'idle', childrenOf: () => [], memberModel: () => null, turnOf: () => undefined,
    currentOwnerMessage: id => claimed.get(id) ?? null,
    async modelCatalog() { return { groups: [] } },
    ctx: { get: name => name === 'llm' ? llm : undefined },
  }
  const actions = new Actions(store, driver)
  const { projectId } = actions.createProject({ name: '材料' })
  const project = store.get(projectId)
  const { threadId } = actions.openThread(project, { title: '读材料', brief: '看完写摘要', cite_message_ids: [] })
  if (workspace) store.append(projectId, { type: 'thread.workspace.ready', threadId, workspace: { status: 'ready', cwd: workspace, branch: 'task/x', baseCommit: 'c0' } })
  const say = ({ text = '', media, attachments, thread = null, native = false, to = [] }) => store.append(projectId, {
    type: 'message.posted', messageId: store.newMessageId(), threadId: thread,
    author: { kind: 'human', id: 'owner' }, trust: 'principal', text, mentions: [], to,
    ...(native ? { native: true } : {}), ...(media?.length ? { media } : {}), ...(attachments?.length ? { attachments } : {}),
  }).messageId
  return { root, store, driver, llm, actions, projectId, project, threadId, say, claimed }
}

function attachments(service) { return service }

function materialService(f, { files } = {}) {
  return new Materials({
    store: f.store,
    files,
    attachments: attachments({
      async readImage(ref) { return { ref, data: Buffer.alloc(ref.bytes) } },
      async *readFileStream() { yield Buffer.from('hello') },
      async saveImage({ data, mediaType, name }) { return { attachmentId: sha('c'), mediaType, bytes: data.length, width: 1, height: 1, name } },
    }),
  })
}

test('a native picture and file are recorded with the owner\'s words and ride into the task that cites them', t => {
  const f = fixture(t)
  const messageId = f.say({ text: '按这张图和这份说明改', media: [attachmentMaterial(IMAGE), attachmentMaterial(FILE)] })
  const message = f.project.messages.get(messageId)
  assert.deepEqual(message.media.map(item => [item.kind, item.name, item.bytes]), [['image', 'shot.png', 2048], ['file', 'brief.md', 5]])
  const { threadId, cited: citedCount, materials: materialCount } = f.actions.openThread(f.project, { title: '按图改', brief: '改文案', cite_message_ids: [messageId] })
  assert.deepEqual([citedCount, materialCount], [1, 2], 'the caller is told what actually rode into the task')
  const thread = f.project.threads.get(threadId)
  assert.deepEqual(thread.cited.map(c => c.id), [messageId])
  assert.equal(thread.cited[0].text, '按这张图和这份说明改')
  assert.deepEqual(thread.materials.map(item => item.name), ['shot.png', 'brief.md'])
  assert.match(renderItem(f.project, f.project.events.findLast(e => e.type === 'thread.opened' && e.threadId === threadId)), /<materials>/ )
})

test('native user content yields the picture and file attachments in message order', () => {
  const media = messageMedia({ content: [{ type: 'text', text: '看图' }, IMAGE, FILE, { type: 'text', text: '完' }] })
  assert.deepEqual(media.map(item => [item.kind, item.name, item.bytes]), [['image', 'shot.png', 2048], ['file', 'brief.md', 5]])
  assert.equal(messageMedia({ content: [{ type: 'text', text: '只有字' }] }).length, 0)
  assert.equal(messageMedia({ content: [IMAGE] })[0].attachmentId, sha('a'))
})

test('an image record without a known image MIME never becomes an image block', async t => {
  const f = fixture(t)
  const materials = materialService(f)
  const image = { id: 'mat_unknown', source: 'attachment', kind: 'image', name: 'x.bin', mime: 'application/octet-stream', bytes: 4, attachmentId: sha('x'), width: 2, height: 2 }
  assert.equal(await materials.image(f.projectId, image), null)
})

test('a picture from the project session is mirrored and carried by a coordinator "latest" citation', t => {
  const f = fixture(t)
  const nativeId = 'native-picture-1'
  const media = messageMedia({ content: [IMAGE] })
  const { messageId } = f.actions.mirrorNativeChat({ projectId: f.projectId, text: '', nativeId, media })
  f.claimed.set('s1', { projectId: f.projectId, messageId: nativeId })
  const { threadId, cited, materials } = f.actions.openThread(f.project, { title: '按图改', brief: '按图改' }, { agentId: 's1' })
  assert.deepEqual([cited, materials], [1, 1])
  const thread = f.project.threads.get(threadId)
  assert.deepEqual(thread.cited.map(item => item.id), [messageId])
  assert.deepEqual(thread.materials.map(item => [item.kind, item.name]), [['image', 'shot.png']])
})

test('a picture sent without words is still a message, and its media survive', t => {
  const f = fixture(t)
  const messageId = f.say({ media: [attachmentMaterial(IMAGE)] })
  const message = f.project.messages.get(messageId)
  assert.equal(message.text, '')
  assert.equal(message.media.length, 1)
})

test('"latest" is the user message this turn started from, never one that queued up after it', t => {
  const f = fixture(t)
  const first = f.say({ text: 'A：把首页改短' })
  f.claimed.set('s1', { projectId: f.projectId, messageId: first })
  const second = f.say({ text: 'B：另外把按钮也换了' })
  const { threadId } = f.actions.openThread(f.project, { title: '改首页', brief: '改短' }, { agentId: 's1' })
  const thread = f.project.threads.get(threadId)
  assert.deepEqual(thread.cited.map(c => c.id), [first], 'B queued up mid-turn and must not be cited')
  assert.notEqual(first, second)
  // Opening a task with no citation in a turn that has no user message carries nothing and says so once asked.
  assert.throws(() => f.actions.openThread(f.project, { title: '空', brief: '空', cite_message_ids: ['latest'] }, { agentId: 's-unknown' }), /这一轮里没有用户消息/)
})

test('a frozen citation keeps the words and the material version after the message is edited and the file is republished', t => {
  const f = fixture(t)
  f.store.append(f.projectId, { type: 'file.published', fileId: 'f_1', path: 'docs/a.md', revision: 1, sha256: 'd'.repeat(64), size: 12, mime: 'text/markdown', by: { kind: 'human', id: 'owner' } })
  const messageId = f.say({ text: '按这份说明写', attachments: [{ fileId: 'f_1', path: 'docs/a.md', revision: 1 }] })
  const { threadId } = f.actions.openThread(f.project, { title: '写说明', brief: '照做', cite_message_ids: [messageId] })
  f.store.append(f.projectId, { type: 'file.published', fileId: 'f_1', path: 'docs/a.md', revision: 2, sha256: 'e'.repeat(64), size: 20, mime: 'text/markdown', by: { kind: 'human', id: 'owner' } })
  f.store.append(f.projectId, { type: 'message.edited', messageId, text: '改成别的' })
  const thread = f.project.threads.get(threadId)
  assert.equal(thread.cited[0].text, '按这份说明写', 'the task keeps the words it was opened from')
  assert.equal(thread.materials.length, 1)
  assert.equal(thread.materials[0].revision, 1, 'the pinned version, not the newest')
  assert.equal(thread.materials[0].fileId, 'f_1')
})

test('words relayed into a running task bring their materials with them, once each', t => {
  const f = fixture(t)
  const messageId = f.say({ text: '再补一张图', media: [attachmentMaterial(IMAGE)] })
  const sent = f.actions.relay(f.project, COORDINATOR, { toKey: workerKey(f.threadId), text: '用户补了一张图', cite_message_ids: [messageId] })
  assert.deepEqual([sent.cited, sent.materials], [1, 1])
  f.actions.relay(f.project, COORDINATOR, { toKey: workerKey(f.threadId), text: '同一张图再说一句', cite_message_ids: [messageId] })
  const thread = f.project.threads.get(f.threadId)
  assert.equal(thread.materials.length, 1)
  assert.equal(thread.materials[0].name, 'shot.png')
})

test('project_materials lists the task materials and project_material_read returns text, then the picture itself', async t => {
  const f = fixture(t)
  const messageId = f.say({ text: '两种材料都在', media: [attachmentMaterial(IMAGE), attachmentMaterial(FILE)] })
  const { threadId } = f.actions.openThread(f.project, { title: '读它们', brief: '读完写', cite_message_ids: [messageId] })
  f.store.append(f.projectId, { type: 'session.bound', key: workerKey(threadId), sessionId: 'w1', node: 'local', assignee: 'executor', generation: 1 })
  const materials = materialService(f)
  const tools = createTools({ defineTool: d => d, store: f.store, driver: f.driver, actions: f.actions, materials })
  const find = name => tools.find(tool => tool.definition.name === name).definition
  const exec = { agent: { id: 'w1', session: { requestHeader: () => ({ config: { provider: 'ds', model: 'flash' } }) } }, callId: 'c1' }
  const listed = JSON.parse(/<untrusted[^>]*>([\s\S]*)<\/untrusted>/.exec(await find('project_materials').execute({}, exec))[1])
  assert.deepEqual(listed.materials.map(item => [item.name, item.readable]), [['shot.png', true], ['brief.md', true]])
  const fileId = listed.materials.find(item => item.kind === 'file').id
  const read = await find('project_material_read').execute({ material_id: fileId }, exec)
  assert.match(read.text, /hello/)
  assert.equal(read.image, undefined)
  const imageId = listed.materials.find(item => item.kind === 'image').id
  const picture = await find('project_material_read').execute({ material_id: imageId }, exec)
  assert.equal(picture.image.attachmentId, sha('a'))
  const blocks = find('project_material_read').output.render({}, picture)
  assert.deepEqual(blocks.map(block => block.type), ['text', 'image'])
  // A route that cannot see pictures says so instead of failing.
  f.llm.inputModalities = ['text']
  const blind = await find('project_material_read').execute({ material_id: imageId }, exec)
  assert.equal(blind.image, undefined)
  assert.match(blind.text, /当前模型不能看图/)
  // An outside runner has no DSH session at all: the envelope is the whole answer, never an image block.
  const outside = await find('project_material_read').execute({ material_id: imageId }, { agent: { id: 'w1' } })
  assert.equal(outside.image, undefined)
  assert.match(outside.text, /副本|看不到图片/)
})

test('a material copy lands in the task workspace and never in a commit', t => {
  const dir = join(mkdtempSync(join(tmpdir(), 'mira-ws-')), 'task')
  mkdirSync(dir)
  execFileSync('git', ['init', '-q', dir])
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const f = fixture(t)
  const materials = materialService(f)
  const material = attachmentMaterial(FILE)
  const path = materials.materialize(f.project, { workspace: { cwd: dir } }, material, Buffer.from('hello'))
  assert.equal(existsSync(path), true)
  assert.match(path, /\.mira-materials/)
  execFileSync('git', ['-C', dir, 'add', '-A'])
  assert.equal(execFileSync('git', ['-C', dir, 'status', '--porcelain'], { encoding: 'utf8' }).trim(), '', 'the copy is excluded from the task commit')
  assert.match(readFileSync(join(dir, '.git', 'info', 'exclude'), 'utf8'), /\.mira-materials\//)
})

test('material records are stable and deduplicated', () => {
  const first = attachmentMaterial(IMAGE), again = attachmentMaterial(IMAGE)
  assert.equal(first.id, again.id)
  assert.equal(first.id, materialId(IMAGE.attachment.attachmentId))
  assert.deepEqual(dedupeMaterials([first, again, attachmentMaterial(FILE)]).map(item => item.name), ['shot.png', 'brief.md'])
  assert.equal(attachmentMaterial({ type: 'text', text: 'hi' }), null)
})

test('a shared file version reads as text, and a shared picture becomes an attachment once', async t => {
  const f = fixture(t)
  const bytes = Buffer.from('共享说明')
  const files = { async read(projectId, { file_id, revision }) { assert.deepEqual([projectId, file_id, revision], [f.projectId, 'f_1', 2]);return { bytes } } }
  let saved = 0
  const materials = new Materials({ store: f.store, files, attachments: { async saveImage({ data, mediaType, name }) {
    saved++;assert.equal(data.toString(), '共享说明');return { attachmentId: sha('e'), mediaType, bytes: data.length, width: 3, height: 1, name }
  } } })
  const material = { id: materialId('f_1@2'), source: 'shared', kind: 'file', name: '说明.md', mime: 'text/markdown', bytes: bytes.length, path: '说明.md', fileId: 'f_1', revision: 2 }
  assert.equal(await materials.text(f.projectId, material), '共享说明')
  const image = await materials.image(f.projectId, { ...material, kind: 'image', mime: 'image/png' })
  assert.deepEqual([image.attachmentId, image.width, image.height, saved], [sha('e'), 3, 1, 1])
})

test('a picture record without dimensions is never handed to the model as an image block', async t => {
  const f = fixture(t)
  const material = attachmentMaterial({ type: 'image', attachment: { attachmentId: sha('f'), mediaType: 'image/png', bytes: 10, name: 'x.png' } })
  assert.equal(material.width, undefined)
  const materials = new Materials({ store: f.store, attachments: { async readImage() { throw new Error('must not read') } } })
  assert.equal(await materials.image('p', material), null)
})

test('a shared material without the file service says why, instead of failing in English', async t => {
  const materials = new Materials({ files: null })
  const material = { id: materialId('f@1'), source: 'shared', kind: 'file', name: 'a.md', mime: 'text/markdown', bytes: 3, fileId: 'f', revision: 1 }
  assert.equal(materials.unavailable(material), '共享文件服务尚未就绪')
  await assert.rejects(() => materials.bytes('p', material), /共享文件服务尚未就绪/)
})

test('materials relayed into the project conversation survive the cited message being deleted', t => {
  const f = fixture(t)
  const messageId = f.say({ text: '这张图', media: [attachmentMaterial(IMAGE)] })
  f.actions.relay(f.project, COORDINATOR, { toKey: COORDINATOR, text: '给协调员看', cite_message_ids: [messageId] })
  f.store.append(f.projectId, { type: 'message.removed', messageId })
  assert.equal(f.project.messages.has(messageId), false)
  const relayed = [...f.project.relayIndex.values()][0].materials[0]
  const found = findMaterial(f.project, relayed.id)
  assert.equal(found?.material.name, 'shot.png')
  assert.equal(projectMaterials(f.project).get(relayed.id)?.name, 'shot.png')
})

test('the page route serves a picture inline, a file as a download, and says 404 for an unknown id', async t => {
  const f = fixture(t)
  const messageId = f.say({ text: '两种材料', media: [attachmentMaterial(IMAGE), attachmentMaterial(FILE)] })
  const { threadId } = f.actions.openThread(f.project, { title: '看材料', brief: '看', cite_message_ids: [messageId] })
  const routes = new Map()
  const dispose = registerRoutes({ connection: { fetch: { register(route) { routes.set(route.path, route);return () => {} } } } },
    { store: f.store, driver: f.driver, actions: f.actions, materials: materialService(f) })
  t.after(() => dispose())
  const route = routes.get(MATERIAL_PATH)
  const [image, file] = f.project.threads.get(threadId).materials
  const picture = await route.fetch(new Request(`http://localhost${MATERIAL_PATH}?projectId=${f.projectId}&id=${image.id}&inline=1`))
  assert.equal(picture.headers.get('content-type'), 'image/png')
  assert.equal(picture.headers.get('content-disposition'), 'inline')
  const download = await route.fetch(new Request(`http://localhost${MATERIAL_PATH}?projectId=${f.projectId}&id=${file.id}`))
  assert.match(download.headers.get('content-disposition'), /^attachment;/)
  assert.equal((await download.arrayBuffer()).byteLength, 5)
  const missing = await route.fetch(new Request(`http://localhost${MATERIAL_PATH}?projectId=${f.projectId}&id=mat_unknown`))
  assert.equal(missing.status, 404)
})

test('the material projections rebuild identically from the event log', t => {
  const f = fixture(t)
  f.say({ to: [workerKey(f.threadId)], media: [attachmentMaterial(IMAGE)] })
  const messageId = f.say({ text: '再补一份说明', media: [attachmentMaterial(FILE)] })
  f.actions.relay(f.project, COORDINATOR, { toKey: workerKey(f.threadId), text: '补一份说明', cite_message_ids: [messageId] })
  const again = new ProjectStore(f.root, { warn() {} })
  again.load()
  const ids = project => project.threads.get(f.threadId).materials.map(item => item.id).sort()
  assert.deepEqual(ids(again.get(f.projectId)), ids(f.project))
  const picture = again.get(f.projectId).threads.get(f.threadId).materials.find(item => item.kind === 'image')
  assert.equal(findMaterial(again.get(f.projectId), picture.id)?.material.name, 'shot.png')
})

test('an open_thread receipt names the citations it could not find', async t => {
  const f = fixture(t)
  f.store.append(f.projectId, { type: 'session.bound', key: COORDINATOR, sessionId: 'c1', node: 'local', assignee: 'coordinator', generation: 1 })
  const tools = createTools({ defineTool: d => d, store: f.store, driver: f.driver, actions: f.actions, materials: materialService(f) })
  const text = await tools.find(tool => tool.definition.name === 'open_thread').definition.execute(
    { title: '核对引用', brief: '核对', cite_message_ids: ['m_missing'] }, { agent: { id: 'c1' } })
  assert.match(text, /1 条消息在这个项目里没找到/)
})

test('a file material keeps the attachment\'s own stored name, the one its file store resolves by', async t => {
  const f = fixture(t)
  const block = { type: 'file', attachment: { attachmentId: sha('d'), name: '周报 (v2).md', bytes: 6 } }
  const messageId = f.say({ text: '看这份周报', media: [attachmentMaterial(block)] })
  assert.equal(f.project.messages.get(messageId).media[0].name, '周报 (v2).md')
  const { threadId } = f.actions.openThread(f.project, { title: '看周报', brief: '读', cite_message_ids: [messageId] })
  f.store.append(f.projectId, { type: 'session.bound', key: workerKey(threadId), sessionId: 'w1', node: 'local', assignee: 'executor', generation: 1 })
  let seen = null
  const materials = new Materials({ store: f.store, attachments: { async *readFileStream(ref) { seen = ref;yield Buffer.from('周报') } } })
  const tools = createTools({ defineTool: d => d, store: f.store, driver: f.driver, actions: f.actions, materials })
  const material = f.project.threads.get(threadId).materials[0]
  const read = await tools.find(tool => tool.definition.name === 'project_material_read').definition.execute({ material_id: material.id }, { agent: { id: 'w1' } })
  assert.match(read.text, /周报/)
  assert.deepEqual([seen.attachmentId, seen.name, seen.bytes], [sha('d'), '周报 (v2).md', 6], 'DSH resolves the file by digest and its own name')
})

test('a shared file sent to a running task is that task\'s material too', t => {
  const f = fixture(t)
  f.store.append(f.projectId, { type: 'file.published', fileId: 'f_task', path: 'docs/task.md', revision: 1, sha256: 'a'.repeat(64), size: 8, mime: 'text/markdown', by: { kind: 'human', id: 'owner' } })
  f.say({ to: [workerKey(f.threadId)], text: '这份也看', attachments: [{ fileId: 'f_task', path: 'docs/task.md', revision: 1 }] })
  const thread = f.project.threads.get(f.threadId)
  assert.deepEqual(thread.materials.map(item => [item.source, item.fileId, item.revision]), [['shared', 'f_task', 1]])
})

test('a picture the owner sends to a running task is that task\'s material, even without words', async t => {
  const f = fixture(t)
  f.say({ thread: null, to: [workerKey(f.threadId)], media: [attachmentMaterial(IMAGE)] })
  const thread = f.project.threads.get(f.threadId)
  assert.deepEqual(thread.materials.map(item => item.name), ['shot.png'])
  f.store.append(f.projectId, { type: 'session.bound', key: workerKey(f.threadId), sessionId: 'w1', node: 'local', assignee: 'executor', generation: 1 })
  const tools = createTools({ defineTool: d => d, store: f.store, driver: f.driver, actions: f.actions, materials: materialService(f) })
  const exec = { agent: { id: 'w1' }, callId: 'c1' }
  const listed = JSON.parse(/<untrusted[^>]*>([\s\S]*)<\/untrusted>/.exec(await tools.find(tool => tool.definition.name === 'project_materials').definition.execute({}, exec))[1])
  assert.deepEqual(listed.materials.map(item => item.name), ['shot.png'], 'the worker sees it without being told an id')
})

test('reading a material that first appeared in another task copies it into the asking task\'s own workspace', async t => {
  const base = mkdtempSync(join(tmpdir(), 'mira-ws-'))
  const mine = join(base, 'mine'), theirs = join(base, 'theirs')
  mkdirSync(mine);mkdirSync(theirs)
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const f = fixture(t)
  f.store.append(f.projectId, { type: 'thread.workspace.ready', threadId: f.threadId, workspace: { status: 'ready', cwd: mine, branch: 'task/a', baseCommit: 'c0' } })
  const { threadId: other } = f.actions.openThread(f.project, { title: '别的任务', brief: '另一件', cite_message_ids: [] })
  f.store.append(f.projectId, { type: 'thread.workspace.ready', threadId: other, workspace: { status: 'ready', cwd: theirs, branch: 'task/b', baseCommit: 'c0' } })
  f.say({ to: [workerKey(other)], media: [attachmentMaterial(FILE)] })
  const material = f.project.threads.get(other).materials[0]
  f.store.append(f.projectId, { type: 'session.bound', key: workerKey(f.threadId), sessionId: 'w-a', node: 'local', assignee: 'executor', generation: 1 })
  const tools = createTools({ defineTool: d => d, store: f.store, driver: f.driver, actions: f.actions, materials: materialService(f) })
  const read = await tools.find(tool => tool.definition.name === 'project_material_read').definition.execute({ material_id: material.id }, { agent: { id: 'w-a' }, callId: 'c1' })
  const value = JSON.parse(/<untrusted[^>]*>([\s\S]*)<\/untrusted>/.exec(read.text)[1])
  assert.equal(value.text, 'hello')
  assert.match(value.path, /mine/)
  assert.doesNotMatch(value.path, /theirs/)
})
