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

/** Render the ZeroWall home artwork behind the shared composer. */
export function ZeroWallHomeFrame({ hero, children }: HomeFrameProps) {
  return <div className={css.layer}>
    {hero && <>
      <div className={css.background} style={{ backgroundImage: `url(${background})` }} aria-hidden="true" />
    </>}
    {children}
  </div>
}
/** Each starter fills the current draft without sending a turn. */
export function ZeroWallStarters({ t, openDocs, fill }: PropsLocale<typeof NS> & { openDocs(): void; fill(text: string): void }) {
  return <div className={css.starters}>
      <section className={css.quickStart} aria-label={t('account.quickStartLabel')}>
        <button type="button" className={css.card} onClick={() => fill(t('account.promptLiterature'))}>
          <span className={css.cardIcon}><FileSearch size={22} aria-hidden="true" /></span>
          <span><strong>{t('account.quickLiteratureTitle')}</strong><small>{t('account.quickLiteratureDescription')}</small></span>
        </button>
        <button type="button" className={css.card} onClick={() => fill(t('account.promptData'))}>
          <span className={css.cardIcon}><Database size={22} aria-hidden="true" /></span>
          <span><strong>{t('account.quickDataTitle')}</strong><small>{t('account.quickDataDescription')}</small></span>
        </button>
        <button type="button" className={css.card} onClick={() => fill(t('account.promptCreation'))}>
          <span className={css.cardIcon}><FlaskConical size={22} aria-hidden="true" /></span>
          <span><strong>{t('account.quickCreationTitle')}</strong><small>{t('account.quickCreationDescription')}</small></span>
        </button>
        <button className={css.card} type="button" onClick={openDocs}>
          <span className={css.cardIcon}><BookOpen size={22} aria-hidden="true" /></span>
          <span><strong>{t('account.docsTitle')}</strong><small>{t('account.docsDescription')}</small></span>
        </button>
      </section>
  </div>
}
