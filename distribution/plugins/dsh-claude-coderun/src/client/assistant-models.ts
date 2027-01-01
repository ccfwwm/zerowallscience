/** Keep assistant approval tied to the selection shown by the native DSH model picker. */
import type { Context } from '@deepseek-ai/cordis'
import type { ModelSelectionProjection } from '@deepseek-ai/dsh-agent/types'
import type { ModelSelection } from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ModelDirectory } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { assistantModelFilter } from '../shared/assistant-model.js'
import type { AssistantActions } from '../shared/types.js'
import { CLAUDE_NS } from './locales.js'

function matches(left: ModelSelection | null | undefined, right: ModelSelection | null | undefined): boolean {
  return left === right || !!left && !!right && left.provider === right.provider
    && left.model === right.model && left.reasoningEffort === right.reasoningEffort
}

/**
 * Register the catalog filter and check the chosen group before sending.
 * @param ctx - Client plugin scope.
 * @param actions - Local approval operations shared with Settings.
 */
export function registerAssistantModels(ctx: Context, actions: Pick<AssistantActions, 'load' | 'authorize'>): void {
  ctx.on('conversation/model-filter', assistantModelFilter)
  ctx.on('conversation/model-control', session => {
    const preset = session.projections.faceOf('agentPreset')
    const engine = preset.getSnapshot()
    const accepts = assistantModelFilter(engine)
    if (!accepts || (engine !== 'claude' && engine !== 'codex')) return
    const projection = session.projections.faceOf('modelSelection')
    const recorded = () => (projection.getSnapshot() as ModelSelectionProjection | undefined)?.next
    return async signal => {
      const t = ctx.locale.bind(CLAUDE_NS)
      const original = recorded()
      const changed = () => signal.aborted || preset.getSnapshot() !== engine || !matches(recorded(), original)
      let directory: ModelDirectory
      try {
        directory = ctx.modelDirectories.directoryFor(session.sessionId)
        if (directory.store.getSnapshot().pending) return t('modelChanged')
        await directory.load()
      } catch (error) {
        return t('assistantError')
      }
      const state = directory.store.getSnapshot()
      if (changed() || state.pending) return t('modelChanged')
      const current = state.current
      if (!current || !state.routable || !accepts(current.provider, current.model)) return t('modelRequired')
      const stillSelected = () => {
        const latest = directory.store.getSnapshot()
        return !signal.aborted && preset.getSnapshot() === engine && !latest.pending && latest.routable && matches(latest.current, current)
      }
      if (current.provider.startsWith('zerowall-ai-cloud-')) {
        const panel = await actions.load().catch(() => undefined)
        if (changed() || !stillSelected()) return t('modelChanged')
        if (!panel) return t('assistantError')
        if (panel.outdatedAccount) return t('assistantOld')
        if (!panel.connected) return t('assistantConnect')
        const choices = panel.choices.filter(item => item.engine === engine)
        const selected = choices.find(row => row.provider === current.provider && row.model === current.model)
        if (!selected) return t('assistantMissing')
        const approved = choices.find(row => row.approved)
        if (approved?.routeId !== selected.routeId) {
          if (approved && !session.getSnapshot().blank) return t('modelChange')
          if (!window.confirm(t('modelConfirm', {
            engine: t(engine === 'claude' ? 'assistantClaude' : 'assistantCodex'),
            group: selected.group, model: selected.model,
            rate: selected.multiplier === undefined ? t('assistantUnknown') : selected.multiplier + '×',
          }))) return t('modelDeclined')
          if (changed() || !stillSelected()) return t('modelChanged')
          const saved = await actions.authorize(engine, selected.id).catch(() => undefined)
          if (changed() || !stillSelected()) return t('modelChanged')
          if (!saved?.connected || !saved.choices.some(row => row.id === selected.id && row.approved)) return t('assistantError')
        }
      }
      // A filtered default can differ from the global default or an earlier preset.
      // Persist it through DSH so Host, history and the next turn all use this selection.
      if (!matches(original, current)) {
        const result = await directory.select(current, { sessionOnly: true }).catch(() => undefined)
        if (!result?.ok) return t('modelError')
        if (!stillSelected() || !matches(original, recorded()) && !matches(current, recorded())) return t('modelChanged')
      }
    }
  })
}
