import test from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { runnerEnv, runnerEnvOverlay, findRunnerExecutable, toolText, commandFor, ExternalRuntime } from '../lib/external-runtime.js'
import { launch, childEnv } from '../computer/system.mjs'
import { Hands } from '../computer/hands.mjs'
import { Settings } from '../computer/settings.mjs'
import { ComputerProgram } from '../lib/computer-program.js'
import { planImapPage, parseImapMessage } from '../lib/connector-imap.js'
import { PERSONAL_NATIVE_TOOLS, restrictPersonalAgent } from '../lib/personal.js'
import { normalizeMembers } from '../lib/members.js'
import { shellPath } from '../lib/worktrees.js'
import { Computers } from '../lib/computers.js'
import { Actions } from '../lib/actions.js'
import { messageAttachments } from '../lib/materials.js'
import { Connectors } from '../lib/connectors.js'
import { ProjectStore } from '../lib/store.js'
import { ensureHub } from '../lib/hub.js'

test('Windows runners keep mixed-case system variables and credentials but still drop unrelated secrets', () => {
  const env = { Path: 'C:\\Windows\\System32', SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\me', APPDATA: 'C:\\Users\\me\\AppData', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local', TEMP: 'C:\\Temp', TMP: 'C:\\Temp', ComSpec: 'C:\\Windows\\System32\\cmd.exe', PATHEXT: '.COM;.EXE;.CMD', HOMEDRIVE: 'C:', HOMEPATH: '\\Users\\me', SecretToken: 'do not pass', CLAUDECODE: '1', ANTHROPIC_API_KEY: 'runners may have their own key' }
  const got = runnerEnv(env, 'win32'), overlay = runnerEnvOverlay(env)
  for (const name of ['Path', 'SystemRoot', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'ComSpec', 'PATHEXT', 'HOMEDRIVE', 'HOMEPATH', 'ANTHROPIC_API_KEY']) assert.equal(got[name], env[name], name)
  assert.equal(Object.hasOwn(got, 'SecretToken'), false)
  assert.equal(Object.hasOwn(got, 'CLAUDECODE'), false)
  assert.equal(overlay.SecretToken, null); assert.equal(overlay.CLAUDECODE, null); assert.equal(Object.hasOwn(overlay, 'Path'), false)
  const posix = runnerEnv({ PATH: '/bin', path: '/should-not-be-duplicated', HOME: '/home/me', Other: 'x' }, 'linux')
  assert.deepEqual(Object.keys(posix).sort(), ['HOME', 'PATH'])
})

test('a Windows runner is found through its .cmd shim and npm node scripts without extensions start with Node', { skip: process.platform !== 'win32' }, t => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-runner-path-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cmd = join(dir, 'claude.cmd'), script = join(dir, 'sdk-bin', 'cli')
  writeFileSync(cmd, '@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (SET "_prog=%dp0%\\node.exe")\r\nendLocal & "%_prog%"  "%dp0%\\sdk-bin\\cli" %*\r\n')
  const found = findRunnerExecutable('claude', { Path: dir, PATHEXT: '.COM;.EXE;.CMD' }, 'win32')
  assert.equal(resolve(found).toLowerCase(), resolve(cmd).toLowerCase())
  assert.equal(resolve(findRunnerExecutable('claude.cmd', { Path: dir, PATHEXT: '.COM;.EXE;.CMD' }, 'win32')).toLowerCase(), resolve(cmd).toLowerCase())
  const started = launch(found, ['--version'])
  assert.equal(started.file, process.execPath)
  assert.deepEqual(started.args, [resolve(script), '--version'])
  assert.equal(toolText({ text: 'plain envelope' }), 'plain envelope')
  assert.equal(toolText({ text: 'has image', image: { bytes: 1 } }), JSON.stringify({ text: 'has image', image: { bytes: 1 } }))
})

test('terminal takeover commands quote for PowerShell on Windows and POSIX shells elsewhere', () => {
  const win = commandFor('claude', 'sess-1', "C:\\Users\\O'Brien\\my project", null, { configPath: 'C:\\Users\\O Brien\\mcp.json', socketPath: '\\\\.\\pipe\\mira' }, 'claude', 'win32')
  assert.match(win, /^Set-Location -LiteralPath 'C:\\Users\\O''Brien\\my project'; claude --mcp-config 'C:\\Users\\O Brien\\mcp\.json' --strict-mcp-config --resume 'sess-1'$/)
  const nix = commandFor('codex', 'sess-2', '/tmp/a b', null, { socketPath: '/tmp/s.sock' }, 'codex', 'linux')
  assert.match(nix, /^cd '\/tmp\/a b' && codex .* resume 'sess-2'$/)
})

