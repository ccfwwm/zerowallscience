/** Official software updates remain usable while independent extension checks run. */
import { useCallback, useState } from 'react'
import { Button, IconCheckCircleOutlineRegular, IconDownloadOutlineRegular, IconRefreshOutlineRegular, LinkIconRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DesktopUpdateSource } from './desktop-update-source.ts'
import type { UpdateCenter } from '@deepseek-ai/dsh-client-ui-settings/client'
import { updateCopy } from './DesktopUpdateIndicator.tsx'
import { updateGroupLabels } from './DesktopUpdatePrompt.tsx'
import css from './UpdatesSection.module.css'

/** Desktop carrier actions and framework-observed status. */
export interface UpdatesInjected {
  openDesktopUpdate: () => void
  openHostRuntimeUpdate: (stage: boolean, component?: string) => void
  checkAll: () => void
  prepareAll: () => void
  restartUpdates: () => void
  hooks: { desktopUpdate: DesktopUpdateSource['store']; updateCenter: UpdateCenter['store'] }
}
const resources = [
  { key: 'updates.website', href: 'https://zerowallscience.org/' },
  { key: 'updates.github', href: 'https://github.com/ccfwwm/zerowallscience' },
] as const

const components = ['dsh', 'frontend', 'host-node', 'tool-node', 'pnpm', 'python', 'office'] as const

type Props = PropsRuntime<'settings.section'> & PropsLocale<'settings'>
  & PropsRenderSlots<'settings.updates.plugins'> & InjectFace<UpdatesInjected>

/** @param props - Main-owned software state and extension-owned controls. @returns Update settings. */
export function UpdatesSection({ t, useDesktopUpdate, useUpdateCenter, openDesktopUpdate, checkAll,
  prepareAll, restartUpdates, renderSlot }: Props) {
  const view = useDesktopUpdate(value => value)
  const sources = useUpdateCenter(center => center.sources)
  const extensions = sources.filter(source => source.id !== 'desktop' && (source.available > 0 || source.ready || source.failed))
  const state = view.presentation
  const busy = view.opening || state !== undefined && ['checking', 'downloading', 'verifying', 'installing'].includes(state.phase)
  const ready = state?.phase === 'ready'
  const available = state?.phase === 'available'
  const failed = view.failed || state?.phase === 'error' || state?.configurationError !== undefined
  const copy = state === undefined ? undefined : updateCopy(state, t)
  function softwareStatus() {
    if (view.failed) return t('desktop.update.checkFailed')
    if (failed) return copy?.detail
    if (!state) return t('updates.web')
    if (state.configured === false) return t('updates.unconfigured')
    if (ready || available) {
      return t(ready ? 'updates.promptReady' : 'updates.promptAvailable', { version: state.version ?? '' })
    }
    if (state.phase === 'idle') return t(state.checkedAt ? 'updates.latest' : 'updates.unchecked')
    return copy?.detail
  }
  function softwareAction() {
    if (state?.phase === 'downloading') return t('desktop.update.downloading')
    if (state?.phase === 'verifying') return t('desktop.update.verifying')
    if (state?.phase === 'installing') return t('desktop.update.installing')
    if (ready) return t('updates.restart')
    if (available) return t('updates.updateAll')
    if (failed && state?.configurationError === undefined) return t('desktop.update.retry')
    if (state?.phase === 'checking') return t('desktop.update.checking')
    return t('updates.check')
  }
  const applyUpdate = useCallback(() => {
    if (ready) restartUpdates()
    else if (available) prepareAll()
    else if (failed && state?.configurationError === undefined) openDesktopUpdate()
    else checkAll()
  }, [ready, available, failed, state?.configurationError, restartUpdates, prepareAll, openDesktopUpdate, checkAll])
  return <div className={css.page}>
    <header className={css.heading}>
      <h2>{t('updates.center')}</h2>
      <div className={css.links}>
        {resources.map(({ key, href }) => <a key={key} href={href} target="_blank" rel="noopener noreferrer">
          <LinkIconRegular kind="url" href={href} size={16} />{t(key)}
        </a>)}
      </div>
    </header>
    <section className={css.summary} data-failed={failed || undefined} aria-label={t('updates.official')}>
      <div className={css.software}>
        <h3>{t('updates.official')}</h3>
        <div className={css.version}>
          {state?.installedVersion === undefined ? t('updates.versionUnknown') : t('general.currentVersion', { version: state.installedVersion })}
        </div>
        <p role={failed ? 'alert' : 'status'}>
          {!failed && state?.phase === 'idle' && state.checkedAt && state.configured !== false
            ? <IconCheckCircleOutlineRegular size={16} /> : null}
          {softwareStatus()}
        </p>
      </div>
      {(state !== undefined || view.failed) && <Button variant="primary" disabled={busy || state?.configured === false}
        icon={available ? <IconDownloadOutlineRegular /> : <IconRefreshOutlineRegular />} onClick={applyUpdate}>
        {softwareAction()}
      </Button>}
      {extensions.length > 0 && <div className={css.groups} aria-label={t('updates.overview')} role="group">
        {extensions.map((source) => {
          let status = t('updates.availableCount', { count: source.available })
          if (source.ready) status = t('updates.hostRuntime.staged')
          if (source.busy) status = t('updates.preparing')
          if (source.failed) status = t('desktop.update.checkFailed')
          return <span key={source.id} data-failed={source.failed || undefined}>
            {t(updateGroupLabels[source.id])} · {status}
          </span>
        })}
      </div>}
      {state?.phase === 'downloading' || state?.phase === 'verifying' ? <progress max={100} value={state.phase === 'downloading' ? state.percent : undefined} aria-label={copy?.label} /> : null}
    </section>
    {state?.releaseNotes === undefined ? null : <details className={css.card}><summary>{t('updates.releaseNotes')}</summary><p className={css.notes}>{state.releaseNotes}</p></details>}
    <section className={css.card} aria-label={t('updates.plugins')}>
      <h3>{t('updates.plugins')}</h3>
      {renderSlot('settings.updates.plugins', {})}
    </section>
  </div>
}

