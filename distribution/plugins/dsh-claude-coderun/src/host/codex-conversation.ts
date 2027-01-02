/** Codex converts the active Host tools and attachment input into native App Server requests. */
import { randomUUID } from 'node:crypto'
import { createToolResultMessage, ToolCallId, type GenerateOptions, type StreamChunk, type TokenUsage, type ToolSchema } from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import { CodexError, runCodex, type CodexRequest } from './codex-driver.js'
import { inputKey } from './session-binding.js'
import { sdkInput, sdkSystemPrompt } from './sdk-driver.js'
import { appendClaudeToolCall } from './tool-journal.js'
import { AssistantError, type AuthorizedRoute } from './assistant-routes.js'
import { blockText } from './cli.js'

const delegated = new Set(['subagent', 'subagent_claude_code', 'subagent_codex', 'claude_subagent', 'zerowall_codex_subagent',
  'list_subagent_models', 'claude_list_subagent_models', 'send_message', 'spawn_agent', 'spawn_agents_on_csv'])

/** The runtime never lends native-auth or recursive delegation to a managed child. */
export function permittedTools(tools: readonly ToolSchema[], engine: 'claude' | 'codex', child: boolean, enabled: boolean): ToolSchema[] {
  const partner = engine === 'claude' ? 'zerowall_codex_subagent' : 'claude_subagent'
  return tools.filter(tool => {
    if (tool.name === partner) return enabled && !child
    return !delegated.has(tool.name) && !/(?:^|_)subagent(?:_|$)/u.test(tool.name)
  })
}

interface Binding {
  schema: 1
  owner: string
  grant: string
  cwd: string
  threadId: string
  submitted: string[]
  pending: boolean
  generation?: number
}

function restore(raw: Record<string, unknown>, grant: AuthorizedRoute, cwd: string): Binding | undefined {
  if (!Object.keys(raw).length) return
  if (raw.schema !== 1 || raw.owner !== grant.owner || (raw.grant !== grant.routeId && (typeof raw.grant !== 'string' || !grant.legacyGrants.has(raw.grant))) || raw.cwd !== cwd ||
    typeof raw.threadId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/u.test(raw.threadId) ||
    !Array.isArray(raw.submitted) || !raw.submitted.every(key => typeof key === 'string')) throw new AssistantError('ASSISTANT_HISTORY')
  if (raw.pending !== false) throw new CodexError('unconfirmed')
  return { schema: 1, owner: grant.owner, grant: grant.routeId, threadId: raw.threadId, cwd, submitted: raw.submitted, pending: false }
}

export interface CodexTurn extends Pick<CodexRequest, 'executable' | 'node' | 'env' | 'cwd' | 'subprocess' | 'signal' | 'apiKey' | 'baseUrl' | 'startupMs' | 'onText'> {
  agent: Agent
  grant: AuthorizedRoute
  user: { kind: 'main'; options: GenerateOptions } | { kind: 'child'; prompt: string; id: string }
  generation?: number
  saved: Record<string, unknown>
  save(record: Record<string, unknown>): Promise<void>
  validate(): void
  collaboration(): boolean
  onUsage?(usage: TokenUsage): void
}

/** Keep a stable, distinct tool name even when Codex also defines a tool with the same name. */
function bridgeName(name: string): string {
  if (name.length <= 60 && /^[A-Za-z0-9_-]+$/u.test(name)) return 'zw_' + name
  return 'zw_tool_' + inputKey(name).slice(0, 40)
}

