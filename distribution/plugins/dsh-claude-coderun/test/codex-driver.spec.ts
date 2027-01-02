import { PassThrough } from 'node:stream'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createDetachedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createUserMessage, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { runCodex, type CodexRequest } from '../src/host/codex-driver.js'
import { codexConversation, codexStream, type CodexTurn } from '../src/host/codex-conversation.js'

function fixture() {
  const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough()
  const cancel = new AbortController()
  const done = Promise.withResolvers<void>()
  const messages: Array<{ id: number; method: string; params: Record<string, unknown> }> = []
  const chunks: string[] = []
  const terminate = vi.fn(() => done.resolve())
  const spawn = vi.fn(() => ({ stdin, stdout, stderr, terminate, done: done.promise, waitForExit: () => done.promise }))
  const threadId = 'native-thread', turnId = 'new-turn'
  const notify = (method: string, payload: object) => stdout.write(JSON.stringify({ method, params: { threadId, turnId, ...payload } }) + '\n')
  const events = { complete: true, mismatch: false, model: 'gpt-test', reroute: '', early: false }
  const apiKey = 'mock-key-1234567890-private-only'
  stdin.on('data', chunk => {
    const msg = JSON.parse(chunk.toString())
    messages.push(msg)
    const reply = (result: object) => stdout.write(JSON.stringify({ id: msg.id, result }) + '\n')
    if (msg.method === 'initialize') reply({})
    if (msg.method === 'thread/start' || msg.method === 'thread/resume') {
      reply({ thread: { id: threadId, ephemeral: msg.params.ephemeral ?? false }, modelProvider: events.mismatch ? 'personal' : 'zerowall', model: events.model })
      notify('thread/tokenUsage/updated', { turnId: 'old-turn', tokenUsage: { last: { inputTokens: 99, outputTokens: 99 } } })
    }
    if (msg.method !== 'turn/start') return
    if (!events.early) reply({ turn: { id: turnId } })
    if (events.reroute) notify('model/rerouted', { fromModel: events.model, toModel: events.reroute })
    if (events.early) reply({ turn: { id: turnId } })
    if (!events.complete) return
    for (const delta of ['Answer ' + apiKey.slice(0, 13), apiKey.slice(13)]) notify('item/agentMessage/delta', { delta })
    notify('item/completed', { item: { type: 'agentMessage', text: 'Answer ' + apiKey } })
    notify('thread/tokenUsage/updated', { tokenUsage: { last: { inputTokens: 6, outputTokens: 2, cachedInputTokens: 3 } } })
    notify('turn/completed', { turn: { id: turnId, status: 'completed' } })
  })
  const request: CodexRequest = { node: '/private/node', executable: '/private/codex.js', env: { CODEX_HOME: '/private/config', HOME: '/private' },
    cwd: '/workspace', apiKey, baseUrl: 'https://example.test/v1', model: 'gpt-test', signal: cancel.signal, delegated: false,
    input: [{ type: 'text', text: 'question', text_elements: [] }], tools: [], startupMs: 4000,
    subprocess: { spawn: spawn as never }, onThread: vi.fn(async () => undefined), onText: value => chunks.push(value),
    execute: vi.fn(async () => ({ success: true, text: 'done' })) }
  return { request, spawn, messages, cancel, terminate, chunks, events, threadId }
}

it('resumes the approved thread with private environment credentials and only current-turn usage', async () => {
  const f = fixture()
  const result = await runCodex({ ...f.request, threadId: f.threadId })
  expect(result.usage).toEqual({ inputTokens: 6, outputTokens: 2, cacheReadTokens: 3 })
  const command = f.spawn.mock.calls[0] as never as [{ argv: string[]; env: NodeJS.ProcessEnv }]
  expect(command[0].argv.join(' ')).not.toContain(f.request.apiKey)
  expect(command[0].env.ZEROWALL_CODEX_KEY).toBe(f.request.apiKey)
  expect(command[0].env.OPENAI_API_KEY).toBeUndefined()
  expect(f.messages.find(item => item.method === 'thread/resume')?.params.threadId).toBe(f.threadId)
  expect(JSON.stringify(f.messages)).not.toContain(f.request.apiKey)
  expect(f.chunks.join('')).toContain('Answer')
  expect(f.chunks.join('')).not.toContain(f.request.apiKey)
  expect(result.text).not.toContain(f.request.apiKey)
  expect(f.terminate).toHaveBeenCalledOnce()
})

it.each([['off', 'none'], ['xhigh', 'xhigh'], [undefined, undefined]])('forwards DSH thinking level %s to the Responses provider', async (effort, wire) => {
  const f = fixture()
  await runCodex({ ...f.request, effort })
  expect(f.messages.find(item => item.method === 'turn/start')?.params.effort).toBe(wire)
})

