import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, mkdtempSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { ProjectStore, COORDINATOR, MIRA, workerKey } from '../lib/store.js'
import { Actions } from '../lib/actions.js'
import { Materials, attachmentMaterial, dedupeMaterials, findMaterial, materialId, materialLeaf, messageMedia, projectMaterials } from '../lib/materials.js'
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

test('a worker cannot read a material that belongs only to another task', async t => {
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
  const readTool = tools.find(tool => tool.definition.name === 'project_material_read').definition
  await assert.rejects(readTool.execute({ material_id: material.id }, { agent: { id: 'w-a' }, callId: 'c1' }), /不属于当前任务/)
  await assert.rejects(readTool.execute({ material_id: material.id }, { agent: { id: 'w-a' }, callId: 'c2' }), /不属于当前任务/)
  const listedTool = tools.find(tool => tool.definition.name === 'project_materials').definition
  await assert.rejects(listedTool.execute({ thread_id: other }, { agent: { id: 'w-a' }, callId: 'c3' }), /只能查看自己任务的材料/)
})

test('open_thread respects an explicit empty citation list and still binds an omitted list to the claimed owner turn', async t => {
  const f = fixture(t)
  f.driver.turnOf = () => undefined
  f.store.append(f.projectId, { type: 'session.bound', key: COORDINATOR, sessionId: 'c-cite', node: 'local', assignee: 'coordinator', generation: 1 })
  const tools = createTools({ defineTool: d => d, store: f.store, driver: f.driver, actions: f.actions, materials: materialService(f) })
  const open = args => tools.find(tool => tool.definition.name === 'open_thread').definition.execute(args, { agent: { id: 'c-cite' } })
  const late = f.say({ text: '这句是刚说的，但与任务无关', media: [attachmentMaterial(IMAGE)] })
  const receipt = await open({ title: '无关任务', brief: '与刚才无关', cite_message_ids: [] })
  const unrelated = [...f.project.threads.values()].find(thread => thread.title === '无关任务')
  assert.deepEqual(unrelated.cited, [], 'an explicit [] is not replaced by recent conversation')
  assert.deepEqual(unrelated.materials, [])
  assert.doesNotMatch(receipt, /带上了/)
  f.store.append(f.projectId, { type: 'message.removed', messageId: late, threadId: null })
  // The claimed turn is older than the tool's 30-minute recent-message window: with no citation argument at all, Actions
  // must still receive undefined and bind its currentOwnerMessage automatically.
  const earlier = f.store.append(f.projectId, { type: 'message.posted', messageId: f.store.newMessageId(), threadId: null, at: Date.now() - 31 * 60_000,
    author: { kind: 'human', id: 'owner' }, trust: 'principal', text: '31 分钟前的原话', mentions: [], to: [], media: [attachmentMaterial(FILE)] }).messageId
  f.claimed.set('c-cite', { projectId: f.projectId, messageId: earlier })
  const automatic = await open({ title: '早先原话的任务', brief: '按这句做' })
  const bound = [...f.project.threads.values()].find(thread => thread.title === '早先原话的任务')
  assert.equal(bound.cited[0]?.text ?? f.project.messages.get(earlier).text, '31 分钟前的原话')
  assert.deepEqual(bound.materials.map(item => item.name), ['brief.md'])
  assert.match(automatic, /带上了 1 条用户原话/)
  assert.notEqual(bound.openedAt, undefined)
})


test('withdrawn and edited messages update the raw event that inboxes, summaries and readers see', t => {
  const f = fixture(t)
  const id = f.say({ text: '原始内容', to: [COORDINATOR] })
  const raw = () => f.project.events.find(event => event.type === 'message.posted' && event.messageId === id)
  assert.match(renderItem(f.project, raw()), /原始内容/)
  assert.ok(f.store.unread(f.project, COORDINATOR).some(event => event.messageId === id))
  f.store.append(f.projectId, { type: 'message.edited', messageId: id, threadId: null, text: '改后的内容' })
  assert.equal(raw().text, '改后的内容')
  assert.match(renderItem(f.project, raw()), /改后的内容/)
  assert.doesNotMatch(renderItem(f.project, raw()), /原始内容/)
  f.store.append(f.projectId, { type: 'message.removed', messageId: id, threadId: null })
  assert.equal(raw().removed, true)
  assert.equal(renderItem(f.project, raw()), '')
  assert.equal(f.store.unread(f.project, COORDINATOR).some(event => event.messageId === id), false)
  assert.equal(f.store.unread(f.project, MIRA).some(event => event.messageId === id), false)
  assert.equal(f.project.messages.has(id), false)
})

