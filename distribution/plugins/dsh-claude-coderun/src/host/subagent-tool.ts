import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'
import { defineTool, ToolContextUnavailableError, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { AssistantEngine } from '../shared/types.js'
import { apply as applySubagentTool } from '@deepseek-ai/dsh-tool-subagent'

const dependencies = ['tools', 'subagents', 'systemPrompt', 'sessionProjections', 'llm']

type CheckPartner = (engine: AssistantEngine, parent: Agent) => boolean

/** Keep the tool pending until the native child returns, so a resumed chat never needs an unsolicited second turn. */
function registerManagedTools(ctx: Context, eligible: CheckPartner): void {
  for (const engine of ['claude', 'codex'] as const) {
    const label = engine === 'claude' ? 'Claude Code' : 'Codex'
    const tool = defineTool({
      name: engine === 'claude' ? 'claude_subagent' : 'zerowall_codex_subagent',
      host: 'independent',
      description: 'Ask ' + label + ' for one independent task or review in this workspace. Send only the necessary context. ' +
        'This uses a separately billed, approved ZeroWall group and returns the final answer. Avoid simple questions and duplicate edits.',
      parameters: {
        description: { type: 'string', required: true, description: 'Short task label in the user’s language.' },
        prompt: { type: 'string', required: true, description: 'A self-contained task with the necessary context.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: {
          answer: { type: 'string', required: true },
        } },
        render: (_args, value) => [{ type: 'text', text: value.answer }],
      },
      async execute(args, exec) {
        const parent = exec.agent
        if (!parent || !eligible(engine, parent)) throw new ToolContextUnavailableError('Check assistant approval and collaboration settings.')
        const active = await ctx.subagents.startActivation({
          parent, provider: 'zerowall-' + engine, label: args.description,
          prompt: [{ type: 'text', text: args.prompt }], signal: exec.signal, delivery: 'caller',
        })
        let disposal: Promise<void> | undefined
        const stop = () => {
          disposal ??= active.dispose()
          void disposal.catch(() => undefined)
        }
        exec.signal.addEventListener('abort', stop, { once: true })
        if (exec.signal.aborted) stop()
        try {
          const result = await active.result
          if (result.stopReason === 'aborted') throw new HarnessError('协作任务已停止。', 'ASSISTANT_STOPPED')
          if (result.stopReason !== 'completed') throw new HarnessError('协作任务未完成，请查看助手分组与运行状态。', 'ASSISTANT_FAILED')
          const answer = result.output.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
          if (!answer.trim()) throw new HarnessError('协作任务没有返回文本。', 'ASSISTANT_EMPTY')
          return { answer }
        } finally {
          exec.signal.removeEventListener('abort', stop)
          await (disposal ?? active.dispose())
        }
      },
    })
    ctx.effect(() => ctx.tools.register(tool))
  }
}

/** Keep official delegation, route policy and lifecycle, with plugin-owned names. */
export async function registerClaudeSubagentTool(ctx: Context, session: Session): Promise<void> {
  const tools = ctx.get('tools')
  if (!tools) throw new Error('Claude subagent tool runtime is unavailable.')
  const namedTools = new Proxy(tools, {
    get(target, key) {
      if (key !== 'register') {
        const value = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      }
      return (definition: ToolDefinition) => target.register({
        ...definition,
        name: definition.name === 'list_subagent_models' ? 'claude_list_subagent_models' : definition.name,
        description: definition.description.replaceAll('list_subagent_models', 'claude_list_subagent_models'),
      })
    },
  })
  const toolContext = new Proxy(ctx, { get(target, key) {
    return key === 'tools' ? namedTools : Reflect.get(target, key)
  } })
  await applySubagentTool(toolContext, {
    provider: 'claude-code', toolName: 'claude_subagent', maxDepth: 'provider-managed', modelSelection: true, modelDiscovery: true,
  })
}

/** Mount into each Agent scope so official session-sampled selection stays local. */
export function mountClaudeSubagentTools(ctx: Context, managed?: CheckPartner): void {
  ctx.inject(['agents', ...dependencies], async scope => {
    const fibers = new Map<Agent, ReturnType<Context['inject']>>()
    const install = async (agent: Agent) => {
      if (fibers.has(agent)) return
      const fiber = agent.ctx.inject(dependencies, runtime => typeof managed === 'function' ? registerManagedTools(runtime, managed) : registerClaudeSubagentTool(runtime, agent.session))
      fibers.set(agent, fiber)
      await fiber.await()
    }
    scope.on('agent/created', async ({ agent }) => { await install(agent) })
    scope.on('agent/disposed', ({ agent }) => {
      const fiber = fibers.get(agent)
      fibers.delete(agent)
      if (fiber) void fiber.dispose()
    })
    scope.effect(() => async () => {
      await Promise.allSettled([...fibers.values()].map(fiber => fiber.dispose()))
      fibers.clear()
    })
    await Promise.all(scope.get('agents')!.list().map(install))
  })
}
