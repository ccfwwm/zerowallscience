/**
 * Per-session model directory: the ONE state both selection entries share.
 * The /model popup and composer seat combine one shared Host catalog with the
 * Session's durable selection projection, then submit through the same
 * selectModel call. A switch made in either entry updates this shared state.
 */
import type { ModelSelectionProjection } from '@deepseek-ai/dsh-agent/types'
import type { TrackProductEvent } from '@deepseek-ai/dsh-client-product-analytics/client'
import type {
  ModelSelection, SessionSelectModelValue,
} from '@deepseek-ai/dsh-api-remotes/client'
import type { ModelCatalogFailure, ModelProviderGroup } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { SubagentAddress } from '@deepseek-ai/dsh-subagent/client'
import type { SessionId } from '@deepseek-ai/dsh-api-remotes/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { ObservableSnapshot, SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ModelCatalogDirectory } from './catalog.ts'

/** A preset can own a deferred selection without changing the currently running request. */
export interface ModelFilter {
  (provider: string, model: string): boolean
  /** Live defaults for a blank Session without an explicit compatible selection. */
  initial?: ObservableSnapshot<{ selection?: ModelSelection; effort?: string }>
  /** Session projection of the user’s next selection while another request runs. */
  preview?: ObservableSnapshot<unknown>
  /** Return undefined for selections handled directly by the Session service. */
  select?(selection: ModelSelection): Promise<RemoteResult<void>> | undefined
}

interface PresetOptions {
  preset: ObservableSnapshot<unknown>
  filter(preset: unknown): ModelFilter | undefined
  unavailable(): string
}

function includesModel(groups: readonly ModelProviderGroup[], selection: ModelSelection): boolean {
  return groups.some(group => group.id === selection.provider && group.models.some(model => model.id === selection.model))
}

/** Keep a saved route visible if it disappears. Only incompatible presets need a different initial choice. */
function presetSelection(
  groups: readonly ModelProviderGroup[], filter: ModelFilter | undefined,
  saved: ModelSelection | null | undefined, initial: ModelSelection | undefined,
): ModelSelection | undefined {
  if (!filter) return saved ?? initial
  if (saved && filter(saved.provider, saved.model)) return saved
  if (initial && includesModel(groups, initial)) return initial
  const first = groups[0]
  const model = first?.models[0]
  return first && model ? { provider: first.id, model: model.id } : undefined
}

/** Directory snapshot both entries render from. */
export interface ModelDirectoryState {
  /** Compatible saved selection or the preset's initial choice before the first send. */
  current: ModelSelection | null
  /** Saved effort caption retained when the selected model is unavailable. */
  retainedEffort?: string
  /** Whether the current selection is present in the available catalog; null while unresolved. */
  routable: boolean | null
  /** Successfully loaded provider groups (last good load). */
  groups: readonly ModelProviderGroup[]
  /** Provider-local failures from the last load; usable groups stay usable. */
  failures: readonly ModelCatalogFailure[]
  /** Lifecycle of the in-flight operation. */
  status: 'idle' | 'loading' | 'ready' | 'selecting' | 'error'
  /** Selection submitted by the latest `select` until it settles; null otherwise. */
  pending: ModelSelection | null
  /** Whole-request or selection failure text; null when none. */
  error: string | null
}

/**
 * Whether a Session offers model selection: ordinary Sessions and continuable subagents do.
 * @param address - direct-parent address for a child, absent for an ordinary Session.
 * @returns whether the /model popup and composer seat may load and submit choices.
 */
export function modelSelectable(address: SubagentAddress | undefined): boolean {
  return address === undefined || address.mode === 'continuable'
}

/** One session's shared directory controller; disposed with the session scope. */
export class ModelDirectory {
  /** The shared snapshot both entries render from (uSES-safe store). */
  readonly store: SnapshotStore<ModelDirectoryState> = createSnapshotStore<ModelDirectoryState>({
    current: null, routable: null, groups: [], failures: [], status: 'idle', pending: null, error: null,
  })

  private initial: ModelFilter['initial']
  private unsubscribeInitial: (() => void) | undefined
  private preview: ObservableSnapshot<unknown> | undefined
  private unsubscribePreview: (() => void) | undefined
  /** Latest selection operation wins; an older response never overwrites a newer one. */
  private generation = 0
  private disposed = false
  private readonly unsubscribeCatalog: () => void
  private readonly unsubscribeSelection: () => void
  private readonly unsubscribePreset: (() => void) | undefined

