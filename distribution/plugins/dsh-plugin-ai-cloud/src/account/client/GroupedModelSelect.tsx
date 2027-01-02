import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, ArrowRight, Check, ChevronDown, ChevronRight, Cpu, LoaderCircle } from 'lucide-react'
import type { ModelSelectInjected } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { ModelSelection } from '@deepseek-ai/dsh-api-session-controller/types'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { displayGroups, groupRate, type GroupCatalogStore, type GroupModel } from './group-catalog.js'
import { GroupInfo, RateBadge } from './GroupInfo.js'
import { MODEL_NS } from './model-locales.js'
import { useFloatingPanel } from './use-floating-panel.js'
import css from './GroupedModelSelect.module.css'

import type { AiCloudGateway, AiCloudGatewayProbe } from '../shared/types.js'

type Nodes = {
  list(): Promise<AiCloudGateway[]>
  probe(): Promise<AiCloudGatewayProbe[]>
  switch(url: string, model?: string, provider?: string): Promise<unknown>
}

type Pane = 'gateway' | 'root' | 'group' | 'model' | 'effort'
type Props = ModelSelectInjected & PropsLocale<typeof MODEL_NS> & {
  nodes?: Nodes
  openSync?: () => void
  openAssistants?: () => void
  refresh?: () => Promise<void>
  locked?: boolean
  assistant?: { running: boolean; previous?: ModelSelection | null }
  catalog: GroupCatalogStore
}

/** All presets share the DSH directory. Close any open picker when the preset changes. */
export function ConversationModelSelect(props: Props & Pick<PropsRuntime<'conversation.input.model'>, 'useProjection'>) {
  const preset = props.useProjection('agentPreset')
  const previous = props.useProjection('modelSelection')?.lastUsed
  const route = (props.useProjection as (key: string) => { running: boolean } | undefined)('zerowallAssistant')
  const assistant = preset === 'codex' || preset === 'claude' ? { previous, running: route?.running === true } : undefined
  return <GroupedModelSelect key={preset} {...props} assistant={assistant} />
}