test('shared attachments mirrored or posted without an addressed worker are still listed and readable as project materials', t => {
  const f = fixture(t)
  f.store.append(f.projectId, { type: 'file.published', fileId: 'f_native', path: 'uploads/chart.png', revision: 1, sha256: 'b'.repeat(64), size: 12, mime: 'image/png', by: { kind: 'human', id: 'owner' } })
  const { messageId } = f.actions.mirrorNativeMessage({ projectId: f.projectId, threadId: f.threadId, text: '（发了附件）', attachments: [{ fileId: 'f_native', path: 'uploads/chart.png', revision: 1 }] })
  const message = f.project.messages.get(messageId), material = f.project.threads.get(f.threadId).materials[0]
  assert.equal(message.attachments.length, 1)
  assert.deepEqual([material.source, material.kind, material.fileId, material.revision, material.path, material.bytes], ['shared', 'image', 'f_native', 1, 'uploads/chart.png', 12])
  assert.equal(findMaterial(f.project, material.id).material.fileId, 'f_native')
  assert.equal(projectMaterials(f.project).get(material.id).kind, 'image')
  // A project-chat post is attached to no worker yet its shared file is still part of the project's material index.
  const chat = f.say({ thread: null, to: [], text: '聊天里的附件', attachments: [{ fileId: 'f_native', path: 'uploads/chart.png', revision: 1 }] })
  f.store.append(f.projectId, { type: 'file.published', fileId: 'f_chat', path: 'docs/only-chat.md', revision: 1, sha256: 'c'.repeat(64), size: 9, mime: 'text/markdown', by: { kind: 'human', id: 'owner' } })
  f.say({ thread: null, to: [], text: '第二份附件', attachments: [{ fileId: 'f_chat', path: 'docs/only-chat.md', revision: 1 }] })
  const listed = new Map([...projectMaterials(f.project).values()].map(item => [item.fileId, item]))
  assert.equal(listed.get('f_chat').source, 'shared'); assert.equal(listed.get('f_chat').kind, 'file')
  assert.equal(f.project.messages.get(chat).attachments[0].fileId, 'f_native')
})

test('the coordinator reading a task-owned material copies it into the project workspace, never another task worktree', async t => {
  const base = mkdtempSync(join(tmpdir(), 'mira-coord-material-'))
  const projectDir = join(base, 'project'), taskDir = join(base, 'task')
  mkdirSync(projectDir); mkdirSync(taskDir)
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const f = fixture(t)
  f.project.cwd = projectDir
  f.store.append(f.projectId, { type: 'thread.workspace.ready', threadId: f.threadId, workspace: { status: 'ready', cwd: taskDir, branch: 'task/m', baseCommit: 'c0' } })
  f.say({ to: [workerKey(f.threadId)], media: [attachmentMaterial(FILE)] })
  f.store.append(f.projectId, { type: 'session.bound', key: COORDINATOR, sessionId: 'coord-reader', node: 'local', assignee: 'coordinator', generation: 1 })
  const material = f.project.threads.get(f.threadId).materials[0]
  const tools = createTools({ defineTool: d => d, store: f.store, driver: f.driver, actions: f.actions, materials: materialService(f) })
  const read = await tools.find(tool => tool.definition.name === 'project_material_read').definition.execute({ material_id: material.id }, { agent: { id: 'coord-reader' }, callId: 'c1' })
  const value = JSON.parse(/<untrusted[^>]*>([\s\S]*)<\/untrusted>/.exec(read.text)[1])
  assert.equal(value.text, 'hello')
  assert.equal(existsSync(join(projectDir, '.mira-materials')), true)
  assert.equal(existsSync(join(taskDir, '.mira-materials')), false, 'reading through the coordinator must not touch the task worktree')
  assert.match(value.path, /project/)
})


