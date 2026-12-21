import { BookOpen } from 'lucide-react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from '../../base-client-helpers.js'
import css from './CloudDocsCard.module.css'

export const CLOUD_ACCOUNT_DOCS_URL = 'https://zerowallscience.org/docs/'

export function CloudDocsCard({ t, openDocs }: PropsLocale<typeof NS> & { openDocs: () => void }) {
  return <button className={css.card} type="button" onClick={openDocs}>
    <span className={css.icon}><BookOpen size={18} aria-hidden="true" /></span>
    <span className={css.copy}><strong>{t('account.docsTitle')}</strong><small>{t('account.docsDescription')}</small></span>
    <span className={css.action}>{t('account.docsOpen')}</span>
  </button>
}

export function ZeroWallDocsFooterAction({ t, openDocs, wide }: PropsLocale<typeof NS> & { openDocs: () => void; wide: boolean }) {
  return <button className={css.footerAction} title={t('account.docsTitle')} type="button" onClick={openDocs} aria-label={t('account.docsTitle')}>
    <BookOpen size={17} aria-hidden="true" />
    {wide && <span>{t('account.docsShort')}</span>}
  </button>
}
