import type { McpEnvironmentStatus } from '@zerowall/dsh-plugin-python/client-api'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Cable, Download, Plus, RefreshCw, RotateCw, Save, ServerCog, Trash2, Upload, X, PackageSearch } from 'lucide-react'
import type { SidebarFooterActionOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { PropsLocale, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  ENVIRONMENT_TARGET,
  HTTP_HEADER_TARGET,
  formatLines,
  formatReferences,
  parseLines,
  parseReferences,
} from './mcp-form.js'
import { NS } from '@zerowall/dsh-plugin-environment/client-helpers'
import css from './McpConnectionsButton.module.css'
import { isBuiltInMcpConnection } from '../shared/connections.js'
import { observeEmbeddedPanelSize } from './embedded-panel.js'

type McpTransport = 'stdio' | 'streamable-http'
type McpRuntimeState = 'idle' | 'disabled' | 'starting' | 'waiting-for-credentials' | 'discovering-tools' | 'blocked' | 'active' | 'active-with-zero-tools' | 'error'

interface ReconnectPolicy {
  enabled: boolean
  initialDelayMs: number
  maxDelayMs: number
  maxAttempts: number
}

export interface McpServerView {
  id: string
  name: string
  serverName: string
  transport: McpTransport
  enabled: boolean
  command: string
  args: string[]
  cwd: string
  envRefs: Record<string, string>
  url: string
  headerRefs: Record<string, string>
  toolCallTimeoutMs: number
  failOnStartupError: boolean
  reconnect: ReconnectPolicy
  runtimeState: McpRuntimeState
  runtimeError: string
  missingEnvironmentVariables: string[]
  tools: string[]
  toolDetails?: McpToolDetailView[]
  toolDiscoveryState: 'unknown' | 'pending' | 'complete' | 'failed'
  toolDiscoveryStartedAt?: string
  toolDiscoveryCompletedAt?: string
  lastSuccessfulToolCount?: number
  lastDiscoveryError?: string
  createdAt: string
  updatedAt: string
}

export interface McpToolDetailView {
  name: string
  description: string
  inputSchema?: Record<string, unknown>
  schemaTruncated?: boolean
}

export interface McpServerInput {
  name: string
  serverName: string
  transport: McpTransport
  enabled: boolean
  command: string
  args: string[]
  cwd: string
  envRefs: Record<string, string>
  url: string
  headerRefs: Record<string, string>
  toolCallTimeoutMs: number
  failOnStartupError: boolean
  reconnect: ReconnectPolicy
}

export interface McpActions {
  getEnvironmentStatus(): Promise<McpEnvironmentStatus>
  retryEnvironment(): Promise<McpEnvironmentStatus>
  checkEnvironment(): Promise<McpEnvironmentStatus>
  updateEnvironment(): Promise<McpEnvironmentStatus>
  selectEnvironment(): Promise<McpEnvironmentStatus>
  listMcpServers: () => Promise<McpServerView[]>
  createMcpServer: (input: McpServerInput) => Promise<McpServerView>
  updateMcpServer: (id: string, input: Partial<McpServerInput>) => Promise<McpServerView>
  removeMcpServer: (id: string) => Promise<void>
  reloadMcpServer: (id: string) => Promise<McpServerView>
  getSciMasterCredentialStatus: () => Promise<{ configured: boolean }>
  setSciMasterApiKey: (apiKey: string) => Promise<McpServerView | undefined>
  clearSciMasterApiKey: () => Promise<McpServerView | undefined>
  getRdatalinuxCredentialStatus: () => Promise<{ configured: boolean; endpoint: string }>
  setRdatalinuxAuthorization: (value: string) => Promise<McpServerView | undefined>
  clearRdatalinuxAuthorization: () => Promise<McpServerView | undefined>
}

interface Draft {
  name: string
  serverName: string
  transport: McpTransport
  enabled: boolean
  command: string
  args: string
  cwd: string
  envRefs: string
  url: string
  headerRefs: string
  toolCallTimeoutMs: string
  failOnStartupError: boolean
  reconnectEnabled: boolean
  reconnectInitialDelayMs: string
  reconnectMaxDelayMs: string
  reconnectMaxAttempts: string
}

type Props = Partial<SidebarFooterActionOwnerProps> & McpActions & PropsLocale<typeof NS> & { embedded?: boolean }

const NEW_SERVER = '__new__'

/** Settings owns visibility and closing; never expose the standalone launcher. */
export function McpSettingsTab(props: Props) {
  return <McpConnectionsButton {...props} embedded />
}

export function McpConnectionsButton(props: Props) {
  const { wide = false, embedded = false, listMcpServers, createMcpServer, updateMcpServer, removeMcpServer, reloadMcpServer, getSciMasterCredentialStatus, setSciMasterApiKey, clearSciMasterApiKey, getRdatalinuxCredentialStatus, setRdatalinuxAuthorization, clearRdatalinuxAuthorization } = props
  const [open, setOpen] = useState(embedded)
  const panelRef = useRef<HTMLElement>(null)
  const [servers, setServers] = useState<McpServerView[]>([])
  const [selectedId, setSelectedId] = useState(NEW_SERVER)
  const [draft, setDraft] = useState<Draft>(() => emptyDraft())
  const [deleteTarget, setDeleteTarget] = useState<McpServerView>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [toolQuery, setToolQuery] = useState('')
  const [environment, setEnvironment] = useState<{ phase: string; environmentVersion?: string; contentRevision?: number; currentSlot?: 'a' | 'b' | 'manual'; updated?: boolean; rollbackAvailable?: boolean; version?: string; progress?: number; message?: string; onlineEnvironmentVersion?: string; onlineContentRevision?: number; updateAvailable?: boolean; lastUpdateError?: string; python?: { ready: boolean; version?: string; sitePackages?: string; message?: string } }>()
  const [pythonBusy, setPythonBusy] = useState(false)
  const [sciMasterConfigured, setSciMasterConfigured] = useState(false)
  const [sciMasterKey, setSciMasterKey] = useState('')
  const [sciMasterBusy, setSciMasterBusy] = useState(false)
  const [rdatalinuxConfigured, setRdatalinuxConfigured] = useState(false)
  const [rdatalinuxAuthorization, setRdatalinuxAuthorizationValue] = useState('')
  const [rdatalinuxBusy, setRdatalinuxBusy] = useState(false)
  const importInput = useRef<HTMLInputElement>(null)
  const refreshVersion = useRef(0)
  const selectedIdRef = useRef(selectedId)
  selectedIdRef.current = selectedId

  // Keep the list, selection and editor snapshot in lockstep. Refreshes can
  // arrive after a user click (for example while a server is starting); a
  // single helper prevents the right pane from briefly showing another
  // connection's draft.
  const applySelection = useCallback((next: McpServerView[], id: string) => {
    const current = next.find(server => server.id === id)
    const first = next[0]
    const target = current ?? (id !== NEW_SERVER ? first : undefined)
    setServers(next)
    if (target !== undefined) {
      setSelectedId(target.id)
      setDraft(draftFromServer(target))
    } else {
      setSelectedId(NEW_SERVER)
      setDraft(emptyDraft())
    }
  }, [])

  const selected = useMemo(() => servers.find(server => server.id === selectedId), [servers, selectedId])
  const visibleToolDetails = useMemo(() => {
    // Older Hosts only return tools: string[]. Synthesize bounded display
    // records for those consumers so every discovered tool remains visible
    // and clearly reports the missing schema contract.
    const details: McpToolDetailView[] = selected?.tools.map(name => selected.toolDetails?.find(tool => tool.name === name) ?? { name, description: '' }) ?? []
    const needle = toolQuery.trim().toLocaleLowerCase()
    return needle === '' ? details : details.filter(tool => `${tool.name} ${tool.description} ${JSON.stringify(tool.inputSchema ?? {})}`.toLocaleLowerCase().includes(needle))
  }, [selected, toolQuery])
  const managedConnection = selected !== undefined && isBuiltInMcpConnection(selected.serverName)
  const hasStartingServer = servers.some(server => server.runtimeState === 'starting')

  useLayoutEffect(() => {
    if (embedded && panelRef.current) return observeEmbeddedPanelSize(panelRef.current)
  }, [embedded])

  const refresh = useCallback(async (preferredId?: string) => {
    const version = ++refreshVersion.current
    setError(undefined)
    try {
      const next = await listMcpServers()
      if (version !== refreshVersion.current) return
      const id = preferredId ?? selectedIdRef.current
      applySelection(next, id)
    } catch (reason) {
      if (version === refreshVersion.current) setError(message(reason))
    }
  }, [applySelection, listMcpServers])

  useEffect(() => {
    if (!open) return
    void refresh()
    let live = true
    let reading = false
    const readStatus = async () => {
      if (reading) return
      reading = true
      try { const status = await props.getEnvironmentStatus(); if (live) setEnvironment(status) }
      catch (reason) { if (live) setError(message(reason)) }
      finally { reading = false }
    }
    void readStatus()
    const timer = setInterval(() => void readStatus(), 3000)
    void getSciMasterCredentialStatus().then(status => { if (live) setSciMasterConfigured(status.configured) }).catch(reason => { if (live) setError(message(reason)) })
    void getRdatalinuxCredentialStatus().then(status => { if (live) setRdatalinuxConfigured(status.configured) }).catch(reason => { if (live) setError(message(reason)) })
    return () => { live = false; clearInterval(timer) }
  }, [getSciMasterCredentialStatus, getRdatalinuxCredentialStatus, open, refresh, props.getEnvironmentStatus])

  const saveRdatalinuxAuthorization = async () => {
    if (rdatalinuxAuthorization.trim() === '') return
    setRdatalinuxBusy(true); setError(undefined)
    try { await setRdatalinuxAuthorization(rdatalinuxAuthorization); setRdatalinuxAuthorizationValue(''); setRdatalinuxConfigured(true); await refresh() }
    catch (reason) { setError(message(reason)) }
    finally { setRdatalinuxBusy(false) }
  }

  const clearRdatalinux = async () => {
    setRdatalinuxBusy(true); setError(undefined)
    try { await clearRdatalinuxAuthorization(); setRdatalinuxConfigured(false); await refresh() }
    catch (reason) { setError(message(reason)) }
    finally { setRdatalinuxBusy(false) }
  }

  useEffect(() => {
    if (!open || (!hasStartingServer && servers.length > 0)) return
    // During the first remote handshake the list may briefly be unavailable;
    // converge in the background so the tab does not stay on “new connection”
    // or appear empty after the rest of Settings has already mounted.
    const timer = window.setInterval(() => { void refresh() }, 30 * 60_000)
    return () => window.clearInterval(timer)
  }, [hasStartingServer, open, refresh, servers.length])

  const saveSciMasterKey = async () => {
    if (sciMasterKey.trim() === '') return
    setSciMasterBusy(true)
    setError(undefined)
    try {
      await setSciMasterApiKey(sciMasterKey)
      setSciMasterKey('')
      setSciMasterConfigured(true)
      await refresh()
    } catch (reason) {
      setError(message(reason))
    } finally {
      setSciMasterBusy(false)
    }
  }

  const clearSciMaster = async () => {
    setSciMasterBusy(true)
    setError(undefined)
    try {
      await clearSciMasterApiKey()
      setSciMasterConfigured(false)
      await refresh()
    } catch (reason) {
      setError(message(reason))
    } finally {
      setSciMasterBusy(false)
    }
  }

  const retryEnvironment = async () => {
    const next = await props.retryEnvironment()
    if (next !== undefined) setEnvironment(next)
    await refresh()
  }

  const checkEnvironment = async () => {
    const next = await props.checkEnvironment()
    if (next !== undefined) setEnvironment(next)
  }

  const updateEnvironment = async () => {
    setPythonBusy(true)
    try { const next = await props.updateEnvironment(); if (next !== undefined) setEnvironment(next); await refresh() }
    catch (reason) { setError(message(reason)) }
    finally { setPythonBusy(false) }
  }

  const selectEnvironment = async () => {
    const next = await props.selectEnvironment()
    if (next !== undefined) setEnvironment(next)
    await refresh()
  }

  useEffect(() => {
    if (!open || (embedded && deleteTarget === undefined)) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (deleteTarget !== undefined) setDeleteTarget(undefined)
      else setOpen(false)
    }
    window.addEventListener('keydown', closeOnEscape, true)
    return () => window.removeEventListener('keydown', closeOnEscape, true)
  }, [deleteTarget, embedded, open])

  const choose = (server: McpServerView) => {
    applySelection(servers, server.id)
    setError(undefined)
  }

  const chooseNew = () => {
    applySelection(servers, NEW_SERVER)
    setError(undefined)
  }

  const save = async () => {
    setBusy(true)
    setError(undefined)
    try {
      const input = inputFromDraft(draft, props.t)
      const saved = selectedId === NEW_SERVER
        ? await createMcpServer(input)
        : await updateMcpServer(selectedId, managedConnection ? { enabled: input.enabled, toolCallTimeoutMs: input.toolCallTimeoutMs, reconnect: input.reconnect, failOnStartupError: input.failOnStartupError, ...(selected?.serverName === 'zerowallrmcp' ? { envRefs: input.envRefs } : {}) } : input)
      await refresh(saved.id)
    } catch (reason) {
      setError(message(reason))
    } finally {
      setBusy(false)
    }
  }

  const reload = async () => {
    if (selected === undefined) return
    setBusy(true)
    setError(undefined)
    try {
      const reloaded = await reloadMcpServer(selected.id)
      await refresh(reloaded.id)
    } catch (reason) {
      setError(message(reason))
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (deleteTarget === undefined || isBuiltInMcpConnection(deleteTarget.serverName)) return
    setBusy(true)
    setError(undefined)
    try {
      await removeMcpServer(deleteTarget.id)
      setDeleteTarget(undefined)
      setSelectedId(NEW_SERVER)
      await refresh(NEW_SERVER)
    } catch (reason) {
      setError(message(reason))
      setDeleteTarget(undefined)
    } finally {
      setBusy(false)
    }
  }

  const exportJson = () => {
    const blob = new Blob([serializeMcpServers(servers)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = 'zerowall-mcp-connections.json'
    anchor.click()
    URL.revokeObjectURL(url)
  }

  const importJson = async (file: File | undefined) => {
    if (file === undefined) return
    setBusy(true)
    setError(undefined)
    try {
      const imported = parseMcpServers(await file.text())
      for (const input of imported) {
        const existing = servers.find(server => server.serverName === input.serverName)
        if (existing === undefined) await createMcpServer(input)
        else await updateMcpServer(existing.id, input)
      }
      await refresh()
    } catch (reason) {
      setError(message(reason))
    } finally {
      setBusy(false)
      if (importInput.current) importInput.current.value = ''
    }
  }

  const manager = <>
    <section ref={panelRef} className={embedded ? css.embeddedPanel : css.panel} {...embedded ? {} : { role: 'dialog', 'aria-modal': true }} aria-labelledby="zerowall-mcp-title">
      <header className={css.header}>
        <div><p>ZeroWall Science</p><h2 id="zerowall-mcp-title">{props.t('mcp.title')}</h2></div>
        <div className={css.headerActions}>
          <input ref={importInput} className={css.hiddenInput} type="file" accept="application/json,.json" onChange={event => void importJson(event.target.files?.[0])} />
          <button className={css.actionButton} type="button" onClick={() => importInput.current?.click()} disabled={busy} title={props.t('mcp.import')}><Upload size={15} />{props.t('mcp.import')}</button>
          <button className={css.actionButton} type="button" onClick={exportJson} disabled={busy || servers.length === 0} title={props.t('mcp.export')}><Download size={15} />{props.t('mcp.export')}</button>
          <button className={css.iconButton} type="button" onClick={() => void refresh()} disabled={busy} title={props.t('common.refresh')} aria-label={props.t('mcp.refreshConnections')}><RefreshCw size={17} /></button>
          {!embedded && <button className={css.iconButton} type="button" onClick={() => setOpen(false)} title={props.t('common.close')} aria-label={props.t('common.close')}><X size={18} /></button>}
        </div>
      </header>
      <div className={css.workspace}>
        <label className={css.serverPicker}><span>{props.t('mcp.title')}</span><select aria-label={props.t('mcp.title')} value={selectedId ?? NEW_SERVER} onChange={event => {
          if (event.target.value === NEW_SERVER) chooseNew()
          else { const server = servers.find(item => item.id === event.target.value); if (server) choose(server) }
        }}>
          <option value={NEW_SERVER}>{props.t('mcp.new')}</option>
          {servers.map(server => <option key={server.id} value={server.id}>{server.name}</option>)}
        </select></label>
        <aside className={css.sidebar}>
          <button className={`${css.serverRow} ${selectedId === NEW_SERVER ? css.selected : ''}`} type="button" onClick={chooseNew}>
            <span className={css.serverIcon}><Plus size={16} /></span><span><strong>{props.t('mcp.new')}</strong><small>{props.t('mcp.transportHint')}</small></span>
          </button>
          {servers.map(server => <button className={`${css.serverRow} ${selectedId === server.id ? css.selected : ''}`} type="button" key={server.id} onClick={() => choose(server)}>
            <span className={css.serverIcon}><ServerCog size={16} /></span>
            <span><strong>{server.name}</strong><small>{server.serverName}</small></span>
            <span className={`${css.statusDot} ${css[server.runtimeState]}`} title={statusText(server.runtimeState, props.t)} aria-label={statusText(server.runtimeState, props.t)} />
          </button>)}
          {servers.length === 0 && <div className={css.emptyState}><Cable size={22} /><strong>{props.t('mcp.emptyTitle')}</strong><span>{props.t('mcp.emptyDescription')}</span></div>}
        </aside>
        <main className={css.editor}>
          <div className={css.editorHeading}>
            <div><h3>{selected === undefined ? props.t('mcp.newTitle') : selected.name}</h3>{selected !== undefined && <p>{statusText(selected.runtimeState, props.t)}</p>}</div>
            <div className={css.editorActions}>
              {selected !== undefined && <button className={css.iconButton} type="button" onClick={() => void reload()} disabled={busy || !selected.enabled} title={props.t('mcp.reload')} aria-label={props.t('mcp.reload')}><RotateCw size={17} /></button>}
              {selected !== undefined && !managedConnection && <button className={`${css.iconButton} ${css.dangerIcon}`} type="button" onClick={() => setDeleteTarget(selected)} disabled={busy} title={props.t('common.delete')} aria-label={props.t('mcp.deleteConnection')}><Trash2 size={17} /></button>}
            </div>
          </div>
          <div className={css.editorBody}>
          {selected?.runtimeError && <p className={css.error} role="alert">{selected.runtimeError}</p>}
          {(selected?.missingEnvironmentVariables.length ?? 0) > 0 && <p className={css.warning}>{props.t('mcp.missing', { names: selected?.missingEnvironmentVariables.join(', ') ?? '' })}</p>}
          {error && <p className={css.error} role="alert">{error}</p>}
          {managedConnection && <p className={css.warning}>{props.t('mcp.managedHelp')}</p>}
          {selected !== undefined && <section className={css.toolsCard} aria-label={props.t('mcp.availableTools')}>
            <div className={css.toolsHeading}><strong>{props.t('mcp.availableTools')}</strong><span>{selected.tools.length}</span></div>
            {selected.tools.length === 0
              ? <p>{selected.runtimeState === 'active-with-zero-tools' ? '已连接，但远端返回 0 个工具。' : selected.runtimeState === 'waiting-for-credentials' ? '等待 zerowallrmcp Authorization 凭据。' : selected.runtimeState === 'discovering-tools' || selected.runtimeState === 'starting' ? '正在发现远端工具…' : selected.runtimeState === 'active' ? props.t('mcp.noTools') : props.t('mcp.toolsUnavailable')}</p>
              : <>
                <label className={css.toolSearch}><span aria-hidden="true">⌕</span><input value={toolQuery} onChange={event => setToolQuery(event.target.value)} placeholder={props.t('mcp.searchTools')} aria-label={props.t('mcp.searchTools')} /></label>
                {visibleToolDetails.length === 0
                  ? <p>{props.t('mcp.noToolMatches')}</p>
                  : <div className={css.toolDetails}>{visibleToolDetails.map(tool => <ToolDetailCard key={tool.name} tool={tool} t={props.t} />)}</div>}
              </>}
          </section>}
          {false && selected?.serverName === 'zerowall_managed_scimaster' && <section className={css.sciMasterCard} aria-label={props.t('mcp.sciMasterSettings')}>
            <div className={css.sciMasterHeading}><strong>{props.t('mcp.sciMasterApiKey')}</strong><span className={sciMasterConfigured ? css.configured : css.missing}>{sciMasterConfigured ? props.t('mcp.sciMasterConfigured') : props.t('mcp.sciMasterMissing')}</span></div>
            <p className={css.sciMasterHelp}>{props.t('mcp.sciMasterApiKeyHelp')}</p>
            <div className={css.sciMasterActions}>
              <input type="password" value={sciMasterKey} onChange={event => setSciMasterKey(event.target.value)} placeholder={props.t('mcp.sciMasterApiKeyPlaceholder')} autoComplete="off" />
              <button type="button" className={css.saveButton} onClick={() => void saveSciMasterKey()} disabled={sciMasterBusy || sciMasterKey.trim() === ''}>{props.t('mcp.sciMasterSave')}</button>
              {sciMasterConfigured && <button type="button" onClick={() => void clearSciMaster()} disabled={sciMasterBusy}>{props.t('mcp.sciMasterClear')}</button>}
            </div>
            <a className={css.sciMasterGuide} href="https://scimaster.bohrium.com/vibe-write/home" target="_blank" rel="noreferrer">{props.t('mcp.sciMasterApiKeyGuide')}</a>
          </section>}
          {false && selected?.serverName === 'zerowallrmcp' && <section className={css.sciMasterCard} aria-label="rdatalinux MCP">
             <div className={css.sciMasterHeading}><strong>zerowallrmcp · rbioagent / rplatform / rplotfigure</strong><span className={rdatalinuxConfigured ? css.configured : css.missing}>{rdatalinuxConfigured ? '已配置' : '未配置'}</span></div>
             <p className={css.sciMasterHelp}>端点固定为 https://rmcp.chengxunkeji.cn/r-platform/mcp。R 与 Biomni 共用 MCP Authorization，凭据仅保存到 ZeroWall 凭据保险库。</p>
             <div className={css.sciMasterActions}>
               <input type="password" value={rdatalinuxAuthorization} onChange={event => setRdatalinuxAuthorizationValue(event.target.value)} placeholder="Bearer &lt;MCP key&gt;" autoComplete="off" />
               <button type="button" className={css.saveButton} onClick={() => void saveRdatalinuxAuthorization()} disabled={rdatalinuxBusy || rdatalinuxAuthorization.trim() === ''}>保存</button>
               {rdatalinuxConfigured && <button type="button" onClick={() => void clearRdatalinux()} disabled={rdatalinuxBusy}>清除</button>}
             </div>
          </section>}
          {selected !== undefined && <div className={css.settingRow}>
            <Toggle checked={draft.enabled} onChange={checked => setDraft({ ...draft, enabled: checked })} label={props.t('mcp.enabled')} />
          </div>}
          <div className={css.form}>
            <fieldset disabled={managedConnection} className={css.form}>
            <div className={css.twoColumns}>
              <Field label={props.t('common.name')}><input value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} placeholder="Literature tools" /></Field>
              <Field label={props.t('mcp.namespace')}><input value={draft.serverName} onChange={event => setDraft({ ...draft, serverName: event.target.value })} placeholder="literature" /></Field>
            </div>
            <div className={css.settingRow}>
              <div className={css.segmented} aria-label={props.t('mcp.transport')}>
                <button type="button" className={draft.transport === 'stdio' ? css.segmentActive : ''} onClick={() => setDraft({ ...draft, transport: 'stdio' })}>stdio</button>
                <button type="button" className={draft.transport === 'streamable-http' ? css.segmentActive : ''} onClick={() => setDraft({ ...draft, transport: 'streamable-http' })}>HTTP</button>
              </div>
            </div>
            {draft.transport === 'stdio' ? <>
              <Field label={props.t('mcp.command')}><input value={draft.command} onChange={event => setDraft({ ...draft, command: event.target.value })} placeholder="npx" /></Field>
              <Field label={props.t('mcp.arguments')}><textarea rows={3} value={draft.args} onChange={event => setDraft({ ...draft, args: event.target.value })} placeholder={'-y\n@modelcontextprotocol/server-filesystem\nC:\\science'} /></Field>
              <Field label={props.t('mcp.workingDirectory')}><input value={draft.cwd} onChange={event => setDraft({ ...draft, cwd: event.target.value })} placeholder="C:\\science" /></Field>
              <Field label={props.t('mcp.environmentReferences')}><textarea rows={3} value={draft.envRefs} onChange={event => setDraft({ ...draft, envRefs: event.target.value })} placeholder="API_TOKEN=ZEROWALL_MCP_TOKEN" /></Field>
            </> : <>
              {draft.serverName === 'zerowallrmcp' && <Field label="转发的科研变量（名称=环境变量引用）"><textarea rows={3} value={draft.envRefs} onChange={event => setDraft({ ...draft, envRefs: event.target.value })} placeholder="NCBI_API_KEY=NCBI_API_KEY" /></Field>}
              <Field label="URL"><input value={draft.url} onChange={event => setDraft({ ...draft, url: event.target.value })} placeholder="https://mcp.example.com/api" /></Field>
              <Field label={props.t('mcp.headerReferences')}><textarea rows={3} value={draft.headerRefs} onChange={event => setDraft({ ...draft, headerRefs: event.target.value })} placeholder="Authorization=ZEROWALL_MCP_AUTHORIZATION" /></Field>
            </>}
            </fieldset>
            {selected?.serverName === 'zerowallrmcp' && <Field label="ToolUniverse 数据库凭据引用（名称=环境变量引用）"><textarea rows={3} value={draft.envRefs} onChange={event => setDraft({ ...draft, envRefs: event.target.value })} placeholder="NCBI_API_KEY=NCBI_API_KEY" /><small>先在环境设置中保存密钥，这里仅填写引用名称。凭据按任务发送到固定 zerowallrmcp 服务。</small></Field>}
            <div className={css.threeColumns}>
              <Field label={props.t('mcp.toolTimeout')}><input type="number" min="1" step="1000" value={draft.toolCallTimeoutMs} onChange={event => setDraft({ ...draft, toolCallTimeoutMs: event.target.value })} /></Field>
              <Field label={props.t('mcp.initialRetry')}><input type="number" min="1" value={draft.reconnectInitialDelayMs} onChange={event => setDraft({ ...draft, reconnectInitialDelayMs: event.target.value })} /></Field>
              <Field label={props.t('mcp.maximumRetry')}><input type="number" min="1" value={draft.reconnectMaxDelayMs} onChange={event => setDraft({ ...draft, reconnectMaxDelayMs: event.target.value })} /></Field>
            </div>
            <div className={css.settingRow}>
              <Toggle checked={draft.reconnectEnabled} onChange={checked => setDraft({ ...draft, reconnectEnabled: checked })} label={props.t('mcp.reconnect')} />
              <Field label={props.t('mcp.attempts')}><input className={css.shortInput} type="number" min="1" value={draft.reconnectMaxAttempts} onChange={event => setDraft({ ...draft, reconnectMaxAttempts: event.target.value })} /></Field>
              <Toggle checked={draft.failOnStartupError} onChange={checked => setDraft({ ...draft, failOnStartupError: checked })} label={props.t('mcp.strictStartup')} />
            </div>
          </div>
          </div>
          <footer className={css.footer}>
            {<button className={css.saveButton} type="button" onClick={() => void save()} disabled={busy}><Save size={17} /><span>{selected === undefined ? props.t('common.create') : props.t('common.save')}</span></button>}
          </footer>
        </main>
      </div>
    </section>
    {deleteTarget !== undefined && <div className={css.confirmBackdrop} role="presentation">
      <section className={css.confirm} role="alertdialog" aria-modal="true" aria-labelledby="zerowall-mcp-delete-title">
        <h3 id="zerowall-mcp-delete-title">{props.t('mcp.deleteTitle', { name: deleteTarget.name })}</h3>
        <p>{props.t('mcp.deleteDescription')}</p>
        <div><button type="button" onClick={() => setDeleteTarget(undefined)}>{props.t('common.cancel')}</button><button className={css.deleteButton} type="button" onClick={() => void remove()} disabled={busy}>{props.t('common.delete')}</button></div>
      </section>
    </div>}
  </>

  if (embedded) return manager

  return <>
    <button className={css.trigger} type="button" onClick={() => setOpen(true)} title={props.t('mcp.trigger')} aria-label={props.t('mcp.trigger')}>
      <Cable size={18} aria-hidden="true" />
      {wide && <span>MCP</span>}
    </button>
    {open && createPortal(<div className={css.backdrop} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false) }}>{manager}</div>, document.body)}
  </>
}