  /**
   * @param selectModel - submit a choice through this Session's owning Remote service.
   * @param sessionId - the owning session.
   * @param address - direct-parent address for a child, absent for an ordinary Session.
   * @param catalog - Host-generation catalog shared by every Session.
   * @param projected - durable model selection projected from Session history.
   * @param isBlank - whether this Session has no first message yet.
   * @param track - desktop-only callback after a successful user selection.
   * @param options - Live preset and its supported provider and model pairs.
   */
  constructor(
    private readonly selectModel: (
      selection: ModelSelection & { sessionOnly?: boolean },
    ) => Promise<RemoteResult<SessionSelectModelValue>>,
    private readonly sessionId: SessionId,
    private readonly address: () => SubagentAddress | undefined,
    private readonly catalog: ModelCatalogDirectory,
    private readonly projected: ObservableSnapshot<unknown>,
    private readonly isBlank: () => boolean,
    private readonly track?: TrackProductEvent,
    private readonly options?: PresetOptions,
  ) {
    this.unsubscribeCatalog = catalog.store.subscribe(() => { this.syncInputs() })
    this.unsubscribeSelection = projected.subscribe(() => { this.syncInputs() })
    this.unsubscribePreset = options?.preset.subscribe(() => { this.syncInputs() })
    this.syncInputs()
  }

  /**
   * Ensure the Host generation's shared available catalog is loaded.
   * @returns the fresh directory value.
   */
  async load(): Promise<ModelDirectoryState> {
    this.assertAvailable()
    await this.catalog.load()
    this.syncInputs()
    return this.store.getSnapshot()
  }

  /**
   * Select the complete provider/model/reasoning selection. Projection updates
   * carry the saved choice; failures surface on the store
   * and return with the operation so each entry can present its own failure.
   * @param selection - provider, provider-owned model id, and optional adapter-owned effort.
   * @param options - Set sessionOnly when applying a preset without changing the profile default.
   * @returns the selection outcome, including the original Remote failure.
   */
  async select(selection: ModelSelection, options?: { sessionOnly: true }): Promise<RemoteResult<void>> {
    this.assertAvailable()
    const filter = this.currentFilter()
    if (filter && (!filter(selection.provider, selection.model) || !includesModel(this.store.getSnapshot().groups, selection))) {
      throw new Error(this.options?.unavailable())
    }
    const previous = this.store.getSnapshot().current
    const previousEffort = previous?.reasoningEffort ?? (previous === null ? undefined : this.catalog.reasoningFor(previous)?.defaultEffort)
    const nextEffort = selection.reasoningEffort ?? this.catalog.reasoningFor(selection)?.defaultEffort
    const generation = ++this.generation
    this.store.update((s) => { s.status = 'selecting'; s.pending = selection; s.error = null })
    let result: RemoteResult<SessionSelectModelValue | void>
    try {
      result = await (filter?.select?.(selection)
        ?? this.selectModel(options?.sessionOnly ? { ...selection, sessionOnly: true } : selection))
    } catch (error) {
      if (!this.disposed && generation === this.generation) this.store.update((state) => {
        state.status = 'error'
        state.pending = null
        state.error = error instanceof Error ? error.message : this.options?.unavailable() ?? String(error)
      })
      throw error
    }
    if (this.disposed || generation !== this.generation) {
      return result.ok ? { ok: true, value: undefined } : result
    }
    if (!result.ok) {
      this.store.update((s) => {
        s.status = 'error'
        s.pending = null
        s.error = `${result.error.code}: ${result.error.message}`
      })
      return result
    }
    if (!options?.sessionOnly && previous !== null) {
      const from = `${previous.provider}/${previous.model}`
      const to = `${selection.provider}/${selection.model}`
      if (from !== to) this.track?.('model_switch', { ...this.isBlank() ? {} : { session_id: this.sessionId }, switch_from: from, switch_to: to })
      if (from === to && previousEffort !== nextEffort) this.track?.('thinking_level_switch', {
        ...this.isBlank() ? {} : { session_id: this.sessionId }, model_name: to, switch_from: previousEffort ?? 'default', switch_to: nextEffort ?? 'default',
      })
    }
    this.store.update((s) => { s.status = 'ready'; s.pending = null; s.error = null })
    this.syncInputs()
    return { ok: true, value: undefined }
  }