it.each([
  ['child', 'high', undefined, 'high'],
  ['child', undefined, undefined, undefined],
  ['main', 'high', 'low', 'low'],
  ['main', 'high', undefined, undefined],
] as const)('respects the %s effort source with inherited level %s and selected level %s', async (kind, inherited, selected, expected) => {
  const f = fixture()
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.use(MemorySessionDataService)
  ctx.provide('tools', { getAll: () => [] })
  const session = await createDetachedSession(ctx, { id: SessionId('codex-effort') })
  const grant: CodexTurn['grant'] = {
    owner: 'owner', gateway: 'https://example.test', groupId: 'group', choiceId: 'choice', routeId: 'route',
    provider: 'zerowall-ai-cloud-test', model: f.request.model, reasoningEffort: inherited, legacyGrants: new Set(), ownerGrants: new Set(), binding: 1,
  }
  const user: CodexTurn['user'] = kind === 'child' ? { kind, prompt: 'question', id: 'delegated' } : {
    kind, options: {
      provider: grant.provider, model: grant.model, reasoningEffort: selected && ReasoningEffortId(selected),
      messages: [createUserMessage({ content: [{ type: 'text', text: 'question' }] })],
    },
  }
  await codexConversation({
    ...f.request, agent: { id: session.id, session, ctx } as Agent, grant, user,
    saved: {}, save: async () => {}, validate: () => {}, collaboration: () => false,
  })
  expect(f.messages.find(item => item.method === 'turn/start')?.params.effort).toBe(expected)
})

it('runs a child in an ephemeral thread and returns its final text only', async () => {
  const f = fixture()
  const result = await runCodex({ ...f.request, delegated: true })
  expect(f.messages.find(item => item.method === 'thread/start')?.params).toMatchObject({ ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never' })
  expect(f.chunks).toEqual([])
  expect(result.text).toContain('Answer')
})

it('never sends a turn on fallback to another provider', async () => {
  const f = fixture()
  f.events.mismatch = true
  await expect(runCodex(f.request)).rejects.toMatchObject({ category: 'protocol' })
  expect(f.messages.some(item => item.method === 'turn/start')).toBe(false)
  expect(f.terminate).toHaveBeenCalledOnce()
})

it.each(['thread/start', 'thread/resume'])('pins the catalog ID after a short %s receipt', async method => {
  const f = fixture()
  const model = 'openai/gpt-test'
  f.events.reroute = model
  await runCodex({ ...f.request, model, threadId: method === 'thread/resume' ? f.threadId : undefined })
  expect(f.messages.find(item => item.method === method)?.params).toMatchObject({ model, modelProvider: 'zerowall' })
  expect(f.messages.find(item => item.method === 'turn/start')?.params.model).toBe(model)
  expect(f.chunks.join('')).toContain('Answer')
})

it.each(['other/gpt-test', 'gpt-test-mini'])('rejects a resumed thread on %s before sending any input', async model => {
  const f = fixture()
  f.events.model = model
  await expect(runCodex({ ...f.request, threadId: f.threadId })).rejects.toMatchObject({ category: 'model' })
  expect(f.request.onThread).not.toHaveBeenCalled()
  expect(f.messages.some(item => item.method === 'turn/start')).toBe(false)
})

it.each([true, false])('stops a rerouted turn without delivering its reply or retrying (early notification %s)', async early => {
  const f = fixture()
  f.events.early = early
  f.events.reroute = 'gpt-test-mini'
  await expect(runCodex(f.request)).rejects.toMatchObject({ code: 'ZEROWALL_CODEX_MODEL' })
  expect(f.messages.filter(item => item.method === 'turn/start')).toHaveLength(1)
  expect(f.messages.filter(item => item.method === 'turn/interrupt')).toHaveLength(1)
  expect(f.chunks).toEqual([])
  expect(f.terminate).toHaveBeenCalledOnce()
})

it('interrupts a live task once without resending its input', async () => {
  const f = fixture()
  f.events.complete = false
  const pending = runCodex(f.request)
  await vi.waitFor(() => expect(f.messages.some(item => item.method === 'turn/start')).toBe(true))
  f.cancel.abort()
  await expect(pending).rejects.toMatchObject({ category: 'interrupted' })
  expect(f.messages.filter(item => item.method === 'turn/start')).toHaveLength(1)
  expect(f.terminate).toHaveBeenCalledOnce()
})

it('projects the native result into one ordered DSH block and one terminal frame', async () => {
  const frames = await Array.fromAsync(codexStream(async onText => { onText('a'); onText('b'); return 'ab' }))
  expect(frames.map(frame => frame.type)).toEqual(['block-start', 'text-delta', 'block-end', 'finish'])
  expect(frames[2]).toMatchObject({ block: { text: 'ab' } })
})