test('a remote computer runner receives material bytes in its own project folder instead of a host-only path', async t => {
  const f = fixture(t)
  f.store.append(f.projectId, { type: 'session.bound', key: workerKey(f.threadId), sessionId: 'w-remote', node: 'c1', assignee: 'executor', generation: 1 })
  f.store.append(f.projectId, { type: 'thread.computer', threadId: f.threadId, computerId: 'c1', from: null })
  f.say({ to: [workerKey(f.threadId)], media: [attachmentMaterial(FILE)] })
  const material = f.project.threads.get(f.threadId).materials[0], recorded = []
  const fake = {
    hostName: '总台', host: null, any: () => true, view: () => [{ id: 'c1', name: '我的电脑', kind: 'Windows', online: true, paused: false, executors: { claude: {} } }],
    get: id => id === 'c1' ? { id, name: '我的电脑', platform: 'win32' } : undefined, connected: () => true, allows: () => true, info: () => ({ folders: [] }),
    find: () => ({ id: 'c1', name: '我的电脑', platform: 'win32' }),
    request: async (id, op, args) => { recorded.push({ id, op, args }); return op === 'put' ? { ok: true, data: { path: args.path, done: true } } : { ok: true, data: {} } },
  }
  const tools = createTools({ defineTool: d => d, store: f.store, driver: f.driver, actions: f.actions, materials: materialService(f), computers: fake })
  const read = await tools.find(tool => tool.definition.name === 'project_material_read').definition.execute({ material_id: material.id }, { agent: { id: 'w-remote' }, callId: 'remote-read-1' })
  const value = JSON.parse(/<untrusted[^>]*>([\s\S]*)<\/untrusted>/.exec(read.text)[1])
  assert.equal(value.path, '.mira-materials/' + materialLeaf(material)); assert.equal(value.text, 'hello')
  const put = recorded.find(item => item.op === 'put')
  assert.equal(put.id, 'c1'); assert.equal(put.args.path, value.path); assert.equal(put.args.offset, 0); assert.equal(put.args.size, 5)
  assert.equal(Buffer.from(put.args.data, 'base64').toString(), 'hello'); assert.equal(put.args.sha256, createHash('sha256').update('hello').digest('hex'))
  assert.equal(put.args.base.project.id, f.projectId); assert.equal(put.args.base.project.name, '材料')
})



test('withdrawing a message takes back only the materials it alone brought, also after replay', t => {
  const f = fixture(t)
  const first = id => f.project.threads.get(id).materials.map(item => item.name)
  const m1 = f.say({ text: '看这张图', to: [workerKey(f.threadId)], media: [attachmentMaterial(IMAGE)] })
  const { threadId: pinned } = f.actions.openThread(f.project, { title: '长期任务', brief: '带着图', cite_message_ids: [m1] })
  // The same image arrives again with another file directly in the task.
  const m2 = f.say({ text: '再补图与说明', to: [workerKey(f.threadId)], media: [attachmentMaterial(IMAGE), attachmentMaterial(FILE)] })
  assert.deepEqual(first(f.threadId), ['shot.png', 'brief.md'])
  f.store.append(f.projectId, { type: 'message.removed', messageId: m1, threadId: null })
  assert.deepEqual(first(pinned), ['shot.png'], 'a task opened from the words keeps the picture it was opened with')
  assert.deepEqual(first(f.threadId), ['shot.png', 'brief.md'], 'another message still carries the same picture')
  f.store.append(f.projectId, { type: 'message.removed', messageId: m2, threadId: null })
  assert.deepEqual(first(f.threadId), [], 'nothing the withdrawn message alone brought remains readable through the task')
  assert.deepEqual([...projectMaterials(f.project).values()].map(item => item.name), ['shot.png'])
  const again = new ProjectStore(f.root, { warn() {} })
  again.load()
  const project = again.get(f.projectId)
  assert.deepEqual(project.threads.get(f.threadId).materials.map(item => item.name), [])
  assert.deepEqual(project.threads.get(pinned).materials.map(item => item.name), ['shot.png'])
})

test('withdrawing an unread relay takes back the pinned material only the relay carried', t => {
  const f = fixture(t)
  f.store.append(f.projectId, { type: 'file.published', fileId: 'f_chart', path: 'docs/chart.png', revision: 2, sha256: 'a'.repeat(64), size: 12, mime: 'image/png', by: { kind: 'human', id: 'owner' } })
  const source = f.say({ text: '这份图表看下', media: [attachmentMaterial(IMAGE)], attachments: [{ fileId: 'f_chart', path: 'docs/chart.png', revision: 2 }] })
  const sent = f.actions.relay(f.project, COORDINATOR, { toKey: workerKey(f.threadId), text: '按这份图表改', cite_message_ids: [source] })
  const thread = f.project.threads.get(f.threadId)
  assert.deepEqual(thread.materials.map(item => [item.name, item.source]).sort(), [['chart.png', 'shared'], ['shot.png', 'attachment']].sort())
  f.store.append(f.projectId, { type: 'relay.removed', relayId: sent.relayId, threadId: f.threadId })
  assert.deepEqual(thread.materials, [], 'an unread withdrawn relay leaves no bytes reachable as task material')
  assert.deepEqual([...projectMaterials(f.project).values()].map(item => item.name).sort(), ['chart.png', 'shot.png'], 'the original owner message still owns its materials')
  const again = new ProjectStore(f.root, { warn() {} })
  again.load()
  assert.deepEqual(again.get(f.projectId).threads.get(f.threadId).materials, [])
})