export function GroupedModelSelect({ available, locked, assistant, directory, load, select, catalog, nodes, openSync, openAssistants, refresh, t }: Props) {
  const state = useSyncExternalStore(fn => directory.subscribe(fn), () => directory.getSnapshot())
  const metadata = useSyncExternalStore(catalog.subscribe, catalog.getSnapshot)
  const groups = useMemo(() => displayGroups(state.groups, metadata), [state.groups, metadata])
  const currentGroup = groups.find(group => group.models.some(row => row.providerId === state.current?.provider && row.model.id === state.current.model))
  const current = currentGroup?.models.find(row => row.providerId === state.current?.provider && row.model.id === state.current.model)
  const reasoning = current?.stale ? undefined : current?.model.reasoning
  const missing = state.current?.provider.startsWith('zerowall-ai-cloud-') && !current && state.status === 'ready'
  const effectiveEffort = state.current?.reasoningEffort ?? reasoning?.defaultEffort
  const effortLabel = reasoning?.efforts.find(effort => effort.id === effectiveEffort)?.name ?? state.retainedEffort ?? effectiveEffort
  const [gateways, setGateways] = useState<AiCloudGateway[]>([])
  const [probes, setProbes] = useState<AiCloudGatewayProbe[]>([])
  const [testing, setTesting] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const busy = state.pending !== null || testing || refreshing
  const loading = state.status === 'idle' || state.status === 'loading'
  const noCloudRoutes = !groups.some(group => group.cloud && group.models.some(row => !row.stale))
  const needsSync = missing || noCloudRoutes || metadata.routes.some(item => item.stale)
  const [open, setOpen] = useState(false)
  const [closing, setClosing] = useState(false)
  const [pane, setPane] = useState<Pane>('root')
  const [browseKey, setBrowseKey] = useState<string>()
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string>()
  const [retrySelection, setRetrySelection] = useState<ModelSelection>()
  const [effortIndex, setEffortIndex] = useState(0)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const mounted = useRef(true)
  const id = useId()
  const position = useFloatingPanel(open || closing, trigger, menu)
  const browsing = groups.find(group => group.key === browseKey) ?? currentGroup ?? groups[0]
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const filteredGroups = groups.filter(group => `${group.name} ${group.metadata?.description ?? ''}`.toLocaleLowerCase().includes(normalizedQuery))
  const models = browsing?.models.filter(row => `${row.model.name} ${row.model.id}`.toLocaleLowerCase().includes(normalizedQuery)) ?? []
  const close = (focus = true) => { setClosing(true); setOpen(false); if (focus) trigger.current?.focus() }
  const drill = (next: Pane) => { setQuery(''); setPane(next); if (next === 'root') setBrowseKey(undefined) }
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    if (available && state.status === 'idle') load()
  }, [available, state.status, load])
  useEffect(() => {
    if (!open) return
    const outside = (event: MouseEvent) => {
      const target = event.target as HTMLElement
      if (trigger.current?.contains(target) || menu.current?.contains(target) || target.closest?.('[data-zws-group-info]')) return
      close(false)
    }
    document.addEventListener('mousedown', outside)
    return () => document.removeEventListener('mousedown', outside)
  }, [open])
  useEffect(() => {
    if (!open || position.visibility === 'hidden') return
    const target = search.current ?? menu.current?.querySelector<HTMLElement>('input[type=range]:not(:disabled), [aria-checked="true"]:not(:disabled)')
      ?? menu.current?.querySelector<HTMLElement>('[data-choice]:not(:disabled), button:not(:disabled)')
    target?.focus()
  }, [open, pane, position.visibility])
  useEffect(() => {
    if (!closing || open) return
    let live = true
    const animations = menu.current?.getAnimations?.() ?? []
    void Promise.allSettled(animations.map(animation => animation.finished)).then(() => { if (live) setClosing(false) })
    return () => { live = false }
  }, [closing, open])
  useEffect(() => {
    if (locked || !available) { setOpen(false); setBrowseKey(undefined) }
  }, [locked, available])
  useEffect(() => {
    if (pane === 'effort' && reasoning) setEffortIndex(Math.max(0, reasoning.efforts.findIndex(level => level.id === effectiveEffort)))
  }, [pane, reasoning, effectiveEffort])

  const reload = async () => {
    if (!refresh) { load(); return }
    setRefreshing(true)
    setRetrySelection(undefined)
    setError(undefined)
    try { await refresh() }
    catch (_error) { if (mounted.current) setError(t('reloadFailed')) }
    finally { if (mounted.current) setRefreshing(false) }
  }

  const submit = async (selection: ModelSelection) => {
    const route = catalog.getSnapshot().routes.find(row => row.providerId === selection.provider && row.modelId === selection.model)
    if (route?.stale || (!route && selection.provider.startsWith('zerowall-ai-cloud-'))) {
      setError(t('stale'))
      setRetrySelection(undefined)
      return
    }
    setError(undefined); setRetrySelection(selection); trigger.current?.focus()
    try {
      const result = await select(selection)
      if (!mounted.current) return
      if (result?.ok) { setRetrySelection(undefined); close() }
      else if (result && !result.ok) setError(`${result.error.code}: ${result.error.message}`)
    } catch (reason) { if (mounted.current) setError(reason instanceof Error ? reason.message : String(reason)) }
  }
  const choose = (row: GroupModel) => {
    if (row.providerId === state.current?.provider && row.model.id === state.current.model && state.current.reasoningEffort !== undefined) { close(); return }
    // Preserve an explicitly selected level whenever the target route supports it.
    const effort = row.model.reasoning?.efforts.some(level => level.id === state.current?.reasoningEffort)
      ? state.current?.reasoningEffort
      : row.model.reasoning?.defaultEffort
    void submit({ provider: row.providerId, model: row.model.id, ...(effort === undefined ? {} : { reasoningEffort: effort }) })
  }
  const keyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape' || (event.key === 'Tab' && event.shiftKey)) {
      event.preventDefault()
      if (pane !== 'root') drill('root'); else close()
      return
    }
    const rows = [...(menu.current?.querySelectorAll<HTMLButtonElement>('[data-choice]:not(:disabled)') ?? [])]
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      const active = rows.indexOf(document.activeElement as HTMLButtonElement)
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : active < 0 ? (event.key === 'ArrowDown' ? 0 : rows.length - 1) : (active + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length
      rows[next]?.focus(); rows[next]?.scrollIntoView?.({ block: 'nearest' })
    } else if (event.key === 'Enter' && event.target === search.current) { event.preventDefault(); rows[0]?.click() }
    else if (event.key === 'Tab') {
      const controls = [...(menu.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input') ?? [])]
      if (document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus() }
    }
  }
  useEffect(() => {
    if (!open || !nodes) return
    let live = true
    void nodes.list().then(list => { if (live) setGateways(list) }).catch(() => { if (live) setError(t('failed')) })
    return () => { live = false }
  }, [open, nodes, metadata.gatewayBaseUrl])
  const active = metadata.gatewayBaseUrl ?? gateways.find(row => row.preferred)?.baseUrl
  const chooseNode = async (target: string | boolean) => {
    if (!nodes || busy) return
    setTesting(true)
    setError(undefined)
    try {
      let url = typeof target === 'string' ? target : undefined
      if (!url) {
        const results = await nodes.probe()
        setProbes(results)
        if (!target || !mounted.current) return
        const eligible = results.filter(row => row.successes >= 2 && row.medianMs !== undefined)
          .sort((left, right) => left.medianMs! - right.medianMs!)
        const best = eligible[0]
        if (!best) { setError(t('noNode')); return }
        url = best.baseUrl
      }
      if (url !== active) {
        await nodes.switch(url, currentGroup?.cloud ? state.current?.model : undefined, currentGroup?.cloud ? state.current?.provider : undefined)
        setGateways(list => list.map(row => ({ ...row, preferred: row.baseUrl === url })))
        load()
      }
    } catch (_error) { setError(t('failed')) }
    finally { setTesting(false) }
  }
  if (!available) return null
  const modelLabel = current?.model.name ?? state.current?.model ?? t('select')
  const rate = currentGroup?.cloud ? groupRate(currentGroup.metadata) ?? t('unknownRate') : undefined
  const engineName = (id: string) => t(/^(?:anthropic\/)?claude/iu.test(id) ? 'claude' : 'codex')
  const engine = assistant && currentGroup?.cloud && state.current ? engineName(state.current.model) : undefined
  const transfer = engine && assistant?.previous && assistant.previous.provider !== state.current?.provider
  const next = engine && assistant?.running ? t('nextTurn') : undefined
  const activeEngine = next && assistant?.previous && engineName(assistant.previous.model)
  const label = [next, engine, modelLabel, currentGroup?.cloud && currentGroup.name, missing ? t('unavailable') : current?.stale && t('stale'), rate, effortLabel, transfer && t('transfer')].filter(Boolean).join(' · ')
  const isCurrent = (row: GroupModel) => row.providerId === state.current?.provider && row.model.id === state.current.model
  return <div className={css.root}>
    <button ref={trigger} className={css.trigger} type="button" disabled={locked} aria-disabled={busy} title={label} aria-label={`${t('select')}：${label}`} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      onKeyDown={event => { if (open) keyDown(event) }} onClick={() => {
        if (busy) return
        if (open) { close(); return }
        setBrowseKey(currentGroup?.key); setPane('root'); setQuery(''); setError(undefined); setRetrySelection(undefined); setClosing(false); setOpen(true)
      }}>
      <Cpu size={16} className={css.triggerIcon} aria-hidden="true" />{next && <span className={css.nextTurn}>{next}</span>}
      <span className={css.triggerName}>{modelLabel}</span>
      {(missing || current?.stale) && <span className={css.triggerMeta}>{t(missing ? 'unavailable' : 'stale')}</span>}
      {rate && <span className={css.triggerMeta}>· {rate}</span>}{effortLabel && <span className={css.triggerEffort}>· {effortLabel}</span>}
      {busy || loading ? <LoaderCircle size={14} className={css.spin} /> : <ChevronDown size={13} aria-hidden="true" />}
    </button>
    {(open || closing) && createPortal(<div ref={menu} id={id} className={css.menu} data-closing={closing || undefined} inert={!open} style={position} role="dialog" aria-label={t('menu')} onKeyDown={keyDown}>
      {engine && pane === 'root' && <div className={css.handoff} role="status">
        <div>
          {activeEngine && activeEngine !== engine && <><span>{t('currentTurn')} · {activeEngine}</span><ArrowRight size={14} aria-hidden="true" /></>}
          <strong>{next && next + ' · '}{engine}</strong>
        </div>
        {next && <p>{t('running')}</p>}
      </div>}
      {pane === 'root' ? <>
        {!groups.length && !loading && !busy && !state.error && <p className={css.help}>{t('empty')}</p>}
        {openSync && needsSync && <button data-choice type="button" className={css.row} disabled={busy} onClick={() => { close(); openSync() }}>{t(noCloudRoutes ? 'openCloud' : 'repair')}<ChevronRight size={14} /></button>}
        {needsSync && !state.error && !error && <button data-choice type="button" className={css.row} disabled={busy || loading} onClick={() => void reload()}>{t('reload')}</button>}
        {nodes && metadata.gatewayBaseUrl && <button data-choice type="button" className={css.row} disabled={busy} onClick={() => drill('gateway')}>
          <span>{t('gateway')}</span><span className={css.value}>{gateways.find(row => row.baseUrl === active)?.label ?? active}</span><ChevronRight size={14} />
        </button>}
        {groups.length > 0 && <>
          <div className={css.rootRow}>
            <button data-choice type="button" className={css.row} disabled={busy} aria-label={`${t('group')} ${currentGroup?.name ?? ''}`} onClick={() => drill('group')}>
              <span>{t('group')}</span><span className={css.value}>{currentGroup?.name ?? t('group')}</span>
              {currentGroup?.cloud && <RateBadge group={currentGroup.metadata} t={t} />}<ChevronRight size={14} />
            </button>
            {currentGroup && <GroupInfo name={currentGroup.name} group={currentGroup.metadata} cloud={currentGroup.cloud} t={t} />}
          </div>
          <button data-choice type="button" className={css.row} disabled={busy} aria-label={`${t('model')} ${modelLabel}`} onClick={() => drill('model')}>
            <span>{t('model')}</span><span className={css.value}>{modelLabel}</span>
            {currentGroup?.cloud && <RateBadge group={currentGroup.metadata} t={t} />}<ChevronRight size={14} />
          </button>
          <button data-choice type="button" className={css.row} disabled={!reasoning || busy} onClick={() => drill('effort')} title={!reasoning ? t('noEffort') : undefined}>
            <span>{t('effort')}</span><span className={css.value}>{effortLabel ?? t('noEffort')}</span><ChevronRight size={14} />
          </button>
        </>}
      </> : <>
        <header className={css.paneHeader}><button type="button" className={css.infoButton} aria-label={t('back')} onClick={() => drill('root')}><ArrowLeft size={16} /></button><strong>{pane === 'model' ? browsing?.name ?? t('model') : t(pane)}</strong>{pane === 'model' && browsing && <GroupInfo name={browsing.name} group={browsing.metadata} cloud={browsing.cloud} t={t} />}</header>
        {pane !== 'effort' && pane !== 'gateway' && <input ref={search} className={css.search} type="search" aria-label={t(pane === 'group' ? 'searchGroups' : 'searchModels')} placeholder={t(pane === 'group' ? 'searchGroups' : 'searchModels')} value={query} onChange={event => setQuery(event.target.value)} />}
        <div className={css.choices} role="menu" aria-label={t(pane)}>
          {pane === 'gateway' && <>
            <p className={css.section}>{t('rtt')}</p>
            {gateways.map(row => {
              const probe = probes.find(item => item.baseUrl === row.baseUrl)
              return <button data-choice className={css.row} type="button" key={row.baseUrl} disabled={busy}
                role="menuitemradio" aria-checked={row.baseUrl === active} onClick={() => void chooseNode(row.baseUrl)}>
                <span>{row.label}</span><span className={css.value}>{probe && (probe.status === 'ready' ? String(probe.medianMs) + ' ms' : t(probe.status === 'partial' ? 'unstable' : 'offline'))}</span>
                {row.baseUrl === active && <Check size={15} />}
              </button>
            })}
            <button data-choice className={css.row} type="button" disabled={busy} onClick={() => void chooseNode(false)}>{t('latency')}</button>
            <button data-choice className={css.row} type="button" disabled={busy} onClick={() => void chooseNode(true)}>{t('best')}</button>
          </>}
          {pane === 'group' && filteredGroups.map((group, index) => <div key={group.key}>
            {(index === 0 || filteredGroups[index - 1]?.cloud !== group.cloud) && <div className={css.section}>{t(group.cloud ? 'cloud' : 'configured')}</div>}
            <div className={css.groupRow}><button data-choice className={css.row} type="button" role="menuitemradio" aria-checked={group.key === currentGroup?.key} disabled={busy} title={group.name} onClick={() => { setBrowseKey(group.key); drill('model') }}><span className={css.groupName}>{group.name}<small>{group.models.length}</small></span>{group.cloud && <RateBadge group={group.metadata} t={t} />}<span className={css.check}>{group.key === currentGroup?.key && <Check size={15} />}</span></button><GroupInfo name={group.name} group={group.metadata} cloud={group.cloud} t={t} /></div>
          </div>)}
          {pane === 'model' && models.map(row => <button data-choice key={JSON.stringify([row.providerId, row.model.id])} className={css.row} type="button" role="menuitemradio" aria-checked={isCurrent(row)} disabled={busy || row.stale} title={`${row.model.name} (${row.providerId})`} onClick={() => choose(row)}><span className={css.modelName}>{row.model.name}</span>{assistant && browsing?.cloud && <small>{engineName(row.model.id)}</small>}{row.stale && <small>{t('stale')}</small>}{browsing?.cloud && <RateBadge group={browsing.metadata} t={t} />}<span className={css.check}>{isCurrent(row) && <Check size={15} />}</span></button>)}
          {pane === 'effort' && reasoning && <>
            <div className={css.effortControl}><input aria-label={t('effort')} type="range" min={0} max={Math.max(0, reasoning.efforts.length - 1)} step={1} value={effortIndex} aria-valuetext={reasoning.efforts[effortIndex]?.name ?? effectiveEffort} disabled={busy || reasoning.efforts.length < 2} onChange={event => setEffortIndex(Number(event.target.value))} onKeyDown={event => { if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation() }} onPointerUp={event => { const level = reasoning.efforts[Number(event.currentTarget.value)]; if (level && state.current) void submit({ ...state.current, reasoningEffort: level.id }) }} onKeyUp={event => { if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) return; const level = reasoning.efforts[Number(event.currentTarget.value)]; if (level && state.current) void submit({ ...state.current, reasoningEffort: level.id }) }} /><output>{reasoning.efforts[effortIndex]?.name ?? t('noEffort')}</output></div>
          </>}
          {(pane === 'model' && models.length === 0 || pane === 'group' && filteredGroups.length === 0) && <p className={css.help}>{t('empty')}</p>}
        </div>
      </>}
      {engine && pane !== 'effort' && pane !== 'gateway' && <p className={css.help}>{t('transfer')}</p>}
      {(state.routable === false || missing) && <p className={css.help}>{t('unavailable')}</p>}
      {state.failures.map((failure: { id: string; name: string; message: string }) => <p key={failure.id} className={css.help}>{failure.name}: {failure.message}</p>)}
      {(error || state.error) && <div className={css.error} role="alert">{error ?? state.error}<button data-choice type="button" onClick={() => retrySelection ? void submit(retrySelection) : void reload()} disabled={busy || loading}>{t('retry')}</button></div>}
      {assistant && openAssistants && (pane === 'root' || error || state.error) && <button data-choice type="button" className={css.row} disabled={busy}
        onClick={() => { close(); openAssistants() }}><span className={css.groupName}>{t('manageGroups')}</span><ChevronRight size={14} /></button>}
      {(loading || busy) && <div role="status" className={css.loading}><LoaderCircle size={15} className={css.spin} />{t('syncing')}</div>}
    </div>, document.body)}
  </div>
}
