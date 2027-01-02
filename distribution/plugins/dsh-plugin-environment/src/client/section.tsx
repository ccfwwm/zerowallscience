import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Check, Copy, Eye, EyeOff, X } from 'lucide-react'
import { createPortal } from 'react-dom'
import type {} from '@zerowall/dsh-plugin-environment/client-helpers'

import type { EnvironmentVariableInfo, EnvironmentSyncStatus } from '../shared/types.js'
import css from './section.module.css'
import { LiteratureSettings } from './LiteratureSettings.js'
import { VariableActionDialog, type VariableAction } from './VariableActionDialog.js'
import type { EnvironmentTranslate } from './locales.js'
import { LocalizedError, messageFromError, renderMessage, type LocalizedMessage } from './messages.js'
import type {} from '@deepseek-ai/dsh-client-locale/client'

interface Props {
  t: EnvironmentTranslate
  environmentRemote: any
  mcpRemote: any
  mineruRemote?: any
  pubmedRemote?: any
  remoteAvailability?: { subscribe(listener: () => void): () => void; snapshot(): number }
  unwrap(value: any): Promise<any>
}

const SCI_MASTER_KEY_URL = 'https://scimaster.bohrium.com/vibe-write/home'
type LoadState = 'loading' | 'ready' | 'unavailable' | 'error'

const noSubscription = () => () => {}
const zeroSnapshot = () => 0

