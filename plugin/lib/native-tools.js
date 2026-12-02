/**
 * Mira's assistants are written for a native tool table: their prompts name the
 * tools they may call, and `restrict`/`guard` police those names directly.
 *
 * DSH 0.2.1 let a scope ask for that with `tools.presentAs('native')`. Later DSH
 * picks the presentation from the executor mounted in the Agent's scope, so a
 * session that inherits a PTC preset exposes only `run_code` and every Mira tool
 * stays out of reach. Select a native executor in the Agent's scope instead: the
 * nearest selection wins and the inherited PTC sections render empty.
 */

/** Every visible capability as its own function schema, dispatched without a program. */
class NativeTools {
  constructor(ctx, parts) { this.parts = parts;this.pipeline = new parts.ToolExecutionPipeline(ctx) }

  describe(tools) { return { schemas: tools.map(definition => this.parts.projectToolSchema(definition, false)) } }

  execute(input) { return this.parts.executeToolBatch(input, this.pipeline, () => 10) }
}

let parts
const selected = new WeakSet()

/** Load the executor's dispatch half once, before the first session needs it. */
export function warmNativeTools(logger) {
  if (parts !== undefined) return parts
  return Promise.all([import('@deepseek-ai/dsh-tools'), import('@deepseek-ai/dsh-tools/pipeline')]).then(([tools, pipeline]) => {
    parts = { projectToolSchema: tools.projectToolSchema, ToolExecutionPipeline: pipeline.ToolExecutionPipeline, executeToolBatch: pipeline.executeToolBatch }
    return parts
  }, error => {
    parts = null
    logger?.warn?.('mira-projects: native tool execution is unavailable', error)
    return null
  })
}

export function presentNativeTools(agent) {
  const ctx = agent?.ctx, tools = ctx?.tools
  if (typeof tools?.presentAs === 'function') return tools.presentAs('native')
  if (parts === undefined) { void warmNativeTools(ctx?.logger); return }
  if (parts === null || typeof tools?.setExecutor !== 'function' || selected.has(ctx)) return
  try {
    tools.setExecutor(new NativeTools(ctx, parts))
    selected.add(ctx)
  } catch (error) { ctx?.logger?.warn?.('mira-projects: could not select native tool execution', error) }
}
