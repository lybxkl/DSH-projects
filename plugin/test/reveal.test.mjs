import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, mkdir, writeFile, symlink } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProjectStore } from '../lib/store.js'
import { FileBlobs, ProjectFiles } from '../lib/files.js'
import { Actions } from '../lib/actions.js'
import { ACTION_PATH, STATE_PATH, snapshot, registerRoutes } from '../lib/http.js'
import { Reveal } from '../lib/reveal.js'

const CONSOLE = { warn() {} }

test('each desktop gets its own native reveal command, and one without a desktop refuses', async () => {
  const calls = [], launch = async (command, args) => { calls.push([command, args]) }
  const windows = new Reveal({ platform: 'win32', env: {}, launch })
  assert.equal(windows.available(), true)
  await windows.open('C:\\work\\a.md', { select: true })
  await windows.open('C:\\work')
  const mac = new Reveal({ platform: 'darwin', env: {}, launch })
  await mac.open('/work/a.md', { select: true })
  await mac.open('/work')
  const server = new Reveal({ platform: 'linux', env: {}, launch })
  assert.equal(server.available(), false)
  await assert.rejects(server.open('/work'), /桌面/)
  const desktop = new Reveal({ platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0' }, launch })
  await desktop.open('/work/a.md', { select: true })
  assert.deepEqual(calls, [
    ['explorer.exe', ['/select,C:\\work\\a.md']],
    ['explorer.exe', ['C:\\work']],
    ['open', ['-R', '/work/a.md']],
    ['open', ['/work']],
    ['xdg-open', ['/work']],
  ])
})

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'mira-reveal-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const workspace = join(root, 'workspace');await mkdir(join(workspace, 'out'), { recursive: true })
  const store = new ProjectStore(join(root, 'data'), CONSOLE)
  const { projectId } = store.createProject({ name: 'Reveal', instructions: '' })
  const blobs = new FileBlobs(join(root, 'blobs'));await blobs.initialize()
  const files = new ProjectFiles(store, { deliver() {} }, { blobs, workspace: () => workspace })
  const driver = { deliver() {}, turnOf: () => ({}), status: () => 'idle' }
  const calls = [], reveal = { available: () => true, open: async (target, options = {}) => { calls.push({ target, select: Boolean(options.select) }) } }
  const actions = new Actions(store, driver, { files, reveal, workspace: () => workspace })
  const { threadId } = actions.openThread(store.get(projectId), { title: 'Reveal the folder', brief: 'Deliver one file', assignee: '工程师' })
  return { root, workspace, store, projectId, files, actions, reveal, calls, threadId }
}

test('a delivered file is selected in its folder, and falls back to the folder that still exists', async t => {
  const f = await setup(t), out = join(f.workspace, 'out'), deck = join(out, 'deck.md')
  await writeFile(deck, 'DECK')
  const version = await f.files.publishWorkspace(f.projectId, 'w:' + f.threadId, { path: '交付/deck.md', source_path: 'out/deck.md', expected_revision: 0 })
  assert.deepEqual(await f.actions.revealFile({ projectId: f.projectId, threadId: f.threadId, fileId: version.id, revision: version.revision }),
    { path: realpathSync(deck), kind: 'file', selected: true })
  assert.equal(f.calls.at(-1).select, true)
  // The workspace copy moved on: the version only lives in the share, but its folder is still here.
  await writeFile(deck, 'CHANGED')
  assert.deepEqual(await f.actions.revealFile({ projectId: f.projectId, threadId: f.threadId, fileId: version.id, revision: version.revision }),
    { path: realpathSync(out), kind: 'folder', selected: false })
  // Even the folder is gone: the task's work folder answers, and the page is told so rather than lied to.
  await rm(out, { recursive: true, force: true })
  assert.deepEqual(await f.actions.revealFile({ projectId: f.projectId, threadId: f.threadId, fileId: version.id, revision: version.revision }),
    { path: realpathSync(f.workspace), kind: 'workspace', selected: false })
})

test('a shared file with no workspace copy opens its project folder, and a missing or headless host says why', async t => {
  const f = await setup(t)
  const shared = await f.files.writeText(f.projectId, 'owner', { path: 'notes/plan.md', text: 'text only', expected_revision: 0 })
  assert.equal((await f.actions.revealFile({ projectId: f.projectId, fileId: shared.id, revision: shared.revision })).kind, 'workspace')
  const headless = new Actions(f.store, { deliver() {} }, { files: f.files, reveal: { available: () => false, open: async () => { throw new Error('must not run') } }, workspace: () => f.workspace })
  await assert.rejects(headless.revealFile({ projectId: f.projectId, fileId: shared.id }), /打不开文件夹/)
  const remote = new Actions(f.store, { deliver() {} }, { files: f.files, reveal: f.reveal, workspace: () => join(f.root, 'not-on-this-machine') })
  await assert.rejects(remote.revealFile({ projectId: f.projectId, fileId: shared.id }), /不在本机/)
})

test('a link inside the work folder cannot carry the reveal outside it', async t => {
  const f = await setup(t), outside = join(f.root, 'outside');await mkdir(outside)
  await writeFile(join(outside, 'deck.md'), 'DECK')
  await writeFile(join(f.workspace, 'out', 'deck.md'), 'DECK')
  const version = await f.files.publishWorkspace(f.projectId, 'w:' + f.threadId, { path: '交付/deck.md', source_path: 'out/deck.md', expected_revision: 0 })
  await rm(join(f.workspace, 'out'), { recursive: true, force: true })
  try { await symlink(outside, join(f.workspace, 'out'), 'junction') } catch { t.skip('this platform cannot create a link here');return }
  const spot = await f.actions.revealFile({ projectId: f.projectId, threadId: f.threadId, fileId: version.id, revision: version.revision })
  assert.equal(spot.kind, 'workspace')
  assert.equal(spot.path, realpathSync(f.workspace))
})

test('the page route reaches the reveal command, and the state carries what this host can do', async t => {
  const f = await setup(t)
  await writeFile(join(f.workspace, 'out', 'deck.md'), 'DECK')
  const version = await f.files.publishWorkspace(f.projectId, 'w:' + f.threadId, { path: '交付/deck.md', source_path: 'out/deck.md', expected_revision: 0 })
  const routes = new Map(), driver = { deliver() {}, status: () => 'idle', refreshChildren: async () => {} }
  const dispose = registerRoutes({ connection: { fetch: { register(route) { routes.set(route.path, route);return () => {} } } } }, { store: f.store, driver, actions: f.actions })
  t.after(() => dispose())
  const response = await routes.get(ACTION_PATH).fetch(new Request('http://localhost' + ACTION_PATH, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ op: 'revealFile', projectId: f.projectId, threadId: f.threadId, fileId: version.id, revision: version.revision }),
  }))
  assert.equal(response.status, 200)
  assert.equal((await response.json()).kind, 'file')
  assert.equal(f.calls.at(-1).target, realpathSync(join(f.workspace, 'out', 'deck.md')))
  const state = await routes.get(STATE_PATH).fetch(new Request('http://localhost' + STATE_PATH))
  assert.equal((await state.json()).canReveal, true)
  assert.equal(snapshot(f.store, driver, undefined, undefined, undefined).canReveal, undefined)
})