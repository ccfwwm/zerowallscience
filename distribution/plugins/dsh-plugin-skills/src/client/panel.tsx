/** Search, preview and explicit management actions for the shared skill registry. */
import { useCallback, useEffect, useState } from 'react'
import { Button, Input, Switch, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsStore } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PluginDetailProps } from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { ImportPreview, ManagedSkill, SkillsRequest, SkillsResponse } from '../shared/types.js'
import type { NS, SkillsKey } from './locales.js'
import type { createSkillsViewStore } from './view-store.js'
import css from './panel.module.css'

/** Callbacks captured in the owning injected plugin fiber. */
export interface SkillsFace { request: (input: SkillsRequest) => Promise<SkillsResponse>; pickDirectory: () => Promise<string | null> }
type FeedbackProps = PropsStore<ReturnType<typeof createSkillsViewStore>> & PropsLocale<typeof NS>
type PanelProps = FeedbackProps & InjectFace<SkillsFace> & { view?: string; ownerPackage?: string }
const featured = ['research-integrity', 'science-research'] as const
type TopicFilter = 'allTopics' | typeof featured[number]
const descriptions: Record<TopicFilter, SkillsKey> = {
  allTopics: 'description',
  'research-integrity': 'integrityDescription',
  'science-research': 'scienceDescription',
}
function statusLabel(row: ManagedSkill): SkillsKey {
  if (row.removed) return 'removed'
  if (!row.effective) return 'shadowed'
  if (row.onDemand) return 'onDemand'
  return row.enabled ? 'enabled' : 'disabled'
}

const topicKeys = new Set<SkillsKey>(['science-research', 'bionemo', 'core', 'academic-research', 'remote-research', 'paper-download', 'research-integrity', 'omics', 'molecular-science', 'documents', 'computing', 'specialist-science', 'plugin', 'imported'])

/** Render feedback in the shell so it survives panel dismissal. */
export function SkillsFeedback({ useStore, actions, t }: FeedbackProps) {
  const toast = useStore(state => state.toast)
  return toast ? <Toast key={toast.id} text={t(toast.key)} {...toast.success ? { tone: 'success' as const } : {}} onDone={actions.clear} /> : null
}

