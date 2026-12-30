import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { expect, it } from 'vitest'
import { managedRetryPolicy, managedStream } from '../src/cloud/host/managed-adapter.js'

async function collect(chunks: StreamChunk[]): Promise<StreamChunk[]> {
  async function* source() { yield* chunks }
  const result: StreamChunk[] = []
  for await (const chunk of managedStream(source())) result.push(chunk)
  return result
}

it('classifies empty upstream length responses as retryable failures', async () => {
  const chunks = await collect([
    { type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } },
    { type: 'finish', reason: { kind: 'max-tokens' } },
  ])
  expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: 'EMPTY_RESPONSE' } } })
  expect(managedRetryPolicy.retryableCodes).toContain('EMPTY_RESPONSE')
})

it.each<StreamChunk>([
  { type: 'text-delta', index: 0, text: 'partial' },
  { type: 'reasoning-delta', index: 0, text: 'thinking' },
  { type: 'usage', usage: { inputTokens: 12, outputTokens: 0, reasoningTokens: 100 } },
  { type: 'block-end', index: 0, block: { type: 'text', text: 'partial' } },
])('preserves actual truncation after generation: %j', async generated => {
  const finish: StreamChunk = { type: 'finish', reason: { kind: 'max-tokens' } }
  expect(await collect([generated, finish])).toEqual([generated, finish])
})

it.each([
  ['invalid_api_key', 'AUTH'], ['rate_limit_exceeded', 'RATE_LIMIT'], ['insufficient_quota', 'QUOTA'],
  ['overloaded_error', 'SERVER'], ['unsupported_parameter', 'INVALID_REQUEST'],
])('classifies wrapped gateway errors by code: %s', async (code, expected) => {
  const message = JSON.stringify({ error: { type: 'gateway_error', code } })
  const chunks = await collect([{ type: 'finish', reason: { kind: 'error', failure: { code: 'PI_AI_ERROR', message } } }])
  expect(chunks[0]).toMatchObject({ reason: { failure: { code: expected } } })
  expect(managedRetryPolicy.retryableCodes).not.toContain('PI_AI_ERROR')
})

it('stops a repeated line response before the model exhausts its token budget', async () => {
  const chunks = await collect([
    ...Array.from({ length: 40 }, (_, index) => ({ type: 'text-delta', index, text: 'ACTL6B\n' } as StreamChunk)),
    { type: 'finish', reason: { kind: 'stop' } },
  ])
  expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: 'MODEL_REPETITION_LIMIT' } } })
  expect(chunks.filter(chunk => chunk.type === 'text-delta')).toHaveLength(36)
})

it('does not stop varied long output', async () => {
  const chunks = await collect([
    ...Array.from({ length: 80 }, (_, index) => ({ type: 'text-delta', index, text: `GENE_${index}\n` } as StreamChunk)),
    { type: 'finish', reason: { kind: 'stop' } },
  ])
  expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
})
