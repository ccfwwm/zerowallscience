import type { ReactNode } from 'react'
import type { HeroFrameOwnerProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { BookOpen, Database, FileSearch, FlaskConical } from 'lucide-react'
import { NS } from '../../base-client-helpers.js'
import background from './assets/zerowall-startup.webp'
import css from './HomeFrame.module.css'

type HomeFrameProps = HeroFrameOwnerProps & PropsLocale<typeof NS> & {
  children: ReactNode
  openDocs: () => void
}

/** Render the ZeroWall home artwork and its quick-start cards behind the shared composer. */
export function ZeroWallHomeFrame({ hero, children, t, openDocs }: HomeFrameProps) {
  return <div className={css.layer}>
    {hero && <>
      <div className={css.background} style={{ backgroundImage: `url(${background})` }} aria-hidden="true" />
      <section className={css.quickStart} aria-label={t('account.quickStartLabel')}>
        <article className={css.card}>
          <span className={css.cardIcon}><FileSearch size={22} aria-hidden="true" /></span>
          <span><strong>{t('account.quickLiteratureTitle')}</strong><small>{t('account.quickLiteratureDescription')}</small></span>
        </article>
        <article className={css.card}>
          <span className={css.cardIcon}><Database size={22} aria-hidden="true" /></span>
          <span><strong>{t('account.quickDataTitle')}</strong><small>{t('account.quickDataDescription')}</small></span>
        </article>
        <article className={css.card}>
          <span className={css.cardIcon}><FlaskConical size={22} aria-hidden="true" /></span>
          <span><strong>{t('account.quickCreationTitle')}</strong><small>{t('account.quickCreationDescription')}</small></span>
        </article>
        <button className={css.card} type="button" onClick={openDocs}>
          <span className={css.cardIcon}><BookOpen size={22} aria-hidden="true" /></span>
          <span><strong>{t('account.docsTitle')}</strong><small>{t('account.docsDescription')}</small></span>
        </button>
      </section>
    </>}
    {children}
  </div>
}