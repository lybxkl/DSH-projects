/**
 * Task materials: the files and pictures the owner sent with the words a task was opened from.
 *
 * A task is opened from citations (see Actions.openThread). Those citations carry what the owner actually sent:
 * native DSH file/image attachments (kept as opaque attachment refs) and published project files pinned to the
 * revision that was current when the task opened. Nothing here is a permission: the owner's words stay the only
 * thing that can approve work, and every byte read through this module is data.
 *
 * Records are plain JSON so they survive in the event log; `attachmentId` never leaves the Host except as a file
 * the executor asked for by id.
 */

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { TextDecoder } from 'node:util'
import { FileError, MAX_FILE_BYTES } from './files.js'

export const MATERIALS_MAX = 32
export const MATERIAL_TEXT_MAX_BYTES = 2 * 1024 * 1024
export const MATERIAL_DIR = '.mira-materials'
const IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

const fail = (message, code = 'MATERIAL_INVALID') => { throw new FileError(message, code) }

/** UTF-8 text or null: a material that fails to decode is binary, not a read error. */
export function decodeText(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return null }
}

/** Stable, content-addressed id: the same attachment cited twice is one material. */
export function materialId(seed) {
  return 'mat_' + createHash('sha256').update(String(seed)).digest('hex').slice(0, 16)
}

const WINDOWS_DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu

function leafName(name, fallback) {
  const base = typeof name === 'string' ? name.split('/').at(-1).split('\\').at(-1).trim() : ''
  // Only the written copy's name is filtered; ids and revisions carry identity. Slice by code points (a half
  // surrogate pair is not a name) and keep the result a legal leaf on every host: no trailing dots or spaces,
  // and no Windows device name in the stem.
  const clean = [...base.replace(/[^\p{L}\p{N}._-]/gu, '_').replace(/^\.+/, '')].slice(0, 80).join('').replace(/[. ]+$/u, '')
  if (clean === '') return fallback
  return WINDOWS_DEVICE_NAME.test(clean.split('.')[0]) ? `_${clean}` : clean
}

/** The single safe file name a material's workspace copy uses (also when a computer-side runner asks for it). */
export function materialLeaf(material) {
  return `${String(material?.id ?? '').slice(4, 12)}-${leafName(material?.name, 'file')}`
}

/** One native DSH content block as a material record; null for anything that is not a file or image. */
export function attachmentMaterial(block) {
  const ref = block?.attachment
  if (!ref || typeof ref.attachmentId !== 'string' || ref.attachmentId === '') return null
  const image = block.type === 'image'
  const mediaType = typeof ref.mediaType === 'string' && ref.mediaType ? ref.mediaType : 'application/octet-stream'
  // DSH already stores the name it sanitized for every filesystem, and its file store resolves an attachment by
  // (digest, name). Renaming here would name a path that was never published, so the stored name is kept as is;
  // only a copy written into a workspace is sanitized again (see materialize).
  const stored = typeof ref.name === 'string' && ref.name.trim() !== '' ? ref.name : undefined
  return {
    id: materialId(ref.attachmentId),
    source: 'attachment',
    kind: image ? 'image' : 'file',
    name: stored ?? (image ? '图片' : '文件'),
    mime: mediaType,
    bytes: Number.isSafeInteger(ref.bytes) && ref.bytes >= 0 ? ref.bytes : 0,
    attachmentId: ref.attachmentId,
    ...(image && Number.isSafeInteger(ref.width) && Number.isSafeInteger(ref.height) ? { width: ref.width, height: ref.height } : {}),
  }
}

/** The file and image attachments one DSH user message carries, in message order. */
export function messageMedia(message, max = MATERIALS_MAX) {
  return (Array.isArray(message?.content) ? message.content : [])
    .map(block => (block?.type === 'image' || block?.type === 'file') ? attachmentMaterial(block) : null)
    .filter(item => item !== null)
    .slice(0, max)
}

