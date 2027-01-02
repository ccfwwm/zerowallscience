/** CellGemma authorization and alerts are scoped to one cloud account and gateway. */
import { useEffect, useRef, useState } from 'react'
import { Cpu, Save } from 'lucide-react'
import type { PropsLocale, SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AccountSurfaceSnapshot } from './account-surface.js'
import type { ComputePreferences } from '../shared/compute.js'
import type { NS } from '../../base-client-helpers.js'
import css from './AiCloudAccountButton.module.css'

type Props = PropsLocale<typeof NS> & {
  useSurface: SnapshotSelectorHook<AccountSurfaceSnapshot>
  settings(input?: ComputePreferences): Promise<ComputePreferences>
  openSettings(): void
}

/**
 * @param props - Account selector and actions for the settings section.
 * @returns The active account's authorization form or a sign-in link.
 */
export function ComputeSettings({ t, useSurface, settings, openSettings }: Props) {
  const account = useSurface(state => state.account)
  return <section className={css.compute}>
    <h2><Cpu size={20} />{t('account.compute')}</h2>
    <p>{t('account.computeHelp')}</p>
    {account?.status === 'signedIn'
      ? <ComputeForm key={JSON.stringify([account.email, account.gatewayBaseUrl])} t={t} settings={settings} email={account.email} />
      : <div className={css.record}><div>{t('account.computeLogin')}</div><button type="button" className={css.secondary} onClick={openSettings}>{t('account.login')}</button></div>}
  </section>
}

function ComputeForm({ t, email, settings }: Pick<Props, 't' | 'settings'> & { email: string | undefined }) {
  const [value, setValue] = useState<ComputePreferences>()
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'failed'>('saving')
  const request = useRef(0)
  const load = async (input?: ComputePreferences) => {
    const revision = ++request.current
    setStatus('saving')
    try {
      const saved = await settings(input)
      if (request.current !== revision) return
      setValue(saved)
      setStatus(input ? 'saved' : 'idle')
    } catch (_error) {
      if (request.current === revision) setStatus('failed')
    }
  }
  useEffect(() => {
    void load()
    return () => { ++request.current }
  }, [])
  const change = (update: Partial<ComputePreferences>) => {
    setStatus('idle')
    if (value) setValue({ ...value, ...update })
  }
  const checks = { enabled: 'account.computeEnable', warn_limit: 'account.computeWarn', warn_low: 'account.computeLow', show_summary: 'account.computeSummary' } as const
  const checkbox = (key: keyof typeof checks) => <label key={key}>
    <span>{t(checks[key])}</span>
    <input type="checkbox" checked={value?.[key] ?? false} onChange={event => change({ [key]: event.target.checked })} />
  </label>
  return <form onSubmit={event => { event.preventDefault(); if (value && status !== 'saving') void load(value) }}>
    <div className={css.record}><div><small>{t('account.computeIdentity')}</small><strong>{email}</strong></div>
      {value && <div><small>{t('account.computeDebt')}</small><strong>{value.outstanding.toFixed(2)} CNY</strong></div>}
    </div>
    {value && <fieldset disabled={status === 'saving'}>
      <div className={css.records}>{checkbox('enabled')}{checkbox('show_summary')}</div>
      <h3>{t('account.computeAlerts')}</h3>
      <div className={css.records}>
        {checkbox('warn_low')}{checkbox('warn_limit')}
        {(['order_alert', 'daily_alert'] as const).map(key => <label key={key}>
          <span>{t(key === 'order_alert' ? 'account.computeOrder' : 'account.computeDaily')}</span>
          <input type="number" min="0" step="0.01" required value={Number.isFinite(value[key]) ? value[key] : ''}
            onChange={event => change({ [key]: event.target.valueAsNumber })} />
        </label>)}
      </div>
      <button type="submit" className={css.primary}><Save size={15} />{t('account.computeSave')}</button>
    </fieldset>}
    {status === 'saving' && <p role="status">{t('account.computeWait')}</p>}
    {status === 'saved' && <p role="status">{t('account.computeSaved')}</p>}
    {status === 'failed' && <div className={css.record} role="alert">{t('account.computeError')}
      <button type="button" className={css.secondary} onClick={() => void load()}>{t('common.refresh')}</button>
    </div>}
  </form>
}