export async function codexConversation(spec: CodexTurn): Promise<string> {
  const { agent, grant, user, cwd, signal } = spec
  const child = user.kind === 'child'
  const previous = child ? undefined : restore(spec.saved, grant, cwd)
  const inputs: CodexRequest['input'] = []
  let keys: string[] = []
  if (user.kind === 'child') {
    inputs.push({ type: 'text', text: user.prompt, text_elements: [] })
  } else {
    const request = user.options
    const fresh = request.messages.filter(m => m.role === 'user' && !previous?.submitted.includes(inputKey(m)))
    if (previous && !fresh.length) throw new CodexError('unconfirmed')
    const next = await sdkInput(agent, request, { schema: 1, nativeId: '', cwd, initialized: !!previous,
      submitted: previous?.submitted ?? [], state: 'idle' }, signal)
    keys = next.submitted
    for (const part of next.content) {
      if (part.type === 'text') inputs.push({ type: 'text', text: part.text, text_elements: [] })
      if (part.type === 'image' && part.source.type === 'base64') {
        inputs.push({ type: 'image', url: 'data:' + part.source.media_type + ';base64,' + part.source.data })
      }
    }
  }
  const visible = () => permittedTools(ToolStep.capture(agent.ctx.tools, agent).declarations, 'codex', child, spec.collaboration())
  const initial = user.kind === 'main' ? permittedTools(user.options.tools ?? [], 'codex', false, spec.collaboration()) : visible()
  const offered = new Map(initial.map(item => [bridgeName(item.name), item]))
  let binding: Binding | undefined
  let concluded = false
  spec.validate()
  const result = await runCodex({
    executable: spec.executable, node: spec.node, env: spec.env, baseUrl: spec.baseUrl, apiKey: spec.apiKey,
    subprocess: spec.subprocess, startupMs: spec.startupMs, cwd, model: grant.model, signal,
    threadId: previous?.threadId, delegated: child, input: inputs,
    effort: user.kind === 'main' ? user.options.reasoningEffort : grant.reasoningEffort,
    instructions: user.kind === 'main' ? sdkSystemPrompt(user.options) : undefined,
    tools: [...offered].map(([name, item]) => ({ ...item, name })),
    onText: spec.onText,
    async onThread(threadId) {
      spec.validate()
      if (child) return
      binding = { schema: 1, owner: grant.owner, grant: grant.routeId, generation: spec.generation, cwd, threadId, submitted: keys, pending: true }
      await spec.save({ ...binding })
      spec.validate()
    },
    async execute(name, args, lifetime) {
      spec.validate()
      const tool = offered.get(name)
      if (!tool || concluded || !visible().some(item => item.name === tool.name)) throw new CodexError('access')
      const callId = ToolCallId('codex-host-' + randomUUID())
      const parameters = JSON.stringify(args)
      const cursor = agent.session.snapshotEvents().reduce((value, event) => event.type === 'step/start' ? event.data : value, { turn: 0, step: 0 })
      if (!cursor.turn || !cursor.step) throw new CodexError('access')
      await appendClaudeToolCall(agent, { callId, name: tool.name, arguments: parameters }, { provider: grant.provider, model: grant.model })
      const batch = await agent.ctx.tools.execute({ calls: [{ type: 'tool-call', id: callId, name: tool.name, arguments: parameters }], agent, signal: lifetime })
      const response = batch.results[0]?.result
      if (!response) throw new CodexError('failed')
      concluded = !!batch.concluded
      await agent.session.append('tool/result', { ...cursor, message: createToolResultMessage({ callId, content: response.content, isError: response.isError }) }, { surfaceOp: 'append' })
      for (const context of batch.additionalContexts) {
        await agent.session.append('user/message', context, { surfaceOp: 'append' })
        keys.push(inputKey(context))
      }
      const blocks = [...response.content, ...batch.additionalContexts.flatMap(message => message.content)]
      return { success: !response.isError, text: blocks.map(block => blockText({ ...block })).filter(Boolean).join('\n') }
    },
  }).catch(async (error: unknown) => {
    // The driver has drained tool calls and waited for process exit. Only an explicit
    // stop permits rebuilding from the log when there is no native turn receipt.
    if (binding && error instanceof CodexError && error.category === 'interrupted' && signal.aborted && signal.reason?.kind === 'user') {
      await spec.save({ ...binding, pending: false, stopped: true })
    }
    throw error
  })
  if (binding) await spec.save({ ...binding, pending: false })
  if (result.usage) await appendPluginRecord(agent.session, 'plugin:zerowall-codex/usage', {
    main: !child, id: user.kind === 'child' ? user.id : randomUUID(), group: grant.groupId, model: grant.model, usage: result.usage,
  })
  if (result.usage && !child) spec.onUsage?.(result.usage)
  return result.text
}

/** A stream bridges App Server notifications into DSH's single-consumer async iterator. */
export async function* codexStream(start: (onText: (value: string) => void, signal: AbortSignal, onUsage: (usage: TokenUsage) => void) => Promise<string>): AsyncGenerator<StreamChunk> {
  const controller = new AbortController()
  let wake = Promise.withResolvers<void>()
  let delta = ''
  let text = ''
  let usage: TokenUsage | undefined
  let failure: unknown
  let done = false
  let opened = false
  const operation = start(value => { delta += value; wake.resolve() }, controller.signal, value => { usage = value })
    .catch(error => { failure = error }).finally(() => { done = true; wake.resolve() })
  try {
    while (!done || delta) {
      if (!delta) await wake.promise
      wake = Promise.withResolvers<void>()
      if (!delta) continue
      const chunk = delta
      delta = ''
      if (!opened) { opened = true; yield { type: 'block-start', index: 0, blockType: 'text' } }
      text += chunk
      yield { type: 'text-delta', index: 0, text: chunk }
    }
    if (opened) yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    if (usage) yield { type: 'usage', usage }
    if (failure) {
      const error = failure instanceof CodexError || failure instanceof AssistantError ? failure : new CodexError('startup')
      const aborted = error instanceof CodexError && error.category === 'interrupted'
      yield { type: 'finish', reason: { kind: aborted ? 'aborted' : 'error', failure: { code: error.code, message: error.message } } }
    } else yield { type: 'finish', reason: { kind: 'stop' } }
  } finally { controller.abort(); await operation }
}