/** Render the native runtime through the same plugin list as independently delivered packages. */
export function HostRuntimeUpdateRow({ t, useDesktopUpdate, openHostRuntimeUpdate }: PropsLocale<'settings'>
  & Pick<InjectFace<UpdatesInjected>, 'useDesktopUpdate' | 'openHostRuntimeUpdate'>) {
  const view = useDesktopUpdate(value => value)
  const runtime = view.presentation?.hostRuntime
  const [component, select] = useState('')
  const prepare = runtime?.phase === 'available'
  const open = useCallback(() => {
    if (component) openHostRuntimeUpdate(prepare, component)
    else openHostRuntimeUpdate(prepare)
  }, [openHostRuntimeUpdate, prepare, component])
  if (runtime === undefined) return null
  const busy = view.opening || ['checking', 'downloading', 'extracting', 'verifying'].includes(runtime.phase)
  const downloadStatus = () => {
    if (runtime.percent === undefined) return t('desktop.update.downloading')
    if (runtime.downloadedBytes === undefined || runtime.totalBytes === undefined) {
      return t('desktop.update.progress', { percent: runtime.percent })
    }
    return t('updates.hostRuntime.progress', { percent: runtime.percent,
      downloaded: (runtime.downloadedBytes / 1048576).toFixed(1), total: (runtime.totalBytes / 1048576).toFixed(1) })
  }
  const status = (() => {
    if (runtime.phase === 'checking') return t('desktop.update.checking')
    if (runtime.phase === 'downloading') return downloadStatus()
    if (runtime.phase === 'extracting') return t('updates.hostRuntime.extracting')
    if (runtime.phase === 'verifying') return t('desktop.update.verifying')
    if (runtime.phase === 'staged') return t('updates.hostRuntime.staged')
    if (runtime.phase === 'error' && runtime.failure === 'trust-unconfigured') return t('updates.hostRuntime.trustUnconfigured')
    if (runtime.phase === 'error' || view.failed) return t('updates.hostRuntime.failed')
    return undefined
  })()
  let action = t('updates.check')
  if (busy) action = t('updates.preparing')
  if (runtime.phase === 'checking') action = t('desktop.update.checking')
  if (runtime.phase === 'available') action = t('updates.hostRuntime.stage')
  if (runtime.phase === 'staged') action = t('updates.restart')
  return <article className={css.runtime} aria-label={t('updates.hostRuntime.title')} aria-busy={busy}>
    <div className={css.runtimeInfo}><h4>{t('updates.hostRuntime.title')}</h4>
      <span>{runtime.activeVersion ?? '—'}{runtime.candidateVersion !== undefined && runtime.candidateVersion !== runtime.activeVersion ? ` → ${runtime.candidateVersion}` : ''}</span>
      <select className={css.component} value={component} disabled={busy || runtime.phase === 'staged'}
        aria-label={t('updates.hostRuntime.title')} onChange={(event) => {
          select(event.target.value)
          openHostRuntimeUpdate(false, event.target.value || undefined)
        }}>
        <option value="">{t('updates.components')}</option>
        {components.map(key =>
          <option key={key} value={key}>{t(`updates.component.${key}`)}</option>)}
      </select>
      {runtime.changes?.map((change) => {
        const key = components.find(name => name === change.name)
        return <p key={change.name}>{key ? t(`updates.component.${key}`) : change.name} {change.from} → {change.to}</p>
      })}
      {status === undefined ? null : <p role={runtime.phase === 'error' || view.failed ? 'alert' : 'status'}>{status}</p>}
      {runtime.phase === 'downloading' ? <progress max={100} value={runtime.percent} aria-label={t('updates.hostRuntime.title')} /> : null}
    </div>
    <Button variant={runtime.phase === 'available' || runtime.phase === 'staged' ? 'primary' : 'outline'} size="sm" disabled={busy}
      onClick={open}>{action}</Button>
  </article>
}
