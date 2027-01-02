/** Publish new-chat preferences only for models from the current account catalog. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ModelSelection } from '@deepseek-ai/dsh-api-remotes/client'
import type { AssistantEngine, AssistantPanel } from '../shared/types.js'

type Initial = { selection?: ModelSelection; effort?: string }

/**
 * Share live preferences between the settings pages and both model pickers.
 * @returns Per-engine snapshots and a publisher that ignores stale account lookups.
 */
export function assistantDefaults() {
  const initial = { claude: createSnapshotStore<Initial>({}), codex: createSnapshotStore<Initial>({}) }
  let generation = 0
  const update = (engine: AssistantEngine, panel?: AssistantPanel) => {
    const id = panel?.chatDefaults?.[engine]
    const model = panel?.choices.find(choice => choice.id === id && choice.engine === engine)
    const effort = engine === 'codex' ? panel?.codexSettings?.effort : undefined
    const current = initial[engine].getSnapshot()
    if (current.selection?.provider === model?.provider && current.selection?.model === model?.model && current.effort === effort) return
    initial[engine].set({ ...(model ? { selection: { provider: model.provider, model: model.model } } : {}), ...(effort ? { effort } : {}) })
  }
  return {
    initial,
    clear() { generation++; update('claude'); update('codex') },
    async publish(operation: Promise<AssistantPanel>) {
      const revision = ++generation
      const panel = await operation
      if (revision === generation) {
        update('claude', panel)
        update('codex', panel)
      }
      return panel
    },
  }
}
