/** Match the native DSH picker to routes available in the signed-in cloud account. */
import type { Context } from '@deepseek-ai/cordis'
import type { ModelSelectionProjection } from '@deepseek-ai/dsh-agent/types'
import type { ModelSelection } from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionFace } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionProjectionMap } from '@deepseek-ai/dsh-session-projection/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { ModelDirectory } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { assistantModelFilter, conversationEngine, managedAssistant } from '../shared/assistant-model.js'
import type { AssistantActions, AssistantPanel, AssistantTarget } from '../shared/types.js'
import type { assistantDefaults } from './assistant-defaults.js'
import { CLAUDE_NS } from './locales.js'

function matches(left: AssistantTarget | null | undefined, right: AssistantTarget | null | undefined): boolean {
  return left === right || !!left && !!right && left.provider === right.provider
    && left.model === right.model && left.reasoningEffort === right.reasoningEffort
}

interface ModelActions extends Pick<AssistantActions, 'load'> {
  initial?: ReturnType<typeof assistantDefaults>['initial']
  select(session: SessionFace, selection: ModelSelection, id: string): Promise<RemoteResult<void>>
}

function cloudChoice(panel: AssistantPanel, current: ModelSelection) {
  if (panel.outdatedAccount) return 'assistantOld'
  if (!panel.connected) return 'assistantConnect'
  const engine = managedAssistant(current.provider, current.model)
  return panel.choices.find(row => row.engine === engine && row.provider === current.provider && row.model === current.model)
    ?? 'assistantMissing'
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

function conversationModes(ctx: Context, session: SessionFace, actions: ModelActions, requests: WeakMap<ModelSelection, string>) {
  const preset = session.projections.faceOf('agentPreset')
  const recorded = session.projections.faceOf('modelSelection')
  const preview = session.projections.faceOf('zerowallAssistant')
  const assistant = () => preview.getSnapshot() as SessionProjectionMap['zerowallAssistant'] | undefined
  const selected = () => assistant()?.next
    ?? (recorded.getSnapshot() as ModelSelectionProjection | undefined)?.next
  const current = () => {
    const original = preset.getSnapshot()
    if (original !== 'claude' && original !== 'codex') return
    const route = selected()
    return route ? managedAssistant(route.provider, route.model) : undefined
  }
  return {
    ids: ['claude', 'codex'],
    current: {
      getSnapshot: current,
      subscribe(listener: () => void) {
        const off = [preset, recorded, preview].map(source => source.subscribe(listener))
        return () => { for (const unsubscribe of off) unsubscribe() }
      },
    },
    async select(id: string) {
      const t = ctx.locale.bind(CLAUDE_NS)
      const original = selected()
      if ((id !== 'claude' && id !== 'codex') || !original || !current() || session.getSnapshot().blank) return t('modelRequired')
      if (current() === id) return
      const directory = ctx.modelDirectories.directoryFor(session.sessionId)
      if (directory.store.getSnapshot().pending) return t('modelChanged')
      const [panel, state] = await Promise.all([actions.load(), directory.load()]).catch(() => [])
      if (!panel || !state) return t('assistantError')
      if (state.pending || !matches(original, selected()) || !current()) return t('modelChanged')
      if (panel.outdatedAccount) return t('assistantOld')
      if (!panel.connected) return t('assistantConnect')
      const used = assistant()?.used?.[id]
      const configured = panel.chatDefaults?.[id]
      const choices = panel.choices.filter(row => {
        if (row.engine !== id) return false
        if (used) return row.provider === used.provider && row.model === used.model
        return configured === undefined || configured === row.id
      })
      if (!used && configured === undefined) {
        const group = panel.choices.find(row => row.provider === original.provider && row.model === original.model)?.groupId
        if (group) choices.sort((left, right) => Number(right.groupId === group) - Number(left.groupId === group))
      }
      for (const row of choices) {
        const model = state.groups.find(group => group.id === row.provider)?.models.find(item => item.id === row.model)
        if (!model) continue
        const compatible = (effort?: string) => model.reasoning?.efforts.find(level => level.id === effort)?.id
        const reasoningEffort = compatible(used?.reasoningEffort)
          ?? compatible(id === 'codex' ? panel.codexSettings?.effort : undefined)
          ?? compatible(original.reasoningEffort)
          ?? model.reasoning?.defaultEffort
        const selection = { provider: row.provider, model: row.model, ...(reasoningEffort ? { reasoningEffort } : {}) }
        // Carry the exact catalog fingerprint through the shared directory. A later
        // account or rate change must invalidate this pick rather than retarget it.
        requests.set(selection, row.id)
        const result = await directory.select(selection, { sessionOnly: true }).catch(() => undefined)
        return result?.ok ? undefined : result?.error.message ?? t('modelError')
      }
      return t('assistantMissing')
    },
  }
}

/**
 * Register the catalog filter and check the chosen group before sending.
 * @param ctx - Client plugin scope.
 * @param actions - Cloud catalog lookup and session-local model selection.
 */
export function registerAssistantModels(ctx: Context, actions: ModelActions): void {
  const requests = new WeakMap<ModelSelection, string>()
  ctx.on('conversation/preset-switch', session => conversationModes(ctx, session, actions, requests))
  ctx.on('conversation/preset-label', (preset, selection) => {
    const active = conversationEngine(preset, selection)
    return active === preset ? undefined : active
  })
  ctx.on('conversation/model-filter', (preset, session?: SessionFace) => {
    if (!session) return assistantModelFilter(preset)
    const accepts = filterFor(preset, session)
    if (!accepts) return
    const choose = async (selection: ModelSelection) => {
      const id = requests.get(selection)
      if (id !== undefined) {
        requests.delete(selection)
        return actions.select(session, selection, id)
      }
      const t = ctx.locale.bind(CLAUDE_NS)
      const panel = await actions.load().catch(() => undefined)
      if (!panel) throw new Error(t('assistantError'))
      if (session.projections.faceOf('agentPreset').getSnapshot() !== preset) throw new Error(t('modelChanged'))
      const selected = cloudChoice(panel, selection)
      if (typeof selected === 'string') throw new Error(t(selected))
      return actions.select(session, selection, selected.id)
    }
    return Object.assign(accepts, {
      initial: preset === 'claude' || preset === 'codex' ? actions.initial?.[preset] : undefined,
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
        const selected = cloudChoice(panel, current)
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