  /**
   * Invalidate an in-flight selection response from the previous Host generation.
   */
  resetConnected(): void {
    if (this.disposed) return
    ++this.generation
    this.store.update((state) => {
      if (state.status === 'selecting') state.status = 'idle'
      state.pending = null
      state.error = null
    })
    this.syncInputs()
  }

  /** Scope teardown: late settlements lose write access to the store. */
  dispose(): void {
    this.disposed = true
    this.unsubscribeSelection()
    this.unsubscribeCatalog()
    this.unsubscribePreset?.()
    this.unsubscribeInitial?.()
    this.unsubscribePreview?.()
  }

  private currentFilter(): ModelFilter | undefined {
    return this.options?.filter(this.options.preset.getSnapshot())
  }

  private assertAvailable(): void {
    if (!modelSelectable(this.address())) {
      throw new Error('model selection is unavailable for addressed subagent sessions')
    }
  }

  private syncInputs(): void {
    if (this.disposed) return
    const catalog = this.catalog.store.getSnapshot()
    const projected = modelSelectionProjection(this.projected.getSnapshot())
    const defaultSelection = this.address() === undefined
      ? catalog.value?.default
      : undefined
    const filter = this.currentFilter()
    if (this.preview !== filter?.preview) {
      this.unsubscribePreview?.()
      this.preview = filter?.preview
      this.unsubscribePreview = this.preview?.subscribe(() => { this.syncInputs() })
    }
    const initial = this.isBlank() && this.address() === undefined ? filter?.initial : undefined
    if (this.initial !== initial) {
      this.unsubscribeInitial?.()
      this.initial = initial
      this.unsubscribeInitial = initial?.subscribe(() => { this.syncInputs() })
    }
    const preview = modelSelectionProjection(this.preview?.getSnapshot())?.next
    const all = catalog.value?.groups ?? []
    const groups = filter ? all.flatMap((group) => {
      const models = group.models.filter(model => filter(group.id, model.id))
      return models.length ? [{ ...group, models }] : []
    }) : all
    const saved = preview ?? projected?.next
    const preferred = initial?.getSnapshot()
    const candidate = preferred?.selection && includesModel(groups, preferred.selection) ? preferred.selection : defaultSelection
    const selected = presetSelection(groups, filter, saved, candidate)
    const reasoning = selected === undefined ? undefined : this.catalog.reasoningFor(selected)
    const inherited = preferred?.effort ?? (preferred && selected !== defaultSelection ? defaultSelection?.reasoningEffort : undefined)
    const level = selected !== saved && inherited !== undefined
      ? reasoning?.efforts.find(item => item.id === inherited) : undefined
    const intended = selected && level ? { ...selected, reasoningEffort: level.id } : selected
    const effort = intended?.reasoningEffort ?? reasoning?.defaultEffort
    const retainedEffort = effort === undefined ? undefined
      : reasoning?.efforts.find(level => level.id === effort)?.name ?? effort
    if (catalog.status !== 'ready' || catalog.value === null || projected === undefined) {
      this.store.set({
        current: catalog.value === null ? null : filter ? intended ?? null : this.store.getSnapshot().current,
        ...retainedEffort === undefined ? {} : { retainedEffort },
        routable: null,
        groups,
        failures: catalog.value?.failures ?? [],
        status: catalog.status === 'error' ? 'error' : 'loading',
        pending: this.store.getSnapshot().pending,
        error: catalog.error,
      })
      return
    }
    const routable = intended !== undefined && includesModel(groups, intended)
    this.store.set({
      current: intended ?? null,
      ...retainedEffort === undefined ? {} : { retainedEffort },
      routable,
      groups,
      failures: catalog.value.failures,
      status: this.store.getSnapshot().status === 'selecting'
        ? 'selecting'
        : 'ready',
      pending: this.store.getSnapshot().pending,
      error: null,
    })
  }
}

function modelSelectionProjection(value: unknown): ModelSelectionProjection | undefined {
  return value === undefined ? undefined : value as ModelSelectionProjection
}
