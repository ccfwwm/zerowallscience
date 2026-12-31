import { RefreshCw, ShieldCheck } from 'lucide-react'
import type { AccountSurface } from './account-surface.js'
import { useState, useSyncExternalStore } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from '../../base-client-helpers.js'
import type { AiCloudGatewayProbe, AiCloudModelSync } from '../shared/types.js'
import type { AiCloudAccountView } from './AiCloudAccountButton.js'
import type { ModelText } from './model-locales.js'
import css from './AiCloudAccountButton.module.css'

type Text = TranslateNS<typeof NS>
type SyncGroup = AiCloudModelSync['groups'][number]

/** Summarize all groups, including those with no retained models. */
export function syncState(account?: AiCloudAccountView) {
  const groups = [...(account?.modelSync?.groups ?? []), ...(account?.mediaSync?.groups ?? [])]
  const failed = groups.filter(group => group.status === 'failed')
  const incomplete = [account?.modelSync, account?.mediaSync].some(sync => sync && sync.status !== 'succeeded')
  return { groups, failed, done: groups.length - failed.length, incomplete }
}

function failureText(group: SyncGroup, t: Text) {
  if (group.error === 'GROUP_KEY_REQUIRED') return t('account.groupKey')
  if (group.error === 'GROUP_TIMEOUT' || group.error === 'HTTP 504' || group.error === 'HTTP 408') return t('account.groupTimeout')
  if (group.error === 'HTTP 401' || group.error === 'HTTP 403') return t('account.groupForbidden')
  if (group.error === 'HTTP 429') return t('account.groupLimited')
  return t('account.groupFailed')
}

/** A failed-only retry never reads billing or creates credentials. */
export function SyncNotice({ state, retry, disabled, t }: {
  state: ReturnType<typeof syncState>; retry(): void; disabled: boolean; t: Text
}) {
  if (!state.incomplete) return null
  const single = state.failed.length === 1 ? state.failed[0] : undefined
  return <section className={css.syncNotice}>
    <div role="status"><strong>{single && <>{single.groupName} · {failureText(single, t)}</>}</strong>
      <p>{t(state.done ? 'account.modelsSyncPartial' : 'account.syncAllFailed')}</p></div>
    {state.failed.length > 0 && <button type="button" className={css.secondary} disabled={disabled} onClick={retry}>
      {single ? t('account.retryGroup', { name: single.groupName }) : t('account.retryGroups')}
    </button>}
  </section>
}

/** Per-group status and the last successful timestamp are independent of account freshness. */
export function SyncRecords({ state, t }: { state: ReturnType<typeof syncState>; t: Text }) {
  return <section className={css.records}>
    <h3>{t('account.syncRecords')}</h3>
    {!state.groups.length && <p>{t('account.noHistory')}</p>}
    {state.groups.map((row, index) => <div key={row.groupId + ':' + index} className={css.record} data-failed={row.status === 'failed'}>
      <div><strong>{row.groupName}</strong><small>{t('account.modelCount', { count: row.count })} · {new Date(row.checkedAt).toLocaleString()}</small>
        {row.lastSuccessAt && <small>{t('account.lastSuccess')} {new Date(row.lastSuccessAt).toLocaleString()}</small>}
      </div>
      <span>{row.status === 'succeeded' ? t('account.groupOK') : failureText(row, t)}</span>
    </div>)}
  </section>
}

/** This view subscribes to the same catalog and balance operations as the AI Cloud panel. */
export function SyncSettings({ t, surface, sync, balance, sections, open }: {
  t: Text
  surface: AccountSurface
  sync(failed: boolean): Promise<unknown>
  balance(): void
  sections: { id: string; title: string }[]
  open(id: string): void
}) {
  const { account, syncing, refreshingBalance, syncError } = useSyncExternalStore(surface.subscribe, surface.getSnapshot, surface.getSnapshot)
  const report = syncState(account)
  const refresh = (failed: boolean) => { void sync(failed).catch(() => { /* Shared surface reports the request failure. */ }) }
  return <section className={css.syncPage}>
    <h2>{t('account.syncSettings')}</h2>
    <p className={css.securityNote}><ShieldCheck size={16} aria-hidden />{t('account.syncLocal')}</p>
    <div className={css.records}>
      {account?.status === 'signedIn' ? <>
        <div className={css.record}>
          <div><strong>{t('account.balance')}</strong>
            {account.balanceFreshness === 'stale' && <small>{t('account.balanceFailed')}</small>}
            <small>{account.balanceUpdatedAt ? t('account.lastSuccess') + ' ' + new Date(account.balanceUpdatedAt).toLocaleString() : t('account.noHistory')}</small>
          </div>
          <button type="button" className={css.secondary} onClick={balance} disabled={refreshingBalance}>{t(refreshingBalance ? 'account.refreshing' : 'account.refreshAccount')}</button>
        </div>
        <div className={css.record}>
          <div><strong>{t('account.syncCatalog')}</strong>
            <small role="status">{report.groups.length ? t('account.syncCounts', { done: report.done, failed: report.failed.length }) : t('account.noHistory')}</small>
          </div>
          <button type="button" className={css.secondary} onClick={() => refresh(false)} disabled={syncing}>{t(syncing ? 'account.modelsSyncing' : 'account.modelsSync')}</button>
        </div>
        {syncError && <p role="alert">{syncError}</p>}
        <SyncNotice state={report} retry={() => refresh(true)} disabled={!!syncing} t={t} />
        {report.groups.length > 0 && <SyncRecords state={report} t={t} />}
      </> : <div className={css.record}><strong>{t('account.nav')}</strong>
        <button type="button" className={css.secondary} onClick={() => open('zerowall-account')}>{t('account.login')}</button>
      </div>}
      <h3>{t('account.syncTools')}</h3>
      <p>{t('account.syncUse')}</p>
      {sections.map(item => <div className={css.record} key={item.id}>
        <strong>{item.title}</strong><button type="button" className={css.secondary} onClick={() => open(item.id)}
          aria-label={t('account.syncOpen') + ' ' + item.title}>{t('account.syncOpen')}</button>
      </div>)}
    </div>
  </section>
}

/** A public probe neither selects a node nor contacts any authenticated API. */
export function ProbeNodes({ probe, t, modelText }: { probe(): Promise<AiCloudGatewayProbe[]>; t: Text; modelText: ModelText }) {
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const [probes, setProbes] = useState<AiCloudGatewayProbe[]>([])
  const test = async () => {
    setPending(true)
    setFailed(false)
    setProbes([])
    try { setProbes(await probe()) }
    catch { setFailed(true) }
    finally { setPending(false) }
  }
  return <section className={css.records}>
    <div className={css.record}><h3>{modelText('gateway')}</h3>
      <button type="button" className={css.secondary} disabled={pending} onClick={() => void test()}>
        <RefreshCw size={14} aria-hidden="true" className={pending ? css.spin : undefined} />{modelText('latency')}
      </button>
    </div>
    <p>{t('account.nodeNote')}</p>
    {failed && <p role="alert">{t('account.networkError')}</p>}
    <div role="status">{probes.map(node => <div className={css.record} key={node.baseUrl}>
      <strong>{node.label}</strong><span>{node.status === 'ready' ? String(node.medianMs) + ' ms' : modelText(node.status === 'partial' ? 'unstable' : 'offline')}</span>
    </div>)}</div>
    <p className={css.securityNote}><ShieldCheck size={15} />{t('account.localOnly')}</p>
  </section>
}
