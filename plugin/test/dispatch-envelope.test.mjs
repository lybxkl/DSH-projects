import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ProjectStore, COORDINATOR, workerKey } from '../lib/store.js'
import { Actions } from '../lib/actions.js'
import { DISPATCH_MODES, dispatchIntent } from '../lib/dispatch-intent.js'
import { createTools } from '../lib/tools.js'

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dispatch-envelope-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const load = () => { const store = new ProjectStore(dir, { warn() {} }); store.load(); return store }
  const store = load(), sent = []
  const driver = { deliver(e) { sent.push(e) }, currentOwnerMessage() { return this.claim ?? null }, turnOf() { return this.turn } }
  const actions = new Actions(store, driver)
  const { projectId } = actions.createProject({ name: '派单' })
  const project = store.get(projectId)
  store.append(projectId, { type: 'session.bound', key: COORDINATOR, sessionId: 'c', assignee: COORDINATOR })
  const tools = createTools({ defineTool: d => d, store, driver, actions })
  const call = (name, args, callId) => tools.find(t => t.definition.name === name).definition.execute(args, { agent: { id: 'c' }, callId })
  const open = (title, extra = {}, id) => call('open_thread', { title, brief: title, ...extra }, id)
  const relay = (thread_id, extra = {}) => call('message_thread', { thread_id, text: '按这条要求继续', ...extra })
  const say = (text, files = [], extra = {}) => store.append(projectId, { type: 'message.posted', messageId: store.newMessageId(),
    native: true, nativeId: `native-${project.seq}`, author: { kind: 'human', id: 'owner' }, trust: 'principal', threadId: null, text,
    media: files.map(name => ({ name, id: `mat_${name}`, kind: 'file', source: 'attachment' })), to: [], ...extra })
  const claim = m => { driver.claim = { projectId, messageId: m.nativeId } }
  const opened = () => project.events.findLast(e => e.type === 'thread.opened')
  const relayed = () => project.events.findLast(e => e.type === 'relay.sent')
  return { project, projectId, store, load, driver, actions, say, claim, open, relay, opened, relayed, sent, call }
}

test('native claim wins over queued B, including cutoff, direct media and the next dispatch of B', async t => {
  const f = setup(t)
  const a = f.say('只分析 A，不要改代码', ['A'])
  f.claim(a)
  const b = f.say('处理 B', ['B'])
  f.driver.turn = { ownerWords: [b.messageId] }
  const feedback = await f.open('查原因', { mode: 'implementation', scope: '首页', constraints: ['不改代码'], acceptance: ['解释原因'] })
  const event = f.opened()
  assert.match(feedback, /模式 analysis/)
  assert.deepEqual(event.envelope.sourceIds, [a.messageId])
  assert.equal(event.envelope.cutoffSeq, a.seq)
  assert.equal('readOnly' in event.envelope, false)
  assert.deepEqual(event.materials.map(m => m.messageId), [a.messageId])
  await assert.rejects(f.open('提前派发', { cite_message_ids: [b.messageId] }), /晚于/)
  await f.relay(event.threadId, { text: '补充 A' })
  assert.deepEqual(f.relayed().cited.map(m => m.id), [a.messageId])
  f.claim(f.say('接着用刚发的文件'))
  await f.open('处理后续文件')
  assert.deepEqual(f.opened().envelope.contextSourceIds, [b.messageId])
  assert.deepEqual(f.opened().materials.map(m => m.messageId), [b.messageId])
})

test('without a claim no recent words leak; [] means none and forged or missing latest fails before mutation', async t => {
  const f = setup(t)
  const a = f.say('私有内容', ['secret'])
  await f.open('无引用')
  const target = f.opened()
  assert.deepEqual(target.cited, []); assert.deepEqual(target.materials, [])
  await assert.rejects(f.open('猜测', { cite_message_ids: ['latest'] }), /这一轮里没有用户消息/)
  assert.throws(() => f.actions.openThread(f.project, { title: 'x', brief: 'x', cite_message_ids: ['latest'] }), /这一轮里没有用户消息/)
  for (const fake of [{ author: { kind: 'assistant', id: 'owner' } }, { trust: 'relay' }, { author: { kind: 'human', id: 'stranger' } }]) {
    const m = f.say('冒充', [], fake)
    await assert.rejects(f.open('冒充', { cite_message_ids: [m.messageId] }), /只能引用用户原话/)
    await assert.rejects(f.relay(target.threadId, { cite_message_ids: [m.messageId] }), /只能引用用户原话/)
  }
  f.claim(a)
  await f.relay(target.threadId, { cite_message_ids: [] })
  assert.deepEqual(f.relayed().cited, []); assert.deepEqual(f.relayed().materials, [])
  assert.equal(f.project.threads.size, 1)
})

