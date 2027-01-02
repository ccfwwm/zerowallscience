/** Bind a queued turn to the assistant selected when its message entered the inbox. */
import { z } from 'zod'
import { managedAssistant } from '../shared/assistant-model.js'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { AssistantTarget } from '../shared/types.js'

const target = z.object({
  provider: z.string().min(1), model: z.string().min(1), reasoningEffort: z.string().optional(),
}).strict()
const item = z.object({ id: z.string(), selection: target.nullable() })
const viewSchema = z.object({
  next: target.nullable(), running: z.boolean(),
  used: z.object({ claude: target.optional(), codex: target.optional() }).optional(),
})
const stateSchema = z.object({
  view: viewSchema, previous: target.nullable(), queue: z.array(item), claimed: item.nullable(),
  crossed: z.boolean(), last: z.string().nullable(),
})
type State = z.infer<typeof stateSchema>

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionStateMap { zerowallAssistant: State }
}

/** Recover the user's choice and unconsumed queue targets without recording credentials. */
export const assistantSelection = {
  key: 'zerowallAssistant', stateVersion: 2, stateSchema,
  init: (): State => ({ view: { next: null, running: false }, previous: null, queue: [], claimed: null, crossed: false, last: null }),
  apply(state, event): State {
    if (event.ignorable && String(event.type) === 'plugin:zerowall-assistant/selection') {
      const result = target.safeParse(event.data)
      return result.success ? { ...state, view: { ...state.view, next: result.data } } : state
    }
    switch (event.type) {
      case 'turn/start': return { ...state, view: { ...state.view, running: true } }
      case 'turn/end': return { ...state, view: { ...state.view, running: false } }
      case 'step/start': return state.claimed ? { ...state, claimed: null } : state
      case 'model/selection':
        // A manual route bypasses assistantSelect. Never let an earlier cloud
        // preview supersede a manual choice in a still-empty Claude chat.
        return { ...state, previous: event.data, view: !state.view.next || managedAssistant(event.data.provider, event.data.model)
          ? state.view : { ...state.view, next: null } }
      case 'request/header': {
        const { config, adapterDefaults } = event.data.header
        const { provider, model } = config
        const reasoningEffort = adapterDefaults?.reasoningEffort ? undefined : config.reasoningEffort
        const previous = { provider, model, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) }
        // Only a committed request can change the model inherited by delegated work.
        const engine = managedAssistant(provider, model)
        const last = engine && state.view.used?.[engine]
        const view = engine && (last?.provider !== provider || last.model !== model || last.reasoningEffort !== reasoningEffort)
          ? { ...state.view, used: { ...state.view.used, [engine]: previous } } : state.view
        return { ...state, view, previous, last: provider, crossed: state.crossed || state.last !== null && state.last !== provider }
      }
      case 'agent/inbox/spliced': {
        const { target: destination, start, removedCount, inserted, outcome } = event.data
        if (destination !== 'next-turn') return state
        const queue = [...state.queue]
        const additions = inserted.map(message => {
          const previous = queue.find(entry => entry.id === message.id)
          if (previous) return previous
          if (state.claimed?.id === message.id) return state.claimed
          return { id: message.id, selection: state.view.next ?? state.previous }
        })
        const removed = queue.splice(start, removedCount ?? 0, ...additions)
        const claimed = outcome === 'canceled' ? state.claimed : removed[0] ?? state.claimed
        return { ...state, queue, claimed }
      }
      default: return state
    }
  },
  wire: { viewSchema, summary: false, view: state => state.view },
} satisfies ProjectionDefinition<'zerowallAssistant', State>

/**
 * Find the target of the one prompt due this turn. Steering stays on the running engine.
 * @param state - Routing projection after inbox admission.
 * @param id - Claimed message identifier.
 * @returns The queued model when this message begins a turn.
 */
export function queuedSelection(state: State, id: string): AssistantTarget | undefined {
  return state.claimed?.id === id ? state.claimed.selection ?? undefined : undefined
}
