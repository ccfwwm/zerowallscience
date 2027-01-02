/** Keep assistant approval tied to the selection shown by the native DSH model picker. */
import type { Context } from '@deepseek-ai/cordis'
import type { ModelSelectionProjection } from '@deepseek-ai/dsh-agent/types'
import type { ModelSelection } from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionFace } from '@deepseek-ai/dsh-api-session-controller/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { ModelDirectory } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { assistantModelFilter, conversationEngine, managedAssistant } from '../shared/assistant-model.js'
import type { AssistantActions, AssistantPanel } from '../shared/types.js'
import { CLAUDE_NS } from './locales.js'

function matches(left: ModelSelection | null | undefined, right: ModelSelection | null | undefined): boolean {
  return left === right || !!left && !!right && left.provider === right.provider
    && left.model === right.model && left.reasoningEffort === right.reasoningEffort
}

interface ModelActions extends Pick<AssistantActions, 'load'> {
  select(session: SessionFace, selection: ModelSelection, id: string): Promise<RemoteResult<void>>
}

function approval(panel: AssistantPanel, current: ModelSelection) {
  const engine = managedAssistant(current.provider, current.model)
  const choices = panel.choices.filter(item => item.engine === engine)
  const selected = choices.find(row => row.provider === current.provider && row.model === current.model)
  if (panel.outdatedAccount) return 'assistantOld'
  if (!panel.connected) return 'assistantConnect'
  if (!selected) return 'assistantMissing'
  if (!(selected.authorized ?? choices.some(row => row.approved && row.routeId === selected.routeId))) return 'modelUnauthorized'
  return selected
}

function filterFor(preset: unknown, session: SessionFace) {
  const started = !session.getSnapshot().blank
  const allowed = assistantModelFilter(preset, started)
  if (!allowed || !started) return allowed
  const saved = (session.projections.faceOf('modelSelection').getSnapshot() as ModelSelectionProjection | undefined)?.next
  if (!saved) return assistantModelFilter(preset)
  const managed = !!managedAssistant(saved.provider, saved.model)
  return (provider: string, model: string) => allowed(provider, model) && !!managedAssistant(provider, model) === managed
}

/**
 * Register the catalog filter and check the chosen group before sending.
 * @param ctx - Client plugin scope.
 * @param actions - Local approval operations shared with Settings.
 */
export function registerAssistantModels(ctx: Context, actions: ModelActions): void {
  ctx.on('conversation/preset-label', (preset, selection) => {
    const active = conversationEngine(preset, selection)
    return active === preset ? undefined : active
  })
  ctx.on('conversation/model-filter', (preset, session?: SessionFace) => {
    if (!session) return assistantModelFilter(preset)
    const accepts = filterFor(preset, session)
    if (!accepts) return
    const choose = async (selection: ModelSelection) => {
      const t = ctx.locale.bind(CLAUDE_NS)
      const panel = await actions.load().catch(() => undefined)
      if (!panel) throw new Error(t('assistantError'))
      if (session.projections.faceOf('agentPreset').getSnapshot() !== preset) throw new Error(t('modelChanged'))
      const selected = approval(panel, selection)
      if (typeof selected === 'string') throw new Error(t(selected))
      return actions.select(session, selection, selected.id)
    }
    return Object.assign(accepts, {
      preview: session.projections.faceOf('zerowallAssistant'),
      select: (selection: ModelSelection) => managedAssistant(selection.provider, selection.model) ? choose(selection) : undefined,
    })
  })
  ctx.on('conversation/model-control', session => {
    const preset = session.projections.faceOf('agentPreset')
    const engine = preset.getSnapshot()
    const accepts = filterFor(engine, session)
    if (!accepts || (engine !== 'claude' && engine !== 'codex')) return
    const projection = session.projections.faceOf('modelSelection')
    const preview = session.projections.faceOf('zerowallAssistant')
    const recorded = () => (preview.getSnapshot() as ModelSelectionProjection | undefined)?.next
      ?? (projection.getSnapshot() as ModelSelectionProjection | undefined)?.next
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
        const selected = approval(panel, current)
        if (typeof selected === 'string') return t(selected)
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
