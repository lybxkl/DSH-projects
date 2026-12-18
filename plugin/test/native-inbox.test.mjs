import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProjectStore, COORDINATOR, workerKey } from '../lib/store.js'
import { Driver } from '../lib/driver.js'
import { Actions } from '../lib/actions.js'
import { FileBlobs, ProjectFiles } from '../lib/files.js'
import { registerNativeInbox } from '../lib/native-inbox.js'

const image = name => ({ type: 'image', attachment: { name, attachmentId: `image-${name}`, mediaType: 'image/png', bytes: 5, width: 2, height: 2 } })
const user = (id, text, ...parts) => ({ id, source: { kind: 'user', rpcId: id }, content: [...(text ? [{ type: 'text', text }] : []), ...parts] })

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'mira-native-inbox-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const handlers = new Map(), delivered = [], warnings = [], retired = []
  const service = { imageHostPath: ref => join(dir, ref.name), fileHostPath: ref => join(dir, ref.name) }
  const ctx = { logger: { warn: (...args) => warnings.push(args) }, on: (name, handler) => handlers.set(name, handler),
    get: key => key === 'attachments' ? service : undefined, fileUploads: { retirePrompt: (_, id) => retired.push(id) } }
  const store = new ProjectStore(join(dir, 'store'), ctx.logger)
  store.load()
  const { projectId } = store.createProject({ name: '原生收件箱' }), project = store.get(projectId)
  const driver = new Driver(ctx, store, content => ({ content }))
  driver.deliver = e => delivered.push({ ...structuredClone(e), atDelivery: store.projects.get(e.projectId)?.messages.get(e.messageId) ? structuredClone(store.projects.get(e.projectId).messages.get(e.messageId)) : null })
  driver.applyConfiguredModel = () => {}
  t.after(() => driver.stop())
  const blobs = new FileBlobs(join(dir, 'files'))
  await blobs.initialize()
  const files = new ProjectFiles(store, driver, { blobs }), actions = new Actions(store, driver, { files })
  const { threadId } = actions.openThread(project, { title: '处理图片', brief: '按图改' })
  const key = workerKey(threadId)
  const bind = (key, sessionId, runtime = 'dsh') => store.append(projectId, { type: 'session.bound', key, sessionId, runtime })
  bind(COORDINATOR, 'chat')
  bind(key, 'task')
  const passedOn = new WeakMap()
  registerNativeInbox(ctx, { store, driver, actions, passedOn })
  const emit = (name, agent, message) => handlers.get(`agent/inbox/${name}`)({ agent, message })
  const chat = { id: 'chat' }, task = { id: 'task', status: 'idle', inbox: { remove(id) { emit('discarded', task, queued.get(id)); return queued.delete(id) } } }
  const queued = new Map()
  const insert = (agent, message) => { queued.set(message.id, message); return emit('inserted', agent, message) }
  const replay = () => {
    const log = new ProjectStore(join(dir, 'store'), ctx.logger)
    log.load()
    return log.get(projectId)
  }
  const hold = () => {
    const run = actions.importNativeFiles.bind(actions), gate = Promise.withResolvers()
    actions.importNativeFiles = async (...args) => { await gate.promise; return run(...args) }
    return () => { actions.importNativeFiles = run; gate.resolve() }
  }
  await Promise.all(['a.png', 'b.png', 'c.txt'].map(name => writeFile(join(dir, name), name)))
  delivered.length = 0
  return { store, projectId, project, threadId, key, driver, actions, chat, task, queued, passedOn, delivered, retired, warnings, insert, emit, replay, bind, hold }
}

test('claim and cite while two imports finish out of order: original seq, opaque snapshot, then pinned versions survive replay', async t => {
  const f = await fixture(t), run = f.actions.importNativeFiles.bind(f.actions)
  const gates = { 'a.png': Promise.withResolvers(), 'b.png': Promise.withResolvers() }
  f.actions.importNativeFiles = async (...args) => {
    await gates[args[1]?.[0]?.attachment?.name]?.promise
    return run(...args)
  }
  const first = user('one', '先看这张', image('a.png'))
  const pending = f.insert(f.chat, first)
  f.emit('claimed', f.chat, first)
  const second = f.insert(f.chat, user('two', '稍后处理', image('b.png')))
  const [one, two] = f.project.chat.map(id => f.project.messages.get(id)).filter(m => m?.native)
  assert.deepEqual([one.nativeId, two.nativeId], ['one', 'two'])
  assert.ok(one.seq < two.seq)
  assert.equal(one.media[0].attachmentId, 'image-a.png')
  assert.equal(two.media[0].attachmentId, 'image-b.png')
  assert.equal(two.attachments.length, 0)
  const opened = f.actions.openThread(f.project, { title: '看第一张', brief: '只看第一张', cite_message_ids: ['latest'] }, { agentId: 'chat' })
  gates['b.png'].resolve(); await second
  assert.equal(two.attachments[0].revision, 1, 'the later message may become ready first')
  assert.equal(one.media[0].attachmentId, 'image-a.png', 'the earlier message stays opaque until its own copy is ready')
  assert.equal(one.attachments.length, 0)
  gates['a.png'].resolve(); await pending
  for (const project of [f.project, f.replay()]) {
    const thread = project.threads.get(opened.threadId)
    assert.equal(thread.cited[0].id, one.id)
    assert.deepEqual(thread.materials.map(m => m.attachmentId), ['image-a.png'])
    assert.equal(project.messages.get(one.id).attachments[0].revision, 1)
    assert.equal(project.messages.get(two.id).attachments[0].revision, 1)
    assert.deepEqual(project.chat, f.project.chat)
  }
  assert.deepEqual(f.warnings, [])
})