/** One pinned project file (fileId + revision) as a material record. */
export function sharedMaterial(file, messageId) {
  if (!file || typeof file.fileId !== 'string' || typeof file.path !== 'string') return null
  const mime = typeof file.mime === 'string' && file.mime ? file.mime : 'application/octet-stream'
  // A legacy message without a revision means version 1. The id must use that same normalized value as the record.
  const revision = Number.isSafeInteger(file.revision) && file.revision > 0 ? file.revision : 1
  return {
    id: materialId(`${file.fileId}@${revision}`),
    source: 'shared',
    kind: IMAGE_MIME.has(mime) ? 'image' : 'file',
    name: leafName(file.path, '文件'),
    mime,
    bytes: Number.isSafeInteger(file.size) && file.size >= 0 ? file.size : 0,
    path: file.path,
    fileId: file.fileId,
    revision,
    ...(messageId ? { messageId } : {}),
  }
}

/** Shared files pinned on one message (fileId + revision), resolved to the published version's type and size. */
export function messageAttachments(project, message, max = MATERIALS_MAX) {
  const out = []
  for (const item of Array.isArray(message?.attachments) ? message.attachments : []) {
    if (!item || typeof item !== 'object') continue
    // A legacy attachment without a revision means revision 1. Never borrow the latest version's type/size for it:
    // the bytes are pinned to revision 1 while newer revisions may be a different kind and size.
    const revision = Number.isSafeInteger(item.revision) && item.revision > 0 ? item.revision : 1
    const file = [...(project.files?.values() ?? [])].find(entry => entry.id === item.fileId)
    const version = file?.versions?.find(entry => entry.revision === revision)
    const material = sharedMaterial({ fileId: item.fileId, path: item.path, revision, mime: version?.mime, size: version?.size }, message.id)
    if (material !== null) out.push(material)
    if (out.length >= max) break
  }
  return out
}

/** Deduplicate by id, keep order, cap the list. */
export function dedupeMaterials(list, max = MATERIALS_MAX) {
  const seen = new Set(), out = []
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || typeof item.id !== 'string' || seen.has(item.id)) continue
    seen.add(item.id)
    out.push(item)
    if (out.length >= max) break
  }
  return out
}

/** The record as the pages show it: no attachment handle, no host paths. */
export function materialView(material) {
  const { attachmentId, ...rest } = material
  return { ...rest }
}

/** The materials a task was opened from: this thread's own list first, then any other record with that id. */
export function findMaterial(project, id) {
  for (const thread of project.threads.values()) {
    const found = thread.materials?.find(item => item.id === id)
    if (found !== undefined) return { material: found, thread }
  }
  for (const message of project.messages.values()) {
    const found = [...(message.media ?? []), ...messageAttachments(project, message)].find(item => item.id === id)
    if (found !== undefined) return { material: found, thread: message.threadId === null ? undefined : project.threads.get(message.threadId) }
  }
  // A relay into the project conversation keeps its materials on the relay itself (no task holds them), so a
  // coordinator that cited a since-deleted message can still open what it cited.
  for (const relay of project.relayIndex?.values() ?? []) {
    const found = relay.materials?.find(item => item.id === id)
    if (found !== undefined) return { material: found, thread: relay.toThreadId ? project.threads.get(relay.toThreadId) : undefined }
  }
  return null
}

/** Every material a project already knows about, newest last (pages that link a bare id use this). */
export function projectMaterials(project) {
  const seen = new Map()
  for (const message of project.messages.values()) for (const item of [...(message.media ?? []), ...messageAttachments(project, message)]) seen.set(item.id, item)
  for (const thread of project.threads.values()) for (const item of thread.materials ?? []) if (!seen.has(item.id)) seen.set(item.id, item)
  for (const relay of project.relayIndex?.values() ?? []) for (const item of relay.materials ?? []) if (!seen.has(item.id)) seen.set(item.id, item)
  return seen
}