function Field({ label, children }: { label: string, children: React.ReactNode }) {
  return <label className={css.field}><span>{label}</span>{children}</label>
}

function ToolDetailCard({ tool, t }: { tool: McpToolDetailView; t: TranslateNS<typeof NS> }) {
  const schema = tool.inputSchema ?? {}
  const properties = schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties)
    ? Object.entries(schema.properties as Record<string, unknown>)
    : []
  const required = Array.isArray(schema.required) ? new Set(schema.required.filter((value): value is string => typeof value === 'string')) : new Set<string>()
  return <details className={css.toolCard}>
    <summary><span><strong>{tool.name}</strong><small>{tool.description || t('mcp.noToolDescription')}</small></span><span className={css.toolExpand}>{t('mcp.toolParameters')} {properties.length}</span></summary>
    <div className={css.toolBody}>
      {properties.length === 0 ? <p>{t('mcp.noParameterSchema')}</p> : <dl className={css.toolParameters}>{properties.map(([name, value]) => {
        const property = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
        const type = Array.isArray(property.type) ? property.type.join(' | ') : typeof property.type === 'string' ? property.type : '未标注类型'
        const enumeration = Array.isArray(property.enum) ? property.enum.map(String).join(', ') : undefined
        return <div key={name}><dt>{name}{required.has(name) && <em>{t('mcp.required')}</em>}</dt><dd><code>{type}</code>{typeof property.description === 'string' && <span>{property.description}</span>}{enumeration && <span>{t('mcp.enumValues')}：{enumeration}</span>}{property.default !== undefined && <span>{t('mcp.defaultValue')}：<code>{JSON.stringify(property.default)}</code></span>}</dd></div>
      })}</dl>}
      {tool.schemaTruncated && <p className={css.schemaNotice}>{t('mcp.schemaTruncated')}</p>}
      {Object.keys(schema).length > 0 && <details className={css.rawSchema}><summary>{t('mcp.viewSchema')}</summary><pre>{JSON.stringify(schema, null, 2)}</pre></details>}
    </div>
  </details>
}

