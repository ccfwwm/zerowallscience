/** Execute a nested capability through the shared policy and settlement stages. */
import type { Context } from '@deepseek-ai/cordis'
import type { ToolExecutionInput, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'

/**
 * Preserve parent correlation, cancellation, guards, and canonical output.
 * Only a Host-selected backend may appear after step capture. Replacements
 * of previously declared entries and entries hidden from the caller stay unavailable.
 * @param backend - Exact internal backend selected by the Host workflow.
 * @param ctx - Context retaining the tool registry for this invocation.
 * @param input - Parsed invocation, including parent token and step tool set.
 * @returns Settled policy-checked result.
 */
export async function executeNestedTool(ctx: Context, input: ToolExecutionInput, backend?: string): Promise<ToolExecutionResult> {
  const pipeline = new ToolExecutionPipeline(ctx, {
    get(name, scope, step) {
      const entry = ctx.tools.get(name, scope)
      if (!entry || !step) return entry
      if (scope !== step.agent) return undefined
      if (step.declares(entry)) return entry
      if (name !== backend || step.declarations.some(tool => tool.name === name)) return undefined
      return entry
    },
  })
  const prepared = await pipeline.prepare(input)
  const dispatched = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared
  return pipeline.complete(prepared.exec, dispatched)
}