/**
 * Reads and copies for the two material sources. The attachment service is mounted by DSH and may be absent in
 * embedded setups: then native materials stay listed but every read says why it cannot be served.
 */
export class Materials {
  constructor({ store, files, workspace, attachments, logger } = {}) {
    this.store = store
    this.files = files
    this.workspace = workspace
    this.attachments = attachments
    this.logger = logger
    this.excluded = new Set()
  }

  /** DSH's attachment store arrives (or does not) with the Host; every native read checks again. */
  service() {
    const holder = this.attachments
    if (typeof holder === 'function') { try { return holder() } catch { return undefined } }
    return holder
  }

  available() { return this.service() !== undefined }

  /** Why a material cannot be read here, or null when it can. */
  unavailable(material) {
    if (!material) return '没有这份材料'
    if (material.source === 'shared') return this.files == null ? '共享文件服务尚未就绪' : null
    if (!this.available()) return '这个环境没有 DSH 附件服务，原生附件读不到；请让用户把图片或文件再作为项目共享文件发布一次'
    return null
  }

  async bytes(projectId, material) {
    const why = this.unavailable(material)
    if (why !== null) fail(why, 'MATERIAL_UNAVAILABLE')
    if (material.source === 'shared') {
      const { bytes } = await this.files.read(projectId, { file_id: material.fileId, revision: material.revision })
      return bytes
    }
    const service = this.service()
    try {
      if (material.kind === 'image') {
        // readImage validates the whole reference: a record that lost its size would throw English at the caller.
        if (!Number.isSafeInteger(material.width) || !Number.isSafeInteger(material.height) || !(material.bytes > 0)) {
          fail('这张图片的记录不完整（缺尺寸或大小），读不出来。请用户重新发一次。', 'MATERIAL_INVALID')
        }
        const stored = await service.readImage({ attachmentId: material.attachmentId, mediaType: material.mime, bytes: material.bytes, width: material.width, height: material.height, ...(material.name ? { name: material.name } : {}) })
        return Buffer.from(stored.data)
      }
      if (material.bytes > MAX_FILE_BYTES) fail('材料超过单个文件大小限制，不能整份读取', 'MATERIAL_TOO_LARGE')
      const chunks = []
      for await (const chunk of service.readFileStream({ attachmentId: material.attachmentId, name: material.name, bytes: material.bytes })) chunks.push(Buffer.from(chunk))
      return Buffer.concat(chunks)
    } catch (error) {
      // DSH keeps attachments for its own sessions; one that was cleaned up must say how to recover, not throw English.
      if (/ATTACHMENT_NOT_FOUND/.test(String(error?.code ?? error?.message))) {
        fail('这份附件已经被清理掉了（它原本是 DSH 会话里的图片或文件）。请用户重新发一次，或把它发布成项目共享文件后再引用。', 'MATERIAL_GONE')
      }
      // A mounted provider keeps the reference but cannot serve the bytes; a corrupt object is not worth retrying.
      if (/ATTACHMENT_FILES_UNSUPPORTED/.test(String(error?.code ?? error?.message))) {
        fail('这个环境的附件服务不提供文件本体，只能看到名字和大小。请用户把它发布成项目共享文件后再读。', 'MATERIAL_UNAVAILABLE')
      }
      if (/ATTACHMENT_CORRUPT/.test(String(error?.code ?? error?.message))) {
        fail('这份附件已损坏或与记录不符，读不出完整内容。请用户重新发一次。', 'MATERIAL_CORRUPT')
      }
      throw error
    }
  }

  /** Text for a UTF-8 material, without reading a whole video or archive into memory. */
  async text(projectId, material) {
    if (material.bytes > MATERIAL_TEXT_MAX_BYTES) fail('材料太大，按二进制分块读取', 'MATERIAL_BINARY')
    const text = decodeText(await this.bytes(projectId, material))
    if (text === null) fail('这份材料不是 UTF-8 文本，请按图片或二进制分块读取', 'MATERIAL_BINARY')
    return text
  }