test('computer pairing commands use the configured or actually bound device port', () => {
  const program = new ComputerProgram({ port: 18234 })
  assert.equal(program.fixed('127.0.0.1:18199').windows, 'irm http://127.0.0.1:18234/computer/install.ps1 | iex')
  assert.match(program.commands('ABCD', '127.0.0.1:18199').mac, /http:\/\/127\.0\.0\.1:18234\/computer\/install\.sh/)
  program.localPort = 18235
  assert.match(program.fixed('localhost:18199').mac, /http:\/\/localhost:18235\//)
  const configured = new ComputerProgram({ url: 'https://dsh.example.test', port: 18234 })
  assert.equal(configured.fixed('127.0.0.1:18199').windows, 'irm https://dsh.example.test/computer/install.ps1 | iex')
})

test('IMAP pages read the oldest new UIDs first, keep the backlog floor, and reset the watermark on UIDVALIDITY change', () => {
  const found = Array.from({ length: 45 }, (_, i) => 101 + i)
  const since = 1_000, now = 20_000_000
  const first = planImapPage({ uidValidity: '7', cursor: null, since, now, found })
  assert.deepEqual(first.uids, found.slice(0, 20)); assert.equal(first.caughtUp, false); assert.equal(first.cursor.lastUid, 120); assert.equal(first.cursor.since, since)
  const second = planImapPage({ uidValidity: '7', cursor: first.cursor, since, now, found })
  assert.deepEqual(second.uids, found.slice(20, 40)); assert.equal(second.caughtUp, false); assert.equal(second.cursor.lastUid, 140); assert.equal(second.cursor.since, since)
  const third = planImapPage({ uidValidity: '7', cursor: second.cursor, since, now, found })
  assert.deepEqual(third.uids, found.slice(40)); assert.equal(third.caughtUp, true); assert.equal(third.cursor.lastUid, 145); assert.equal(third.cursor.since, now - 300_000)
  const newMailbox = planImapPage({ uidValidity: '8', cursor: { uidValidity: '7', lastUid: 9999, since: 500 }, since, now, found: [] })
  assert.deepEqual(newMailbox.uids, []); assert.equal(newMailbox.cursor.lastUid, 0, 'an empty new UIDVALIDITY never inherits the old mailbox watermark'); assert.equal(newMailbox.caughtUp, true)
})

test('a refreshed token rotated before a failing page request is fingerprinted immediately, so auth-required is not retried every tick', async t => {
  const root = mkdtempSync(join(tmpdir(), 'mira-audit-refresh-'))
  const store = new ProjectStore(join(root, '_hub'), { warn() {} }); store.load(); ensureHub(store)
  const now = Date.parse('2026-12-16T00:00:00Z'), credentialFile = join(root, 'gmail.json')
  writeFileSync(credentialFile, JSON.stringify({ accountId: 'owner@example.invalid', token: 'old-token-0000000001', expiresAt: now - 1000, refreshToken: 'refresh-token-0001', clientId: 'client-id' }), { mode: 0o600 })
  let tokenCalls = 0, pageCalls = 0
  const fetcher = async url => {
    if (String(url) === 'https://oauth2.googleapis.com/token') { tokenCalls++; return new Response(JSON.stringify({ access_token: 'new-access-token-0001', expires_in: 3600 }), { status: 200, headers: { 'content-type': 'application/json' } }) }
    pageCalls++; return new Response(JSON.stringify({ error: { code: 401, message: 'not allowed' } }), { status: 401, headers: { 'content-type': 'application/json' } })
  }
  const connectors = new Connectors(store, { configs: [{ id: 'gmail-1', name: '工作邮箱', provider: 'gmail', accountId: 'owner@example.invalid', credentialFile }], root: join(root, 'state'), now: () => now, fetch: fetcher })
  t.after(() => { connectors.close(); rmSync(root, { recursive: true, force: true }) })
  connectors.configure({ id: 'gmail-1', enabled: true, expectedRevision: 0, requestId: 'enable-gmail-1' })
  const config = connectors.configs.get('gmail-1')
  await connectors.poll(config)
  for (let i = 0; i < 3; i++) await connectors.poll(config)
  const statuses = connectors.hub.events.filter(event => event.type === 'connector.status')
  assert.equal(JSON.parse(readFileSync(credentialFile, 'utf8')).token, 'new-access-token-0001')
  assert.equal(tokenCalls, 1, 'the access token was refreshed once')
  assert.equal(pageCalls, 1, 'authentication-required is deduplicated against the rotated credential, not the pre-refresh one')
  assert.equal(statuses.length, 1); assert.equal(statuses[0].state, 'authentication-required'); assert.equal(connectors.snapshot().items[0].state, 'authentication-required')
})

test('personal assistant keeps the current schedule_view and schedule_edit tools while still denying shell tools', () => {
  for (const name of ['schedule_view', 'schedule_edit']) assert.equal(PERSONAL_NATIVE_TOOLS.includes(name), true)
  let restricted = null, guard = null
  const names = ['hub_reply', 'web_search', 'schedule_list', 'schedule_view', 'schedule_create', 'schedule_edit', 'bash', 'run_code']
  const agent = { ctx: { tools: { registrations: { getAll: () => names.map(name => ({ name })) }, restrict: value => { restricted = value.deny }, guard: fn => { guard = fn } } } }
  restrictPersonalAgent(agent, new Set(['hub_reply']), undefined)
  assert.deepEqual(restricted.sort(), ['bash', 'run_code'])
  assert.equal(guard({ name: 'schedule_view' }), undefined); assert.equal(guard({ name: 'schedule_edit' }), undefined)
  assert.match(guard({ name: 'bash' }), /个人助理不直接跑命令/)
})

test('all outside executors listed by the UI (including OAR runners) pass member validation', () => {
  const previous = [{ id: 'coordinator', kind: 'assistant', role: 'coordinator', name: '协调员', persona: '接话', modelSelection: null, runtimeSelection: null }, { id: 'mira', kind: 'assistant', role: 'memory', name: '记忆助理', persona: '记事', modelSelection: null, runtimeSelection: null }, { id: 'engineer', kind: 'assistant', role: 'worker', name: '工程师', persona: '做事', modelSelection: null, runtimeSelection: null }]
  const engine = previous.find(member => member.id === 'engineer'), input = previous.map(member => { const { kind, ...raw } = member; return member === engine ? { ...raw, runtimeSelection: { provider: 'kimi', deviceId: 'local' } } : raw })
  const saved = normalizeMembers(input, previous).find(member => member.id === 'engineer')
  assert.deepEqual(saved.runtimeSelection, { provider: 'kimi', deviceId: 'local' })
  assert.throws(() => normalizeMembers(previous.map(member => { const { kind, ...raw } = member; return member === engine ? { ...raw, runtimeSelection: { provider: 'not-a-runner' } } : raw }), previous), /运行方式不可用/)
})

test('removing a computer clears project defaults and shared access while leaving explicit task choices for review', t => {
  const appended = []
  const project = { id: 'p_computer', hub: false, defaultComputer: 'c1', computers: new Map([['c1', { folderId: null }]]) }
  const projects = { projects: new Map([[project.id, project]]), append: (projectId, event) => { appended.push({ projectId, ...event }); if (event.type === 'project.computer.default') project.defaultComputer = event.computerId; if (event.type === 'project.computer' && event.use === false) project.computers.delete(event.computerId) } }
  const hubStore = { events: [], get: () => ({ events: [] }), append: (_id, event) => event, touch() {} }
  const computers = new Computers({ hubStore, projects }); t.after(() => computers.stop())
  computers.records.set('c1', { id: 'c1', name: '我的电脑', platform: 'win32', hash: Buffer.alloc(32), paused: false, open: false, info: null })
  computers.remove({ computerId: 'c1' })
  assert.equal(project.defaultComputer, null); assert.equal(project.computers.has('c1'), false)
  assert.deepEqual(appended.map(event => event.type), ['project.computer.default', 'project.computer'])
  assert.equal(appended[0].computerId, null); assert.equal(appended[1].use, false)
})

test('merged client wiring keeps computers reachable, acknowledges only shown notes, and mounts task queue controls', () => {
  const client = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(client, /Array\.isArray\(all\.computers\)/); assert.doesNotMatch(client, /Array\.isArray\(snap\.computers\)/)
  assert.match(client, /visible\.map\(\(\{ item, kept \}\) => h\("div"/); assert.doesNotMatch(client, /rows\.slice\(0, 1\)\.map\(\(\{ item, kept \}\)/)
  assert.match(client, /!peekThread\.sessionId && !peekThread\.dshSessionId/); assert.match(client, /!thread\.sessionId && !thread\.dshSessionId/)
  assert.ok((client.match(/h\(TaskQueueCard, \{ project, thread/g) || []).length >= 3)
  assert.match(client, /place = thread\.computer \?\? null/)
})

test('the live plugin driver combines refreshing project context with the computer note instead of overriding it', () => {
  const index = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')
  assert.match(index, /\[projectLiveContext\(project, key\), key === COORDINATOR/)
  const protocol = readFileSync(new URL('../lib/protocol.js', import.meta.url), 'utf8')
  assert.doesNotMatch(protocol, /以本条为准：这个任务会话/)
})

test('a trashed project also forgets a removed default computer, so restoring it does not wait forever', t => {
  const root = mkdtempSync(join(tmpdir(), 'mira-trash-computer-')); t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ProjectStore(root, { warn() {} }); store.load()
  const made = store.createProject({ name: '回收站电脑测试' }), id = made.projectId
  store.append(id, { type: 'project.computer', computerId: 'c-gone', use: true, folderId: null })
  store.append(id, { type: 'project.computer.default', computerId: 'c-gone' })
  store.append(id, { type: 'project.deleted', by: { kind: 'human', id: 'owner' } })
  const hubStore = { events: [], get: () => ({ events: [] }), append: (_id, event) => ({ ...event, seq: 1, at: Date.now() }), touch() {} }
  const computers = new Computers({ hubStore, projects: store }); t.after(() => computers.stop())
  computers.records.set('c-gone', { id: 'c-gone', name: '旧电脑', platform: 'win32', hash: Buffer.alloc(32), paused: false, open: true, info: null })
  computers.remove({ computerId: 'c-gone' })
  assert.equal(store.trash.get(id).defaultComputer, null); assert.equal(store.trash.get(id).computers.has('c-gone'), false)
  store.append(id, { type: 'project.restored', by: { kind: 'human', id: 'owner' } })
  assert.equal(store.get(id).defaultComputer, null); assert.equal(store.get(id).computers.size, 0)
  const replay = new ProjectStore(root, { warn() {} }); replay.load()
  assert.equal(replay.get(id).defaultComputer, null); assert.equal(replay.get(id).computers.size, 0)
})

test('a refused follow-up leaves a finished task untouched, and only a valid relay reopens and notifies its worker', t => {
  const root = mkdtempSync(join(tmpdir(), 'mira-relay-atomic-')); t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ProjectStore(root, { warn() {} }); store.load()
  const actions = new Actions(store, { deliver() {} })
  const { projectId } = actions.createProject({ name: '转达原子性' })
  const { threadId } = actions.openThread(store.get(projectId), { title: '已完成任务', brief: '做完了', cite_message_ids: [] })
  store.append(projectId, { type: 'thread.updated', threadId, patch: { state: 'done' }, by: { kind: 'assistant', id: 'engineer' } })
  const project = () => store.get(projectId), thread = () => project().threads.get(threadId)
  assert.equal(thread().state, 'done')
  assert.throws(() => actions.miraRelay({ projectId, threadId, text: '  ' }), /消息|空/)

  // Resolving an unresolvable citation used to happen after the reopen event was already written.
  assert.throws(() => actions.relay(project(), 'coordinator', { toKey: 'w:' + threadId, text: '接着做', cite_message_ids: ['latest'] }, { agentId: 'coord-1' }), /latest|原话/)
  assert.equal(thread().state, 'done'); assert.equal(project().events.some(event => event.type === 'thread.reopened'), false)

  const member = project().members.find(entry => entry.id === thread().assignee); member.active = false
  assert.throws(() => actions.miraRelay({ projectId, threadId, text: '再补一项' }), /移出项目/)
  assert.equal(thread().state, 'done'); assert.equal(project().events.some(event => event.type === 'thread.reopened'), false)
  member.active = true

  actions.miraRelay({ projectId, threadId, text: '再补一项' })
  assert.equal(thread().state, 'working')
  const reopened = project().events.filter(event => event.type === 'thread.reopened').at(-1), posted = project().events.filter(event => event.type === 'message.posted').at(-1)
  assert.equal(reopened.to.includes('w:' + threadId), true); assert.equal(posted.to.includes('w:' + threadId), true); assert.equal(posted.text, '再补一项')
})

test('Windows merge hints never leave PowerShell metacharacters in an unquoted or expandable path', () => {
  assert.equal(shellPath('C:\\work\\repo', 'win32'), 'C:\\work\\repo')
  assert.equal(shellPath('C:\\work space\\repo', 'win32'), "'C:\\work space\\repo'")
  // Semicolon, $, backtick, parentheses and an apostrophe are all literal inside the PowerShell single-quoted argument.
  assert.equal(shellPath("C:\\a;calc $env:SECRET `whoami` O'Brien", 'win32'), "'C:\\a;calc $env:SECRET `whoami` O''Brien'")
  assert.equal(shellPath("C:\\x'a", 'linux'), "'C:\\x'\\''a'")
})

test('a legacy message attachment without revision stays pinned to revision 1 metadata, not the newest version', () => {
  const project = { files: new Map([['f1', { id: 'f1', versions: [
    { revision: 1, mime: 'text/plain', size: 3 },
    { revision: 2, mime: 'image/png', size: 999 },
  ] }]]) }
  const [material] = messageAttachments(project, { id: 'm1', attachments: [{ fileId: 'f1', path: 'notes.txt' }] })
  assert.equal(material.revision, 1); assert.equal(material.kind, 'file'); assert.equal(material.mime, 'text/plain'); assert.equal(material.bytes, 3)
  assert.equal(material.id, messageAttachments(project, { id: 'm1', attachments: [{ fileId: 'f1', path: 'notes.txt', revision: 1 }] })[0].id)
})

test('device child environment keeps only system, tool and provider variables, never unrelated terminal secrets', () => {
  const win = childEnv('C:\\safe\\bin', { Path: 'C:\\evil', PATH: 'C:\\evil2', SystemRoot: 'C:\\Windows', PATHEXT: '.EXE;.CMD', USERPROFILE: 'C:\\Users\\me', TEMP: 'C:\\Temp', ANTHROPIC_API_KEY: 'provider-key', OPENAI_API_KEY: 'provider-key-2', AWS_SECRET_ACCESS_KEY: 'must-not-leak', GITHUB_TOKEN: 'must-not-leak', CLAUDECODE: '1', claude_code_session_id: 'parent', DSH_TOKEN: 'parent' }, 'win32')
  assert.equal(win.PATH, 'C:\\safe\\bin'); assert.equal(win.SystemRoot, 'C:\\Windows'); assert.equal(win.USERPROFILE, 'C:\\Users\\me'); assert.equal(win.ANTHROPIC_API_KEY, 'provider-key'); assert.equal(win.OPENAI_API_KEY, 'provider-key-2')
  for (const name of ['Path', 'AWS_SECRET_ACCESS_KEY', 'GITHUB_TOKEN', 'CLAUDECODE', 'claude_code_session_id', 'DSH_TOKEN']) assert.equal(Object.hasOwn(win, name), false, name)
  const nix = childEnv('/safe/bin', { PATH: '/evil', HOME: '/home/me', PATH: '/duplicate', http_proxy: 'http://proxy:8080', LANG: 'zh_CN.UTF-8', AWS_SECRET_ACCESS_KEY: 'no', OPENAI_API_KEY: 'yes', CLAUDE_CODE_SSE_PORT: '9' }, 'linux')
  assert.equal(nix.PATH, '/safe/bin'); assert.equal(nix.http_proxy, 'http://proxy:8080'); assert.equal(nix.HOME, '/home/me'); assert.equal(nix.OPENAI_API_KEY, 'yes'); assert.equal(Object.hasOwn(nix, 'AWS_SECRET_ACCESS_KEY'), false); assert.equal(Object.hasOwn(nix, 'CLAUDE_CODE_SSE_PORT'), false)
})

test('whole-home and mask reads never stream a >4MB NUL-leading or UTF-16 text with live keys, and writes cannot edit key files', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'mira-hands-audit-'))), home = join(root, 'home'), work = join(root, 'work')
  mkdirSync(join(home, 'Documents'), { recursive: true }); mkdirSync(join(work, '.ssh'), { recursive: true })
  const settings = new Settings(join(root, 'settings')), whole = settings.addFolder(home, { label: '个人目录', write: false, whole: true }), writable = settings.addFolder(work, { label: '工作目录', write: true })
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const hands = new Hands(settings), key = 'sk-' + 'a'.repeat(24), big = 'x'.repeat(4 * 1024 * 1024 + 64)
  writeFileSync(join(home, 'Documents', 'nul-log.txt'), '\0' + key + '\n' + big)
  writeFileSync(join(home, 'Documents', 'wide-log.txt'), Buffer.from('日志\n密钥 ' + key + '\n' + '中'.repeat(2 * 1024 * 1024 + 100), 'utf16le'))
  for (const name of ['nul-log.txt', 'wide-log.txt']) for (const mask of [false, true]) await assert.rejects(hands.do('bytes', { base: { folder: whole.id }, path: 'Documents/' + name, mask }), /4 MB|片段/, name + ' mask=' + mask)
  writeFileSync(join(work, '.env'), 'SECRET_ONE=original\n')
  await assert.rejects(hands.do('read', { base: { folder: writable.id }, path: '.env' }), /不给看/)
  assert.equal(readFileSync(join(work, '.env'), 'utf8'), 'SECRET_ONE=original\n')
  await assert.rejects(hands.do('edit', { base: { folder: writable.id }, path: '.env', old: 'SECRET_ONE', new: 'X' }), /密钥/)
  await assert.rejects(hands.do('write', { base: { folder: writable.id }, path: 'sub/.env', text: 'SECRET=overwritten' }), /密钥/)
  const id = '0123456789abcdef', sum = createHash('sha256').update('x').digest('hex'), data = Buffer.from('x').toString('base64')
  await assert.rejects(hands.do('put', { base: { folder: writable.id }, path: '.env', id, size: 1, sha256: sum, offset: 0, data }), /密钥/)
  assert.equal(readFileSync(join(work, '.env'), 'utf8'), 'SECRET_ONE=original\n')
  writeFileSync(join(work, '.ssh', 'config'), 'Host example\n')
  await assert.rejects(hands.do('edit', { base: { folder: writable.id }, path: '.ssh/config', old: 'example', new: 'bad' }), /密钥/)
  const rel = '.mira-materials/abcd1234-token.txt'
  await assert.rejects(hands.do('put', { base: { folder: writable.id }, path: rel, id, size: 1, sha256: sum, offset: 0, data }), /密钥/)
  assert.deepEqual(await hands.do('put', { base: { folder: writable.id }, path: rel, id, size: 1, sha256: sum, offset: 0, data, material: true }), { path: rel, done: true })
  assert.equal(readFileSync(join(work, rel), 'utf8'), 'x')
})

test('refresh failures before any checkpoint authenticate and back off instead of hitting the token endpoint every tick', async t => {
  for (const mode of ['invalid_grant', 'network']) {
    const root = mkdtempSync(join(tmpdir(), 'mira-audit-refresh-fail-'))
    const store = new ProjectStore(join(root, '_hub'), { warn() {} }); store.load(); ensureHub(store)
    let now = Date.parse('2026-12-16T00:00:00Z'); const credentialFile = join(root, 'gmail.json')
    writeFileSync(credentialFile, JSON.stringify({ accountId: 'owner@example.invalid', token: 'old-token-0000000001', expiresAt: now - 1000, refreshToken: 'refresh-token-0001', clientId: 'client-id' }), { mode: 0o600 })
    let tokenCalls = 0, pageCalls = 0
    const fetcher = async url => {
      if (String(url) === 'https://oauth2.googleapis.com/token') {
        tokenCalls++
        if (mode === 'invalid_grant') return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400, headers: { 'content-type': 'application/json' } })
        throw new TypeError('network down')
      }
      pageCalls++; return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const connectors = new Connectors(store, { configs: [{ id: 'gmail-1', name: '工作邮箱', provider: 'gmail', accountId: 'owner@example.invalid', credentialFile }], root: join(root, 'state'), now: () => now, fetch: fetcher })
    try {
      connectors.configure({ id: 'gmail-1', enabled: true, expectedRevision: 0, requestId: 'enable-gmail-1' })
      const config = connectors.configs.get('gmail-1'), statuses = () => connectors.hub.events.filter(event => event.type === 'connector.status')
      await connectors.poll(config); await connectors.poll(config); await connectors.poll(config)
      assert.equal(tokenCalls, 1, mode + ': repeated ticks must not re-POST while the credential fingerprint is unchanged or backing off')
      assert.equal(pageCalls, 0); assert.equal(statuses().length, 1); assert.equal(statuses()[0].state, mode === 'invalid_grant' ? 'authentication-required' : 'error')
      assert.ok(JSON.parse(readFileSync(credentialFile, 'utf8')).refreshToken, 'a failed refresh keeps the credential file intact')
      if (mode === 'network') {
        now += 61_000; await connectors.poll(config)
        assert.equal(tokenCalls, 2); assert.equal(statuses().length, 2); assert.equal(statuses()[1].failures, 2); assert.ok(statuses()[1].nextAttemptAt >= now + 120_000)
        await connectors.poll(config); assert.equal(tokenCalls, 2)
      }
    } finally { connectors.close(); rmSync(root, { recursive: true, force: true }) }
  }
})

test('HTML mail with an out-of-range numeric entity parses to a replacement character instead of freezing IMAP sync', () => {
  const raw = Buffer.from('Content-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n<p>bad &#99999999; ent &amp; &#65;</p><p>second line</p>')
  const parsed = parseImapMessage(raw, 'INTERNALDATE "16-Dec-2026 10:00:00 +0800"', 1)
  assert.equal(parsed.subject, '(无主题)'); assert.match(parsed.text, /bad \uFFFD ent & A\nsecond line/); assert.equal(Number.isFinite(parsed.occurredAt), true)
})

test('withdrawing an unread relay or owner message restores the closed task and removes its stale reopening notification', t => {
  const root = mkdtempSync(join(tmpdir(), 'mira-withdraw-reopen-')); t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ProjectStore(root, { warn() {} }); store.load()
  const actions = new Actions(store, { deliver() {} })
  const { projectId } = actions.createProject({ name: '重开撤回' }), project = () => store.get(projectId)
  const { threadId } = actions.openThread(project(), { title: '已交付任务', brief: '做完了', cite_message_ids: [] }), thread = () => project().threads.get(threadId), key = 'w:' + threadId
  store.append(projectId, { type: 'inbox.acked', key, cursor: project().seq })
  for (let round = 0; round < 2; round++) {
    store.append(projectId, { type: 'thread.updated', threadId, patch: { state: 'done', resolved: true }, by: { kind: 'owner' } })
    if (round === 0) {
      const sent = actions.relay(project(), 'coordinator', { toKey: key, text: '补充说明', cite_message_ids: [] }, { agentId: 'coord' })
      assert.equal(thread().state, 'working'); assert.equal(thread().resolved, false)
      assert.ok(store.unread(project(), key).some(e => e.type === 'relay.sent'))
      actions.removeRelay({ projectId, relayId: sent.relayId })
      assert.equal(thread().state, 'done'); assert.equal(thread().resolved, true)
      assert.deepEqual(store.unread(project(), key), [], 'the withdrawn relay and its reopening no longer wake the worker')
    } else {
      const posted = actions.ownerPost({ projectId, threadId, text: '再补一句' })
      assert.equal(thread().state, 'working')
      store.append(projectId, { type: 'message.removed', messageId: posted.messageId })
      assert.equal(thread().state, 'done'); assert.equal(thread().resolved, true); assert.deepEqual(store.unread(project(), key), [])
    }
  }
  const reopened = project().events.filter(event => event.type === 'thread.reopened')
  assert.equal(reopened.length, 2); assert.equal(reopened.every(event => event.removed === true), true)
  const replay = new ProjectStore(root, { warn() {} }); replay.load()
  assert.equal(replay.get(projectId).threads.get(threadId).state, 'done'); assert.equal(replay.get(projectId).threads.get(threadId).resolved, true)

  // A later real message means the task legitimately moved on; withdrawing the old relay must not close it again.
  store.append(projectId, { type: 'thread.updated', threadId, patch: { state: 'done', resolved: true } })
  const sent = actions.relay(project(), 'coordinator', { toKey: key, text: '先接着做', cite_message_ids: [] }, { agentId: 'coord' })
  actions.ownerPost({ projectId, threadId, text: '新的要求' })
  actions.removeRelay({ projectId, relayId: sent.relayId })
  assert.equal(thread().state, 'working'); assert.equal(thread().resolved, false)
})

test('a finished task refuses late decisions and a withdrawn @Mira chat no longer triggers the mention guard', t => {
  const root = mkdtempSync(join(tmpdir(), 'mira-closed-decision-')); t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ProjectStore(root, { warn() {} }); store.load()
  const actions = new Actions(store, { deliver() {} })
  const { projectId } = actions.createProject({ name: '关闭状态' }), project = () => store.get(projectId)
  const { threadId } = actions.openThread(project(), { title: '已完成', brief: '做完了', cite_message_ids: [] })
  store.append(projectId, { type: 'thread.updated', threadId, patch: { state: 'done', resolved: true } })
  assert.throws(() => actions.requestDecision(project(), 'w:' + threadId, { question: '还能改吗', options: [{ label: '能' }, { label: '不能' }] }), /完成或归档/)
  assert.equal(project().threads.get(threadId).state, 'done'); assert.equal(project().decisions.size, 0)
  // A malformed legacy log with a late decision event also cannot move the closed task on replay.
  store.append(projectId, { type: 'decision.requested', decisionId: 'd_late', threadId, question: '旧日志', options: [{ label: 'A' }, { label: 'B' }], messageId: 'm_late' })
  assert.equal(project().threads.get(threadId).state, 'done'); assert.equal(project().decisions.has('d_late'), false)

  const chat = actions.ownerPost({ projectId, text: '请 @Mira 记一下这个偏好' })
  assert.equal(actions.lastOwnerChatMentionedMira(project()), true)
  store.append(projectId, { type: 'message.removed', messageId: chat.messageId })
  assert.equal(actions.lastOwnerChatMentionedMira(project()), false)
})

test('a remote round is not watchdog-killed while queued, only after the computer reports it started, and cancellation is not retried as a resume failure', async () => {
  const runtime = Object.create(ExternalRuntime.prototype)
  runtime.active = new Map(); runtime.timeoutMs = -119990; runtime.ctx = { logger: { warn() {} } }; runtime.started = () => {}; runtime.noteRemoteSession = () => {}; runtime.modelFor = () => null
  let cancelled = null, report
  runtime.computers = {
    get: () => ({ name: '测试电脑', platform: 'win32' }), info: () => ({ executors: { claude: true } }),
    startRun: (_place, opts) => {
      report = opts.on
      return { done: new Promise((_resolve, reject) => { runtime.cancelForTest = reason => { cancelled = reason; reject(Object.assign(new Error(reason), { cancelled: true })) } }), cancel: reason => runtime.cancelForTest(reason) }
    },
  }
  const job = runtime.runOnComputer({ id: 'p_queue', name: '队列测试' }, 'w:t', { runtime: 'claude' }, 'pc_1', 'do work', null)
  await new Promise(done => setTimeout(done, 40))
  assert.equal(cancelled, null, 'queue time alone must not fire the watchdog')
  report({ t: 'folder', path: 'C:/work' })
  await assert.rejects(job, error => error.cancelled === true && /超时/.test(error.message))
  assert.match(cancelled, /超时/)
})

test('cancelling a remote run rejects with an explicit cancelled marker, distinct from a resume failure', async () => {
  const hubStore = { events: [], get: () => ({ events: [] }), append: (_id, event) => ({ ...event, seq: 1, at: Date.now() }), touch() {} }
  const computers = new Computers({ hubStore }); try {
    computers.records.set('c1', { id: 'c1', name: '电脑', platform: 'win32', hash: Buffer.alloc(32), paused: false, open: true, info: null })
    const run = computers.startRun('c1', { projectId: 'p', key: 'w:t', job: {}, context: {}, on: () => {} })
    run.cancel('超时')
    await assert.rejects(run.done, error => error.cancelled === true && error.started === false && error.lost === false)
  } finally { computers.stop() }
})

test('a timed-out Windows runner terminates its spawned child process tree as well as the runner', { timeout: 20000 }, async t => {
  const runtime = new ExternalRuntime({}, {}, {}, {}, [], { timeoutMs: 1800, inactivityMs: 5000, executables: { claude: process.execPath } })
  let childPid = null
  const script = "const {spawn}=require('child_process');const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});console.log('CHILD:'+child.pid);setInterval(()=>{},1000)"
  await assert.rejects(runtime.runProcess({ id: 'p_tree' }, 'w:t', { runtime: 'claude' }, process.execPath, ['-e', script], process.cwd(), line => {
    const found = /^CHILD:(\d+)/.exec(line); if (found) childPid = Number(found[1])
  }), /执行失败/)
  assert.ok(Number.isSafeInteger(childPid) && childPid > 0, 'the runner reported its child pid')
  let alive = true
  for (let i = 0; i < 30; i++) {
    try { process.kill(childPid, 0); await new Promise(done => setTimeout(done, 100)) } catch { alive = false; break }
  }
  if (alive) t.after(() => { try { process.kill(childPid, 'SIGKILL') } catch {} })
  assert.equal(alive, false, 'the spawned child must be gone after the runner timeout')
})

test('packaging includes the computer modules loadable from the distributed package, and wake routing carries project-memory and hub identities', () => {
  const pack = readFileSync(new URL('../../scripts/pack-npm.sh', import.meta.url), 'utf8')
  assert.match(pack, /\$ROOT\/plugin\/computer/); assert.match(pack, /'computer'/); assert.doesNotMatch(pack, /files: \['lib', 'cordis\.patch\.yml'/)
  const http = readFileSync(new URL('../lib/http.js', import.meta.url), 'utf8'), client = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(http, /miraSessionId: p\.sessions\.get\(MIRA\)\?\.sessionId/); assert.match(http, /chatSessionId: p\.sessions\.get\(COORDINATOR\)\?\.sessionId/); assert.ok(http.indexOf('miraSessionId:') > http.indexOf('chatSessionId: p.sessions.get(COORDINATOR)'))
  assert.match(client, /item\.miraSessionId === onScreen/); assert.match(client, /hubWake \? "hub"/)
})