test('withdrawal and text edits during a copy cannot resurrect old words, duplicate a message, or leave withdrawn materials', async t => {
  const f = await fixture(t), release = f.hold()
  const a = user('a', '删掉', image('a.png')), b = user('b', '旧话', image('b.png'))
  const first = f.insert(f.task, a), second = f.insert(f.task, b)
  f.emit('discarded', f.task, a)
  f.emit('discarded', f.task, b)
  const edit = f.insert(f.task, user('b', '新话', image('b.png')))
  release(); await Promise.all([first, second, edit])
  for (const project of [f.project, f.replay()]) {
    const thread = project.threads.get(f.threadId)
    assert.deepEqual(thread.messageIds.map(id => project.messages.get(id).text), ['新话'])
    assert.equal(thread.materials.length, 1)
    assert.equal(thread.materials[0].source, 'shared')
    assert.match(thread.materials[0].path, /b[.]png$/)
    assert.equal(project.events.filter(e => e.type === 'message.attachments').length, 1)
    assert.equal(project.events.find(e => e.nativeId === 'b').text, '新话')
  }
  assert.deepEqual(f.warnings, [])
})

test('a steering re-insertion keeps one record and finishes the original copy', async t => {
  const f = await fixture(t), release = f.hold()
  const original = user('same', '旧话', image('a.png'))
  const first = f.insert(f.task, original)
  f.emit('discarded', f.task, original)
  const second = f.insert(f.task, user('same', '新话', image('a.png')))
  release(); await Promise.all([first, second])
  for (const project of [f.project, f.replay()]) {
    const thread = project.threads.get(f.threadId)
    assert.equal(thread.messageIds.length, 1)
    assert.equal(project.messages.get(thread.messageIds[0]).text, '新话')
    assert.equal(project.messages.get(thread.messageIds[0]).attachments[0].revision, 1)
    assert.equal(thread.materials.length, 1)
    assert.equal(thread.materials[0].source, 'shared')
    assert.equal(project.events.filter(e => e.type === 'message.attachments').length, 1)
    assert.equal(project.events.find(e => e.type === 'message.posted').removed, undefined)
  }
  assert.deepEqual(f.warnings, [])
})

test('an edit replacing a picture fences the earlier import, including when the new message has no words', async t => {
  const f = await fixture(t), release = f.hold()
  const old = user('old', '旧', image('a.png')), first = f.insert(f.task, old)
  f.emit('discarded', f.task, old)
  const second = f.insert(f.task, user('old', '', image('b.png')))
  release(); await Promise.all([first, second])
  const thread = f.project.threads.get(f.threadId)
  assert.equal(f.project.messages.get(thread.messageIds[0]).text, '（发了附件）')
  assert.equal(thread.materials.length, 1)
  assert.match(thread.materials[0].path, /b[.]png$/)
})

test('a failed sibling stays opaque while successful imports on either side become pinned files', async t => {
  const f = await fixture(t)
  const file = { type: 'file', attachment: { attachmentId: 'c', name: 'c.txt', bytes: 5 } }
  await f.insert(f.chat, user('mixed', '', image('a.png'), image('missing.png'), file))
  const msg = f.project.chat.map(id => f.project.messages.get(id)).find(m => m?.nativeId === 'mixed')
  assert.deepEqual(msg.media.map(m => m.attachmentId), ['image-missing.png'])
  assert.deepEqual(msg.attachments.map(a => a.revision), [1, 1])
  assert.equal(f.warnings.length, 1)
})

test('switching executors forwards image-only and mixed prompts once, in order, even when removal emits discarded', async t => {
  const f = await fixture(t), release = f.hold()
  f.driver.external = { provider: () => 'claude' }
  f.bind(f.key, 'external', 'claude')
  const a = user('a', '', image('a.png'))
  const first = f.insert(f.task, a)
  const second = f.insert(f.task, user('b', '按图做', image('b.png')))
  const third = f.insert(f.task, user('c', '补充'))
  assert.equal(f.queued.size, 0)
  assert.equal(f.delivered.length, 0)
  assert.equal(f.project.threads.get(f.threadId).materials.length, 2)
  release(); await Promise.all([first, second, third])
  await f.insert(f.task, a)
  const shown = f.delivered.filter(e => e.type === 'message.posted')
  assert.deepEqual(shown.map(e => e.text), ['（发了附件）', '按图做', '补充'])
  assert.deepEqual(shown.map(e => e.atDelivery.attachments?.[0]?.revision), [1, 1, undefined])
  assert.deepEqual(shown.map(e => e.atDelivery.media ?? []), [[], [], []])
  assert.ok(shown.every(e => e.to.includes(f.key)))
  assert.equal(shown[0].typed, undefined)
  assert.equal(shown[1].typed, '按图做')
  assert.equal(shown[2].typed, '补充')
  const thread = f.replay().threads.get(f.threadId)
  assert.equal(thread.messageIds.length, 3)
  assert.equal(thread.materials.length, 2)
  assert.equal(f.passedOn.has(f.task), true)
  f.emit('claimed', f.task, user('next', '真正的下一轮'))
  assert.equal(f.passedOn.has(f.task), false)
  assert.deepEqual(f.warnings, [])
})