function Toggle({ checked, onChange, label }: { checked: boolean, onChange: (checked: boolean) => void, label: string }) {
  return <label className={css.toggle}><input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} /><span aria-hidden="true" /><strong>{label}</strong></label>
}

function emptyDraft(): Draft {
  return {
    name: '', serverName: '', transport: 'stdio', enabled: false, command: '', args: '', cwd: '', envRefs: '', url: '', headerRefs: '',
    toolCallTimeoutMs: '300000', failOnStartupError: false, reconnectEnabled: true,
    reconnectInitialDelayMs: '5000', reconnectMaxDelayMs: '60000', reconnectMaxAttempts: '2',
  }
}

function draftFromServer(server: McpServerView): Draft {
  return {
    name: server.name,
    serverName: server.serverName,
    transport: server.transport,
    enabled: server.enabled,
    command: server.command,
    args: formatLines(server.args),
    cwd: server.cwd,
    envRefs: formatReferences(server.envRefs),
    url: server.url,
    headerRefs: formatReferences(server.headerRefs),
    toolCallTimeoutMs: String(server.toolCallTimeoutMs),
    failOnStartupError: server.failOnStartupError,
    reconnectEnabled: server.reconnect.enabled,
    reconnectInitialDelayMs: String(server.reconnect.initialDelayMs),
    reconnectMaxDelayMs: String(server.reconnect.maxDelayMs),
    reconnectMaxAttempts: String(server.reconnect.maxAttempts),
  }
}

