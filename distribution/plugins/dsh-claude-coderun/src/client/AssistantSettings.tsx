/** Shared model authorization cards and settings for the managed Codex runtime. */
import { useEffect, useRef, useState } from 'react'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AssistantActions, AssistantEngine, AssistantPanel } from '../shared/types.js'
import type { CLAUDE_NS } from './locales.js'
import css from './AssistantSettings.module.css'

/** Settings actions shared by the collaboration page and both assistant pages. */
export type AssistantSettingsActions = AssistantActions & {
  account(): void
  runtime(engine?: AssistantEngine): void
}

export type AssistantSettingsProps = PropsLocale<typeof CLAUDE_NS> & InjectFace<AssistantSettingsActions & {
  engine?: AssistantEngine
}>

/**
 * Show the recommended model as a draft until its group and rate are confirmed.
 * @param props - Current engine, translations, and Host operations.
 * @returns The selected engine settings or the combined authorization page.
 */
export function AssistantSettings({ t, load, authorize, collaborate, prepareCodex, account, runtime, engine }: AssistantSettingsProps) {
  const [panel, setPanel] = useState<AssistantPanel>()
  const [draft, setDraft] = useState<Partial<Record<AssistantEngine, string>>>({})
  const [pending, setPending] = useState<'assistantLoad' | 'assistantSaving' | 'assistantInstalling'>('assistantLoad')
  const [busy, setBusy] = useState(true)
  const [failed, setFailed] = useState(false)
  const revision = useRef(0)
  const mutation = useRef(false)
  const update = async (action: () => Promise<AssistantPanel>, message: typeof pending = 'assistantSaving') => {
    if (mutation.current) return
    mutation.current = true
    const version = ++revision.current
    setPending(message)
    setFailed(false)
    setBusy(true)
    try {
      const next = await action()
      if (version !== revision.current) return
      setPanel(next)
      setDraft({})
    } catch {
      if (version === revision.current) { setPanel(undefined); setFailed(true) }
    } finally {
      if (version === revision.current) { mutation.current = false; setBusy(false) }
    }
  }
  useEffect(() => {
    void update(load, 'assistantLoad')
    return () => { ++revision.current; mutation.current = false }
  }, [load])
  const embedded = engine === 'claude'
  const activeEngines: AssistantEngine[] = engine ? [engine] : ['claude', 'codex']
  return <section className={embedded ? css.embedded : css.root} aria-busy={busy}>
    <header>
      <div>{embedded ? <h3>{t('assistantGroupModel')}</h3> : <>
        <h2>{t(engine ? 'assistantCodex' : 'assistants')}</h2>
        <p>{t(engine ? 'assistantCodexIntro' : 'assistantIntro')}</p>
      </>}</div>
      <button type="button" disabled={busy} onClick={() => void update(load, 'assistantLoad')}>{t('assistantRefresh')}</button>
    </header>
    {failed && <div className={css.actions}>
      <p role="alert">{t('assistantError')}</p>
      <button type="button" onClick={account}>{t('assistantAccount')}</button>
    </div>}
    {busy && <p role="status">{t(pending)}</p>}
    {panel && <>
      {!engine && <label className={css.row}>
        <span><strong>{t('assistantAuto')}</strong><span className={css.note}>{t('assistantAutoHint')}</span></span>
        <input type="checkbox" role="switch" checked={panel.collaboration} disabled={busy}
          onChange={event => { const value = event.currentTarget.checked; void update(() => collaborate(value)) }} />
      </label>}
      {!panel.connected && <p>{t(panel.outdatedAccount ? 'assistantOld' : 'assistantConnect')}</p>}
      {panel.connected && <div className={css.list}>
        {activeEngines.map(item => {
          const choices = panel.choices.filter(row => row.engine === item)
          const saved = choices.find(row => row.approved)
          const current = choices.find(row => row.id === draft[item]) ?? saved ?? choices[0]
          const authorized = current?.authorized ?? (!!saved && saved.routeId === current?.routeId)
          const authLabel = saved ? 'assistantSwitched' : 'assistantAuth'
          const saveLabel = authorized ? 'assistantSetDefault' : authLabel
          const name = t(item === 'claude' ? 'assistantClaude' : 'assistantCodex')
          return <div key={item} className={engine ? css.single : css.group}>
            <div className={css.row}>
              <h3>{!engine ? name : engine === 'codex' ? t('assistantGroupModel') : name}</h3>
              <span className={authorized ? css.active : css.note}>{t(authorized ? 'assistantOn' : 'assistantOff')}</span>
            </div>
            {!current ? <p>{t('assistantMissing')}</p> : <>
              <select value={current.id} disabled={busy} aria-label={name} onChange={event => setDraft({ ...draft, [item]: event.currentTarget.value })}>
                {choices.map(choice => <option key={choice.id} value={choice.id}>
                  {choice.group} · {choice.model} · {choice.multiplier === undefined ? t('assistantUnknown') : choice.multiplier + '×'}{choice.approved ? ' ✓' : choice.authorized ? ' +' : ''}
                </option>)}
              </select>
              <div className={css.actions}>
                {!current.approved && <button type="button" className={css.primary} disabled={busy} onClick={() => void update(() => saved && !authorized ? authorize(item, current.id, true) : authorize(item, current.id))}>
                  {t(saveLabel)}</button>}
                {saved && <button type="button" disabled={busy} onClick={() => void update(() => authorize(item, ''))}>{t('assistantRevoke')}</button>}
              </div>
            </>}
          </div>
        })}
      </div>}
      {panel.connected && <p>{t('assistantHint')}</p>}
      <div className={css.actions}>
        <button type="button" onClick={account}>{t('assistantAccount')}</button>
        {engine ? <button type="button" onClick={() => runtime()}>{t('assistantManage')}</button> : <>
          <button type="button" onClick={() => runtime('claude')}>{t('assistantClaudeSettings')}</button>
          <button type="button" onClick={() => runtime('codex')}>{t('assistantCodexSettings')}</button>
        </>}
      </div>
      {engine === 'codex' && <>
        <article className={css.runtime}>
          <h3>{t('assistantCodexAccess')}</h3>
          <p>{t('assistantCodexAccessHint')}</p>
        </article>
        <article className={css.runtime}>
          <h3>{t('assistantRuntime')}</h3>
          {!panel.desktop ? <p>{t('assistantDesktop')}</p> : <>
            {panel.codexFault ? <p role="alert">{t('assistantUnavailable')}</p> :
              <p>{panel.codexInstalled ? t('assistantInstalled') + ' ' + (panel.codexVersion ?? t('unknown')) : t('assistantRuntimeHint')}</p>}
            <p>{t('assistantTarget')} {panel.codexTarget}</p>
            <div className={css.actions}>
              {(panel.codexFault || !panel.codexInstalled || panel.codexVersion !== panel.codexTarget) &&
                <button type="button" disabled={busy} onClick={() => void update(() => prepareCodex(false), 'assistantInstalling')}>
                  {t(panel.codexFault ? 'repair' : panel.codexInstalled ? 'assistantUpdate' : 'assistantInstall')} {panel.codexTarget}</button>}
              {panel.rollbackAvailable && <button type="button" disabled={busy} onClick={() => void update(() => prepareCodex(true), 'assistantInstalling')}>{t('assistantRestore')}</button>}
            </div>
          </>}
        </article>
      </>}
    </>}
  </section>
}
