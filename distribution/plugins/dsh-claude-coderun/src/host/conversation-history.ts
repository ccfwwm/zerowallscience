/** Compare the two native histories before resuming or transferring a conversation. */
import { AssistantError, type AuthorizedRoute } from './assistant-routes.js'
import { CodexError } from './codex-driver.js'
import type { AssistantEngine } from '../shared/types.js'

type Saved = Record<string, unknown>

function generation(binding: Saved): number {
  if (binding.generation === undefined) return 0
  if (typeof binding.generation !== 'number' || !Number.isSafeInteger(binding.generation) || binding.generation < 1) {
    throw new AssistantError('ASSISTANT_HISTORY')
  }
  return binding.generation
}

/**
 * A contiguous run on one account route owns one native thread. Returning
 * to an earlier route starts a fresh thread to include intervening answers.
 * @param target - Selected engine.
 * @param grant - Current account and model for that route. Absent for manual Claude.
 * @param cwd - Current working directory.
 * @param saved - Native records read from the two runners.
 * @returns Whether to rebuild from the application log and the next binding generation.
 */
export function conversationHistory(target: AssistantEngine, grant: AuthorizedRoute | undefined, cwd: string,
  saved: Record<AssistantEngine, Saved>): { rebuild: boolean; generation: number } {
  let latest: AssistantEngine | undefined
  let sequence = -1
  for (const engine of ['claude', 'codex'] as const) {
    const record = saved[engine]
    if (!Object.keys(record).length) continue
    if (record.schema !== 1) throw new AssistantError('ASSISTANT_HISTORY')
    if (engine === 'claude' && !record.grant && record.initialized === false && !record.pending) continue
    if (!grant) {
      if (record.grant || engine !== 'claude') throw new AssistantError('ASSISTANT_HISTORY')
      continue
    }
    if (record.cwd !== cwd || typeof record.grant !== 'string') throw new AssistantError('ASSISTANT_HISTORY')
    // Claude bindings predating cross-engine chats carry only a route fingerprint.
    const owned = record.owner === undefined && engine === 'claude'
      ? grant.ownerGrants.has(record.grant) : record.owner === grant.owner
    if (!owned) throw new AssistantError('ASSISTANT_HISTORY')
    const order = generation(record)
    if (order === sequence) throw new AssistantError('ASSISTANT_HISTORY')
    if (order > sequence) { latest = engine; sequence = order }
  }
  const previous = latest && saved[latest]
  if (!previous || !grant) return { rebuild: false, generation: 1 }
  if (latest === 'codex' && previous.pending !== false) throw new CodexError('unconfirmed')
  const same = latest === target && (previous.grant === grant.routeId || grant.legacyGrants.has(String(previous.grant)))
  if (!same && latest === 'claude' && (previous.state === 'submitted' || previous.state === 'running' || previous.state === 'failed' && previous.pending)) {
    throw new AssistantError('ASSISTANT_PENDING')
  }
  return { rebuild: !same || previous.stopped === true, generation: Math.max(1, sequence + 1) }
}
