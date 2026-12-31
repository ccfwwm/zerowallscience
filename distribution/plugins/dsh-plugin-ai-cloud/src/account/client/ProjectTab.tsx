import { useEffect, useState } from 'react'
import { AlertCircle, LoaderCircle, Palette, Presentation } from 'lucide-react'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './AiCloudAccountButton.module.css'
import { NS } from '../../base-client-helpers.js'

/** Both cards fit under Files and Side chat even in the single-column guide. */
export const projectCards = [
  { application: 'presenton', home: 'https://ppt.aicodeme.xyz/dashboard', order: 12, title: 'account.pptPreview', description: 'account.pptDescription', icon: Presentation },
  { application: 'canvas', home: 'https://canvas.aicodeme.xyz/', order: 13, title: 'account.canvasPreview', description: 'account.canvasDescription', icon: Palette },
] as const

type TabProps = PropsRuntime<'sidebar.right.pane.tab'>
type Tab = ReturnType<TabProps['useTabInfo']>['tab']
export type ProjectSource = Pick<Tab, 'signal' | 'actions'>
type ProjectProps = TabProps & PropsLocale<typeof NS> & {
  application: typeof projectCards[number]['application']
  openProject: (project: string, source: ProjectSource) => Promise<void>
  openSettings: () => void
}

/** Replace only the initiating pane after the account service issues a fresh ticket. */
export function ProjectTab({ application, openProject, openSettings, useTabInfo, t }: ProjectProps) {
  const { tab: { actions, signal, visible } } = useTabInfo()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!visible || failed || signal.aborted) return
    const lifetime = new AbortController()
    const active = AbortSignal.any([signal, lifetime.signal])
    void Promise.resolve().then(async () => {
      if (!active.aborted) await openProject(application, { actions, signal: active })
    }).catch(() => { if (!active.aborted) setFailed(true) })
    return () => { lifetime.abort() }
  }, [actions, application, failed, openProject, signal, visible])

  const card = projectCards.find(entry => entry.application === application)!
  const ProjectIcon = card.icon
  return <section className={css.projectStatus} aria-busy={!failed}>
    <ProjectIcon size={28} aria-hidden="true" />
    <h3>{t(card.title)}</h3>
    <p role="status">
      {failed ? <AlertCircle size={16} aria-hidden="true" /> : <LoaderCircle className={css.spin} size={16} aria-hidden="true" />}
      {t(failed ? 'account.projectFailed' : 'account.projectOpening')}
    </p>
    {failed && <div className={css.providerActions}>
      <button type="button" className={css.primary} onClick={() => setFailed(false)}>{t('account.projectRetry')}</button>
      <button type="button" className={css.secondary} onClick={openSettings}>{t('account.settingsNav')}</button>
    </div>}
  </section>
}
