import { Context } from '@deepseek-ai/cordis'
import { LlmRuntime, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, vi } from 'vitest'
import { AiCloudLlmController } from '../src/cloud/host/index.js'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import type { AiCloudAccountSnapshot } from '../src/account/shared/types.js'

const contexts: Context[] = []

function defaultsFixture(initial: ModelSelection) {
  const ctx = new Context()
  contexts.push(ctx)
  new LlmRuntime(ctx)
  let selected = initial
  const save = vi.fn(async (next: ModelSelection) => { selected = next })
  ctx.provide('agentDefaultModel', { currentSelection: () => selected, saveSelection: save })
  const controller = new AiCloudLlmController(ctx, { secrets: { get: async () => 'fixture-key', set: async () => {}, delete: async () => {} } })
  return { controller, save, ctx }
}

const nativeDefault = { provider: 'deepseek', model: 'deepseek-chat' }
const route = (group: string) => `zerowall-ai-cloud-${group}-responses`
const defaultSnapshot: AiCloudAccountSnapshot = {
  status: 'signedIn', balanceFreshness: 'current', lowBalance: false,
  groups: [
    { groupId: '1', groupName: 'Enterprise', rateMultiplier: 0.6 },
    { groupId: '2', groupName: 'Economy', rateMultiplier: 0.29 },
    { groupId: '3', groupName: 'Unknown' },
    { groupId: '4', groupName: 'Eligible', rateMultiplier: 0.3 },
  ],
  models: [
    { groupId: '1', groupName: 'Enterprise', modelId: 'gpt-6.2-sol' },
    { groupId: '2', groupName: 'Economy', modelId: 'gpt-6.2-sol' },
    { groupId: '3', groupName: 'Unknown', modelId: 'gpt-6.2-sol' },
    { groupId: '4', groupName: 'Eligible', modelId: 'gpt-6.1-sol' },
    { groupId: '4', groupName: 'Eligible', modelId: 'gpt-6.3-astra' },
  ].map(model => ({ ...model, providerId: route(model.groupId), baseUrl: 'https://code.aicodeme.xyz' })),
}

it.each([
  nativeDefault,
  { provider: 'deepseek-official', model: 'deepseek-flash' },
])('saves the lowest eligible GPT group and a supported effort for $provider', async initial => {
  const { controller, save } = defaultsFixture(initial)
  await controller.update(defaultSnapshot)
  await controller.update(defaultSnapshot)
  expect(save).toHaveBeenCalledExactlyOnceWith({ provider: route('4'), model: 'gpt-6.3-astra', reasoningEffort: 'xhigh' })
})

it.each([
  { provider: route('4'), model: 'gpt-6.3-astra' },
  { provider: route('2'), model: 'gpt-6.2-sol' },
  { provider: 'explicit-provider', model: 'chosen-model' },
  { provider: route('1'), model: 'gpt-6.2-sol', reasoningEffort: ReasoningEffortId('low') },
])('keeps the explicit default for $provider', async initial => {
  const { controller, save } = defaultsFixture(initial)
  await controller.update(defaultSnapshot)
  expect(save).not.toHaveBeenCalled()
})

it('uses the preferred Astra model even when another eligible GPT costs less', async () => {
  const { controller, save } = defaultsFixture(nativeDefault)
  await controller.update({
    ...defaultSnapshot,
    models: defaultSnapshot.models,
  })
  expect(save).toHaveBeenCalledExactlyOnceWith({ provider: route('4'), model: 'gpt-6.3-astra', reasoningEffort: 'xhigh' })
})

it('repairs a saved Astra minimal effort once using the current gateway levels', async () => {
  const { controller, save } = defaultsFixture({ provider: route('4'), model: 'gpt-6.3-astra', reasoningEffort: ReasoningEffortId('minimal') })
  const snapshot = { ...defaultSnapshot, models: defaultSnapshot.models.map(row => ({ ...row, reasoningEfforts: ['low', 'high'] })) }
  await controller.update(snapshot)
  await controller.update(snapshot)
  expect(save).toHaveBeenCalledExactlyOnceWith({ provider: route('4'), model: 'gpt-6.3-astra', reasoningEffort: 'high' })
})