export function EnvironmentSection({ environmentRemote, mcpRemote, mineruRemote, pubmedRemote, remoteAvailability, unwrap, t }: Props) {
  const remoteRevision = useSyncExternalStore(remoteAvailability?.subscribe ?? noSubscription, remoteAvailability?.snapshot ?? zeroSnapshot)
  const [officialSync, setOfficialSync] = useState<EnvironmentSyncStatus>({ state: 'idle', appliedNames: [] })
  const initializedSections = useRef(new Set<string>())
  const [variables, setVariables] = useState<EnvironmentVariableInfo[]>([])
  const [sciConfigured, setSciConfigured] = useState(false)
  const [busy, setBusy] = useState(false)
  const [newName, setNewName] = useState('')
  const [newValue, setNewValue] = useState('')
  const [variableAction, setVariableAction] = useState<VariableAction>()
  const cancelVariableAction = useCallback(() => setVariableAction(undefined), [])
  const [viewingVariable, setViewingVariable] = useState<{ name: string; value: string }>()
  const [variableRevealed, setVariableRevealed] = useState(false)
  const [variableCopied, setVariableCopied] = useState(false)
  const [variableCopyError, setVariableCopyError] = useState(false)
  const variableDialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (viewingVariable === undefined) return
    const previous = document.activeElement as HTMLElement | null
    variableDialog.current?.showModal()
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      setViewingVariable(undefined)
    }
    window.addEventListener('keydown', escape, true)
    return () => { window.removeEventListener('keydown', escape, true); previous?.focus() }
  }, [viewingVariable])
  const [sciKey, setSciKey] = useState('')
  const [error, setError] = useState<LocalizedMessage>('')
  const [status, setStatus] = useState<Record<string, LoadState>>({ account: 'loading', catalog: 'loading', variables: 'loading', image: 'loading', mcp: 'loading', chem: 'loading', rdatalinux: 'loading', mineru: 'loading' })
  const [contextBudget, setContextBudget] = useState(500_000)
  const [mineru, setMineru] = useState<any>({ apiBaseUrl: 'https://mineru.net', mode: 'auto', modelVersion: 'vlm', language: 'ch', tokenConfigured: false, available: false, registeredTools: [] })
  const [mineruToken, setMineruToken] = useState('')
  const [credentialRefresh, setCredentialRefresh] = useState(0)
  const [chemConfigured, setChemConfigured] = useState(false)
  const [chemKey, setChemKey] = useState('')
  const [chemConnection, setChemConnection] = useState<LocalizedMessage>('')
  const [rdatalinuxConfigured, setRdatalinuxConfigured] = useState(false)
  const [rdatalinuxEndpoint, setRdatalinuxEndpoint] = useState('https://rmcp.chengxunkeji.cn/r-platform/mcp')
  const [rdatalinuxAuthorization, setRdatalinuxAuthorization] = useState('')
  const [rdatalinuxConnection, setRdatalinuxConnection] = useState<LocalizedMessage>('')

  useEffect(() => {
    let cancelled = false
    const load = async (key: string, task: () => Promise<void>) => {
      // Availability changes retry unresolved sections without replacing edits
      // in forms whose initial configuration was already loaded.
      if (initializedSections.current.has(key)) return
      try {
        await task()
        if (!cancelled) {
          initializedSections.current.add(key)
          setStatus(current => ({ ...current, [key]: 'ready' }))
        }
      } catch {
        if (!cancelled) setStatus(current => ({ ...current, [key]: 'error' }))
      }
    }
    void load('variables', async () => {
      if (environmentRemote?.listVariables === undefined) throw new LocalizedError('variablesUnavailable')
      const value = await unwrap(environmentRemote.listVariables())
      if (!cancelled) setVariables(Array.isArray(value) ? value : [])
      if (environmentRemote.syncStatus) {
        const sync = await unwrap(environmentRemote.syncStatus())
        if (!cancelled) setOfficialSync(sync)
      }
    })
    void load('contextBudget', async () => {
      if (environmentRemote?.getContextBudget === undefined) return
      const value = await unwrap(environmentRemote.getContextBudget())
      if (!cancelled && Number.isSafeInteger(value) && value >= 32_000 && value <= 1_000_000) setContextBudget(value)
    })
    void load('mcp', async () => {
      if (mcpRemote?.getSciMasterCredentialStatus === undefined) throw new LocalizedError('mcpUnavailable')
      const value = await unwrap(mcpRemote.getSciMasterCredentialStatus()) as any
      if (!cancelled) setSciConfigured(value?.configured === true)
    })
    void load('chem', async () => {
      const value = await unwrap(mcpRemote.getHuagongsheCredentialStatus())
      if (!cancelled) setChemConfigured(value?.configured === true)
    })
    void load('rdatalinux', async () => {
      if (mcpRemote?.getRdatalinuxCredentialStatus === undefined) throw new LocalizedError('mcpUnavailable')
      const value = await unwrap(mcpRemote.getRdatalinuxCredentialStatus()) as any
      if (!cancelled) { setRdatalinuxConfigured(value?.configured === true); setRdatalinuxEndpoint(value?.endpoint ?? 'https://rmcp.chengxunkeji.cn/r-platform/mcp') }
    })
    void load('mineru', async () => {
      if (mineruRemote?.getConfigStatus === undefined) throw new LocalizedError('mineruUnavailable')
      const value = await unwrap(mineruRemote.getConfigStatus())
      if (!cancelled && value) setMineru(value)
    })
    return () => { cancelled = true }
  }, [environmentRemote, mcpRemote, mineruRemote, unwrap, remoteRevision])

  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try { await action() } catch (value) { setError(messageFromError(value)) } finally { setBusy(false) }
  }
  const saveVariable = async () => {
    if (!newName.trim() || !newValue) return
    await run(async () => {
      setVariables(await unwrap(environmentRemote.setVariable(newName, newValue)))
      setNewName('')
      setNewValue('')
      await refreshCredentials()
    })
  }
  const confirmVariableAction = (value?: string) => void run(async () => {
    if (!variableAction) return
    if (variableAction.kind === 'sync') {
      if (environmentRemote?.restoreOfficialDefaults === undefined) throw new LocalizedError('variablesUnavailable')
      setVariables(await unwrap(environmentRemote.restoreOfficialDefaults()))
    } else if (variableAction.kind === 'delete') {
      setVariables(await unwrap(environmentRemote.deleteVariable(variableAction.name)))
    } else {
      setVariables(await unwrap(environmentRemote.setVariable(variableAction.name, value)))
    }
    await refreshCredentials()
    setVariableAction(undefined)
  })
  const editVariable = (name: string) => void run(async () => {
    const value = await unwrap(environmentRemote.readVariable(name))
    setVariableAction({ kind: 'edit', name, value: value ?? '' })
  })
  const refreshCredentials = async () => {
    const loadRemote = async (remote: any, method: string) => {
      try {
        if (typeof remote?.[method] !== 'function') throw new Error('Remote service unavailable')
        return { ok: true as const, value: await unwrap(remote[method]()) }
      } catch { return { ok: false as const } }
    }
    const [sci, chem, rmcp, mineruStatus] = await Promise.all([
      loadRemote(mcpRemote, 'getSciMasterCredentialStatus'),
      loadRemote(mcpRemote, 'getHuagongsheCredentialStatus'),
      loadRemote(mcpRemote, 'getRdatalinuxCredentialStatus'),
      loadRemote(mineruRemote, 'getConfigStatus'),
    ])
    if (sci.ok) setSciConfigured(sci.value?.configured === true)
    if (chem.ok) setChemConfigured(chem.value?.configured === true)
    if (rmcp.ok) {
      setRdatalinuxConfigured(rmcp.value?.configured === true)
      setRdatalinuxEndpoint(rmcp.value?.endpoint ?? 'https://rmcp.chengxunkeji.cn/r-platform/mcp')
    }
    if (mineruStatus.ok) setMineru(mineruStatus.value)
    setStatus(current => ({ ...current,
      mcp: sci.ok ? 'ready' : 'error',
      chem: chem.ok ? 'ready' : 'error',
      rdatalinux: rmcp.ok ? 'ready' : 'error',
      mineru: mineruStatus.ok ? 'ready' : 'error',
    }))
    setCredentialRefresh(value => value + 1)
  }
  const viewVariable = async (name: string) => run(async () => {
    const value = await unwrap(environmentRemote.readVariable(name))
    if (value === undefined) throw new LocalizedError('variablesUnavailable')
    setViewingVariable({ name, value })
    setVariableRevealed(false)
    setVariableCopied(false)
    setVariableCopyError(false)
  })
  const copyVariable = async () => {
    if (viewingVariable === undefined) return
    try {
      setVariableCopyError(false)
      await navigator.clipboard.writeText(viewingVariable.value)
      setVariableCopied(true)
    } catch {
      setVariableCopied(false)
      setVariableCopyError(true)
    }
  }
  const saveSci = async () => {
    if (!sciKey.trim()) return
    await run(async () => {
      await unwrap(mcpRemote.setSciMasterApiKey(sciKey))
      setSciConfigured(true)
      setSciKey('')
    })
  }
  const saveRdatalinux = () => void run(async () => {
    const key = rdatalinuxAuthorization.trim().replace(/^Bearer\s+/iu, '')
    if (!key) throw new LocalizedError('rmcpRequired')
    const value = await unwrap(mcpRemote.setRdatalinuxAuthorization(`Bearer ${key}`)) as any
    setRdatalinuxConfigured(true)
    setRdatalinuxAuthorization('')
    if (value?.runtimeState === 'active') setRdatalinuxConnection({ key: 'connectedTools', params: { count: (value.tools ?? []).length } })
    else setRdatalinuxConnection(value?.runtimeError ? { key: 'testFailed', params: { error: value.runtimeError } } : { key: 'credentialSaved' })
  })
  const saveContextBudget = (value: number) => {
    if (environmentRemote?.setContextBudget === undefined) return
    void run(async () => { await unwrap(environmentRemote.setContextBudget(value)) })
  }
  const saveMineru = async (changes: Record<string, unknown>) => run(async () => { const value = await unwrap(mineruRemote.updateConfig(changes)); setMineru(value) })
  const statusText = (key: string, ready = t('loaded')) => status[key] === 'loading' ? t('loading') : status[key] === 'error' || status[key] === 'unavailable' ? t('unavailable') : ready
  function statusClass(key: string, configured: boolean) {
    if (status[key] === 'error' || status[key] === 'unavailable') return css.statusBad
    if (status[key] === 'loading' || !configured) return css.status
    return css.statusGood
  }
  const configuredVariables = variables.filter(variable => variable.configured).length

  return <section className={css.root}>
    <header className={css.header}>
      <h2>{t('title')}</h2>
    </header>
    {error ? <p className={css.error} role="alert">{renderMessage(error, t)}</p> : null}
    <div className={css.grid}>
      <details className={css.card} open>
        <summary className={css.cardSummary}>
          <div className={css.cardHeader}><h3>{t('contextBudgetTitle')}</h3><output className={css.budgetValue}>{Math.round(contextBudget / 1000)}k</output></div>
        </summary>
        <label className={css.field}><input className={css.budgetSlider} type="range" min={32_000} max={1_000_000} step={4_000} value={contextBudget} disabled={busy || environmentRemote?.setContextBudget === undefined} aria-label={t('contextBudgetTitle')} aria-valuetext={`${Math.round(contextBudget / 1000)}k tokens`} onChange={event => setContextBudget(Number(event.target.value))} onPointerUp={event => saveContextBudget(Number(event.currentTarget.value))} onKeyUp={event => saveContextBudget(Number(event.currentTarget.value))} /><small>{t('contextBudgetDescription')}</small></label>
      </details>
      <h3 className={css.groupTitle}>{t('servicesGroup')}</h3>
      <details className={css.card}>
        <summary className={css.cardSummary}><div className={css.cardHeader}><div><h3>{t('rmcpTitle')}</h3><p>{t('rmcpDescription')}</p></div><span className={statusClass('rdatalinux', rdatalinuxConfigured)}>{statusText('rdatalinux', rdatalinuxConfigured ? t('configured') : t('missingFailed'))}</span></div></summary>
        <label className={css.field}><span>{t('endpointLabel')}</span><input className={css.control} value={rdatalinuxEndpoint} readOnly /></label>
        <div className={css.keyRow}><input className={css.control} type="password" aria-label={t('enterMcpKey')} placeholder={t('enterMcpKey')} value={rdatalinuxAuthorization} onChange={event => setRdatalinuxAuthorization(event.target.value)} autoComplete="off" /><button className={css.primaryButton} type="button" disabled={busy || !rdatalinuxAuthorization.trim() || !mcpRemote?.setRdatalinuxAuthorization} onClick={saveRdatalinux}>{t('saveKey')}</button><button className={css.secondaryButton} type="button" disabled={busy || !rdatalinuxConfigured || !mcpRemote?.clearRdatalinuxAuthorization} onClick={() => void run(async () => { await unwrap(mcpRemote.clearRdatalinuxAuthorization()); await refreshCredentials(); setRdatalinuxConnection('') })}>{t('clear')}</button><button className={css.secondaryButton} type="button" disabled={busy || !mcpRemote?.list} onClick={() => void run(async () => { const rows = await unwrap(mcpRemote.list()); const record = rows.find((row: any) => row.serverName === 'zerowallrmcp'); if (!record) throw new LocalizedError('rmcpMissing'); const value = await unwrap(mcpRemote.reload(record.id)); if (value.runtimeState !== 'active') throw new Error(value.runtimeError || t('rmcpUnavailable')); setRdatalinuxConnection({ key: 'connectedTools', params: { count: (value.tools ?? []).length } }) })}>{t('testConnection')}</button></div>
        {rdatalinuxConnection ? <p className={css.muted} role="status">{renderMessage(rdatalinuxConnection, t)}</p> : null}
      </details>

      <LiteratureSettings remote={pubmedRemote} unwrap={unwrap} t={t} refreshToken={credentialRefresh + remoteRevision} />

      <details className={css.card}>
        <summary className={css.cardSummary}><div className={css.cardHeader}><div><h3>{t('mineruTitle')}</h3><p>{t('mineruDescription')}</p></div><span className={statusClass('mineru', mineru.available && (mineru.api === 'agent' || mineru.tokenConfigured))}>{statusText('mineru', mineru.api === 'agent' ? t('agentParsing') : mineru.tokenConfigured ? t('tokenConfigured') : t('missingFailed'))}</span></div></summary>
        <div className={css.keyRow}><input className={css.control} type="password" aria-label={t('enterMineruToken')} placeholder={t('enterMineruToken')} value={mineruToken} onChange={event => setMineruToken(event.target.value)} autoComplete="off" /><button className={css.primaryButton} type="button" disabled={busy || !mineruToken.trim() || mineruRemote?.setToken === undefined} onClick={() => void run(async () => { const value = await unwrap(mineruRemote.setToken(mineruToken)); setMineru(value); setMineruToken('') })}>{t('saveToken')}</button><button className={css.secondaryButton} type="button" disabled={busy || !mineru.tokenConfigured || mineruRemote?.clearToken === undefined} onClick={() => void run(async () => setMineru(await unwrap(mineruRemote.clearToken()))) }>{t('clear')}</button></div>
        <div className={css.formGrid}>
          <label className={css.field}><span>{t('apiBaseLabel')}</span><input className={css.control} value={mineru.apiBaseUrl ?? ''} onChange={event => setMineru((current: any) => ({ ...current, apiBaseUrl: event.target.value }))} onBlur={() => void saveMineru({ apiBaseUrl: mineru.apiBaseUrl })} /></label>
          <label className={css.field}><span>{t('parsingMode')}</span><select className={css.control} value={mineru.mode ?? 'auto'} onChange={event => void saveMineru({ mode: event.target.value })}><option value="auto">{t('auto')}</option><option value="precision">Precision</option><option value="agent">Agent</option></select></label>
          <label className={css.field}><span>{t('modelVersion')}</span><select className={css.control} value={mineru.modelVersion ?? 'vlm'} onChange={event => void saveMineru({ modelVersion: event.target.value })}><option value="vlm">vlm</option><option value="pipeline">pipeline</option><option value="MinerU-HTML">MinerU-HTML</option></select></label>
          <label className={css.field}><span>{t('languagePack')}</span><input className={css.control} value={mineru.language ?? 'ch'} onChange={event => setMineru((current: any) => ({ ...current, language: event.target.value }))} onBlur={() => void saveMineru({ language: mineru.language })} /></label>
          <label className={css.checkboxField}><input type="checkbox" checked={mineru.enableTable !== false} disabled={busy} onChange={event => void saveMineru({ enableTable: event.target.checked })} /><span>{t('extractTables')}</span></label>
          <label className={css.checkboxField}><input type="checkbox" checked={mineru.enableFormula !== false} disabled={busy} onChange={event => void saveMineru({ enableFormula: event.target.checked })} /><span>{t('extractFormulas')}</span></label>
          <label className={css.checkboxField}><input type="checkbox" checked={mineru.isOcr === true} disabled={busy} onChange={event => void saveMineru({ isOcr: event.target.checked })} /><span>{t('enableOcr')}</span></label>
          <label className={css.field}><span>{t('timeout')}</span><input className={css.control} type="number" min={10000} max={3600000} step={1000} value={mineru.timeoutMs ?? 600000} onChange={event => setMineru((current: any) => ({ ...current, timeoutMs: Number(event.target.value) }))} onBlur={() => void saveMineru({ timeoutMs: mineru.timeoutMs })} /></label>
          <label className={css.field}><span>{t('pollInterval')}</span><input className={css.control} type="number" min={500} max={60000} step={100} value={mineru.pollIntervalMs ?? 3000} onChange={event => setMineru((current: any) => ({ ...current, pollIntervalMs: Number(event.target.value) }))} onBlur={() => void saveMineru({ pollIntervalMs: mineru.pollIntervalMs })} /></label>
          <label className={css.field}><span>{t('dailyLimit')}</span><input className={css.control} type="number" min={1} max={5000} value={mineru.dailyLimit ?? 5000} onChange={event => setMineru((current: any) => ({ ...current, dailyLimit: Number(event.target.value) }))} onBlur={() => void saveMineru({ dailyLimit: mineru.dailyLimit })} /></label>
        </div>
        <div className={`${css.keyRow} ${css.mineruActionsRow}`}><button className={css.secondaryButton} type="button" disabled={busy || mineruRemote?.testConnection === undefined} onClick={() => void run(async () => { await unwrap(mineruRemote.testConnection()) })}>{t('testConnection')}</button><a className={css.helpLink} href="https://mineru.net/apiManage/token" target="_blank" rel="noreferrer">{t('getMineruToken')}</a></div>
      </details>

      <details className={css.card}>
        <summary className={css.cardSummary}><div className={css.cardHeader}><div><h3>SciMaster</h3><p>{t('sciDescription')}</p></div><span className={statusClass('mcp', sciConfigured)}>{statusText('mcp', sciConfigured ? t('configured') : t('missingFailed'))}</span></div></summary>
        <div className={css.keyRow}><input className={css.control} type="password" aria-label={t('enterSciKey')} placeholder={t('enterSciKey')} value={sciKey} onChange={event => setSciKey(event.target.value)} autoComplete="off" /><button className={css.primaryButton} type="button" disabled={busy || !sciKey.trim() || mcpRemote?.setSciMasterApiKey === undefined} onClick={() => void saveSci()}>{t('saveKey')}</button><button className={css.secondaryButton} type="button" disabled={busy || !sciConfigured || mcpRemote?.clearSciMasterApiKey === undefined} onClick={() => void run(async () => { await unwrap(mcpRemote.clearSciMasterApiKey()); await refreshCredentials() })}>{t('clear')}</button></div>
        <a className={css.helpLink} href={SCI_MASTER_KEY_URL} target="_blank" rel="noreferrer">{t('getSciKey')}</a>
      </details>

      <details className={css.card}>
        <summary className={css.cardSummary}><div className={css.cardHeader}><div><h3>{t('chemTitle')}</h3><p>{t('chemDescription')}</p></div><span className={statusClass('chem', chemConfigured)}>{statusText('chem', chemConfigured ? t('tokenConfigured') : t('missingFailed'))}</span></div></summary>
        <div className={css.keyRow}>
          <input className={css.control} aria-label={t('chemToken')} type="password" placeholder={t('enterChemToken')} value={chemKey} onChange={event => setChemKey(event.target.value)} autoComplete="off" />
          <button className={css.primaryButton} type="button" disabled={busy || !chemKey.trim() || !mcpRemote?.setHuagongsheApiKey} onClick={() => void run(async () => { const value = await unwrap(mcpRemote.setHuagongsheApiKey(chemKey)); setChemConfigured(true); setChemKey(''); setChemConnection({ key: value.runtimeState === 'active' ? 'connected' : 'tokenSaved' }) })}>{t('saveToken')}</button>
          <button className={css.secondaryButton} type="button" disabled={busy || !chemConfigured} onClick={() => void run(async () => { await unwrap(mcpRemote.clearHuagongsheApiKey()); await refreshCredentials(); setChemConnection('') })}>{t('clear')}</button>
          <button className={css.secondaryButton} type="button" disabled={busy || !mcpRemote?.list} onClick={() => void run(async () => { const rows = await unwrap(mcpRemote.list()); const record = rows.find((row: any) => row.serverName === 'huagongshe'); if (!record) throw new LocalizedError('chemMissing'); const value = await unwrap(mcpRemote.reload(record.id)); if (value.runtimeState !== 'active') throw new Error(value.runtimeError || t('chemUnavailable')); setChemConnection({ key: 'connectedTools', params: { count: value.tools.length } }) })}>{t('testConnection')}</button>
        </div>
        <a className={css.helpLink} href="https://huagongshe.com/mcp-guide" target="_blank" rel="noreferrer">{t('getChemToken')}</a>
        {chemConnection ? <p className={css.muted} role="status">{renderMessage(chemConnection, t)}</p> : null}
      </details>

      <h3 className={css.groupTitle}>{t('variablesGroup')}</h3>
      <details className={css.card}>
        <summary className={css.cardSummary}><div className={css.cardHeader}><div><h3>{t('variablesTitle')}</h3><p>{t('variablesDescription')}</p></div><span className={statusClass('variables', variables.length > 0 && configuredVariables === variables.length)}>{statusText('variables', t('configuredCount', { configured: configuredVariables, total: variables.length }))}</span></div></summary>
        <p className={css.muted}>{t('securityNote')}</p>
        <p role="status" className={css.muted}>{t(officialSync.state === 'failed' ? 'officialSyncFailed' : officialSync.state === 'synced' ? 'officialSyncReady' : officialSync.state === 'idle' ? 'officialSyncIdle' : 'officialSyncPending', { version: officialSync.version ?? '' })}</p>
        <button className={css.secondaryButton} type="button" disabled={busy || !environmentRemote?.syncOfficialDefaults} onClick={() => void run(async () => {
          setVariables(await unwrap(environmentRemote.syncOfficialDefaults()))
          setOfficialSync(await unwrap(environmentRemote.syncStatus()))
          setCredentialRefresh(current => current + 1)
        })}>{t('retryOfficialSync')}</button>
        <div className={css.variableList}>{variables.length === 0 ? <span className={css.muted}>{status.variables === 'error' ? t('unavailable') : t('noVariables')}</span> : variables.map(variable => <div className={css.variableRow} key={variable.name}><code>{variable.name}</code><span className={variable.configured ? css.variableConfigured : undefined}>{variable.source === 'official' ? t('officialSource') : variable.source === 'environment' ? t('environmentSource') : variable.source === 'user' ? t('userSource') : variable.configured ? t('configured') : t('notConfigured')}</span><div className={css.variableActions}>{variable.configured && <button className={css.textButton} type="button" disabled={busy} onClick={() => void viewVariable(variable.name)}>{t('viewVariable')}</button>}<button className={css.textButton} type="button" disabled={busy} onClick={() => editVariable(variable.name)}>{t('editVariable')}</button><button className={css.textButton} type="button" disabled={busy} onClick={() => setVariableAction({ kind: 'delete', name: variable.name })}>{t('delete')}</button></div></div>)}</div>
        <div className={css.variableForm}><input className={css.control} aria-label={t('variableName')} placeholder={t('variableName')} value={newName} onChange={event => setNewName(event.target.value)} /><input className={css.control} type="password" aria-label={t('newVariableValue')} placeholder={t('variableValue')} value={newValue} onChange={event => setNewValue(event.target.value)} autoComplete="off" /><button className={css.primaryButton} type="button" disabled={busy || !newName.trim() || !newValue.trim()} onClick={() => void saveVariable()}>{t('addVariable')}</button><button className={css.secondaryButton} type="button" disabled={busy || environmentRemote?.restoreOfficialDefaults === undefined} onClick={() => setVariableAction({ kind: 'sync' })}>{t('syncOfficialDefaults')}</button></div>
      </details>
    </div>
    {variableAction && <VariableActionDialog action={variableAction} busy={busy} error={renderMessage(error, t)} t={t} cancel={cancelVariableAction} confirm={confirmVariableAction} />}
    {viewingVariable !== undefined && createPortal(<dialog ref={variableDialog} className={css.variableDialog} aria-labelledby="environment-variable-title" onCancel={() => setViewingVariable(undefined)} onClick={event => { if (event.target === event.currentTarget) setViewingVariable(undefined) }}>
      <header className={css.variableDialogHeader}><div><span className={css.eyebrow}>{t('variablesTitle')}</span><h3 id="environment-variable-title">{viewingVariable.name}</h3></div><button className={css.iconButton} type="button" aria-label={t('close')} onClick={() => setViewingVariable(undefined)}><X size={17} /></button></header>
      <div className={css.variableValueBox}><input readOnly aria-label={t('variableValue')} type={variableRevealed ? 'text' : 'password'} value={viewingVariable.value} autoComplete="off" /><button className={css.iconButton} type="button" aria-label={t(variableRevealed ? 'hideValue' : 'showValue')} onClick={() => setVariableRevealed(value => !value)}>{variableRevealed ? <EyeOff size={16} /> : <Eye size={16} />}</button></div>
      {variableCopyError && <p className={css.error} role="alert">{t('copyFailed')}</p>}
      <footer className={css.variableDialogFooter}><span role="status">{variableCopied ? <><Check size={14} />{t('copied')}</> : t('valuePrivacy')}</span><button className={css.primaryButton} type="button" onClick={() => void copyVariable()}><Copy size={14} />{t('copyValue')}</button></footer>
    </dialog>, document.body)}
  </section>
}
