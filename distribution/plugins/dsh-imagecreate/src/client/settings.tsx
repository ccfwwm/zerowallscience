/** Image-owned settings, with explicit saves that protect user choices from account sync. */
import { useEffect, useRef, useState } from 'react'
import { CircleUserRound, RefreshCw, Save } from 'lucide-react'
import { Button, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AiCloudManagedModel } from '@zerowall/dsh-plugin-ai-cloud/account-types'
import type { ImageGenerationQuality, ImageModelSelection, ImageSettingsView } from '../shared/types.js'
import { NS } from './settings-locales.js'
import css from './settings.module.css'

export interface ImageSettingsFace {
  load(): Promise<{ settings: ImageSettingsView; models: AiCloudManagedModel[] }>
  refresh(): Promise<void>
  save(input: { selection?: ImageModelSelection; quality: string }): Promise<ImageSettingsView>
  notify(success: boolean): void
  openAccount?(): void
}
type Props = InjectFace<ImageSettingsFace> & PropsLocale<typeof NS> & { view?: string }
const identity = (model: ImageModelSelection | AiCloudManagedModel) => JSON.stringify([model.providerId, model.groupId, model.modelId, 'profileId' in model ? model.profileId ?? '' : ''])

function selectionKey(selection: ImageModelSelection | undefined) {
  if (!selection) return ''
  return JSON.stringify([identity(selection), selection.imageSize, selection.resolution, selection.aspectRatio])
}

