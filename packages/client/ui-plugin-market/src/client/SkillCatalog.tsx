/** Skills share the existing Plugins workspace and update center. */
import { useCallback, useEffect, useState, type ChangeEvent, type ReactNode } from 'react'
import { Button, IconSearchOutlineRegular, Input, Modal, PluginArtworkDefault, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { MarketSkillCatalog } from '@deepseek-ai/dsh-plugin-market/types'
import { pendingSkillReleases, type createSkillCatalogController } from './skill-catalog-store.ts'
import { ListSkeleton } from './DiscoverSection.tsx'
import css from './DiscoverSection.module.css'

/** Stable state and actions shared across discovery, updates and feedback. */
export interface SkillCatalogFace {
  hooks: { skills: ReturnType<typeof createSkillCatalogController>['store'] }
  read: (refresh?: boolean) => Promise<boolean>
  install: (targets: readonly { id: string; version: string }[]) => Promise<boolean>
  update: () => Promise<boolean>
  remove: ReturnType<typeof createSkillCatalogController>['remove']
  clearToast: () => void
  resolveText: (text: Record<string, string>) => string
}
type Props = PropsLocale<'pluginMarket.skills'> & InjectFace<SkillCatalogFace>
type Entry = MarketSkillCatalog['entries'][number]

function Failure({ catalog, t }: { catalog: MarketSkillCatalog; t: Props['t'] }): ReactNode {
  return catalog.error === undefined ? null : <div role="alert" className={css.notice}>
    <details><summary>{t(catalog.error.code === 'partial' ? 'partial' : 'failed')}</summary><pre>{catalog.error.diagnostic}</pre></details>
  </div>
}

type RowProps = { row: Entry; busy: boolean; t: Props['t']; resolveText: Props['resolveText']; select: (row: Entry) => void; withdraw?: (row: Entry) => void }

function SkillRow({ row, busy, t, resolveText, select, withdraw }: RowProps): ReactNode {
  const choose = useCallback(() => { select(row) }, [select, row])
  const remove = useCallback(() => { withdraw?.(row) }, [withdraw, row])
  const version = row.status === 'installed' ? row.installedVersion ?? row.version : row.version
  return <li className={css.card} data-market-skill={row.id}>
    <span className={css.icon} aria-hidden="true"><PluginArtworkDefault size={36} /></span>
    <div className={css.main}>
      <span className={css.strong}>{resolveText(row.title)}</span>
      <span className={css.description}>{resolveText(row.description)}</span>
      <span className={css.meta}>{row.status === 'update' && row.installedVersion !== undefined && row.installedVersion + ' → '}{version}</span>
      <details className={css.meta}>
        <summary>{t('details')}</summary>
        <p>{resolveText(row.description)}</p>
        {row.notes && <p>{resolveText(row.notes)}</p>}
        <p>{row.source ?? row.url}</p><code>{row.instructionSha256 ?? row.sha256}</code>
      </details>
    </div>
    <div className={css.skillActions}>
      {row.status === 'local' && <span className={css.meta}>{t('local')}</span>}
      {row.status === 'installed' && <span className={css.meta}>{t('installed')}</span>}
      {(row.status === 'update' || row.status === 'available') &&
        <Button variant={row.status === 'update' ? 'primary' : 'outline'} size="sm" disabled={busy} onClick={choose}>{t(row.status === 'update' ? 'update' : 'install')}</Button>}
      {row.removable && withdraw && <Button variant="outline" size="sm" disabled={busy} onClick={remove}>{t('remove')}</Button>}
    </div>
  </li>
}

type Selection = { action: 'install'; entries: readonly Entry[] } | { action: 'remove'; row: Entry }

function SkillSuite({ entries, busy, t, resolveText, select, withdraw, choose }: Omit<RowProps, 'row'> & {
  entries: Entry[]
  choose: (entries: Entry[]) => void
}): ReactNode {
  const missing = entries.filter(row => row.status === 'available')
  const updates = entries.filter(row => row.status === 'update')
  const add = useCallback(() => { choose(missing) }, [choose, missing])
  const update = useCallback(() => { choose(updates) }, [choose, updates])
  const suite = entries[0]?.suite
  if (!suite) return null
  return <details className={css.section}>
    <summary className={css.strong}>{resolveText(suite.title)} ({entries.length})</summary>
    <div className={css.toolbar}>
      {missing.length > 0 && <Button variant="outline" size="sm" disabled={busy} onClick={add}>{t('suite')} ({missing.length})</Button>}
      {updates.length > 0 && <Button variant="primary" size="sm" disabled={busy} onClick={update}>{t('suiteUpdate')} ({updates.length})</Button>}
    </div>
    <ul className={css.cards}>{entries.map(row => (
      <SkillRow key={row.id} row={row} busy={busy} t={t} resolveText={resolveText} select={select} {...withdraw && { withdraw }} />
    ))}</ul>
  </details>
}

/**
 * Show online skills in the existing Plugins workspace.
 * @param props - Bound market operations.
 * @returns Online skills inside Plugins.
 */
export function SkillCatalogTab({ useSkills, t, read, install, remove, resolveText }: Props): ReactNode {
  const { catalog, busy, checked } = useSkills(value => value)
  const [selected, setSelected] = useState<Selection>()
  const [query, setQuery] = useState('')
  const search = useCallback((event: ChangeEvent<HTMLInputElement>) => { setQuery(event.currentTarget.value) }, [])
  const close = useCallback(() => { setSelected(undefined) }, [])
  const refresh = useCallback(() => { void read(true) }, [read])
  const choose = useCallback((entries: Entry[]) => { setSelected({ action: 'install', entries }) }, [])
  const select = useCallback((row: Entry) => { choose([row]) }, [choose])
  const withdraw = useCallback((row: Entry) => { setSelected({ action: 'remove', row }) }, [])
  const confirm = useCallback(() => {
    if (selected?.action === 'install') void install(selected.entries)
    else if (selected?.row.installedVersion) void remove({ id: selected.row.id, version: selected.row.installedVersion })
    close()
  }, [install, remove, selected, close])
  useEffect(() => { void read(false) }, [read])
  const suites = new Map<string, Entry[]>()
  const single: Entry[] = []
  const needle = query.trim().normalize('NFKC').toLowerCase()
  for (const row of catalog.entries) {
    if (needle) {
      const fields = [row.id, ...row.names, resolveText(row.title), resolveText(row.description)]
      if (row.suite) fields.push(resolveText(row.suite.title))
      if (!fields.some(field => field.normalize('NFKC').toLowerCase().includes(needle))) continue
    }
    if (!row.suite) { single.push(row); continue }
    const entries = suites.get(row.suite.id) ?? []
    entries.push(row)
    suites.set(row.suite.id, entries)
  }
  const removing = selected?.action === 'remove'
  const targets = removing ? [selected.row] : selected?.entries ?? []
  const installTitle = t(targets.length > 1 ? 'confirmSuite' : 'confirm')
  return <section className={css.section} aria-label={t('title')} aria-busy={busy}>
    <p className={css.muted}>{t('description')}</p>
    <div className={css.toolbar}>
      <Input className={css.search as string} type="search" icon={<IconSearchOutlineRegular size={14} />}
        value={query} placeholder={t('search')} aria-label={t('search')} onChange={search} />
      <Button variant="outline" size="sm" disabled={busy} onClick={refresh}>{t('refresh')}</Button>
    </div>
    {checked && catalog.entries.length > 0 && !single.length && !suites.size &&
      <p className={css.muted} role="status">{t('noMatches')}</p>}
    <Failure catalog={catalog} t={t} />
    {!checked ? <ListSkeleton label={t('loading')} /> : null}
    {checked && !catalog.available ? <p className={css.muted}>{t('unavailable')}</p> : null}
    {checked && catalog.available && !catalog.entries.length ? <p className={css.muted}>{t('empty')}</p> : null}
    <ul className={css.cards}>{single.map(row => (
      <SkillRow key={row.id} row={row} busy={busy} t={t} resolveText={resolveText} select={select} withdraw={withdraw} />
    ))}</ul>
    {[...suites].map(([id, entries]) => (
      <SkillSuite key={id} entries={entries} busy={busy} t={t} resolveText={resolveText}
        select={select} withdraw={withdraw} choose={choose} />
    ))}
    <Modal open={selected !== undefined} onClose={close} closeLabel={t('cancel')} title={removing ? t('confirmRemove') : installTitle}>
      <ul className={css.skillTargets}>{targets.map(row => (
        <li key={row.id}>{resolveText(row.title)} · {removing ? row.installedVersion : row.version}</li>
      ))}</ul>
      <p>{t(removing ? 'retained' : 'trust')}</p>
      <div className={css.toolbar}><Button variant="outline" onClick={close}>{t('cancel')}</Button>
        <Button variant="primary" disabled={busy} onClick={confirm}>{t(removing ? 'remove' : 'install')}</Button></div>
    </Modal>
  </section>
}

/**
 * Show skill updates and newly published suites in the update page.
 * @param props - Shared skill state and operations.
 * @returns Skill updates and independent installation actions.
 */
export function SkillCatalogUpdates({ useSkills, t, read, install, update, resolveText }: Props): ReactNode {
  const { catalog, busy, checked } = useSkills(value => value)
  useEffect(() => { void read(false) }, [read])
  const updateAll = useCallback(() => { void update() }, [update])
  const installOne = useCallback((item: Entry) => { void install([item]) }, [install])
  const updates = pendingSkillReleases(catalog)
  if (checked && !catalog.available) return null
  return <section className={css.section} aria-label={t('updates')} aria-busy={busy}>
    <div className={css.toolbar}><span className={css.strong}>{t('updates')}</span>{updates.length ? <Button size="sm" variant="primary" disabled={busy} onClick={updateAll}>{t('updateAll')}</Button> : checked ? <span className={css.muted}>{t('current')}</span> : null}</div>
    <Failure catalog={catalog} t={t} />
    <ul className={css.cards}>{updates.map(row => (
      <SkillRow key={row.id} row={row} busy={busy} t={t} resolveText={resolveText} select={installOne} />
    ))}</ul>
  </section>
}

/**
 * Show success feedback across panel navigation.
 * @param props - Shared operation feedback.
 * @returns A toast that survives panel navigation.
 */
export function SkillCatalogFeedback({ useSkills, t, clearToast }: Props): ReactNode {
  const toast = useSkills(value => value.toast)
  return toast === null ? null : <Toast key={toast} text={t('done')} tone="success" onDone={clearToast} />
}
