import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { accessSync, chmodSync, constants, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { defaultFolder, folderName as folderNameFor } from './folders.js'
import { COMPUTER_EXECUTORS, COMPUTER_PLATFORMS, placeOf, cutNotice } from './computers.js'
import { decodeFileChunk } from './files.js'
import { launch, killPid } from '../computer/system.mjs'
import { isReadOnlyEnvelope } from './workspace-lease.js'

/** Run by this file's own launchers; they also have a takeover command for a terminal. */
export const LEGACY_PROVIDERS = ['claude', 'codex']
/**
 * 2026-11-25: every other outside agent goes through oar (@botiverse/oar, the Open Agent Runtime): one API for each
 * coding agent's own CLI, with our tools served to it over MCP. Cursor and Devin are not listed: they refuse a served
 * MCP server with credentials, so they could not use the project tools.
 */
export const OAR_PROVIDERS = ['kimi', 'opencode', 'qwen', 'grok', 'factory', 'qoder', 'codebuddy', 'antigravity']
/**
 * 2026-12-01: Antigravity refuses one too (it writes a tool server's entry, header and env values included, into its
 * conversation database), but attaches an entry that carries none. So it gets the bridge Claude Code and Codex use:
 * a local program on a private socket, whose entry is only a command and a path.
 */
export const OAR_SOCKET_PROVIDERS = ['antigravity']
export const EXTERNAL_PROVIDERS = [...LEGACY_PROVIDERS, ...OAR_PROVIDERS]
export const RUNTIME_LABELS = {
  dsh: 'DSH', claude: 'Claude Code', codex: 'Codex', kimi: 'Kimi Code', opencode: 'OpenCode', qwen: 'Qwen Code',
  grok: 'Grok Build', factory: 'Factory Droid', qoder: 'Qoder', codebuddy: 'CodeBuddy Code', antigravity: 'Antigravity',
}

// A runner that is signed out, or whose sign-in expired, fails with its own English text (E2E #17: 「Your access token
// could not be refreshed…」 in 进展). Matched on the runner's own failure text only; anything else passes through.
const SIGNED_OUT = /refresh token|access token|sign(ed)? ?in|log(ged)? ?(in|out)|oauth|authenticat|unauthori[sz]ed|\b401\b/i

/** The runner's sign-in failure, said as what happened and the way out; other errors unchanged. */
export function signInError(runtime, error, computer = null) {
  if (error?.stale || error?.lost || error?.cancelled || !EXTERNAL_PROVIDERS.includes(runtime) || !SIGNED_OUT.test(String(error?.message ?? error))) return error
  const label = RUNTIME_LABELS[runtime]
  if (computer) return new Error(`「${computer}」上的 ${label} 没登录或登录已过期。在那台电脑上${runtime === 'codex' ? '打开终端运行 codex login' : `打开终端运行 ${runtime}，再输入 /login`}，登录后再试；或者在任务里把执行方式换回 DSH。`, { cause: error })
  return new Error(`这台机器上的 ${label} 没登录或登录已过期。${runtime === 'codex' ? '在这台机器上运行 codex login 重新登录' : `在这台机器上重新登录 ${label} `}后再试，或者在任务里把执行方式换回 DSH。`, { cause: error })
}

/** The project tools an outside runner gets: looking at the owner's other computers too, but not DSH's hands on one (a runner there has its own). */
const RUNNER_TOOL = ({ role, hands }) => hands !== true && (role === 'any' || role === 'worker' || role === 'project')
const MCP_PATH = fileURLToPath(new URL('./external-mcp.js', import.meta.url))
const MAX_ERROR = 4000
const deliveryHint = '交付前先发布成品；若有 complete_delivery，用它一次提交说明、附件和待验收状态，不要重复发消息；没有时使用 post_message 和 update_card。'

function checkRunnerAccess(project, key) {
  if (key.startsWith('w:') && isReadOnlyEnvelope(project.threads?.get(key.slice(2))?.envelope)) throw new Error('这是只读任务，外部执行者无法保证只读。请在任务里切换为 DSH 后重试。')
}

// A retried MCP request can arrive before its first execution resolves. Share the outcome, not the side effect.
function oncePerCall() {
  const calls = new Map()
  return (id, input, execute) => {
    const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex')
    const known = calls.get(id)
    if (known) {
      if (known.fingerprint !== fingerprint) throw new Error('同一工具调用编号的参数不一致')
      return known.promise
    }
    if (calls.size >= 2048) throw new Error('本轮工具调用过多，请开启下一轮')
    const promise = Promise.resolve().then(execute)
    calls.set(id, { fingerprint, promise })
    return promise
  }
}
/** Said to a runner that picks its own earlier session of this task back up, in place of the "new session" notice. */
export const RETURN_NOTICE = '## 回到这个任务\n这个任务之前由你做过一段，现在又交回给你。你自己的对话记录还在，但你不在的这段时间里，别的执行者可能动过任务卡和工作区，项目配置也可能改过（以这次给你的角色说明为准）。先 inbox_read，再看任务卡和工作区现在的样子，然后接着做；不用在回复里宣布这件事。'

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`
}

function tomlString(value) {
  return JSON.stringify(String(value))
}

function schemaValue(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const result = {}, required = []
  for (const [key, child] of Object.entries(value)) {
    if (key === 'required' && typeof child === 'boolean') continue
    if (key === 'properties') {
      result.properties = {}
      for (const [name, property] of Object.entries(child)) {
        result.properties[name] = schemaValue(property)
        if (property?.required === true) required.push(name)
      }
    } else if (key === 'items') result.items = schemaValue(child)
    else result[key] = child
  }
  if (required.length) result.required = required
  return result
}

/**
 * A tool's input schema for an outside runner. DSH's defineTool has already turned the parameter spec into JSON Schema
 * ({ type: 'object', properties, required }); wrapping that again gave every runner a schema whose `properties.type`
 * was the string 'object' (Kimi Code refused the whole tool list on it, 2026-11-25). The bare spec (tests, older
 * callers) is still converted.
 */
export function jsonSchema(parameters) {
  if (!parameters || typeof parameters !== 'object') return { type: 'object', properties: {} }
  if (parameters.type === 'object' && parameters.properties && typeof parameters.properties === 'object' && !Array.isArray(parameters.properties)) {
    return { additionalProperties: false, ...parameters }
  }
  return { ...schemaValue({ type: 'object', properties: parameters }), additionalProperties: false }
}

/** What any program needs to run at all: where things are, who it runs as, language, network route, certificates. */
const ENV_NAMES = new Set([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LANGUAGE', 'TERM', 'TMPDIR', 'TZ',
  'http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY', 'no_proxy', 'NO_PROXY', 'NODE_USE_ENV_PROXY',
  'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
])
/** Windows gives the same names a mixed-case spelling (Path, SystemRoot, ComSpec…); match its environment keys without case. */
const ENV_NAMES_UPPER = new Set([...ENV_NAMES, 'SystemRoot', 'SystemDrive', 'windir', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'CommonProgramFiles', 'CommonProgramFiles(x86)', 'ProgramW6432', 'TEMP', 'TMP', 'PATHEXT', 'ComSpec', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'USERDOMAIN', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'OS', 'PSModulePath'].map(name => name.toUpperCase()))
/** Locale and desktop-session names, and the runners' own settings (their keys and endpoints are theirs to have). */
const ENV_PREFIXES = ['LC_', 'XDG_', 'ANTHROPIC_', 'CLAUDE_', 'OPENAI_', 'CODEX_', 'KIMI_', 'OPENCODE_', 'QWEN_', 'GROK_', 'FACTORY_', 'QODER_', 'CODEBUDDY_']
const ENV_PREFIXES_UPPER = ENV_PREFIXES.map(prefix => prefix.toUpperCase())
/** Markers of the Claude Code session this server may itself have been started from; a child must not inherit them. */
const ENV_NEVER = new Set(['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_EXECPATH', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_SSE_PORT'])

/**
 * The environment an outside runner starts with. Only the names above are passed on; everything else this server
 * was started with (its own model keys, token file locations, whatever a shell profile exported) stays here.
 * This keeps secrets out of a child's environment by default. It is not a sandbox: the runner still runs as the
 * same user and can read that user's files.
 */
export function runnerEnv(env, platform = process.platform) {
  const result = {}, windows = platform === 'win32'
  const never = new Set([...ENV_NEVER, 'CLAUDECODE_'].map(name => windows ? name.toUpperCase() : name))
  for (const [key, value] of Object.entries(env)) {
    const name = windows ? key.toUpperCase() : key
    if (never.has(name) || (windows ? name.startsWith('CLAUDECODE_') : key.startsWith('CLAUDECODE_'))) continue
    const listed = windows ? ENV_NAMES_UPPER.has(name) : ENV_NAMES.has(name)
    const prefixed = (windows ? ENV_PREFIXES_UPPER : ENV_PREFIXES).some(prefix => name.startsWith(prefix))
    if (listed || prefixed) result[key] = value
  }
  return result
}

/** The real file behind a runner name on this platform (Windows .exe/.cmd/.bat shims included). */
export function findRunnerExecutable(command, env = process.env, platform = process.platform) {
  if (typeof command !== 'string' || !command) return command
  const file = candidate => { try { return statSync(candidate).isFile() && (platform === 'win32' || (accessSync(candidate, constants.X_OK), true)) } catch { return false } }
  const ext = platform === 'win32' ? (Object.entries(env).find(([key]) => key.toUpperCase() === 'PATHEXT')?.[1] ?? '.COM;.EXE;.BAT;.CMD').split(';').map(value => value.trim()).filter(Boolean) : ['']
  const hasEnding = name => ext.some(ending => ending && name.toLowerCase().endsWith(ending.toLowerCase()))
  const fromDir = (dir, name) => {
    // An explicitly spelled executable (claude.cmd, /path/claude.exe) must be tried as written first, not only with a
    // second extension appended. Bare names use PATHEXT in its declared order.
    if (hasEnding(name)) { const direct = join(dir, name); return file(direct) ? direct : null }
    for (const ending of ext) { const candidate = join(dir, name + ending); if (file(candidate)) return candidate }
    return null
  }
  if (isAbsolute(command)) {
    if (file(command)) return command
    if (hasEnding(command)) return command
    return ext.map(ending => command + ending).find(file) ?? command
  }
  if (command.includes('/') || command.includes('\\')) {
    const absolute = resolve(command)
    if (file(absolute)) return absolute
    if (hasEnding(absolute)) return absolute
    return ext.map(ending => absolute + ending).find(file) ?? absolute
  }
  const key = Object.keys(env).find(name => name.toUpperCase() === 'PATH')
  for (const dir of String(key ? env[key] : '').split(delimiter)) { if (!dir) continue; const found = fromDir(dir, command); if (found) return found }
  return command
}

/** MCP carries text: unwrap a text envelope (the image itself is unavailable outside a DSH session). */
export function toolText(value) {
  return value !== null && typeof value === 'object' && typeof value.text === 'string' && value.image === undefined ? value.text : typeof value === 'string' ? value : JSON.stringify(value)
}

/**
 * The same rule for a runner oar starts: oar takes an overlay on this process's environment, so every name
 * runnerEnv would not pass on is removed (null) rather than left to be inherited.
 */
export function runnerEnvOverlay(env) {
  const kept = runnerEnv(env), overlay = {}
  for (const key of Object.keys(env)) if (!Object.hasOwn(kept, key)) overlay[key] = null
  return overlay
}

function codexMcpArgs(socketPath) {
  return ['-c', `mcp_servers.mira-project.command=${tomlString(process.execPath)}`,
    '-c', `mcp_servers.mira-project.args=${JSON.stringify([MCP_PATH, socketPath])}`,
    '-c', 'mcp_servers.mira-project.startup_timeout_sec=30',
    '-c', 'mcp_servers.mira-project.tool_timeout_sec=120']
}

/** Where a task keeps its pick for a runner: the same runner on another computer is another installation. */
export function runnerSlot(runner, place) {
  return place ? `${runner}@${place}` : runner
}

/** A single-quoted PowerShell literal. PowerShell also treats curly single quotes as delimiters, so double all four. */
function psQuote(value) {
  return "'" + String(value).replace(/['\u2018\u2019\u201a\u201b]/g, sym => sym + sym) + "'"
}

/** A path or name typed as it is when a shell reads it as one plain word, quoted otherwise. */
function commandWord(value, platform = process.platform) {
  return /^[A-Za-z0-9_.\/-]+$/.test(value) ? value : platform === 'win32' ? psQuote(value) : shellQuote(value)
}

/** The terminal command that resumes this native runner session (PowerShell on Windows, POSIX shell elsewhere). */
export function commandFor(provider, sessionId, cwd, profile, bridge, executable = provider, platform = process.platform) {
  if (!sessionId || !LEGACY_PROVIDERS.includes(provider)) return null
  const quote = platform === 'win32' ? psQuote : shellQuote
  const word = value => commandWord(value, platform)
  const resume = provider === 'claude'
    ? `${word(executable)} --mcp-config ${quote(bridge.configPath)} --strict-mcp-config --resume ${quote(sessionId)}`
    : `${word(executable)} ${profile ? `--profile ${quote(profile)} ` : ''}${codexMcpArgs(bridge.socketPath).map(quote).join(' ')} resume ${quote(sessionId)}`
  if (!cwd) return resume
  return platform === 'win32' ? `Set-Location -LiteralPath ${quote(cwd)}; ${resume}` : `cd ${shellQuote(cwd)} && ${resume}`
}

export function runtimeView(binding) {
  if (!binding) return null
  return {
    provider: binding.runtime ?? 'dsh',
    label: RUNTIME_LABELS[binding.runtime ?? 'dsh'] ?? binding.runtime,
    node: binding.node ?? 'local',
    externalSessionId: binding.externalSessionId ?? null,
    takeoverCommand: binding.takeoverCommand ?? null,
  }
}

export class ExternalRuntime {
  constructor(ctx, store, driver, actions, tools, options = {}) {
    this.ctx = ctx
    this.store = store
    this.driver = driver
    this.actions = actions
    this.tools = tools
    this.root = options.root
    this.executables = { claude: 'claude', codex: 'codex', ...(options.executables ?? {}) }
    // oar finds each runner on PATH, or where OAR_<ID>_BIN points: a configured path is handed to it that way.
    for (const id of OAR_PROVIDERS) {
      const name = `OAR_${id.toUpperCase()}_BIN`
      if (options.executables?.[id] && !process.env[name]) process.env[name] = options.executables[id]
    }
    this.loadOarModule = options.loadOar ?? (() => import('@botiverse/oar'))
    this.oar = null
    this.oarState = null
    this.oarChecking = null
    this.profiles = options.profiles ?? {}
    /** Runner id → the model a runner oar starts opens its sessions on (its native id); its own default when not given. */
    this.models = options.models ?? {}
    /** Runner id → the models the owner may pick from for one task: ids, or { id, name }. */
    this.modelChoices = options.modelChoices ?? {}
    this.spawn = options.spawn ?? spawn
    this.timeoutMs = options.timeoutMs ?? 20 * 60_000
    this.inactivityMs = options.inactivityMs ?? 10 * 60_000
    this.active = new Map()
    this.bridges = new Map()
    this.stopped = false
    this.checked = null
    /** The owner's computers (computers.js), when that is on: a task placed on one runs there with that computer's own runner. */
    this.computers = options.computers ?? null
    this.files = options.files ?? null
    if (this.computers) this.computers.handlers = { tools: run => this.remoteTools(run), call: (run, body) => this.remoteCall(run, body), chunk: (run, body) => this.remoteChunk(run, body), file: (run, body) => this.remoteFile(run, body) }
  }

  /** One outside runner's model menu for a task: what may be picked, and what it runs on when nothing is. */
  modelMenu(runner, place = null) {
    if (place) return { default: null, choices: (this.computers?.info(place)?.executors[runner]?.models ?? []).map(id => ({ id, name: id })) }
    const raw = Array.isArray(this.modelChoices[runner]) ? this.modelChoices[runner] : []
    const choices = raw.map(c => typeof c === 'string' ? { id: c, name: c } : { id: String(c?.id ?? ''), name: String(c?.name ?? c?.id ?? '') }).filter(c => c.id)
    return { default: typeof this.models[runner] === 'string' && this.models[runner] ? this.models[runner] : null, choices }
  }

  /** Every runner that has a menu, for the page. */
  modelMenus() {
    return Object.fromEntries(EXTERNAL_PROVIDERS.map(id => [id, this.modelMenu(id)]).filter(([, menu]) => menu.choices.length > 0))
  }

  /** The model one task's outside runner runs on: the task's own pick for that runner, else the configured one, else its own. */
  modelFor(project, key, runner, place = null) {
    const picked = key.startsWith('w:') ? project.threads.get(key.slice(2))?.runnerModels?.[runnerSlot(runner, place)] : undefined
    if (typeof picked === 'string' && picked) return picked
    if (place) return null
    return typeof this.models[runner] === 'string' && this.models[runner] ? this.models[runner] : null
  }

  /** Which outside runners this machine can actually start; the page greys out the rest. Looked up at most once a minute. */
  available() {
    const now = Date.now()
    if (this.checked && now - this.checked.at < 60_000) return this.checked.value
    const value = {}
    for (const provider of LEGACY_PROVIDERS) {
      const executable = this.executables[provider], found = findRunnerExecutable(executable)
      // On Windows a bare command may only exist as claude.cmd/codex.exe. The resolver returns it unchanged when
      // nothing was found, so a missing program still reads as unavailable rather than as an absolute path.
      value[provider] = found !== executable || isAbsolute(executable) || executable.includes('/') || executable.includes('\\') ? (() => { try { return statSync(found).isFile() && (process.platform === 'win32' || (accessSync(found, constants.X_OK), true)) } catch { return false } })() : false
    }
    // oar's runners answer asynchronously: the last answer is used and a fresh one is asked for in the background.
    if (!this.oarState || now - this.oarState.at >= 60_000) this.refreshOar()
    for (const provider of OAR_PROVIDERS) value[provider] = this.oarState?.value[provider] ?? false
    this.checked = { at: now, value }
    return value
  }

  /** oar, loaded once when first needed. Without it installed, its runners are simply not offered. */
  async loadOar() {
    if (!this.oar) this.oar = Promise.resolve().then(() => this.loadOarModule()).catch(error => {
      this.ctx.logger?.warn?.('mira-projects: oar is not available, so only Claude Code and Codex run outside DSH', error)
      return null
    })
    return this.oar
  }

  oarRuntime(oar, provider) {
    return oar?.defaultRuntimes?.list?.().find(runtime => runtime.id === provider) ?? null
  }

  /** Ask oar which of its runners are installed here; each answer waits at most 15 seconds. */
  refreshOar() {
    if (this.oarChecking) return this.oarChecking
    this.oarChecking = (async () => {
      const oar = await this.loadOar(), value = {}
      for (const provider of OAR_PROVIDERS) {
        const runtime = this.oarRuntime(oar, provider)
        let installation = null
        try {
          installation = runtime?.installation ? await Promise.race([runtime.installation(), new Promise(resolve => setTimeout(resolve, 15_000, null).unref?.())]) : null
        } catch { installation = null }
        value[provider] = installation?.kind === 'available'
      }
      this.oarState = { at: Date.now(), value }
      this.checked = null
      return value
    })().finally(() => { this.oarChecking = null })
    return this.oarChecking
  }

  provider(project, key) {
    if (!key.startsWith('w:')) return 'dsh'
    const thread = project.threads.get(key.slice(2))
    const member = project.members.find(m => m.id === thread?.assignee)
    // v4 harness: a task's own choice (set any time from its page) wins over its member's default.
    return thread?.runner ?? member?.runtimeSelection?.provider ?? 'dsh'
  }

  handles(project, key) {
    return EXTERNAL_PROVIDERS.includes(this.provider(project, key))
  }

  ensure(project, key) {
    checkRunnerAccess(project, key)
    const provider = this.provider(project, key)
    if (!EXTERNAL_PROVIDERS.includes(provider)) throw new Error('这个成员没有配置外部 runtime')
    const previous = project.sessions.get(key), node = placeOf(project, key) ?? 'local'
    if (previous && previous.runtime === provider && (previous.node ?? 'local') === node && (previous.configRevision ?? 0) === (project.configRevision ?? 0)) return { binding: previous, continuity: false, returning: false }
    const sessionId = `external-${randomUUID()}`
    const thread = project.threads.get(key.slice(2))
    // Coming back to a runner that already worked on this task picks its own session up again, so switching away
    // and back does not cost it what it knew.
    const earlier = this.earlierSession(project, key, provider, node)
    this.store.append(project.id, {
      type: 'session.bound', key, sessionId, runtime: provider, node, assignee: thread?.assignee,
      generation: (previous?.generation ?? 0) + 1, continuity: previous !== undefined,
      configRevision: project.configRevision ?? 0, ...(earlier ? { externalSessionId: earlier } : {}),
    })
    return { binding: project.sessions.get(key), continuity: previous !== undefined, returning: earlier !== null }
  }

  /** The runner's own session this task last used with this runner on this machine or computer, if it ever had one. */
  earlierSession(project, key, provider, node = 'local') {
    let found = null
    for (const event of project.events) {
      if (event.key !== key || event.runtime !== provider || !event.externalSessionId || (event.node ?? 'local') !== node) continue
      if (event.type === 'runtime.session' || event.type === 'session.bound') found = event.externalSessionId
    }
    return found
  }

  toolList(key) {
    return this.tools.filter(tool => RUNNER_TOOL(tool)).map(({ definition }) => ({
      name: definition.name,
      description: definition.description ?? '',
      inputSchema: jsonSchema(definition.parameters),
    }))
  }

  assertCurrent(project, key, binding) {
    if (this.stopped) throw new Error('外部 runtime 已停止')
    checkRunnerAccess(project, key)
    if (project.sessions.get(key)?.sessionId !== binding.sessionId || this.provider(project, key) !== binding.runtime
      || (placeOf(project, key) ?? 'local') !== (binding.node ?? 'local') || project.threads.get(key.slice(2))?.heldAt) {
      throw Object.assign(new Error('任务已切换执行方式或由用户接管，旧执行者不能继续操作'), { stale: true })
    }
  }

  async startBridge(project, key, binding) {
    const dir = mkdtempSync(join(tmpdir(), 'mira-runtime-'))
    try {
      return await this.listen(project, key, binding, dir)
    } catch (error) {
      rmSync(dir, { recursive: true, force: true })
      throw error
    }
  }

  async listen(project, key, binding, dir) {
    // chmod on the temp directory is a POSIX hardening step; Windows named pipes carry their own ACL.
    if (process.platform !== 'win32') chmodSync(dir, 0o700)
    const socketPath = process.platform === 'win32' ? `\\\\.\\pipe\\mira-runtime-${randomUUID()}` : join(dir, 'bridge.sock')
    const configDir = join(this.root, project.id, binding.sessionId)
    mkdirSync(configDir, { recursive: true, mode: 0o700 })
    const configPath = join(configDir, 'mcp.json')
    writeFileSync(configPath, JSON.stringify({ mcpServers: { 'mira-project': {
      command: process.execPath, args: [MCP_PATH, socketPath],
    } } }), { mode: 0o600 })
    const bridgePrefix = randomUUID(), bridgeOnce = oncePerCall()
    const tools = this.tools.filter(tool => RUNNER_TOOL(tool))
    const server = createServer(async (req, res) => {
      const reply = (status, value) => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify(value))
      }
      try {
        if (req.method !== 'POST') { reply(405, { error: 'method not allowed' }); return }
        if (req.url === '/tools') { reply(200, { tools: this.toolList(key) }); return }
        if (req.url !== '/call') { reply(404, { error: 'not found' }); return }
        let body = ''
        req.setEncoding('utf8')
        for await (const chunk of req) {
          body += chunk
          if (body.length > 1_000_000) throw new Error('工具请求过大')
        }
        const input = JSON.parse(body)
        const tool = tools.find(({ definition }) => definition.name === input.name)
        if (!tool) throw new Error('这个工具不对当前执行者开放')
        // A bridge may outlive one round for terminal takeover: scope dedup and capability checks to its current owner.
        const current = this.active.get(`${project.id}|${key}`), once = current?.once ?? bridgeOnce
        const prefix = current?.callPrefix ?? bridgePrefix
        const callId = `external-${prefix}-${input.clientId ?? 'native'}-${input.callId ?? randomUUID()}`
        const value = await once(callId, input, () => {
          this.checkCall(project, key, binding, current, input.name)
          return tool.definition.execute(input.args ?? {}, { agent: { id: binding.sessionId }, callId, concludeTurn() {} })
        })
        // A material read returns an envelope plus (for DSH only) a picture; MCP carries text, so the envelope is the answer.
        const text = toolText(value)
        reply(200, { text })
      } catch (error) {
        reply(400, { error: String(error?.message ?? error).slice(0, MAX_ERROR) })
      }
    })
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(socketPath, () => { server.removeListener('error', reject); resolve() })
    })
    try { if (process.platform !== 'win32') chmodSync(socketPath, 0o600) }
    catch (error) { await new Promise(resolve => server.close(() => resolve()));throw error }
    return {
      socketPath, configPath, closed: false,
      close: async function () {
        if (this.closed) return
        this.closed = true
        server.closeAllConnections?.()
        await new Promise(resolve => server.close(() => resolve()))
        rmSync(dir, { recursive: true, force: true })
      },
    }
  }

  checkCall(project, key, binding, slot, name) {
    this.assertCurrent(project, key, binding)
    if (this.active.get(`${project.id}|${key}`) !== slot) throw new Error('该执行轮次已结束')
    if (!slot) return // an explicitly requested terminal takeover
    slot.started = true
    if (slot.needsRead && !slot.turn.readThrough && name !== 'inbox_read') throw new Error('请先用 inbox_read 读取本轮消息（不要使用 peek）')
  }

  async bridgeFor(project, key, binding) {
    const id = `${project.id}|${key}|${binding.sessionId}`
    if (!this.bridges.has(id)) {
      const bridge = LEGACY_PROVIDERS.includes(binding.runtime) || OAR_SOCKET_PROVIDERS.includes(binding.runtime)
        ? await this.startBridge(project, key, binding) : await this.serveForOar(binding, project, key)
      try {
        this.assertCurrent(project, key, binding)
        if (!this.bridges.has(id)) this.bridges.set(id, bridge)
      } finally {
        if (this.bridges.get(id) !== bridge) await bridge.close()
      }
    }
    return this.bridges.get(id)
  }

  /** The project tools for a runner oar starts: oar serves them on 127.0.0.1 behind a random token, over MCP. */
  async serveForOar(binding, project, key) {
    const slot = this.active.get(`${project.id}|${key}`)
    const oar = await this.loadOar()
    if (!oar?.serveMcpTools) throw new Error(`这台机器上没有 oar，用不了 ${RUNTIME_LABELS[binding.runtime]}`)
    const callPrefix = randomUUID()
    const tools = this.tools.filter(tool => RUNNER_TOOL(tool)).map(({ definition }) => ({
      name: definition.name,
      description: definition.description ?? '',
      inputSchema: jsonSchema(definition.parameters),
      handler: async input => {
        const current = this.active.get(`${project.id}|${key}`)
        this.checkCall(project, key, binding, current, definition.name)
        const value = await definition.execute(input ?? {}, { agent: { id: binding.sessionId }, callId: `external-${callPrefix}-oar-${randomUUID()}`, concludeTurn() {} })
        return toolText(value)
      },
    }))
    const served = await oar.serveMcpTools({
      name: 'mira-project', tools,
      instructions: '这些工具只操作当前项目任务。先 inbox_read；对用户说话用 post_message。' + deliveryHint,
    })
    return { served, closed: false, close: async function () { if (this.closed) return; this.closed = true; await served.close?.() } }
  }

  async closeBridges(projectId, key, keepSessionId) {
    for (const [id, bridge] of this.bridges) {
      if (!id.startsWith(`${projectId}|${key}|`) || id.endsWith(`|${keepSessionId}`)) continue
      this.bridges.delete(id)
      await bridge.close().catch(() => {})
    }
  }

  noteSession(project, key, binding, externalSessionId, cwd, bridge) {
    if (!externalSessionId || binding.externalSessionId === externalSessionId) return
    const takeoverCommand = commandFor(binding.runtime, externalSessionId, cwd, this.profiles[binding.runtime], bridge, this.executables[binding.runtime])
    this.store.append(project.id, {
      type: 'runtime.session', key, sessionId: binding.sessionId, runtime: binding.runtime,
      externalSessionId, takeoverCommand, cwd,
    })
  }

  /**
   * Where this task's outside session works. A session that already exists stays in the folder it started in: Claude
   * Code and Codex both tie a session to its folder. A new one starts in the project's work folder. Without a folder
   * of the project's own that used to be the project's data directory, where the project's log is.
   */
  folderFor(project, key, binding) {
    const fixed = project.threads.get(key.slice(2))?.workspace?.cwd ?? project.cwd
    if (fixed) return fixed
    if (!binding?.externalSessionId) return defaultFolder(this.store, project)
    const started = project.events.findLast(e => e.type === 'runtime.session' && e.key === key && e.externalSessionId === binding.externalSessionId)
    return started?.cwd ?? join(this.store.root, project.id)
  }

  /** The runner got going this turn (it printed more than a bare verdict), so a failure from here on is not a failed resume. */
  started(project, key) {
    const active = this.active.get(`${project.id}|${key}`)
    if (active) active.started = true
  }

  noteEvent(project, key, kind, value) {
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    if (!text) return
    this.store.append(project.id, { type: 'runtime.event', key, kind, text: text.slice(0, 20_000) })
  }

  async runProcess(project, key, binding, command, args, cwd, onLine, onStart) {
    // npm installs a Windows runner as a .cmd in front of a Node script. Start that script with Node directly; a
    // bare name is resolved on PATH with the platform's executable extensions first.
    const started = launch(findRunnerExecutable(command), args)
    const child = this.spawn(started.file, started.args, {
      cwd, env: runnerEnv(process.env), stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    })
    const active = this.active.get(`${project.id}|${key}`)
    if (active) active.child = child
    // A runner that exits before reading what it is sent (a failed resume does) must not take this process down with it.
    child.stdin.on('error', () => {})
    onStart?.(child)
    let stderr = '', timer, inactivity
    const kill = () => {
      if (child.exitCode !== null || child.signalCode) return
      if (process.platform === 'win32') {
        // A Windows runner may have started builds or servers. child.kill only stops the runner and leaves its tree
        // running; taskkill /T terminates the whole tree, as the computer side already does for its local runs.
        if (child.pid) void killPid(child.pid).catch(() => {})
        return
      }
      try { process.kill(-child.pid, 'SIGTERM') } catch { /* the process already exited */ }
      setTimeout(() => {
        if (child.exitCode !== null || child.signalCode) return
        try { process.kill(-child.pid, 'SIGKILL') } catch { /* the process already exited */ }
      }, 5000).unref()
    }
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-MAX_ERROR) })
    const timeout = () => {
      if (active) active.started = true // no safe resume retry once a process timed out
      kill()
    }
    const resetInactivity = () => {
      clearTimeout(inactivity)
      inactivity = setTimeout(timeout, this.inactivityMs)
    }
    timer = setTimeout(timeout, this.timeoutMs)
    resetInactivity()
    try {
      const result = await new Promise((resolve, reject) => {
        let failure
        child.once('error', reject)
        lines.on('line', line => {
          resetInactivity()
          if (!line.trim()) return
          try { onLine(line, child) } catch (error) { failure = error; kill() }
        })
        child.once('close', (code, signal) => {
          if (failure) reject(failure)
          else if (code !== 0) reject(new Error(`${binding.runtime} 执行失败（exit ${code ?? signal}）${stderr.trim() ? `：${stderr.trim()}` : ''}`))
          else resolve()
        })
      })
      return result
    } finally {
      clearTimeout(timer)
      clearTimeout(inactivity)
      lines.close()
    }
  }

  async runClaude(project, key, binding, prompt, cwd, bridge, resume = binding.externalSessionId) {
    const args = ['-p', '--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose',
      '--permission-mode', 'bypassPermissions', '--disallowedTools', 'AskUserQuestion',
      '--mcp-config', bridge.configPath, '--strict-mcp-config']
    const model = this.modelFor(project, key, 'claude')
    if (model) args.push('--model', model)
    if (resume) args.push('--resume', resume)
    let output = '', sawResult = false, resultError = ''
    await this.runProcess(project, key, binding, this.executables.claude, args, cwd, (line, child) => {
      const event = JSON.parse(line)
      if (event.type !== 'result') this.started(project, key)
      const sessionId = event.session_id
      if (sessionId) this.noteSession(project, key, binding, sessionId, cwd, bridge)
      if (event.type === 'assistant') {
        const blocks = event.message?.content ?? []
        for (const block of blocks) {
          if (block.type === 'text' && block.text) output += block.text
          if (block.type === 'tool_use') { output = '';this.noteEvent(project, key, 'tool', { tool: block.name, input: block.input }) }
        }
      }
      if (event.type === 'control_request') {
        const response = { type: 'control_response', response: {
          subtype: 'success', request_id: event.request_id,
          response: { behavior: 'allow', updatedInput: event.request?.input ?? {} },
        } }
        child.stdin.write(JSON.stringify(response) + '\n')
      }
      if (event.type === 'result') {
        sawResult = true
        if (typeof event.result === 'string' && event.result) output = event.result
        if (event.is_error || (event.subtype && event.subtype !== 'success')) resultError = event.result || 'Claude Code 返回了错误'
        child.stdin.end()
      }
    }, child => {
      child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: prompt }] } }) + '\n')
    }).catch(error => { throw resultError && !/No conversation found/i.test(error.message) ? new Error(resultError) : error })
    if (!sawResult) throw new Error('Claude Code 没有返回完整回合')
    if (resultError) throw new Error(resultError)
    return { output }
  }

  async runCodex(project, key, binding, prompt, cwd, bridge, resume = binding.externalSessionId) {
    const args = this.profiles.codex ? ['--profile', this.profiles.codex, 'exec'] : ['exec']
    if (resume) args.push('resume', resume)
    const model = this.modelFor(project, key, 'codex')
    if (model) args.push('-m', model)
    args.push('--json', '--dangerously-bypass-approvals-and-sandbox', ...codexMcpArgs(bridge.socketPath), prompt)
    let output = '', failure = '', completed = false
    await this.runProcess(project, key, binding, this.executables.codex, args, cwd, line => {
      const event = JSON.parse(line)
      if (event.type !== 'error' && event.type !== 'turn.failed') this.started(project, key)
      if (event.type === 'thread.started') this.noteSession(project, key, binding, event.thread_id, cwd, bridge)
      if (event.type === 'item.completed') {
        const item = event.item ?? {}
        if (item.item_type === 'agentMessage' || item.item_type === 'agent_message' || item.type === 'agent_message') {
          output = item.text ?? ''
        } else { output = '';this.noteEvent(project, key, 'tool', item) }
      }
      if (event.type === 'turn.failed') failure = event.error?.message || 'Codex 返回了错误'
      if (event.type === 'error') failure = event.message || failure
      // A dropped connection Codex picks up again by itself is an `error` event too; the turn's own verdict comes last.
      if (event.type === 'turn.completed') { failure = '';completed = true }
    }, child => child.stdin.end()).catch(error => { throw failure ? new Error(failure) : error })
    if (failure) throw new Error(failure)
    if (!completed) throw new Error('Codex 没有返回完整回合')
    return { output }
  }

  /**
   * One turn on a runner oar starts. Like the legacy launchers, each turn opens (or resumes) the runner's own session
   * in the task's folder and closes it when the turn ends; the session id is kept so the next turn resumes it.
   */
  async runOar(project, key, binding, prompt, cwd, bridge, resume = binding.externalSessionId) {
    const label = RUNTIME_LABELS[binding.runtime]
    const oar = await this.loadOar()
    const runtime = this.oarRuntime(oar, binding.runtime)
    if (!runtime) throw new Error(`这台机器上没有 oar，用不了 ${label}`)
    const installation = await runtime.installation()
    if (installation?.kind !== 'available') throw new Error(`这台机器没装 ${label}`)
    const model = this.modelFor(project, key, binding.runtime)
    const session = await runtime.session(installation, {
      // Served over HTTP behind a token, or (OAR_SOCKET_PROVIDERS) the socket bridge: an entry with no credentials in it.
      cwd, mcpServers: [bridge.served ? bridge.served.server : { name: 'mira-project', command: process.execPath, args: [MCP_PATH, bridge.socketPath] }],
      env: runnerEnvOverlay(process.env), ...(resume ? { resume } : {}),
      ...(model ? { model } : {}),
    })
    const slot = this.active.get(`${project.id}|${key}`)
    if (slot) slot.session = session
    let unsubscribe, output = '', current = '', usedTool = false
    try {
      slot?.dispatch()
      this.noteSession(project, key, binding, session.id, cwd, bridge)
      unsubscribe = session.events(event => {
        if (Array.isArray(event.agentPath) && event.agentPath.length > 0) return
        if (event.kind === 'text_delta') { this.started(project, key); current += event.text ?? '' }
        else if (event.kind === 'tool_call_started') {
          this.started(project, key)
          usedTool = true;output = ''
          current = ''
          this.noteEvent(project, key, 'tool', { tool: event.tool, input: event.input })
        } else if (event.kind === 'turn_ended' && current.trim()) { output = current; current = '' }
      }, { coalesceText: true })
      const run = await oar.promptAndWait(session, prompt, { timeoutMs: this.timeoutMs })
      if (current.trim()) output = current
      if (run.kind === 'rejected') throw new Error(`${label} 没有接这一轮：${run.reason}`)
      if (run.kind === 'interrupted') throw new Error(`${label} 这一轮超时，已经停下`)
      if (run.kind === 'ended' && run.outcome?.kind === 'failed') throw new Error(`${label} 执行失败：${run.outcome.reason ?? run.outcome.failure ?? '没有给原因'}`)
      if (run.kind === 'ended' && run.outcome?.kind === 'aborted') throw new Error(`${label} 这一轮被中止了`)
      if (run.kind !== 'ended' || run.outcome?.kind !== 'completed') throw new Error(`${label} 没有返回完整回合`)
      return { output: output || (!usedTool && typeof run.text === 'string' ? run.text : '') }
    } finally {
      try { unsubscribe?.() } catch { /* already closed */ }
      await session.dispose().catch(() => {})
      if (slot) slot.session = null
    }
  }

  async run({ project, key, unread = [], reason, notice, addressed, beforeDispatch }) {
    if (this.stopped) throw new Error('外部 runtime 已停止')
    const place = placeOf(project, key)
    if (place && !this.computers) throw new Error('当前环境没有开启电脑')
    const id = `${project.id}|${key}`
    if (this.active.has(id)) throw new Error('这个任务已有外部执行者在运行')
    const { binding, continuity, returning } = this.ensure(project, key)
    const cwd = place ? null : this.folderFor(project, key, binding)
    if (cwd) mkdirSync(cwd, { recursive: true })
    const turn = { projectId: project.id, key, platform: false, replied: false, readThrough: 0,
      wokenBy: [...new Set(unread.map(e => e.threadId).filter(Boolean))],
      ownerWords: unread.filter(e => e.type === 'message.posted' && e.author?.kind === 'human' && e.threadId === key.slice(2)).map(e => e.messageId) }
    const slot = { child: null, started: false, dispatched: false, remote: null, needsRead: unread.length > 0, turn, once: oncePerCall(), callPrefix: randomUUID(), dispatch: () => {
      this.assertCurrent(project, key, binding)
      beforeDispatch?.(turn)
      slot.dispatched = true
    } }
    const bridgeId = `${project.id}|${key}|${binding.sessionId}`, hadBridge = this.bridges.has(bridgeId)
    this.active.set(id, slot)
    this.driver.turns.set(binding.sessionId, turn)
    try {
      await this.closeBridges(project.id, key, binding.sessionId)
      this.assertCurrent(project, key, binding)
      const bridge = place ? null : await this.bridgeFor(project, key, binding)
      const cut = place ? cutNotice(project, key) : ''
      const names = new Set(this.toolList(key).map(tool => tool.name))
      const attempt = async (extra, resume) => {
        const prompt = [
          this.driver.text.rolePrompt(project, key),
          `你这次由 ${RUNTIME_LABELS[binding.runtime]} 执行${place ? `，跑在用户的电脑「${this.computers.get(place)?.name ?? ''}」（${COMPUTER_PLATFORMS[this.computers.get(place)?.platform] ?? ''}）上，当前文件夹就是这个项目在这台电脑上的文件夹` : ''}。平台工具在名为 mira-project 的 MCP 服务里。先 inbox_read 读取本轮消息，不用 peek。用 post_message 回复，确实无需回复才用 no_reply。没有平台回复时会将最终文字作为普通消息补发一次，不会据此标记交付。你只能操作当前任务。`,
          deliveryHint,
          names.has('artifact_publish') && '文件先 artifact_publish（source_path 必须相对当前文件夹）或 project_files_write，再在交付时带上 file_paths。本地路径不是交付。',
          names.has('project_material_read') && '用 project_materials 和 project_material_read 核实材料。此通道只返回文本；图片、二进制文件能否在当前工作区打开以返回的副本路径为准，未读到要说明。',
          place && '只在当前文件夹里改东西。' + (this.files ? '用 project_files_fetch 将共享文件取到当前文件夹。' : ''),
          this.computers?.hereText?.('executor'),
          this.driver.text.wakeText(project, key, unread, reason, extra),
        ].filter(Boolean).join('\n\n')
        if (place || LEGACY_PROVIDERS.includes(binding.runtime)) slot.dispatch()
        if (place) return this.runOnComputer(project, key, binding, prompt, place, resume)
        if (binding.runtime === 'claude') return this.runClaude(project, key, binding, prompt, cwd, bridge, resume)
        if (binding.runtime === 'codex') return this.runCodex(project, key, binding, prompt, cwd, bridge, resume)
        return this.runOar(project, key, binding, prompt, cwd, bridge, resume)
      }
      const resume = binding.externalSessionId ?? null
      let result
      try {
        result = await attempt([returning ? RETURN_NOTICE : notice || continuity ? this.driver.text.continuityNotice(project, key) : '', cut].filter(Boolean).join('\n\n'), resume)
      } catch (error) {
        // The runner could not reopen its own session (its record was cleaned up, or the work folder moved) and gave
        // up before doing anything: start a fresh one, once. A failure after it got going is a real failure.
        // A cancelled/timed-out round was accepted already (or waited in the computer's queue): starting a fresh session
        // would submit duplicate work and drop continuity. Only a fast refusal before any work keeps the fresh retry.
        const refused = /no such session|no conversation found|(?:conversation|session|thread|rollout).{0,40}(?:not found|does not exist)|找不到.{0,16}会话/i.test(error?.message ?? '')
        if (!resume || !refused || slot.started || this.stopped || error?.started || error?.stale || error?.lost || error?.cancelled) throw signInError(binding.runtime, error, place ? this.computers.get(place)?.name : null)
        this.ctx.logger?.warn?.(`${RUNTIME_LABELS[binding.runtime]} 没能接上原来的会话，改为新开一个`, error)
        result = await attempt([this.driver.text.continuityNotice(project, key), cut].filter(Boolean).join('\n\n'), null).catch(error => { throw signInError(binding.runtime, error, place ? this.computers.get(place)?.name : null) })
      }
      this.assertCurrent(project, key, binding)
      if (slot.needsRead && !turn.readThrough) throw new Error('外部执行者没有通过 inbox_read 读取本轮消息，消息仍未确认，请重试')
      if (turn.deliveryFailed) throw new Error('外部执行者未成功交付，请核对交付记录后重试')
      const output = typeof result?.output === 'string' ? result.output.trim() : ''
      if (!turn.replied && output) {
        this.actions.assistantPost(project, key, output)
        turn.platform = true
        turn.replied = true
      }
      if (!turn.platform || ((addressed || turn.published) && !turn.replied)) throw new Error('外部执行者没有给出有效回复，请重试或切换执行方式')
      this.noteEvent(project, key, 'result', output)
      return { binding, turn, unanswered: false }
    } finally {
      this.driver.turns.delete(binding.sessionId)
      this.active.delete(id)
      // A bridge opened for a dispatch that never happened must not stay reachable. Keep a terminal takeover bridge.
      if (!place && !hadBridge && !slot.dispatched) {
        const bridge = this.bridges.get(bridgeId)
        if (bridge) { this.bridges.delete(bridgeId); await bridge.close().catch(() => {}) }
      }
    }
  }

  // ------------------------------------------------------------- on one of the owner's computers (computers.js)

  /**
   * One round there. The computer starts its own runner in the project's folder, with its own sign-in and its own limits;
   * what it does comes back as reports, and its project tools are called through the same door.
   */
  async runOnComputer(project, key, binding, prompt, place, resume) {
    const record = this.computers.get(place), label = RUNTIME_LABELS[binding.runtime], name = record?.name ?? '那台电脑'
    if (!COMPUTER_EXECUTORS.includes(binding.runtime)) throw new Error(`「${name}」上只能用 Codex、Claude Code 或 DSH，不能用 ${label}。在任务的「执行」里换一个`)
    if (!this.computers.info(place)?.executors[binding.runtime]) throw new Error(`「${name}」上没有 ${label}。在那台电脑上装好并登录，或者在任务的「执行」里换一个`)
    const slot = this.active.get(`${project.id}|${key}`), model = this.modelFor(project, key, binding.runtime, place)
    let folder = null, guard = null
    // The computer queues runs beyond its concurrency limit. Do not count queue time against the round's watchdog:
    // arm it only once that computer reports this run has actually been dequeued (folder) or begun work.
    const armGuard = () => {
      if (guard) return
      guard = setTimeout(() => run.cancel(`「${name}」上的 ${label} 超时，已经停下`), this.timeoutMs + 120_000)
      guard.unref?.()
    }
    const run = this.computers.startRun(place, {
      projectId: project.id, key, context: { binding, slot, once: oncePerCall() },
      job: {
        runtime: binding.runtime, prompt, ...(model ? { model } : {}), ...(resume ? { resume } : {}),
        folder: project.computers?.get(place)?.folderId ?? null, project: { id: project.id, name: folderNameFor(project) },
        timeoutMs: this.timeoutMs, inactivityMs: this.inactivityMs,
      },
      on: event => {
        if (event.t === 'folder') armGuard()
        if (event.t === 'session' || event.t === 'started') armGuard()
        if (event.t === 'folder' && typeof event.path === 'string') folder = event.path.slice(0, 1000)
        if (event.t === 'started') this.started(project, key)
        if (event.t === 'session' && typeof event.id === 'string' && /^[A-Za-z0-9_.:-]{1,200}$/.test(event.id)) this.noteRemoteSession(project, key, binding, event.id, folder, record)
        if (event.t === 'tool') { this.started(project, key); this.noteEvent(project, key, 'tool', event.value) }
      },
    })
    if (slot) slot.remote = run
    // The computer keeps the time itself; the guard is only for one that starts the run and then stops telling.
    try { return await run.done } finally { if (guard) clearTimeout(guard); if (slot) slot.remote = null }
  }

  noteRemoteSession(project, key, binding, externalSessionId, folder, record) {
    if (binding.externalSessionId === externalSessionId && binding.takeoverCommand) return
    const resume = binding.runtime === 'claude' ? `claude --resume ${externalSessionId}` : `codex resume ${externalSessionId}`
    const takeoverCommand = folder === null ? resume
      : record?.platform === 'win32' ? `Set-Location -LiteralPath ${psQuote(folder)}; ${resume}` : `cd ${shellQuote(folder)} && ${resume}`
    this.store.append(project.id, { type: 'runtime.session', key, sessionId: binding.sessionId, runtime: binding.runtime, node: binding.node, externalSessionId, takeoverCommand, ...(folder ? { cwd: folder } : {}) })
  }

  remoteTools(run) {
    const tools = this.toolList(run.key)
    if (this.files) tools.push({ name: 'project_files_fetch', description: '把一份项目共享文件取到这台电脑的当前文件夹。path 是共享库路径；to 是相对当前文件夹的路径，不填就用同样的路径。已有同名文件会被覆盖。',
      inputSchema: { type: 'object', additionalProperties: false, properties: { path: { type: 'string' }, to: { type: 'string' }, revision: { type: 'integer' } }, required: ['path'] } })
    return tools
  }

  /** The agent there calls a project tool. A file it publishes was sent up in pieces first (`upload`). */
  async remoteCall(run, { name, args, callId, upload }) {
    const { binding, slot, once } = run.context, project = this.store.get(run.projectId)
    const id = `external-${run.id}-${typeof callId === 'string' && callId ? callId : randomUUID()}`
    return once(id, { name, args, upload }, () => {
      this.checkCall(project, run.key, binding, slot, name)
      return this.remoteTool(project, run, binding, id, name, args, upload)
    })
  }

  async remoteTool(project, run, binding, id, name, args, upload) {
    if (name === 'artifact_publish') {
      if (!this.files) throw new Error('项目文件服务尚未就绪')
      if (!upload || typeof upload !== 'object') throw new Error('没有收到要发布的文件')
      const file = await this.files.commitUpload(project.id, run.key, { path: args?.path, expected_revision: args?.expected_revision, chunks: upload.chunks, sha256: upload.sha256, size: upload.size, requestId: id.slice(0, 160) })
      const turn = this.driver.turnOf(binding.sessionId)
      if (turn) { turn.platform = true;turn.published = true }
      this.store.append(project.id, { type: 'tool.called', key: run.key, tool: name, ok: true, ms: 0 })
      return JSON.stringify(file)
    }
    const tool = this.tools.find(t => RUNNER_TOOL(t) && t.definition.name === name)
    if (!tool) throw new Error('这个工具不对当前执行者开放')
    const value = await tool.definition.execute(args ?? {}, { agent: { id: binding.sessionId }, callId: id, concludeTurn() {} })
    return toolText(value)
  }

  async remoteChunk(run, { data }) {
    if (!this.files) throw new Error('项目文件服务尚未就绪')
    return this.files.blobs.put(run.projectId, decodeFileChunk(data))
  }

  async remoteFile(run, { path, revision, offset }) {
    if (!this.files) throw new Error('项目文件服务尚未就绪')
    const { file, data, nextOffset } = await this.files.readChunk(run.projectId, { path, offset: offset ?? 0, ...(revision !== undefined && revision !== null ? { revision } : {}) })
    return { data, nextOffset, size: file.size, sha256: file.sha256 }
  }

  /**
   * The command that reopens this task's Claude Code / Codex session in a terminal, with the project tools attached.
   * Made when asked for, because the bridge it points at does not outlive a restart of this process.
   */
  async takeover(project, key) {
    checkRunnerAccess(project, key)
    if (this.stopped) throw new Error('外部 runtime 已停止')
    const binding = project.sessions.get(key)
    if (!binding || !LEGACY_PROVIDERS.includes(binding.runtime) || !binding.externalSessionId) throw new Error('这个任务还没有可以接着做的 Claude Code / Codex 会话')
    if ((binding.node ?? 'local') !== 'local') {
      const record = this.computers?.get(binding.node)
      if (!record || !binding.takeoverCommand) throw new Error('这个任务在那台电脑上还没有可以接着做的会话')
      return { provider: binding.runtime, label: RUNTIME_LABELS[binding.runtime], command: binding.takeoverCommand, computer: record.name, busy: this.active.has(`${project.id}|${key}`) }
    }
    const thread = project.threads.get(key.slice(2))
    const cwd = this.folderFor(project, key, binding)
    const bridge = await this.bridgeFor(project, key, binding)
    return {
      provider: binding.runtime, label: RUNTIME_LABELS[binding.runtime],
      command: commandFor(binding.runtime, binding.externalSessionId, cwd, this.profiles[binding.runtime], bridge, this.executables[binding.runtime]),
      busy: this.active.has(`${project.id}|${key}`),
    }
  }

  async stop() {
    this.stopped = true
    for (const { remote } of this.active.values()) remote?.cancel('总台重启了，会接着做', { lost: true })
    for (const { session } of this.active.values()) if (session) await session.dispose().catch(() => {})
    for (const { child } of this.active.values()) {
      if (child && child.exitCode === null && !child.signalCode) {
        try {
          if (process.platform === 'win32') await killPid(child.pid)
          else process.kill(-child.pid, 'SIGTERM')
        } catch { /* the process already exited */ }
      }
    }
    this.active.clear()
    for (const bridge of this.bridges.values()) await bridge.close().catch(() => {})
    this.bridges.clear()
  }
}
