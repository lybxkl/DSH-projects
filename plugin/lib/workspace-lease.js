/** In-process write leases for tasks sharing one business directory. Native tools cannot be intercepted portably, so
 *  we serialize write-capable task rounds instead of pretending optimistic file locks cover editors and shell commands.
 *  Read-only tasks and tasks with their own worktree do not take a lease. */
import { realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

const READ_ONLY = new Set(['analysis', 'review', 'research'])

export function isReadOnlyEnvelope(plan) {
  if (typeof plan?.readOnly === 'boolean') return plan.readOnly
  return READ_ONLY.has(plan?.mode)
}

/** Directory identities are never recomputed on release: release uses the lease recorded at acquire time. */
export class WorkspaceLeases {
  constructor({ folder } = {}) {
    this.held = new Map()
    this.owned = new Map()
    this.folder = typeof folder === 'function' ? folder : project => project.cwd ?? project.id
  }
  canonical(project, place = null) {
    if (place && place !== 'local') {
      // On another computer the same selected folder id is the same directory; null folderId means this project owns one.
      const folderId = project.computers?.get?.(place)?.folderId
      return folderId ? `${place}:folder:${folderId}` : `${place}:${project.id}`
    }
    let dir
    try { dir = this.folder(project) } catch { dir = undefined }
    if (typeof dir !== 'string' || !dir) dir = project.cwd ?? project.id
    let normalized = resolve(String(dir))
    // A project folder may not exist on the first round (ensureAgent creates it after the lease). Resolve the
    // nearest existing ancestor so a symlinked/junctioned parent still yields the same identity once created.
    const tail = []
    let cursor = normalized
    for (;;) {
      try { const real = realpathSync.native(cursor);normalized = tail.length ? join(real, ...tail.reverse()) : real;break } catch {
        const parent = dirname(cursor)
        if (parent === cursor) break
        tail.push(basename(cursor));cursor = parent
      }
    }
    return `local:${process.platform === 'win32' ? normalized.toLowerCase() : normalized}`
  }
  owner(project, key) { return `${project.id}|${key}` }
  /** The shared directory this task writes to, or null when it is read-only or isolated in its own worktree. */
  key(project, key, place = null) {
    if (!project || typeof key !== 'string' || !key.startsWith('w:')) return null
    const thread = project.threads?.get(key.slice(2))
    if (!thread || isReadOnlyEnvelope(thread.envelope)) return null
    if (thread.workspace?.path) return null
    const config = thread.workspacePlan ?? project.workspace
    if (config?.mode === 'worktree') return null
    return this.canonical(project, place)
  }
  acquire(project, key, place = null) {
    if (!project || typeof key !== 'string' || !key.startsWith('w:')) return { ok: true, leased: false }
    const owner = this.owner(project, key), id = this.key(project, key, place)
    // A round keeps the lease it entered with even when the task becomes read-only mid-run. If its computer or
    // folder changes, move the lease to the new resource; if that resource is busy, wait without stealing it.
    const already = this.owned.get(owner)
    if (already !== undefined && this.held.get(already) === owner) {
      if (id === null || id === already) return { ok: true, leased: true, id: already }
      const current = this.held.get(id)
      if (current !== undefined && current !== owner) {
        // Waiting must never keep the old directory locked (two tasks moving in opposite directions would deadlock).
        this.held.delete(already);this.owned.delete(owner)
        return { ok: false, leased: false, holder: current.split('|').at(-1)?.replace(/^w:/, ''), released: already }
      }
      this.held.delete(already)
      this.held.set(id, owner);this.owned.set(owner, id)
      return { ok: true, leased: true, id, movedFrom: already }
    }
    if (id === null) return { ok: true, leased: false }
    const current = this.held.get(id)
    if (current !== undefined && current !== owner) return { ok: false, leased: false, holder: current.split('|').at(-1)?.replace(/^w:/, '') }
    this.held.set(id, owner)
    this.owned.set(owner, id)
    return { ok: true, leased: true, id }
  }
  /** Release only the caller's own acquired lease. Returns true when a waiter can now be scheduled. */
  release(project, key, _place = null) {
    if (!project || typeof key !== 'string' || !key.startsWith('w:')) return false
    const owner = this.owner(project, key), id = this.owned.get(owner)
    if (id === undefined) return false
    this.owned.delete(owner)
    if (this.held.get(id) !== owner) return false
    this.held.delete(id)
    return true
  }
  holder(project, place = null) {
    const owner = this.held.get(this.canonical(project, place))
    return owner === undefined ? null : owner.slice(owner.indexOf('|') + 1).replace(/^w:/, '')
  }
  clear() { this.held.clear();this.owned.clear() }
}