it('keeps minimal when the selected gateway model declares it', async () => {
  const { controller, save } = defaultsFixture({ provider: route('2'), model: 'gpt-6.2-sol', reasoningEffort: ReasoningEffortId('minimal') })
  await controller.update({ ...defaultSnapshot, models: defaultSnapshot.models.map(row => ({ ...row, reasoningEfforts: ['minimal', 'low'] })) })
  expect(save).not.toHaveBeenCalled()
})

it('repairs a resumed Astra selection before request validation while rejecting explicit minimal', async () => {
  const { controller, ctx } = defaultsFixture(nativeDefault)
  await controller.update(defaultSnapshot)
  const provider = route('4')
  const model = 'gpt-6.3-astra'
  const initial = { provider, model, reasoningEffort: ReasoningEffortId('minimal') }
  let selected: ModelSelection = initial
  const agent = { model: { current: () => selected, select: (value: ModelSelection) => { selected = value } } }
  await ctx.serial('agent/created', { agent, source: 'resume' } as never)
  expect(selected).toEqual({ provider, model })
  expect((await ctx.llm.prepareCall(selected)).config.reasoningEffort).toBe('xhigh')
  await expect(ctx.llm.prepareCall(initial)).rejects.toMatchObject({ code: 'UNSUPPORTED_REASONING_EFFORT' })
})

it('does not advertise minimal reasoning for Astra', async () => {
  const ctx = new Context()
  contexts.push(ctx)
  const llm = new LlmRuntime(ctx)
  const provider = route('4')
  const controller = new AiCloudLlmController(ctx, { secrets: { get: async () => 'fixture-key', set: async () => {}, delete: async () => {} } })
  await controller.update({ ...defaultSnapshot, models: [{ providerId: provider, groupId: '4', groupName: 'Eligible', modelId: 'gpt-6.3-astra', baseUrl: 'https://code.aicodeme.xyz' }] })
  const info = await llm.resolveModelInfo(provider, 'gpt-6.3-astra')
  expect(info.reasoning?.efforts.map(level => level.id)).not.toContain('minimal')
})

it('waits for a catalog with a known eligible multiplier', async () => {
  const { controller, save } = defaultsFixture(nativeDefault)
  await controller.update({
    ...defaultSnapshot,
    models: defaultSnapshot.models.filter(model => model.groupId === '2' || model.groupId === '3'),
  })
  expect(save).not.toHaveBeenCalled()
  await controller.update(defaultSnapshot)
  expect(save).toHaveBeenCalledExactlyOnceWith({ provider: route('4'), model: 'gpt-6.3-astra', reasoningEffort: 'xhigh' })
})
it('prefers exactly 0.3 even over cheaper Astra and falls back to the lowest known live rate', async () => {
  const models = defaultSnapshot.models.map(row => ({ ...row, modelId: 'gpt-6.3-astra' }))
  const preferred = defaultsFixture(nativeDefault)
  await preferred.controller.update({ ...defaultSnapshot, models })
  expect(preferred.save).toHaveBeenCalledWith(expect.objectContaining({ provider: route('4') }))
  const fallback = defaultsFixture(nativeDefault)
  await fallback.controller.update({ ...defaultSnapshot,
    groups: defaultSnapshot.groups?.map(row => row.groupId === '2' ? { ...row, rateMultiplier: 0.5 } : row),
    models: models.map(row => row.groupId === '4' ? { ...row, stale: true } : row),
  })
  expect(fallback.save).toHaveBeenCalledWith(expect.objectContaining({ provider: route('2') }))
})