  /**
   * The image block for an image material, or null when this deployment cannot show it. A native attachment is
   * already normalized by DSH, so its ref rides through untouched; a shared image is saved once to get one.
   * `bytes` is the copy the caller already read: re-reading a shared picture would read the blob twice.
   */
  async image(projectId, material, bytes) {
    if (!material || material.kind !== 'image') return null
    if (material.source === 'attachment') {
      // DSH's image block requires a format it can decode and integer dimensions; a record that lost either cannot
      // name a picture here, and saying so is better than emitting a block the request will reject.
      if (!IMAGE_MIME.has(material.mime)) return null
      if (!Number.isSafeInteger(material.width) || !Number.isSafeInteger(material.height) || material.width <= 0 || material.height <= 0 || !(material.bytes > 0)) return null
      return { attachmentId: material.attachmentId, mediaType: material.mime, bytes: material.bytes, width: material.width, height: material.height, ...(material.name ? { name: material.name } : {}) }
    }
    const service = this.service()
    if (service === undefined || !IMAGE_MIME.has(material.mime)) return null
    try {
      const data = bytes ?? await this.bytes(projectId, material)
      const ref = await service.saveImage({ data, mediaType: material.mime, name: material.name })
      return { attachmentId: ref.attachmentId, mediaType: ref.mediaType, bytes: ref.bytes, width: ref.width, height: ref.height, ...(ref.name ? { name: ref.name } : {}), ...(ref.originalDimensions ? { originalDimensions: { ...ref.originalDimensions } } : {}) }
    } catch (error) {
      this.logger?.warn?.('mira-projects: turning a shared image into an attachment failed', error)
      return null
    }
  }

  /**
   * A copy inside the task's own working directory, so a DSH session (or a native read_image) can open it as a
   * plain file. The directory is added to the repository's local exclude list once, so it never lands in a commit.
   */
  materialize(project, thread, material, bytes) {
    const workspace = thread?.workspace?.cwd ?? project.cwd ?? (this.workspace ? this.workspace(project, thread) : undefined)
    if (typeof workspace !== 'string' || workspace === '') fail('这个执行环境没有可写的工作目录', 'MATERIAL_NO_WORKSPACE')
    const dir = join(workspace, MATERIAL_DIR)
    mkdirSync(dir, { recursive: true })
    this.exclude(workspace)
    const file = join(dir, materialLeaf(material))
    // Write through a temp file and rename: a repository that ships a symlink at the copy's name must not redirect
    // the write (rename replaces the link itself), and an interrupted write never leaves half a material.
    const existing = lstatSync(file, { throwIfNoEntry: false })
    if (existing === undefined || !existing.isFile() || existing.size !== bytes.length) {
      const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
      writeFileSync(temp, bytes, { mode: 0o600 })
      renameSync(temp, file)
    }
    return file
  }

  /** Keep copies out of `git add -A`: the task branch must carry the task's own work only. */
  exclude(workspace) {
    if (this.excluded.has(workspace)) return
    this.excluded.add(workspace)
    try {
      const common = execFileSync('git', ['-C', workspace, 'rev-parse', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
      if (!common) return
      const dir = isAbsolute(common) ? common : join(workspace, common)
      const file = join(dir, 'info', 'exclude')
      const current = existsSync(file) ? readFileSync(file, 'utf8') : ''
      if (current.split(/\r?\n/).includes(`${MATERIAL_DIR}/`)) return
      mkdirSync(join(dir, 'info'), { recursive: true })
      appendFileSync(file, `${current !== '' && !current.endsWith('\n') ? '\n' : ''}${MATERIAL_DIR}/\n`)
    } catch { /* not a Git working tree: nothing to exclude */ }
  }
}
