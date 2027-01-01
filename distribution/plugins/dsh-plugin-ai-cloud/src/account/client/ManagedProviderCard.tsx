import { useState, useSyncExternalStore } from 'react'
import { Cloud, RefreshCw, Settings2 } from 'lucide-react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { NS } from '../../base-client-helpers.js'
import type { AccountSurface } from './account-surface.js'
import { accountConnection } from './platform.js'
import { RateBadge } from './GroupInfo.js'
import css from './AiCloudAccountButton.module.css'

type Props = PropsLocale<typeof NS> & {
  surface: AccountSurface
  sync(failedOnly?: boolean): Promise<unknown>
  choose(group: string, provider: string, model: string): Promise<void>
}

/** Display the plugin's current account, including groups without a provider settings row. */
export function ManagedProviderCard({ surface, sync, choose, t }: Props) {
  const { account, selection, syncing, syncError } = useSyncExternalStore(surface.subscribe, surface.getSnapshot)
  const [query, setQuery] = useState('')
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState('')
  const connection = accountConnection(account)
  const signedIn = account?.status === 'signedIn'
  const selected = account?.models.find(row => row.providerId === selection?.provider && row.modelId === selection.model)
  const metadata = new Map(account?.groups?.map(row => [row.groupId, row]))
  const rows = [
    ...(account?.models ?? []).map(row => ({ ...row, kind: row.capability === 'image-generation' ? 'images' as const : row.capability === 'media' ? 'videos' as const : 'chat' as const })),
    ...(account?.mediaModels ?? []).map(row => ({ ...row, kind: row.mediaType === 'image' ? 'images' as const : 'videos' as const })),
  ]
  for (const row of rows) {
    if (row.groupId && !metadata.has(row.groupId)) metadata.set(row.groupId, { groupId: row.groupId, groupName: row.groupName })
  }
  const search = query.trim().toLowerCase()
  const groups = [...metadata.values()].map(group => {
    const matches = (group.groupName + ' ' + (group.description ?? '')).toLowerCase().includes(search)
    return { group, matches, items: rows.filter(row => row.groupId === group.groupId && (matches || row.modelId.toLowerCase().includes(search))) }
  }).filter(group => group.matches || group.items.length)
  const save = async (group: string, provider: string, model: string) => {
    setPending(true)
    setFailure('')
    try { await choose(group, provider, model) }
    catch (error) { setFailure(t('account.saveFailed')) }
    finally { setPending(false) }
  }
  const partial = [account?.modelSync, account?.mediaSync].some(state => state && state.status !== 'succeeded')
  return <section className={css.managedProvider}>
    <div className={css.providerMeta}><Cloud size={18} /><strong>{t('account.cloudPlatform')}</strong>
      <span className={css.connectionBadge} data-connection={connection} role="status"><i />{t(`account.connection.${connection}`)}</span>
      {signedIn && <span>{t('account.modelCount', { count: rows.length })}</span>}
    </div>
    {signedIn && <>
      {selection && <div className={css.providerMeta}>{t('account.currentDefault')} <strong>{selection.model}</strong>{selected && <><span>{metadata.get(selected.groupId)?.groupName ?? selected.groupName}</span><RateBadge group={metadata.get(selected.groupId)} /></>}</div>}
      <div className={css.providerActions}>
        <input type="search" className={css.cloudSearch} value={query} onChange={event => setQuery(event.target.value)} placeholder={t('account.modelsSearch')} aria-label={t('account.modelsSearch')} />
        <button className={css.secondary} disabled={pending || syncing} type="button" onClick={() => { setFailure(''); void sync().catch(() => setFailure(t('account.syncFailed'))) }}><RefreshCw size={15} className={syncing ? css.spin : undefined} />{t(syncing ? 'account.modelsSyncing' : 'account.modelsSync')}</button>
      </div>
      {(failure || syncError || partial) && <div className={css.error} role="alert">{failure || syncError || t('account.modelsSyncPartial')}</div>}
      {partial && <button type="button" className={css.secondary} onClick={() => surface.open('sync')}>{t('account.reviewFailures')}</button>}
      {!syncing && (selected?.stale || (selection?.provider.startsWith('zerowall-ai-cloud-') && !selected) || !rows.some(row => row.kind === 'chat' && !row.stale)) && <p role="status">{t('account.missingModel')}</p>}
      <div className={css.modelGroups}>{groups.map(({group, items}) =>
        <details className={css.modelGroup} key={group.groupId} open={!!search || group.groupId === selected?.groupId}>
          <summary><span className={css.groupHeading}>{group.groupName}</span><RateBadge group={group} /><small>{items.length}</small></summary>
          {group.description && <p className={css.providerIdentity}>{group.description}</p>}
          {(['chat', 'images', 'videos'] as const).map(kind => {
            const section = items.filter(row => row.kind === kind)
            return section.length > 0 && <div className={css.modelRows} key={kind}><small>{t(`account.${kind}`)}</small>
              {section.map(row => <div key={JSON.stringify([row.providerId, row.modelId, 'profileId' in row && row.profileId])}>
                <strong>{row.modelId}</strong>
                {row.stale ? <span>{t('account.modelsStale')}</span> : kind === 'chat' && row.providerId && (
                  row.providerId === selected?.providerId && row.modelId === selected.modelId
                    ? <span>{t('account.currentDefault')}</span>
                    : <button type="button" disabled={pending || syncing} className={css.secondary} onClick={() => void save(group.groupId, row.providerId!, row.modelId)}>{t('account.setDefault')}</button>
                )}
              </div>)}
            </div>
          })}
        </details>)}
        {!groups.length && <span>{t(search ? 'account.modelsNoMatches' : 'account.modelsEmpty')}</span>}
      </div>
    </>}
    <div className={css.providerActions}>
      {account?.modelSync && <span>{t('account.lastSync')} {new Date(account.modelSync.checkedAt).toLocaleString()}</span>}
      <button className={css.secondary} type="button" onClick={() => surface.open()}><Settings2 size={16} />{t(signedIn ? 'account.manage' : 'account.providerLogin')}</button>
    </div>
  </section>
}
