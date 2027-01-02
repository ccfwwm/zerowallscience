/** One Codex App Server per turn. Thread storage stays in the managed CODEX_HOME. */
import { JsonRpcLineTransport } from '@deepseek-ai/dsh-sdk-protocol'
import { HarnessError, type TokenUsage, type ToolSchema } from '@deepseek-ai/dsh-llm'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { ClaudeSafeOutput } from './route.js'
import { claudeEnvironmentOverlay } from './environment.js'

type Row = Record<string, unknown>
type Input = { type: 'text'; text: string; text_elements: never[] } | { type: 'image'; url: string }
export interface CodexRequest {
  executable: string
  node: string
  env: NodeJS.ProcessEnv
  signal: AbortSignal
  cwd: string
  model: string
  effort?: string
  apiKey: string
  baseUrl: string
  threadId?: string
  delegated: boolean
  instructions?: string
  input: Input[]
  tools: readonly ToolSchema[]
  startupMs: number
  subprocess: Pick<SubprocessRuntime, 'spawn'>
  onThread(id: string): Promise<void>
  onText(text: string): void
  execute(name: string, args: Row, signal: AbortSignal): Promise<{ text: string; success: boolean }>
}

function row(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CodexError('protocol')
  return value as Row
}

// Only the optional OpenAI namespace may differ on a receipt. Send the full catalog ID unchanged.
function checkModel(selected: string, reported: unknown): void {
  if (typeof reported !== 'string' || !reported) throw new CodexError('protocol')
  if (selected.replace(/^openai\//iu, '') !== reported.replace(/^openai\//iu, '')) throw new CodexError('model')
}

export class CodexError extends HarnessError {
  constructor(readonly category: 'startup' | 'protocol' | 'model' | 'failed' | 'interrupted' | 'access' | 'empty' | 'unconfirmed', cause?: unknown) {
    super({
      startup: 'Codex 启动失败，请检查托管运行器和平台分组。',
      protocol: 'Codex 返回了不匹配的会话或任务，已停止处理。',
      model: 'Codex 返回的模型与所选模型不符，已停止本轮。请检查会话记录和模型设置。',
      failed: 'Codex 未能完成请求，请核对模型、分组与 Responses 接口支持。',
      interrupted: 'Codex 任务已停止。',
      access: 'Codex 无法访问当前分组，请检查云账号并重新同步模型。',
      empty: 'Codex 未返回最终答复，请核查任务记录。',
      unconfirmed: '上次 Codex 任务结果尚未确认。为防止重复执行，请检查已有结果后新建会话。',
    }[category], 'ZEROWALL_CODEX_' + category.toUpperCase(), { cause })
  }
}

/** A private provider uses only the current group key. No secret is written to config or argv. */
export function codexArguments(request: Pick<CodexRequest, 'baseUrl' | 'node' | 'executable'>): string[] {
  const base = URL.parse(request.baseUrl)
  if (!base || base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) throw new CodexError('access')
  const provider = 'model_providers.zerowall={name="ZeroWall",base_url=' + JSON.stringify(base.href.replace(/\/+$/u, '')) +
    ',wire_api="responses",env_key="ZEROWALL_CODEX_KEY",requires_openai_auth=false,request_max_retries=0,stream_max_retries=0}'
  return [request.node, request.executable, 'app-server', '--stdio', '-c', provider, '-c', 'model_provider="zerowall"',
    '-c', 'shell_environment_policy.inherit="none"', '-c', 'features.multi_agent=false',
    '-c', 'web_search="disabled"', '-c', 'analytics.enabled=false', '-c', 'check_for_update_on_startup=false']
}

function usageOf(value: unknown): TokenUsage | undefined {
  const counters = row(row(value).last)
  const input = counters.inputTokens, output = counters.outputTokens
  if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < 0 ||
    typeof output !== 'number' || !Number.isSafeInteger(output) || output < 0) return
  const cached = counters.cachedInputTokens
  return { inputTokens: input, outputTokens: output,
    ...(typeof cached === 'number' && Number.isSafeInteger(cached) && cached >= 0 && cached <= input ? { cacheReadTokens: cached } : {}) }
}

/** Starts or resumes a single thread. A broken or aborted turn is never submitted a second time. */
export async function runCodex(request: CodexRequest): Promise<{ text: string; usage?: TokenUsage }> {
  request.signal.throwIfAborted()
  const controller = new AbortController()
  const signal = AbortSignal.any([request.signal, controller.signal])
  const spawn = request.subprocess.spawn({
    argv: codexArguments(request), cwd: request.env.CODEX_HOME!, signal, graceMs: 1000,
    stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
    env: claudeEnvironmentOverlay({ ...request.env, ZEROWALL_CODEX_KEY: request.apiKey,
      ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }),
  })
  let transport: JsonRpcLineTransport | undefined
  let calls: Promise<void> = Promise.resolve()
  let threadId: string | undefined
  let turnId: string | undefined
  let submitting = false
  let terminal = false
  const closed = new AbortController()
  const pending = AbortSignal.any([signal, closed.signal])
  const stop = () => { if (!terminal) closed.abort(new CodexError('failed')) }
  const interrupt = () => {
    if (threadId && turnId && !terminal) {
      void transport?.request('turn/interrupt', { threadId, turnId }).catch(() => undefined)
    }
  }
  void spawn.done.then(stop, stop)
  try {
    if (!spawn.stdout || !spawn.stdin) throw new CodexError('startup')
    spawn.stderr?.resume()
    spawn.stdin.on('error', stop)
    spawn.stdout.once('end', stop)
    spawn.stdout.once('error', stop)
    const wire = transport = new JsonRpcLineTransport(spawn.stdout, spawn.stdin)
    const startup = AbortSignal.any([pending, AbortSignal.timeout(request.startupMs)])
    const completion = Promise.withResolvers<void>()
    // A server can fail or complete before the turn/start response arrives.
    void completion.promise.catch(() => undefined)
    const acceptTurn = (id: unknown) => {
      if (!submitting || typeof id !== 'string' || !id || turnId && turnId !== id) throw new CodexError('protocol')
      turnId = id
    }
    let answer = ''
    let usage: TokenUsage | undefined
    const safe = new ClaudeSafeOutput([request.apiKey])
    let emitted = 0
    const seen = new Set<string>()
    wire.onRequest(async (method, params) => {
      if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') return { decision: 'decline' }
      if (method === 'item/permissions/requestApproval') return { permissions: {}, scope: 'turn' }
      if (method !== 'item/tool/call' || !threadId || params.threadId !== threadId || terminal) throw new CodexError('access')
      acceptTurn(params.turnId)
      const name = params.tool
      if (typeof name !== 'string' || !request.tools.some(tool => tool.name === name) ||
        typeof params.callId !== 'string' || seen.has(params.callId)) throw new CodexError('access')
      seen.add(params.callId)
      const previous = calls
      const next = Promise.withResolvers<void>()
      calls = next.promise
      await previous
      try {
        pending.throwIfAborted()
        if (terminal) throw new CodexError('access')
        const result = await request.execute(name, row(params.arguments), pending)
        return { success: result.success, contentItems: [{ type: 'inputText', text: result.text }] }
      } catch {
        return { success: false, contentItems: [{ type: 'inputText', text: 'ZeroWall could not confirm this tool result. Do not automatically retry.' }] }
      } finally { next.resolve() }
    })
    wire.onNotification((method, params) => {
      if (!threadId || !submitting || terminal || params.threadId !== threadId || pending.aborted) return
      try {
        if (method === 'turn/started') acceptTurn(row(params.turn).id)
        if (method === 'model/rerouted') {
          acceptTurn(params.turnId)
          checkModel(request.model, params.toModel)
        }
        if (method === 'item/agentMessage/delta' && typeof params.delta === 'string' && !request.delegated) {
          acceptTurn(params.turnId)
          safe.append(params.delta)
          const text = safe.snapshot()
          if (text.length > emitted) request.onText(text.slice(emitted))
          emitted = text.length
        }
        if (method === 'thread/tokenUsage/updated') {
          // Resume publishes historical usage before the new turn even exists.
          if (!turnId || params.turnId !== turnId) return
          const last = usageOf(params.tokenUsage)
          if (last) usage = {
            inputTokens: (usage?.inputTokens ?? 0) + last.inputTokens,
            outputTokens: (usage?.outputTokens ?? 0) + last.outputTokens,
            cacheReadTokens: (usage?.cacheReadTokens ?? 0) + (last.cacheReadTokens ?? 0),
          }
        }
        if (method === 'item/completed') {
          acceptTurn(params.turnId)
          const item = row(params.item)
          if (item.type === 'agentMessage' && item.phase !== 'commentary' && typeof item.text === 'string') {
            const buffer = safe.fork()
            buffer.append(item.text)
            buffer.finish()
            answer = buffer.snapshot()
          }
        }
        if (method === 'turn/completed') {
          const turn = row(params.turn)
          acceptTurn(turn.id)
          terminal = true
          if (turn.status === 'interrupted') completion.reject(new CodexError('interrupted'))
          else if (turn.status !== 'completed') completion.reject(new CodexError('failed'))
          else completion.resolve()
        }
      } catch (error) { closed.abort(error) }
    })
    wire.start()
    pending.addEventListener('abort', interrupt, { once: true })
    await wire.request('initialize', { clientInfo: { name: 'zerowall-science', title: 'ZeroWall Science', version: '1.0.0' },
      capabilities: { experimentalApi: true, requestAttestation: false } }, startup)
    wire.notify('initialized')
    const common = { cwd: request.cwd, model: request.model, modelProvider: 'zerowall', approvalPolicy: 'never',
      sandbox: 'read-only', developerInstructions: request.instructions }
    const thread = request.threadId
      ? await wire.request('thread/resume', { ...common, threadId: request.threadId }, startup)
      : await wire.request('thread/start', { ...common, ephemeral: request.delegated, allowProviderModelFallback: false,
        dynamicTools: request.tools.map(tool => ({ type: 'function', name: tool.name, description: tool.description, inputSchema: tool.parameters })) }, startup)
    const response = row(thread)
    const info = row(response.thread)
    if (typeof info.id !== 'string' || !info.id || info.ephemeral !== request.delegated ||
        request.threadId && info.id !== request.threadId || response.modelProvider !== 'zerowall') throw new CodexError('protocol')
    checkModel(request.model, response.model)
    threadId = info.id
    await request.onThread(threadId)
    pending.throwIfAborted()
    submitting = true
    const effort = request.effort === 'off' ? 'none' : request.effort
    const result = await wire.request('turn/start', { threadId, model: request.model, input: request.input, effort }, startup)
    acceptTurn(row(row(result).turn).id)
    const failed = () => completion.reject(pending.reason)
    pending.addEventListener('abort', failed, { once: true })
    try { pending.throwIfAborted(); await completion.promise }
    finally { pending.removeEventListener('abort', failed) }
    if (!answer.trim()) throw new CodexError('empty')
    safe.finish()
    const rest = safe.snapshot().slice(emitted)
    if (rest) request.onText(rest)
    if (!emitted && !request.delegated) request.onText(answer)
    return { text: answer, usage }
  } catch (cause) {
    if (request.signal.aborted) throw new CodexError('interrupted')
    if (cause instanceof CodexError) throw cause
    throw new CodexError(threadId ? 'failed' : 'startup', cause)
  } finally {
    pending.removeEventListener('abort', interrupt)
    terminal = true
    controller.abort()
    await calls
    transport?.close()
    spawn.terminate()
    await spawn.done.catch(() => undefined)
    await spawn.waitForExit()
    spawn.stdin?.off('error', stop)
    spawn.stdout?.off('end', stop)
    spawn.stdout?.off('error', stop)
  }
}