test('wake batch retains recent eight and reports automatic and material truncation', async t => {
  const f = setup(t)
  const words = Array.from({ length: 10 }, (_, i) => f.say(`需求 ${i}`, Array.from({ length: 5 }, (_, j) => `${i}-${j}`)))
  f.driver.turn = { ownerWords: words.map(e => e.messageId) }
  f.say('尚未唤醒', ['later'])
  const result = await f.open('批量处理')
  assert.match(result, /最近 8 条，另 2 条未带上/)
  assert.match(result, /另有 18 份材料未带上/)
  assert.deepEqual(f.opened().envelope.sourceIds, words.slice(-8).map(m => m.messageId))
  assert.equal(f.opened().envelope.cutoffSeq, words.at(-1).seq)
  assert.equal(f.opened().materials.length, 32)
  assert.deepEqual(f.opened().envelope.contextSourceIds, [], 'direct materials fill the cap before pending context is added')
  await f.relay(f.opened().threadId, { cite_message_ids: ['latest'] })
  assert.deepEqual(f.relayed().cited.map(c => c.id), [words.at(-1).messageId])
})

test('a consumed relay, addressed worker material or unrelated handoff is not a pending attachment', async t => {
  const f = setup(t)
  await f.open('原单')
  const { threadId } = f.opened()
  f.claim(f.say('补充材料', ['old']))
  await f.relay(threadId)
  f.say('只给这个任务', ['worker'], { to: [workerKey(threadId)] })
  f.say('另一份需求', ['other'], { handoff: { note: '另一单' } })
  f.claim(f.say('独立任务'))
  await f.open('执行新任务')
  assert.deepEqual(f.opened().materials, [])
})

test('dispatch replay reuses one event, but a separate objective and withdrawn relay remain dispatchable', async t => {
  const f = setup(t)
  f.claim(f.say('两项工作'))
  await f.open('第一项')
  const { threadId } = f.opened()
  assert.match(await f.open('第一项'), /未重复派发/)
  await f.open('第二项')
  assert.equal(f.project.threads.size, 2)
  await f.relay(threadId)
  assert.match(await f.relay(threadId), /未重复发送/)
  assert.equal(f.sent.filter(e => e.type === 'relay.sent').length, 1)
  const store = f.load(), project = store.get(f.projectId), replay = new Actions(store, f.driver)
  const same = replay.openThread(project, { title: '第一项', brief: '第一项' }, { agentId: 'c' })
  assert.equal(same.threadId, threadId); assert.equal(same.repeated, true)
  store.append(project.id, { type: 'relay.removed', relayId: f.relayed().relayId, threadId })
  const sent = replay.relay(project, COORDINATOR, { toKey: workerKey(threadId), text: '按这条要求继续' }, { agentId: 'c' })
  assert.notEqual(sent.relayId, f.relayed().relayId)
})

