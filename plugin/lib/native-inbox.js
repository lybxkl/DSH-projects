import { COORDINATOR, MIRA } from './store.js'
import { messageMedia } from './materials.js'

/** Mirror an admitted user message synchronously. A slow file copy can refine that record, never post another. */
export function registerNativeInbox(ctx, { store, driver, actions, hub, passedOn }) {
  const discarded = new Map(), copying = new WeakMap(), forwarding = new Map()
  const identity = (agent, message) => `${agent.id}|${message.id}`
  const target = sessionId => {
    const at = store.bySession(sessionId) ?? store.formerSession(sessionId)
    if (!at || !(at.key === COORDINATOR || at.key.startsWith('w:'))) return null
    return { projectId: at.projectId, threadId: at.key === COORDINATOR ? null : at.key.slice(2) }
  }
  const warn = error => ctx.logger.warn('mira-projects: keeping typed attachments as project files failed', error)

  // The array identity changes on a material edit, but not on a text edit. Do not write a late result over
  // a replacement or a withdrawal, even if a later message has the same native id and the same filenames.
  function copyFiles(projectId, record, parts) {
    const media = record?.media
    if (!media?.length || record.attachments?.length) return
    if (copying.has(media)) return copying.get(media)
    const current = () => store.projects.get(projectId)?.messages.get(record.id)?.media === media
    const blocks = parts.filter(p => (p?.type === 'image' || p?.type === 'file') && typeof p.attachment?.attachmentId === 'string' && p.attachment.attachmentId).slice(0, media.length)
    const copied = new Set()
    const hostPath = part => {
      const service = ctx.get('attachments')
      return part.type === 'image' ? service?.imageHostPath?.(part.attachment) : service?.fileHostPath?.(part.attachment)
    }
    const pending = actions.importNativeFiles(projectId, blocks, hostPath, part => copied.add(part), { current, onError: warn })
      .then(attachments => {
        if (!current() || !attachments.length) return
        store.append(projectId, { type: 'message.attachments', messageId: record.id, threadId: record.threadId,
          media: media.filter((_, index) => !copied.has(blocks[index])), attachments })
      }).catch(warn).finally(() => copying.delete(media))
    copying.set(media, pending)
    return pending
  }

  function mirror(agent, message, previous) {
    const dest = target(agent.id)
    if (!dest) return
    const { projectId, threadId } = dest, project = store.get(projectId)
    const parts = Array.isArray(message.content) ? message.content : []
    const body = parts.filter(p => p?.type === 'text').map(p => p.text).join('\n').trim()
    const media = messageMedia(message)
    const carried = parts.some(part => (part?.type === 'file' || part?.type === 'image') && part.attachment)
    if (!body && !media.length && !carried) return
    // Keep the historical placeholder for a message that carries no words. A real caption is never replaced.
    const said = body || (carried ? '（发了附件）' : '')
    const input = { ...dest, nativeId: message.id, text: said, media }
    const redirect = actions.redirectTyped({ ...input, typed: body, sessionId: agent.id, deferDelivery: true })
    if (redirect) {
      // Commit before consuming the original. Its nested discarded event is not a withdrawal of the new post.
      const record = project.messages.get(redirect.messageId)
      const ready = redirect.deliver && copyFiles(projectId, record, parts)
      try {
        const removed = agent.inbox.remove(message.id)
        if (agent.status !== 'running') passedOn.set(agent, Date.now())
        if (removed !== false) driver.retireQueuedUploads?.(agent, message)
      } catch (error) { ctx.logger.warn('mira-projects: removing a redirected prompt failed', error) }
      if (!redirect.deliver) return
      // A later plain-text redirect must not wake the new executor before an earlier image is ready.
      const prior = forwarding.get(agent.id)
      if (!ready && !prior) return redirect.deliver()
      const pending = Promise.all([prior, ready]).then(() => {
        if (record && store.projects.get(projectId)?.messages.has(record.id)) redirect.deliver()
      }).catch(error => ctx.logger.warn('mira-projects: waking the task after a redirect failed', error))
        .finally(() => { if (forwarding.get(agent.id) === pending) forwarding.delete(agent.id) })
      forwarding.set(agent.id, pending)
      return pending
    }
    if (!store.bySession(agent.id)) return
    const existing = actions.nativeMessage(project, threadId, message.id)
    if (existing) {
      if (!existing.native) return
      actions.recordNativeEdit(input)
      // DSH replaces in one splice (discarded then inserted); a steer has the same attachment blocks.
      const before = previous ? messageMedia(previous) : existing.attachments?.length ? null : existing.media ?? []
      if (before && JSON.stringify(before) !== JSON.stringify(media)) {
        store.append(projectId, { type: 'message.attachments', threadId, messageId: existing.id, media, attachments: [] })
      }
      store.touch()
      return copyFiles(projectId, existing, parts)
    }
    const saved = threadId === null ? actions.mirrorNativeChat(input) : actions.mirrorNativeMessage(input)
    if (saved) return copyFiles(projectId, project.messages.get(saved.messageId), parts)
  }

  ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    driver.applyConfiguredModel(agent)
    hub?.driver.applyConfiguredModel(agent)
    if (message?.source?.kind !== 'user') return
    const key = identity(agent, message), previous = discarded.get(key)
    discarded.delete(key)
    try {
      if (hub?.store.bySession(agent.id)?.key === MIRA) {
        if (driver.seenInsertion?.(agent.id, message.id)) return
        const parts = Array.isArray(message.content) ? message.content : []
        const text = parts.filter(p => p?.type === 'text').map(p => p.text).join('\n').trim()
        const media = messageMedia(message)
        if (text || media.length) hub.personal.mirrorNative({ text, media })
        return
      }
      return mirror(agent, message, previous)
    } catch (error) { ctx.logger.warn('mira-projects: recording a typed message failed', error) }
  })

  ctx.on('agent/inbox/claimed', ({ agent, message }) => {
    // Only an empty step after forwarding should be rejected, never a different prompt DSH actually claimed.
    passedOn.delete(agent)
    if (message?.source?.kind !== 'user') return
    discarded.delete(identity(agent, message))
    try { driver.noteClaimed(agent, message) } catch (error) { ctx.logger.warn('mira-projects: noting the claimed user message failed', error) }
    if (target(agent.id)) store.touch()
  })

  ctx.on('agent/inbox/discarded', ({ agent, message }) => {
    if (message?.source?.kind !== 'user') return
    const dest = target(agent.id)
    if (!dest) return
    const key = identity(agent, message)
    discarded.set(key, message)
    // replace and remove+steer both re-insert synchronously. Only an unmatched discard is a withdrawal.
    queueMicrotask(() => {
      if (discarded.get(key) !== message) return
      discarded.delete(key)
      try { actions.recordNativeRemoval({ ...dest, nativeId: message.id }) }
      catch (error) { ctx.logger.warn('mira-projects: recording a queue removal failed', error) }
      store.touch()
    })
  })
}