test('an analysis task still gets a material copy like any other task, and invalid ranges never reach I/O', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-material-'));t.after(() => rmSync(dir, { recursive: true, force: true }))
  const f = fixture(t)
  const messageId = f.say({ text: '核对说明', media: [attachmentMaterial(FILE)] })
  const { threadId } = f.actions.openThread(f.project, { title: '读材料', brief: '读说明并汇报', mode: 'analysis', cite_message_ids: [messageId] })
  f.store.append(f.projectId, { type: 'thread.workspace.ready', threadId, workspace: { status: 'ready', cwd: dir, branch: 'task/read', baseCommit: 'c0' } })
  f.store.append(f.projectId, { type: 'session.bound', key: workerKey(threadId), sessionId: 'w-rmat', node: 'local', assignee: 'executor', generation: 1 })
  const material = f.store.get(f.projectId).threads.get(threadId).materials.find(item => item.kind === 'file')
  const materials = materialService(f)
  const tools = createTools({ defineTool: d => d, store: f.store, driver: f.driver, actions: f.actions, materials })
  const readTool = tools.find(tool => tool.definition.name === 'project_material_read').definition
  const exec = { agent: { id: 'w-rmat', session: { requestHeader: () => ({ config: { provider: 'ds', model: 'flash' } }) } }, callId: 'ro-read-1' }
  const read = await readTool.execute({ material_id: material.id }, exec)
  assert.match(read.text, /hello/)
  assert.match(read.text, /"path":"/)
  assert.equal(existsSync(join(dir, '.mira-materials')), true, 'the plugin no longer skips the copy for an analysis task: DSH owns permission')
  const count = readdirSync(join(dir, '.mira-materials')).length
  await assert.rejects(readTool.execute({ material_id: material.id, offset: -1 }, exec), /材料读取范围无效/)
  await assert.rejects(readTool.execute({ material_id: material.id, limit: 40000 }, exec), /材料读取范围无效/)
  assert.equal(readdirSync(join(dir, '.mira-materials')).length, count, 'invalid ranges never reach materialization')
})
test('attaching, refining or withdrawing materials advances every affected task revision', t => {
  const f = fixture(t)
  const other = f.actions.openThread(f.project, { title: '接收材料', brief: '等待材料', cite_message_ids: [] })
  const aRev = f.project.threads.get(f.threadId).taskRevision, bRev = f.project.threads.get(other.threadId).taskRevision
  f.store.append(f.projectId, { type: 'file.published', fileId: 'f_mat', path: 'docs/note.md', revision: 1, sha256: 'c'.repeat(64), size: 6, mime: 'text/markdown', by: { kind: 'human', id: 'owner' } })
  const messageId = 'm_material_revision'
  const posted = f.store.append(f.projectId, { type: 'message.posted', messageId, threadId: null, author: { kind: 'human', id: 'owner' }, trust: 'principal', text: '看图', mentions: [], to: [workerKey(other.threadId)], media: [attachmentMaterial(IMAGE)] })
  assert.equal(f.project.threads.get(other.threadId).taskRevision, posted.seq)
  assert.equal(f.project.threads.get(f.threadId).taskRevision, aRev, 'an unrelated task keeps its optimistic-lock version')
  const refined = f.store.append(f.projectId, { type: 'message.attachments', messageId, media: [attachmentMaterial(IMAGE)], attachments: [{ fileId: 'f_mat', path: 'docs/note.md', revision: 1 }] })
  assert.equal(f.project.threads.get(other.threadId).taskRevision, refined.seq)
  assert.deepEqual(f.project.threads.get(other.threadId).materials.map(item => item.name), ['shot.png', 'note.md'])
  const removed = f.store.append(f.projectId, { type: 'message.removed', messageId })
  assert.equal(f.project.threads.get(other.threadId).taskRevision, removed.seq)
  assert.deepEqual(f.project.threads.get(other.threadId).materials, [])
  assert.equal(f.project.threads.get(f.threadId).taskRevision, aRev)
})