test('intent normalizes global read-only restrictions without misreading scoped boundaries', () => {
  for (const said of ['只分析原因，不要改代码', '只读', '只读模式检查一下这个项目', '设为只读，不要改代码', '只读一下代码', '恢复只读权限', '请先只读检查一下', '麻烦先只读看一下', '先只读吧', 'please read only', 'please read-only', 'only read the code, do not change it', 'keep it read-only, just review', '先只读审查一下影响范围，不要修改代码', 'read-only, analyze only', '不要修复按钮，只要解释', '不要修改项目代码，请只分析', 'Do not change code, just explain', 'Do not modify the project, fix nothing']) {
    assert.equal(dispatchIntent(said), 'analysis', said)
  }
  for (const said of ['请修复按钮，不要修改其他文件', '请继续实施，修完边界后运行相关测试', '请继续刚才的修复', '请审查并修复', '不要修改其他文件，直接修复按钮', "Don't change other files, fix this bug", '别只分析，直接修复', '不要仅仅审查，请直接实施', '不是只读，请直接改代码', '别只做分析，直接改', '不只读代码，直接修复', 'not just analyze, implement the fix', "don't only review, fix it", 'not just read the code, fix it', '修好项目派发子任务的只读权限问题', '子任务权限全是只读，帮我改成可写', '把只读改成可写', '取消子任务的只读限制', '解除只读', 'fix the read-only permission bug', '修复任务只读无法修改的问题',
    '不要修改项目名称，直接修复按钮', '不要修改文件权限，修复按钮', '不要修改代码逻辑，直接修复按钮', "Don't change the config, fix the button", 'Do not modify database.yml, fix the login bug', "Don't change file permissions, fix the button",
    '只要检查通过就修复按钮', '只要审查通过就修复按钮', '只要分析通过就修复按钮', '请修复登录问题，并确认是否通过测试', '请修复这个 bug，确认是否有效', '请修复这个 bug 好吗？']) {
    assert.equal(dispatchIntent(said), 'implementation', said)
  }
  for (const said of ['继续', '这个修复需要多久', '分析如何优化性能', '先评估再决定是否实施', '改天再聊', '改名不是现在的重点', '可以修复这个按钮吗？', '先确认是否通过测试', '不要修改项目名称', "Don't change the config", '为什么项目派发的子任务，权限全是只读，我还修改不了？']) {
    assert.equal(dispatchIntent(said), undefined, said)
  }
})

test('talking about read-only permissions does not dispatch the fix itself as read-only', async t => {
  const f = setup(t)
  f.claim(f.say('修好项目派发子任务的只读权限问题'))
  await f.open('修复只读权限', { mode: 'implementation' })
  assert.equal(f.opened().envelope.mode, 'implementation')
  assert.equal('readOnly' in f.opened().envelope, false)
  f.claim(f.say('把只读改成可写'))
  await f.open('解除只读限制')
  assert.equal(f.opened().envelope.mode, 'implementation')
  assert.equal('readOnly' in f.opened().envelope, false)
  f.claim(f.say('只读检查一下子任务的权限逻辑'))
  await f.open('检查权限逻辑', { mode: 'implementation' })
  assert.equal(f.opened().envelope.mode, 'analysis')
  assert.equal('readOnly' in f.opened().envelope, false, 'the mode label no longer carries a permission')
})

test('every supported mode is accepted for a neutral request and read-only modes are normalized', async t => {
  const f = setup(t)
  f.claim(f.say('请处理这个事项'))
  for (const [index, mode] of DISPATCH_MODES.entries()) {
    await f.open('事项' + index, { mode, scope: '本次范围内的内容', constraints: ['不要修改其他文件'], acceptance: ['给出明确结果'], dependencies: [] })
    const envelope = f.opened().envelope
    assert.equal(envelope.mode, mode)
    assert.equal('readOnly' in envelope, false, 'DSH owns permission; the envelope only names the work mode')
    assert.equal(envelope.scope, '本次范围内的内容')
    assert.deepEqual(envelope.constraints, ['不要修改其他文件'])
    assert.deepEqual(envelope.acceptance, ['给出明确结果'])
    assert.deepEqual(envelope.dependencies, [])
    assert.equal(envelope.version, 1)
  }
  assert.equal(f.project.threads.size, DISPATCH_MODES.length)
})