it('keeps a manually saved factory route and rejects unrelated or stale choices', async () => {
  const { controller, save } = defaultsFixture(nativeDefault)
  vi.spyOn(controller, 'hasSavedDefault').mockReturnValue(true)
  await controller.update(defaultSnapshot)
  expect(save).not.toHaveBeenCalled()
  await expect(controller.choose(defaultSnapshot, '2', route('4'), 'gpt-6.3-astra')).rejects.toThrow('CLOUD_MODEL_UNAVAILABLE')
  await expect(controller.choose({ ...defaultSnapshot, models: defaultSnapshot.models.map(row => ({ ...row, stale: true })) }, '4', route('4'), 'gpt-6.3-astra')).rejects.toThrow('CLOUD_MODEL_UNAVAILABLE')
  await controller.choose(defaultSnapshot, '4', route('4'), 'gpt-6.3-astra')
  expect(save).toHaveBeenCalledOnce()
})

afterEach(async () => {
  vi.unstubAllGlobals()
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

function responseEvents(model: string): object[] {
  if (model.startsWith('claude')) return [
    { type: 'message_start', message: { id: 'msg_fixture', type: 'message', role: 'assistant', model, content: [], usage: { input_tokens: 1, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }, { type: 'message_stop' },
  ]
  if (model.startsWith('gpt')) {
    const response = { id: 'resp_fixture', object: 'response', model, status: 'completed', output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }
    return [
      { type: 'response.created', response },
      { type: 'response.output_item.added', output_index: 0, item: { id: 'msg_fixture', type: 'message', role: 'assistant', content: [] } },
      { type: 'response.content_part.added', item_id: 'msg_fixture', output_index: 0, content_index: 0, part: { type: 'output_text', text: '' } },
      { type: 'response.output_text.delta', item_id: 'msg_fixture', output_index: 0, content_index: 0, delta: 'OK' },
      { type: 'response.completed', response },
    ]
  }
  if (model.startsWith('gemini')) return [{ candidates: [{ content: { parts: [{ text: 'OK' }], role: 'model' }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } }]
  return [
    { id: 'chatcmpl_fixture', choices: [{ index: 0, delta: { role: 'assistant', content: 'OK' }, finish_reason: null }] },
    { id: 'chatcmpl_fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } },
  ]
}

it.each([
  ['gpt-6.1-sol', 'responses'], ['gpt-6.2-sol', 'responses'], ['gpt-6.2-astra', 'responses'], ['gpt-6.3-astra', 'responses'],
  ['deepseek-v4-flash', 'completions'], ['gemini-4-argon-search', 'gemini'], ['claude-opus-4-6', 'messages'], ['claude-fable-5-2', 'messages'],
])('uses upstream output defaults for %s and preserves an explicit caller cap', async (model, protocol) => {
  const requests: Record<string, unknown>[] = []
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init)
    requests.push(await request.json() as Record<string, unknown>)
    return new Response(responseEvents(model).map(event => {
      const type = 'type' in event ? event.type : undefined
      return `${type ? `event: ${type}\n` : ''}data: ${JSON.stringify(event)}\n\n`
    }).join(''), { headers: { 'content-type': 'text/event-stream' } })
  }))
  const ctx = new Context()
  contexts.push(ctx)
  const llm = new LlmRuntime(ctx)
  const provider = `zerowall-ai-cloud-1-${protocol}`
  const controller = new AiCloudLlmController(ctx, { secrets: { get: async () => 'fixture-key', set: async () => {}, delete: async () => {} } })
  await controller.update({ status: 'signedIn', balanceFreshness: 'current', lowBalance: false,
    models: [{ providerId: provider, groupId: '1', groupName: 'Fixture', modelId: model, baseUrl: 'https://code.aicodeme.xyz', contextWindow: 1_000_000, maxOutputTokens: 128_000 }],
  })
  expect(await llm.resolveModelInfo(provider, model)).not.toHaveProperty('defaultMaxTokens')
  if (protocol === 'responses') {
    const call = await llm.prepareCall({ provider, model })
    expect(call.config.reasoningEffort).toBe('xhigh')
    expect(call.adapterDefaults.reasoningEffort).toBe(true)
  }
  for (const maxTokens of [undefined, 4096]) {
    const chunks: StreamChunk[] = []
    const explicitEffort = protocol === 'responses' && maxTokens !== undefined ? ReasoningEffortId('low') : undefined
    for await (const chunk of llm.stream({ provider, model, ...(maxTokens === undefined ? {} : { maxTokens }),
      ...(explicitEffort === undefined ? {} : { reasoningEffort: explicitEffort }),
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply OK' }] }], signal: new AbortController().signal,
    })) chunks.push(chunk)
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
  }
  expect(requests).toHaveLength(2)
  if (protocol === 'responses') {
    expect(requests[0]).toHaveProperty('reasoning.effort', 'xhigh')
    expect(requests[1]).toHaveProperty('reasoning.effort', 'low')
  }
  if (protocol === 'messages') {
    expect(requests[0]).toHaveProperty('max_tokens', 128_000)
    expect(requests[1]).toHaveProperty('max_tokens', 4096)
  } else if (protocol === 'gemini') {
    expect(requests[0]?.generationConfig).not.toHaveProperty('maxOutputTokens')
    expect(requests[1]?.generationConfig).toHaveProperty('maxOutputTokens', 4096)
  } else {
    for (const field of ['max_output_tokens', 'max_completion_tokens', 'max_tokens']) expect(requests[0]).not.toHaveProperty(field)
    expect(requests[1]).toHaveProperty(protocol === 'responses' ? 'max_output_tokens' : 'max_completion_tokens', 4096)
  }
})

it('withholds credentials from unknown routes and discards reads crossing an account switch', async () => {
  const ctx = new Context()
  contexts.push(ctx)
  new LlmRuntime(ctx)
  let resolveKey!: (value: string) => void
  const key = new Promise<string>(resolve => { resolveKey = resolve })
  const get = vi.fn(() => key)
  const controller = new AiCloudLlmController(ctx, { secrets: { get, set: async () => {}, delete: async () => {} } })
  await controller.update({ ...defaultSnapshot, email: 'one@example.test' }, false)
  const resolver = ctx.zerowallAiCloudCredentialResolver
  await expect(resolver.resolve(route('404'), 'gpt-6.2-sol')).resolves.toBeUndefined()
  expect(get).not.toHaveBeenCalled()
  const pending = resolver.resolve(route('1'), 'gpt-6.2-sol')
  await controller.update({ ...defaultSnapshot, email: 'two@example.test' }, false)
  resolveKey('old-key')
  await expect(pending).resolves.toBeUndefined()
})

it('withholds credentials for stale or absent models even when their provider still exists', async () => {
  const { ctx, controller } = defaultsFixture(nativeDefault)
  await controller.update({
    ...defaultSnapshot, models: defaultSnapshot.models.map(entry => ({ ...entry, stale: entry.groupId === '1' })),
  }, false)
  const resolver = ctx.zerowallAiCloudCredentialResolver
  await expect(resolver.resolve(route('1'), 'gpt-6.2-sol')).resolves.toBeUndefined()
  await expect(resolver.resolve(route('2'), 'unlisted')).resolves.toBeUndefined()
  await expect(resolver.resolve(route('2'), 'gpt-6.2-sol')).resolves.toBe('fixture-key')
})

it('blocks model grants between an account switch and the next catalog publication', async () => {
  let revision = 0
  const { ctx, controller } = defaultsFixture(nativeDefault)
  ctx.provide('zerowallAccount', { identityRevision: () => revision } as typeof ctx.zerowallAccount)
  await controller.update(defaultSnapshot, false)
  const resolver = ctx.zerowallAiCloudCredentialResolver
  const first = resolver.resolve(route('1'), 'gpt-6.2-sol')
  revision++
  await expect(first).resolves.toBeUndefined()
  await expect(resolver.resolve(route('1'), 'gpt-6.2-sol')).resolves.toBeUndefined()
  await expect(controller.choose(defaultSnapshot, '4', route('4'), 'gpt-6.3-astra')).rejects.toThrow('ACCOUNT_STATE_CHANGED')
  await controller.update(defaultSnapshot, false)
  await expect(resolver.resolve(route('1'), 'gpt-6.2-sol')).resolves.toBe('fixture-key')
})

it('resolves mixed native assistant protocols and keeps a migrated Codex default in its original group', async () => {
  const { ctx, controller, save } = defaultsFixture({ provider: 'zerowall-ai-cloud-4-completions', model: 'codex-fixture' })
  const baseUrl = 'https://code.aicodeme.xyz'
  const common = { groupId: '4', groupName: 'Same group', baseUrl }
  const models = [
    { ...common, providerId: route('4'), modelId: 'codex-fixture' },
    { ...common, providerId: route('4'), modelId: 'openai/gpt-6.3-astra' },
    { ...common, providerId: 'zerowall-ai-cloud-4-messages', modelId: 'anthropic/claude-fixture' },
    { ...common, providerId: 'zerowall-ai-cloud-4-completions', modelId: 'other-fixture' },
  ]
  await controller.update({ ...defaultSnapshot, models }, false)
  expect(save).toHaveBeenCalledExactlyOnceWith({ provider: route('4'), model: 'codex-fixture' })
  const resolver: { resolve(provider: string, model: string): Promise<object | undefined> } = Reflect.get(ctx, 'zerowallMcpRouteResolver')
  await expect(resolver.resolve(route('4'), 'codex-fixture')).resolves.toMatchObject({
    api: 'openai-responses', baseUrl: baseUrl + '/v1', apiKey: 'fixture-key',
  })
  await expect(resolver.resolve('zerowall-ai-cloud-4-messages', 'anthropic/claude-fixture')).resolves.toMatchObject({
    api: 'anthropic-messages', baseUrl, apiKey: 'fixture-key',
  })
  await expect(resolver.resolve(route('4'), 'other-fixture')).resolves.toBeUndefined()
  await expect(resolver.resolve('zerowall-ai-cloud-4-completions', 'other-fixture')).resolves.toMatchObject({ api: 'openai-completions' })
})

it.each([
  ['openai/gpt-6.3-astra', 'responses'],
  ['anthropic/claude-opus-4-6', 'messages'],
])('restores the protocol for %s without changing the saved group or supported effort', async (model, protocol) => {
  const reasoningEffort = ReasoningEffortId('low')
  const { controller, save } = defaultsFixture({ provider: 'zerowall-ai-cloud-4-completions', model, reasoningEffort })
  const models = ['2', '4'].map(groupId => ({
    groupId, groupName: 'Group ' + groupId, baseUrl: 'https://code.aicodeme.xyz',
    providerId: 'zerowall-ai-cloud-' + groupId + '-' + protocol, modelId: model,
  }))
  await controller.update({ ...defaultSnapshot, models }, false)
  expect(save).toHaveBeenCalledExactlyOnceWith({ provider: models[1]!.providerId, model, reasoningEffort })
})

it('keeps an explicit low-rate selection across restart and avoids silently switching a missing Claude default to GPT', async () => {
  const snapshot: AiCloudAccountSnapshot = {
    ...defaultSnapshot, modelSync: { checkedAt: '2026-12-01T00:00:00Z', status: 'succeeded', groups: [] },
    groups: defaultSnapshot.groups?.map(row => row.groupId === '2' ? { ...row, rateMultiplier: 0.001 } : row),
    models: [...defaultSnapshot.models, { ...defaultSnapshot.models[0]!, groupId: '2', groupName: 'Economy', providerId: route('2'), modelId: 'gpt-6.3-astra' }],
  }
  const first = defaultsFixture(nativeDefault)
  await first.controller.update(snapshot)
  await first.controller.choose(snapshot, '2', route('2'), 'gpt-6.3-astra')
  const selected = first.ctx.agentDefaultModel.currentSelection()
  expect(selected.provider).toBe(route('2'))
  const restarted = defaultsFixture(selected)
  await restarted.controller.update(snapshot, false)
  await restarted.controller.update(snapshot, true)
  expect(restarted.save).not.toHaveBeenCalled()
  const missing = defaultsFixture({ provider: 'zerowall-ai-cloud-7-messages', model: 'claude-fixture' })
  await missing.controller.update(snapshot, true)
  expect(missing.save).not.toHaveBeenCalled()
})