function inputFromDraft(draft: Draft, t: TranslateNS<typeof NS>): McpServerInput {
  const positive = (value: string, label: string) => {
    const parsed = Number(value)
    if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(t('mcp.positiveInteger', { label }))
    return parsed
  }
  return {
    name: draft.name,
    serverName: draft.serverName,
    transport: draft.transport,
    enabled: draft.enabled,
    command: draft.transport === 'stdio' ? draft.command : '',
    args: draft.transport === 'stdio' ? parseLines(draft.args) : [],
    cwd: draft.transport === 'stdio' ? draft.cwd : '',
    envRefs: draft.transport === 'stdio' || draft.serverName === 'zerowallrmcp' ? parseReferences(draft.envRefs, t('mcp.environmentReferences'), ENVIRONMENT_TARGET) : {},
    url: draft.transport === 'streamable-http' ? draft.url : '',
    headerRefs: draft.transport === 'streamable-http' ? parseReferences(draft.headerRefs, t('mcp.headerReferences'), HTTP_HEADER_TARGET) : {},
    toolCallTimeoutMs: positive(draft.toolCallTimeoutMs, t('mcp.toolTimeout')),
    failOnStartupError: draft.failOnStartupError,
    reconnect: {
      enabled: draft.reconnectEnabled,
      initialDelayMs: positive(draft.reconnectInitialDelayMs, t('mcp.initialRetry')),
      maxDelayMs: positive(draft.reconnectMaxDelayMs, t('mcp.maximumRetry')),
      maxAttempts: positive(draft.reconnectMaxAttempts, t('mcp.attempts')),
    },
  }
}