test('a scoped prohibition stays implementation, while a global read-only instruction overrides the requested mode', async t => {
  const f = setup(t)
  f.claim(f.say('请修复按钮，不要修改其他文件'))
  await f.open('修按钮', { mode: 'implementation' })
  assert.equal(f.opened().envelope.mode, 'implementation'); assert.equal('readOnly' in f.opened().envelope, false)
  f.claim(f.say('只分析原因，不要改代码'))
  await f.open('查原因', { mode: 'implementation' })
  assert.equal(f.opened().envelope.mode, 'analysis'); assert.equal('readOnly' in f.opened().envelope, false)
})
test('envelope covers all modes, explicit fields, dependency validation and mode relays without any permission flag', async t => {
  const f = setup(t)
  const opening = f.say('只调研，不改代码', ['pdf'])
  f.claim(opening)
  await f.open('分析原任务', { mode: 'analysis' })
  const ro = f.opened()
  assert.deepEqual(Object.keys(ro.envelope).sort(), ['acceptance', 'constraints', 'contextSourceIds', 'cutoffSeq', 'dependencies', 'mode', 'objective', 'scope', 'sourceIds', 'version'])
  assert.equal(ro.envelope.version, 1); assert.equal(ro.envelope.mode, 'analysis')
  await assert.rejects(f.open('依赖不存在', { dependencies: ['t_missing'] }), /dependencies/)
  await assert.rejects(f.open('非法模式', { mode: 'invalid' }), /mode 必须是/)
  // A related task is an independent task: the old task's mode is not a permission to inherit, so an explicit implementation stays implementation.
  f.claim(f.say('接着做下一步'))
  await f.open('接续任务', { related_thread_id: ro.threadId, mode: 'implementation' })
  assert.equal(f.opened().envelope.mode, 'implementation')
  // Switching the mode on an existing task needs fresh words; the platform only changes the label, not permissions.
  await assert.rejects(f.relay(ro.threadId, { cite_message_ids: [opening.messageId], mode: 'implementation' }), /切换模式要引用/)
  const go = f.say('请开始实施，修复登录问题，完成后运行相关测试')
  f.claim(go)
  const receipt = await f.relay(ro.threadId, { cite_message_ids: ['latest'], mode: 'implementation' })
  assert.match(receipt, /模式 implementation/)
  assert.deepEqual(f.relayed().modeChange, { mode: 'implementation', sourceIds: [go.messageId], cutoffSeq: go.seq })
  await assert.rejects(f.open('错误依赖', { dependencies: [ro.threadId], mode: 'analysis', objective: '', scope: 'x' }), /objective/)
  const target = () => f.project.threads.get(ro.threadId)
  assert.equal(target().envelope.mode, 'implementation'); assert.equal('readOnly' in target().envelope, false); assert.equal(target().envelope.modeSeq, go.seq)
  assert.equal(f.project.threads.size, 2, 'invalid follow-ups created no additional tasks')
  assert.match(await f.relay(ro.threadId, { cite_message_ids: ['latest'], mode: 'implementation' }), /未重复发送/)
  assert.throws(() => f.actions.relay(f.project, workerKey(ro.threadId), { toKey: workerKey(ro.threadId), text: '偷偷改成实施', mode: 'implementation' }), /只有协调员/)
  // A new read-only-sounding message without an explicit mode no longer silently rewrites the task mode or blocks writes.
  const stop = f.say('先只读审查一下影响范围，不要修改代码')
  f.claim(stop)
  const plain = await f.relay(ro.threadId, { cite_message_ids: ['latest'] })
  assert.equal(plain.mode, undefined)
  assert.equal(target().envelope.mode, 'implementation'); assert.equal('readOnly' in target().envelope, false)
  const again = f.say('请继续实施，修完边界后运行相关测试以确保修复有效')
  f.claim(again)
  await f.relay(ro.threadId, { cite_message_ids: ['latest'], mode: 'analysis' })
  assert.equal(target().envelope.mode, 'analysis')
  assert.equal(target().relays.findLast(item => item.id === f.relayed().relayId).previousEnvelope.mode, 'implementation')
  await f.actions.removeRelay({ projectId: f.projectId, relayId: f.relayed().relayId })
  assert.equal(target().envelope.mode, 'implementation'); assert.equal('readOnly' in target().envelope, false)
  const replay = f.load().get(f.projectId)
  assert.equal(replay.threads.get(ro.threadId).envelope.mode, 'implementation')
  assert.equal(replay.threads.get(ro.threadId).envelope.modeSeq, go.seq)
})
