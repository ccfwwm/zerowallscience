/** Centered, dismissible update choices. The source owns preparation and restart. */
import { useCallback, useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { UpdateCenter, UpdateGroup, UpdateItem } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { DesktopUpdateSource } from './desktop-update-source.ts'
import css from './DesktopUpdatePrompt.module.css'

/** Source-owned update actions and shared availability. */
export interface DesktopUpdatePromptInjected {
  openUpdate: () => void
  dismissUpdate: () => void
  showUpdates: () => void
  prepareExtensions: (groups: readonly UpdateGroup[]) => Promise<boolean>
  restartExtensions?: () => Promise<void>
  hooks: { desktopUpdate: DesktopUpdateSource['store']; updateCenter: UpdateCenter['store'] }
}

/** Settings translation keys shared by update notices and the update center. */
export const updateGroupLabels = { plugins: 'updates.plugins', skills: 'updates.skills', runtime: 'updates.hostRuntime.title', desktop: 'updates.desktop' } as const

function Release({ item, t }: { item: UpdateItem } & PropsLocale<'settings'>) {
  return <li className={css.release}>
    <div className={css.line}><h4>{item.title}</h4>
      <span>{item.currentVersion && item.currentVersion + ' → '}{item.targetVersion}</span></div>
    <p>{item.releaseNotes?.trim() || t('updates.noNotes')}</p>
    <small>{[item.source, item.publishedAt?.slice(0, 10)].filter(Boolean).join(' · ')}</small>
  </li>
}

/** @param props - Carrier and extension state with localized choices. @returns A centered update invitation. */
export function DesktopUpdatePrompt({ useDesktopUpdate, useUpdateCenter, openUpdate, dismissUpdate,
  prepareExtensions, restartExtensions, showUpdates, t }:
  PropsRuntime<'shell.overlay'> & PropsLocale<'settings'> & InjectFace<DesktopUpdatePromptInjected>) {
  const state = useDesktopUpdate(view => view.presentation)
  const summary = useUpdateCenter(value => value)
  const [dismissed, setDismissed] = useState<readonly string[]>([])
  const [pending, setPending] = useState(false)
  const [background, setBackground] = useState(false)
  const [failed, setFailed] = useState(false)
  const desktop = state?.prompt !== undefined
  const extensions = summary.sources.filter(source => source.id !== 'desktop' && (source.available > 0 || source.ready))
  const ready = desktop ? state.prompt === 'ready' : extensions.some(source => source.ready)
  const available = extensions.filter(source => !source.ready && !source.failed)
  const count = extensions.reduce((total, source) => total + (source.ready ? 0 : source.available), 0)
  const keys = desktop ? [`desktop:${state.version}:${state.prompt}`]
    : extensions.map(source => JSON.stringify([source.id, source.ready, source.revision ?? source.available]))
  const busy = pending || summary.operation !== 'idle' || extensions.some(source => source.busy)
  const open = (pending || failed) && !background || (!busy && keys.some(key => !dismissed.includes(key)))
  const dismiss = useCallback(() => {
    setBackground(true)
    setDismissed(previous => [...new Set([...previous, ...keys])])
    setFailed(false)
    if (desktop) dismissUpdate()
  }, [desktop, dismissUpdate, keys])
  const details = useCallback(() => { dismiss(); showUpdates() }, [dismiss, showUpdates])
  const run = useCallback((groups: readonly UpdateGroup[]) => {
    setBackground(false)
    setPending(true)
    setFailed(false)
    void prepareExtensions(groups).then((ok) => { setFailed(!ok) }, () => { setFailed(true) })
      .finally(() => { setPending(false) })
  }, [prepareExtensions])
  const updateActions: ReadonlyMap<UpdateGroup, () => void> = new Map(extensions.map(source => [
    source.id, () => { run([source.id]) },
  ]))
  const apply = useCallback(() => {
    if (desktop) { setDismissed(previous => [...previous, ...keys]); openUpdate() }
    else if (ready && restartExtensions) {
      setBackground(false)
      setFailed(false)
      void restartExtensions().catch(() => { setFailed(true) })
    } else if (ready) details()
    else run(available.map(source => source.id))
  }, [desktop, keys, openUpdate, ready, restartExtensions, details, run, available])
  const title = desktop ? t(ready ? 'updates.promptReady' : 'updates.promptAvailable', { version: state.version ?? '' })
    : failed ? t('updates.partialFailure') : pending ? t('updates.preparing')
      : t(ready ? 'updates.ready' : 'updates.availableCount', { count })
  return <Modal open={open} onClose={dismiss} title={title} closeLabel={t('close')} className={css.prompt as string}
    description={t(ready ? 'updates.restartHint' : 'updates.background')}
    footer={<div className={css.footer}>
      <Button variant="outline" onClick={dismiss}>{t(ready ? 'updates.laterRestart' : 'updates.later')}</Button>
      {!desktop && (!ready || restartExtensions) && <Button variant="ghost" onClick={details}>{t('updates.center')}</Button>}
      {desktop || ready || available.length > 0 ? <Button variant="primary" disabled={busy} onClick={apply}>
        {t(ready ? !desktop && !restartExtensions ? 'updates.open' : 'updates.restart'
          : desktop || available.length === 1 ? 'updates.hostRuntime.stage' : 'updates.updateAll')}</Button> : null}
    </div>}>
    <div className={css.list} aria-label={t('updates.releaseNotes')}>
      {desktop ? <p>{state.releaseNotes?.trim() || t('updates.noNotes')}</p> : extensions.map(source => (
        <section key={source.id} aria-label={t(updateGroupLabels[source.id])}>
          <div className={css.line}><h3>{t(updateGroupLabels[source.id])}</h3>
            {source.ready ? <span>{t('updates.hostRuntime.staged')}</span> : !source.failed && (ready || available.length > 1) ?
              <Button size="sm" variant="outline" disabled={busy} onClick={updateActions.get(source.id)}>
                {t('updates.updateGroup', { group: t(updateGroupLabels[source.id]) })}</Button> : null}
          </div>
          {source.id === 'runtime' && <p>{state?.hostRuntime?.activeVersion} → {state?.hostRuntime?.candidateVersion}</p>}
          <ul>{source.items?.map(item => <Release item={item} key={item.id} t={t} />)}</ul>
          {source.problem && <p role="alert">{source.problem}</p>}
        </section>
      ))}
      {pending && <progress aria-label={t('updates.preparing')} />}
      {failed && <p role="alert">{t('updates.partialFailure')}</p>}
    </div>
  </Modal>
}
