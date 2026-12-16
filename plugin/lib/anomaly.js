/**
 * Abnormal stops of plugin-run sessions.
 *
 * DSH ends a turn with `reason.kind === 'error'` when a model request (or switching to an unavailable model) fails.
 * That error lives only in the DSH session log; the plugin's own `turn.ended` event still arrives after the idle loop.
 * This module records an event-sourced stop in the project/hub log until the session starts or finishes another turn.
 * The sidebar shows it beside the matching project, recent task or personal assistant.
 */

export const ABNORMAL_EVENT = 'turn.abnormal'
export const RECOVERED_EVENT = 'turn.recovered'
const MESSAGE_MAX = 600
const CODE_MAX = 80

/** Clean a LlmError, its serialized LlmFailure, or an ordinary Error into a small safe record. */
export function normalizeStopError(error) {
  const object = error && typeof error === 'object' ? error : null
  const failure = object && object.failure && typeof object.failure === 'object' ? object.failure : object
  const raw = typeof failure?.message === 'string' ? failure.message : typeof error === 'string' ? error : ''
  const message = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MESSAGE_MAX) || '未知错误'
  const code = typeof failure?.code === 'string' && failure.code ? failure.code.slice(0, CODE_MAX) : undefined
  const status = Number.isFinite(failure?.status) ? failure.status : undefined
  return { message, ...(code ? { code } : {}), ...(status !== undefined ? { status } : {}) }
}

/** The model route a Session was running on when it stopped, when the host exposes it. */
function routeOf(session) {
  try {
    const config = session?.requestHeader?.()?.config
    if (config && typeof config.provider === 'string' && typeof config.model === 'string' && config.provider && config.model) return { provider: config.provider, model: config.model }
  } catch { /* no request header yet */ }
  return null
}

/** Append one abnormal-stop record; identical consecutive failures for the same session are one event. */
export function recordStop(store, project, key, sessionId, error, options = {}, logger) {
  if (!store || !project || typeof key !== 'string' || !key || !(project.abnormal instanceof Map)) return null
  const normalized = normalizeStopError(error)
  const source = typeof options.source === 'string' && options.source ? options.source : 'model'
  const held = project.abnormal.get(key)
  if (held && (held.sessionId ?? null) === (sessionId ?? null) && held.source === source && JSON.stringify(held.error ?? {}) === JSON.stringify(normalized)) return null
  try {
    return store.append(project.id, {
      type: ABNORMAL_EVENT, key, ...(sessionId ? { sessionId } : {}), error: normalized, source,
      ...(options.turn !== undefined ? { turn: options.turn } : {}),
      ...(options.model ? { model: options.model } : {}),
    })
  } catch (error) {
    logger?.warn?.('mira-projects: recording an abnormal stop failed', error)
    return null
  }
}

/** Clear a stop once its session is running again or finished a later turn without error. */
export function recoverStop(store, project, key, sessionId, options = {}, logger) {
  if (!store || !project || typeof key !== 'string' || !(project.abnormal instanceof Map)) return null
  const held = project.abnormal.get(key)
  if (!held) return null
  if (sessionId && held.sessionId && held.sessionId !== sessionId) return null
  if (options.source && held.source && held.source !== options.source) return null
  try {
    return store.append(project.id, { type: RECOVERED_EVENT, key, ...(held.sessionId ?? sessionId ? { sessionId: held.sessionId ?? sessionId } : {}), reason: typeof options.reason === 'string' ? options.reason.slice(0, 40) : 'turn-started' })
  } catch (error) {
    logger?.warn?.('mira-projects: clearing an abnormal stop failed', error)
    return null
  }
}

/** Observe one DSH session event; returns whether it belongs to this store. Never throws for a missing binding. */
export function observeTurnEvent(store, session, event, logger) {
  const sessionId = session?.id
  if (!store || typeof sessionId !== 'string' || !sessionId || !event) return false
  if (event.type !== 'turn/start' && event.type !== 'turn/end') return false
  let binding
  try { binding = store.bySession(sessionId) } catch { return false }
  if (!binding) return false
  const project = store.projects.get(binding.projectId)
  if (!project || !(project.abnormal instanceof Map)) return false
  if (event.type === 'turn/start') {
    recoverStop(store, project, binding.key, sessionId, { reason: 'turn-start' }, logger)
    return true
  }
  const reason = event.data?.reason
  if (reason?.kind === 'error') {
    const model = routeOf(session)
    recordStop(store, project, binding.key, sessionId, reason.error ?? { message: '模型调用失败' }, { turn: event.data?.turn, source: 'model', ...(model ? { model } : {}) }, logger)
  } else {
    recoverStop(store, project, binding.key, sessionId, { reason: typeof reason?.kind === 'string' && reason.kind ? reason.kind : 'completed' }, logger)
  }
  return true
}

/**
 * Stops still worth showing: the binding still names that session, a finished/closed task is ignored, and a currently
 * running key is not reported as stopped. Newest first.
 */
export function activeStops(project, driver) {
  const out = []
  if (!(project?.abnormal instanceof Map)) return out
  for (const [key, held] of project.abnormal) {
    if (!held) continue
    const binding = project.sessions?.get?.(key)
    if (binding && held.sessionId && binding.sessionId !== held.sessionId) continue
    let threadId = null
    if (key.startsWith('w:')) {
      threadId = key.slice(2)
      const thread = project.threads?.get?.(threadId)
      if (!thread || thread.resolved === true || thread.state === 'done') continue
    }
    let running = false
    try { running = driver?.status?.(project.id, key) === 'running' } catch { running = false }
    if (running) continue
    out.push({ ...held, key, threadId, ...(threadId ? { threadTitle: project.threads.get(threadId)?.title ?? '' } : {}) })
  }
  return out.sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
}

/** Wire shape sent to the page; never includes a raw error object or a host path. */
export function stopView(stop) {
  if (!stop) return null
  const error = stop.error && typeof stop.error === 'object' ? stop.error : {}
  return {
    at: Number.isFinite(stop.at) ? stop.at : null,
    error: { message: typeof error.message === 'string' && error.message ? error.message : '未知错误', ...(typeof error.code === 'string' && error.code ? { code: error.code } : {}), ...(Number.isFinite(error.status) ? { status: error.status } : {}) },
    ...(typeof stop.source === 'string' ? { source: stop.source } : {}),
    ...(stop.turn !== undefined ? { turn: stop.turn } : {}),
    ...(stop.threadId ? { threadId: stop.threadId } : {}),
    ...(stop.model && typeof stop.model === 'object' ? { model: stop.model } : {}),
  }
}
