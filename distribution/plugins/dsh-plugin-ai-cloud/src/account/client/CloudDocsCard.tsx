import { BookOpen } from 'lucide-react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from '../../base-client-helpers.js'
import css from './CloudDocsCard.module.css'

export const CLOUD_ACCOUNT_DOCS_URL = 'https://zerowallscience.org/docs/cloud-account/'

export function CloudDocsCard({ t, openDocs }: PropsLocale<typeof NS> & { openDocs: () => void }) {
  return <button className={css.card} type="button" onClick={openDocs}>
    <span className={css.icon}><BookOpen size={18} aria-hidden="true" /></span>
    <span className={css.copy}><strong>{t('account.docsTitle')}</strong><small>{t('account.docsDescription')}</small></span>
    <span className={css.action}>{t('account.docsOpen')}</span>
  </button>
}