/** Render the complete management page without exposing Cordis services to components. */
export function SkillsPanel({ request, pickDirectory, t, actions, view, ownerPackage }: PanelProps) {
  const [selectedTopic, setTopic] = useState<TopicFilter>('allTopics')
  const [catalog, setCatalog] = useState<{ entries: ManagedSkill[]; cwd: string | undefined }>()
  const [complete, setComplete] = useState(true)
  const [query, setQuery] = useState('')
  const [source, setSource] = useState('')
  const [cwd, setCwd] = useState<string>()
  const [scope, setScope] = useState<'global' | 'workspace'>('global')
  const selectedCwd = scope === 'workspace' ? cwd : undefined
  const entries = catalog?.cwd === selectedCwd ? catalog?.entries : undefined
  const [preview, setPreview] = useState<ImportPreview>()
  const [replace, setReplace] = useState(false)
  const [content, setContent] = useState<{ id: string; text: string }>()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const reload = useCallback(async () => {
    const response = await request({ action: 'list', ...(selectedCwd ? { cwd: selectedCwd } : {}) })
    setCatalog({ entries: response.entries ?? [], cwd: selectedCwd }); setComplete(response.complete !== false)
  }, [request, selectedCwd])
  useEffect(() => {
    let current = true
    void request({ action: 'list', ...(selectedCwd ? { cwd: selectedCwd } : {}) }).then(response => {
      if (current) { setCatalog({ entries: response.entries ?? [], cwd: selectedCwd }); setComplete(response.complete !== false); setFailure('') }
    }).catch((error: unknown) => { if (current) setFailure(error instanceof Error ? error.message : String(error)) })
    return () => { current = false }
  }, [request, selectedCwd])
  async function operate(input: SkillsRequest): Promise<void> {
    setBusy(true); setFailure('')
    try {
      if (input.action === 'list') return await reload()
      const response = await request({ ...input, ...(selectedCwd ? { cwd: selectedCwd } : {}), scope })
      if (response.preview) { setPreview(response.preview); setReplace(false) }
      else if (input.action === 'detail' && input.id) setContent({ id: input.id, text: response.content ?? '' })
      else {
        if (input.action === 'install') setPreview(undefined)
        setContent(undefined)
        actions.notify(input.action === 'install' ? 'importedDisabled' : 'saved', true)
        await reload()
      }
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error)); actions.notify('failed', false)
    } finally { setBusy(false) }
  }
  if (view !== undefined && view !== 'page') return null
  const available = (entries ?? []).filter(row => {
    if (ownerPackage) return row.kind === 'plugin-instructions' && row.ownerPackage === ownerPackage
    return row.kind !== 'plugin-instructions'
  })
  if (ownerPackage && !available.length && !failure) return null
  const title = ownerPackage ? 'plugin' : 'title'
  const description = ownerPackage ? 'pluginDescription' : descriptions[selectedTopic]
  const filters: TopicFilter[] = ['allTopics', ...featured]
  const search = query.trim().toLowerCase()
  const groups = new Map<string, ManagedSkill[]>()
  for (const row of available) {
    if (selectedTopic !== 'allTopics' && row.topic !== selectedTopic) continue
    if (search && !`${row.name} ${row.description}`.toLowerCase().includes(search)) continue
    const group = groups.get(row.topic)
    if (group) group.push(row)
    else groups.set(row.topic, [row])
  }
  const needsDirectory = scope === 'workspace' && !cwd
  const loading = entries === undefined && !failure
  function changeScope(next: 'global' | 'workspace', directory = cwd) {
    if (next === scope && directory === cwd) return
    setFailure('')
    setScope(next)
    setCwd(directory)
    setContent(undefined)
    setPreview(undefined)
  }
  return <section className={css.root} aria-label={t(title)} aria-busy={busy || loading}>
    <header className={css.header}>
      <h2>{t(title)}</h2>
      <Button variant="outline" disabled={busy || loading} onClick={() => { void operate({ action: 'list' }) }}>{t('refresh')}</Button>
    </header>
    {!ownerPackage && <div className={css.filters} role="group" aria-label={t('topics')}>
      {filters.map(topic => <button key={topic} type="button" aria-pressed={selectedTopic === topic}
        onClick={() => setTopic(topic)}>{t(topic)}</button>)}
    </div>}
    <p>{t(description)}</p>
    <div className={css.toolbar}>
      <Input className={css.search} aria-label={t('search')} placeholder={t('search')} value={query} onChange={event => setQuery(event.target.value)} />
      <label className={css.scope}>{t('scope')}<select disabled={busy} value={scope} onChange={event => changeScope(event.target.value === 'workspace' ? 'workspace' : 'global')}>
        <option value="global">{t('global')}</option><option value="workspace">{t('workspace')}</option>
      </select></label>
      {scope === 'workspace' && <Button variant="outline" disabled={busy} onClick={() => {
        void pickDirectory().then(path => { if (path) changeScope('workspace', path) }).catch((error: unknown) => setFailure(String(error)))
      }}>{t('workspacePath')}</Button>}
    </div>
    {scope === 'workspace' && <p className={css.path}>{cwd || t('scopeHint')}</p>}
    {failure && <div role="alert" className={css.notice}>{t('failed')}<details><summary>{t('detail')}</summary><pre>{failure}</pre></details></div>}
    {entries && !complete && <p role="status">{t('incomplete')}</p>}
    {!ownerPackage && selectedTopic === 'allTopics' && <details className={css.import}><summary>{t('preview')}</summary><p>{t('importNote')}</p>
      <div className={css.toolbar}><Input disabled={busy} className={css.search} aria-label={t('source')} placeholder={t('source')} value={source} onChange={event => { setPreview(undefined); setSource(event.target.value) }} /><Button variant="outline" disabled={busy || loading || !source.trim() || needsDirectory} onClick={() => { void operate({ action: 'preview', source }) }}>{t('preview')}</Button></div>
      {preview && <div><p>{preview.source}</p>{preview.commit && <code>{preview.commit}</code>}<ul>{preview.skills.map(row => <li key={row.name}>{row.name}{row.conflict && ` · ${t('conflict')}`}
          {row.diff && <details><summary>{t('diff')}</summary>
            {row.diff.before || row.diff.after ? <><small>{t('before')}</small><pre>{row.diff.before}</pre><small>{t('after')}</small><pre>{row.diff.after}</pre></> : <p>{t('unchanged')}</p>}
            {row.diff.truncated && <small>{t('truncated')}</small>}
          </details>}
        </li>)}</ul>
        {preview.skills.some(row => row.conflict) && <label><input type="checkbox" checked={replace} onChange={event => setReplace(event.target.checked)} />{t('replace')}</label>}
        <Button variant="primary" disabled={busy || needsDirectory || preview.skills.some(row => row.conflict) && !replace} onClick={() => { void operate({ action: 'install', id: preview.id, replace }) }}>{t('install')}</Button>
      </div>}
    </details>}
    {loading && <div role="status" aria-label={t('loading')} className={css.skeleton} />}
    {!loading && !failure && !groups.size && <p className={css.empty}>{t('empty')}</p>}
    {[...groups].map(([topic, rows]) => {
      const enabled = rows.some(row => row.enabled || row.onDemand)
      const label = topicKeys.has(topic as SkillsKey) ? t(topic as SkillsKey) : topic
      const expanded = selectedTopic !== 'allTopics' || !!search || topic === 'core' || groups.size === 1
      return <details key={topic} className={css.group} open={expanded}>
        <summary>{label}<span className={css.count}>{rows.length}</span></summary>
        {!search && !['core', 'plugin', 'imported'].includes(topic) && <Button size="sm" variant="outline" disabled={busy || needsDirectory}
          onClick={() => { void operate({ action: 'set-topic', topic, enabled: !enabled }) }}>{t(enabled ? 'disableTopic' : 'enableTopic')}</Button>}
        {rows.map(row => <article className={css.row} key={row.id}>
          <div className={css.body}>
            {row.removed ? <span className={css.name}>{row.name}</span> : <button className={css.name} type="button" disabled={busy}
              aria-expanded={content?.id === row.id} onClick={() => {
                if (content?.id === row.id) setContent(undefined)
                else void operate({ action: 'detail', id: row.id })
              }}>{row.name}</button>}
            <p>{row.description}</p>
            <div className={css.metadata}><span className={css.state} data-status={statusLabel(row)}>{t(statusLabel(row))}</span>
              <small>{row.version && row.version + ' · '}{row.provider} · {row.source}</small>
              {row.license && <small>{t('license')}: {row.license}</small>}
            </div>
            {row.requirements.length > 0 && <details><summary>{t('requirements')} ({row.requirements.length})</summary><p>{row.requirements.join(', ')}</p></details>}
          </div>
          <div className={css.actions}>
            {!row.removed && <Switch label={`${t(ownerPackage ? 'enableInstructions' : 'enable')}: ${row.name}`} checked={row.enabled || row.onDemand === true} disabled={busy || !row.effective || needsDirectory} onChange={enabled => { void operate({ action: 'set-enabled', name: row.name, enabled }) }} />}
            {scope === 'global' && row.bundled && row.effective && <Button size="sm" disabled={busy} onClick={() => { void operate({ action: 'remove', name: row.name }) }}>{t('removeBundled')}</Button>}
            {scope === 'global' && row.removed && <Button size="sm" variant="outline" disabled={busy} onClick={() => { void operate({ action: 'restore', name: row.name }) }}>{t('restore')}</Button>}
            {row.removable && <Button size="sm" disabled={busy || needsDirectory} onClick={() => { void operate({ action: 'remove', id: row.id }) }}>{t('remove')}</Button>}
          </div>
          {content?.id === row.id && <div className={css.detail}>
            <div className={css.header}><h3>{t('detail')}</h3><Button size="sm" onClick={() => setContent(undefined)}>{t('close')}</Button></div>
            <pre>{content.text}</pre>
          </div>}
        </article>)}
      </details>
    })}
    {!ownerPackage && selectedTopic === 'allTopics' && <small>{t('removeNote')}</small>}
  </section>
}

/** Show registry-owned instructions on their installed plugin's detail page. */
export function PluginInstructionsPanel({ subject, ...props }: Omit<PanelProps, 'ownerPackage'> & PluginDetailProps) {
  const ownerPackage = subject.kind === 'item' ? subject.id : subject.kind === 'row' ? subject.row.moduleName.split('/').slice(0, subject.row.moduleName.startsWith('@') ? 2 : 1).join('/') : subject.pkg.name
  return <SkillsPanel key={ownerPackage} {...props} ownerPackage={ownerPackage} />
}
