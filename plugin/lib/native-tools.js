/**
 * Mira's assistants are written for a native tool table: their prompts name the
 * tools they may call, and `restrict`/`guard` police those names directly.
 *
 * DSH 0.2.3 replaced tool executors with root registries. Mount a native root in
 * the Agent's scope with `ctx.tools.setRoot(new NativeToolRegistry())`; the root
 * includes the registrations each scope sees and handles dispatch itself. The
 * old `presentAs`/`setExecutor` path stays as a fallback for older hosts, but is
 * never used on a current DSH.
 */

/** Every visible capability as its own function schema, dispatched without a program. Kept for older hosts. */
class NativeTools {
  constructor(ctx, parts) { this.parts = parts;this.pipeline = new parts.ToolExecutionPipeline(ctx) }

  describe(tools) { return { schemas: tools.map(definition => this.parts.projectToolSchema(definition, false)) } }

  execute(input) { return this.parts.executeToolBatch(input, this.pipeline, () => 10) }
}

let parts
let loading
const selected = new WeakSet()

/** Load the executor's dispatch half once, before the first session needs it. */
export function warmNativeTools(logger) {
  if (parts !== undefined) return parts
  // Two runtimes can start together (the main apply and the container entry); share one import and one result.
  if (loading !== undefined) return loading
  loading = Promise.all([import('@deepseek-ai/dsh-tools'), import('@deepseek-ai/dsh-tools/pipeline')]).then(([tools, pipeline]) => {
    parts = {
      projectToolSchema: tools.projectToolSchema,
      ToolExecutionPipeline: pipeline.ToolExecutionPipeline,
      executeToolBatch: pipeline.executeToolBatch,
      NativeToolRegistry: pipeline.NativeToolRegistry,
    }
    return parts
  }, error => {
    parts = null
    logger?.warn?.('mira-projects: native tool execution is unavailable', error)
    return null
  }).finally(() => { loading = undefined })
  return loading
}

/** The names a native root offers this Agent, or [] when no root can be read. */
export function nativeToolNames(agent) {
  const tools = agent?.ctx?.tools
  try {
    if (typeof tools?.getAll === 'function') return (tools.getAll(agent) ?? []).map(tool => tool?.name).filter(name => typeof name === 'string' && name !== '')
  } catch { /* no root in this older scope; try the old schema list below */ }
  try {
    // Older DSH exposed the same list through schemas(); keep runtime denials meaningful there.
    if (typeof tools?.schemas === 'function') return (tools.schemas() ?? []).map(tool => tool?.name).filter(name => typeof name === 'string' && name !== '')
  } catch { return [] }
  return []
}

/** Names to deny after a native root was mounted; run_code and an explicit allow-list stay usable. */
export function deniedNativeTools(agent, allowed = []) {
  const allow = allowed instanceof Set ? allowed : new Set(allowed)
  return nativeToolNames(agent).filter(name => name !== 'run_code' && !allow.has(name))
}

/** Select a native root for this Agent's scope. Returns whether a root was selected here. */
export function presentNativeTools(agent, loaded = parts) {
  const ctx = agent?.ctx, tools = ctx?.tools
  if (!tools) return false
  // DSH 0.2.3+: setRoot owns dispatch; calling it once per Agent scope is enough.
  if (typeof tools.setRoot === 'function') {
    if (selected.has(ctx)) return true
    if (loaded === undefined) { void warmNativeTools(ctx?.logger); return false }
    if (loaded !== null && typeof loaded.NativeToolRegistry === 'function') {
      try {
        tools.setRoot(new loaded.NativeToolRegistry())
        selected.add(ctx)
        return true
      } catch (error) {
        ctx?.logger?.warn?.('mira-projects: could not select the native tool registry', error)
        // Fall through: an old-style presentation or executor may still give this scope a native table.
      }
    }
  }
  // Older DSH: ask the scope for a native presentation, then fall back to the old executor API.
  if (typeof tools.presentAs === 'function') { tools.presentAs('native');return true }
  if (loaded === undefined) { void warmNativeTools(ctx?.logger); return false }
  if (loaded === null || typeof tools.setExecutor !== 'function' || selected.has(ctx)) return false
  try {
    tools.setExecutor(new NativeTools(ctx, loaded))
    selected.add(ctx)
    return true
  } catch (error) { ctx?.logger?.warn?.('mira-projects: could not select native tool execution', error) }
  return false
}