function statusText(status: McpRuntimeState, t: TranslateNS<typeof NS>): string {
  return ({ idle: t('mcp.status.idle'), active: t('mcp.status.active'), starting: t('mcp.status.starting'), 'waiting-for-credentials': '等待凭据', 'discovering-tools': '发现工具中', 'active-with-zero-tools': '已连接但无工具', blocked: t('mcp.status.blocked'), error: t('mcp.status.error'), disabled: t('mcp.status.disabled') })[status]
}

function message(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

export function serializeMcpServers(servers: McpServerView[]): string {
  return JSON.stringify({ format: 'zerowall-mcp-connections', version: 1, servers: servers.map(inputFromServer) }, null, 2)
}

export function parseMcpServers(raw: string): McpServerInput[] {
  const parsed = JSON.parse(raw) as unknown
  const values = Array.isArray(parsed) ? parsed : isRecord(parsed) && Array.isArray(parsed.servers) ? parsed.servers : undefined
  if (values === undefined) throw new Error('MCP JSON must contain a servers array.')
  return values.map((value, index) => validateImportedServer(value, index))
}

function inputFromServer(server: McpServerView): McpServerInput {
  const { name, serverName, transport, enabled, command, args, cwd, envRefs, url, headerRefs, toolCallTimeoutMs, failOnStartupError, reconnect } = server
  return { name, serverName, transport, enabled, command, args, cwd, envRefs, url, headerRefs, toolCallTimeoutMs, failOnStartupError, reconnect }
}

function validateImportedServer(value: unknown, index: number): McpServerInput {
  if (!isRecord(value)) throw new Error(`MCP entry ${index + 1} is invalid.`)
  const transport = value.transport
  if (transport !== 'stdio' && transport !== 'streamable-http') throw new Error(`MCP entry ${index + 1} has an invalid transport.`)
  const reconnect = isRecord(value.reconnect) ? value.reconnect : {}
  const stringRecord = (candidate: unknown) => isRecord(candidate) ? Object.fromEntries(Object.entries(candidate).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : {}
  const integer = (candidate: unknown, fallback: number) => Number.isSafeInteger(candidate) && Number(candidate) > 0 ? Number(candidate) : fallback
  return {
    name: String(value.name ?? '').trim(), serverName: String(value.serverName ?? '').trim(), transport,
    enabled: value.enabled === true, command: String(value.command ?? ''), args: Array.isArray(value.args) ? value.args.filter((item): item is string => typeof item === 'string') : [],
    cwd: String(value.cwd ?? ''), envRefs: stringRecord(value.envRefs), url: String(value.url ?? ''), headerRefs: stringRecord(value.headerRefs),
    toolCallTimeoutMs: integer(value.toolCallTimeoutMs, 300000), failOnStartupError: value.failOnStartupError === true,
    reconnect: { enabled: reconnect.enabled !== false, initialDelayMs: integer(reconnect.initialDelayMs, 5000), maxDelayMs: integer(reconnect.maxDelayMs, 60000), maxAttempts: integer(reconnect.maxAttempts, 2) },
  }
}

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