/** Render the plugin's own model and protocol parameters without environment service controls. */
export function ImageSettingsPanel({ load, refresh, save, notify, openAccount, t, view }: Props) {
  const [settings, setSettings] = useState<ImageSettingsView>()
  const [selection, setSelection] = useState<ImageModelSelection>()
  const [quality, setQuality] = useState<ImageGenerationQuality>('medium')
  const [models, setModels] = useState<AiCloudManagedModel[]>([])
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [readFailed, setReadFailed] = useState(false)
  const dirty = useRef(false)
  const writing = useRef(false)
  const revision = useRef(0)
  const editSelection = (next: ImageModelSelection | undefined) => { dirty.current = true; revision.current++; setSelection(next) }
  useEffect(() => {
    if (view !== undefined && view !== 'page') return
    let active = true
    let loading = false
    const read = async () => {
      if (loading || writing.current) return
      loading = true
      const started = revision.current
      try {
        const value = await load()
        if (active && started === revision.current) {
          setReadFailed(false)
          setSettings(value.settings); setModels(value.models)
          if (!dirty.current) { setSelection(value.settings.selection); setQuality(value.settings.quality) }
        }
      } catch { if (active && started === revision.current) setReadFailed(true) }
      finally { loading = false }
    }
    void read()
    const timer = setInterval(() => { void read() }, 3000)
    return () => { active = false; clearInterval(timer) }
  }, [load, view])
  if (view !== undefined && view !== 'page') return null
  const selected = models.find(model => selection && identity(model) === identity(selection))
  const savedTier = selection?.imageSize || ({ '512': '512', '1024': '1K', '2048': '2K', '4096': '4K' } as Record<string, string>)[selection?.resolution ?? ''] || ''
  const resolutions = selected?.resolutions ?? []
  const groups = [...new Set(models.map(model => model.groupId))]
  const signedOut = settings?.availability === 'signed-out'
  const stale = selected?.stale === true
  const editable = !!selected && !stale && !signedOut && !readFailed
  const changed = settings && (selectionKey(selection) !== selectionKey(settings.selection) || quality !== settings.quality)
  function status() {
    if (!settings) return t('loading')
    if (settings.availability === 'signed-out') return t('signedOut')
    if (stale) return t('stale')
    if (selection && !selected) return t('unavailable')
    if (changed) return t('unsaved')
    if (settings.availability !== 'ready') return t(settings.availability)
    return t(settings.origin === 'user' ? 'userChoice' : 'automatic')
  }
  const operation = async (action: () => Promise<void>, feedback: boolean) => {
    if (writing.current) return
    writing.current = true
    revision.current++
    setBusy(true); setFailed(false)
    try { await action(); setReadFailed(false); if (feedback) notify(true) }
    catch { setFailed(true); if (feedback) notify(false) }
    finally { writing.current = false; setBusy(false) }
  }
  return <section className={css.root} aria-label={t('title')} aria-busy={busy}>
    <header className={css.header}>
      <div><h2>{t('title')}</h2><p>{t('description')}</p></div>
      {openAccount && <Button variant="outline" onClick={openAccount}><CircleUserRound size={16} aria-hidden="true" />{t('account')}</Button>}
    </header>
    <div className={css.modelCard}>
      <div className={css.state} role="status" data-ready={editable && !changed}>
        {!readFailed && <strong>{status()}</strong>}
        {selected && !signedOut && <p>{selected.groupName} · {t('protocol')} {selected.imageProtocol === 'gemini' ? 'Gemini generateContent' : 'OpenAI Images'}</p>}
      </div>
      {(failed || readFailed) && <p role="alert">{t('failed')}</p>}
    <label>{t('model')}<select value={selection ? identity(selection) : ''} disabled={busy || !settings || signedOut || readFailed} onChange={event => {
      const model = models.find(row => identity(row) === event.target.value)
      editSelection(model ? { providerId: model.providerId, groupId: model.groupId, modelId: model.modelId, ...('profileId' in model && typeof model.profileId === 'string' ? { profileId: model.profileId } : {}) } : undefined)
    }}>
      <option value="">{t('choose')}</option>
      {selection && !selected && <option value={identity(selection)} disabled>{selection.modelId} · {t('unavailable')}</option>}
      {groups.map(group => <optgroup key={group} label={models.find(model => model.groupId === group)!.groupName}>{models.filter(model => model.groupId === group).map(model => <option key={identity(model)} value={identity(model)} disabled={model.stale}>{model.modelId}{model.stale && ' · ' + t('stale')}{'profileId' in model ? ` · ${String(model.profileId)}` : ''}</option>)}</optgroup>)}
    </select></label>
    </div>
    {selection && <div className={css.fields}>
      <h3>{t('parameters')}</h3>
    {selected?.imageProtocol === 'gemini' ? <label>{t('imageSize')}<select value={savedTier} disabled={busy || !editable} onChange={event => editSelection({ ...selection, imageSize: event.target.value, resolution: '' })}>
      <option value="">{t('default')}</option>{(selected.imageSizes?.length ? selected.imageSizes : ['512', '1K', '2K', '4K']).map(size => <option key={size}>{size}</option>)}
    </select></label> : <label>{t('resolution')}<select value={selection.resolution ?? ''} disabled={busy || !editable} onChange={event => editSelection({ ...selection, resolution: event.target.value })}><option value="">{t('default')}</option>{resolutions.map(size => <option key={size}>{size}</option>)}</select></label>}
    <label>{t('aspectRatio')}<select value={selection.aspectRatio ?? ''} disabled={busy || !editable} onChange={event => editSelection({ ...selection, aspectRatio: event.target.value })}><option value="">{t('default')}</option>{selected?.aspectRatios?.map(size => <option key={size}>{size}</option>)}</select></label>
    {selected?.imageProtocol === 'gemini' ? <p>{t('geminiQuality')}</p> : <label>{t('quality')}<select value={quality} disabled={busy || !editable} onChange={event => { dirty.current = true; revision.current++; setQuality(event.target.value as ImageGenerationQuality) }}>{(['auto', 'low', 'medium', 'high', 'xhigh', 'max'] as const).map(value => <option key={value} value={value}>{t(value)}</option>)}</select></label>}
    </div>}
    <div className={css.actions}>
      <Button variant="outline" disabled={busy || signedOut} onClick={() => { void operation(async () => { await refresh(); const value = await load(); setModels(value.models); setSettings(value.settings); if (!dirty.current) { setSelection(value.settings.selection); setQuality(value.settings.quality) } }, false) }}><RefreshCw size={16} aria-hidden="true" />{t('refresh')}</Button>
      <Button variant="primary" disabled={busy || !settings || !selection || !editable} onClick={() => { void operation(async () => { const next = await save({ selection, quality }); revision.current++; dirty.current = false; setSettings(next); setSelection(next.selection); setQuality(next.quality) }, true) }}><Save size={16} aria-hidden="true" />{t('save')}</Button>
    </div>
  </section>
}

/** Feedback remains mounted when a configuration detail closes. */
export function ImageSettingsFeedback({ subscribe, snapshot, clear, t }: PropsLocale<typeof NS> & { subscribe(listener: () => void): () => void; snapshot(): boolean | undefined; clear(): void }) {
  const [value, setValue] = useState(snapshot)
  useEffect(() => subscribe(() => setValue(snapshot())), [subscribe, snapshot])
  return value === undefined ? null : <Toast text={t(value ? 'saved' : 'failed')} onDone={clear} {...value ? { tone: 'success' as const } : {}} />
}
