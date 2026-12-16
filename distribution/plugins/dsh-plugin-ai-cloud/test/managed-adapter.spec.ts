import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { expect, it } from 'vitest'
import { managedRetryPolicy, managedStream } from '../src/cloud/host/managed-adapter.js'

async function collect(chunks: StreamChunk[]): Promise<StreamChunk[]> {
  async function* source() { yield* chunks }
  const result: StreamChunk[] = []
  for await (const chunk of managedStream(source())) result.push(chunk)
  return result
}

it.each([
  ['QUOTA', 'Insufficient account balance', 'ZEROWALL_INSUFFICIENT_BALANCE'],
  ['INVALID_REQUEST', '余额不足', 'ZEROWALL_INSUFFICIENT_BALANCE'],
  ['PI_AI_ERROR', '{"error":{"code":"insufficient_balance"}}', 'ZEROWALL_INSUFFICIENT_BALANCE'],
  ['QUOTA', 'daily quota exceeded', 'QUOTA'],
  ['PI_AI_ERROR', '429 rate limit exceeded', 'PI_AI_ERROR'],
  ['AUTH', 'Insufficient balance', 'AUTH'],
  ['TRANSPORT', 'network offline', 'TRANSPORT'],
  ['INVALID_REQUEST', 'model_not_found', 'INVALID_REQUEST'],
])('maps only explicit balance failures for managed requests (%s, %s)', async (code, message, expected) => {
  const [result] = await collect([{ type: 'finish', reason: { kind: 'error', failure: { code, message } } }])
  expect(result).toMatchObject({ reason: { failure: { code: expected } } })
  expect(managedRetryPolicy.retryableCodes).not.toContain('ZEROWALL_INSUFFICIENT_BALANCE')
})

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
