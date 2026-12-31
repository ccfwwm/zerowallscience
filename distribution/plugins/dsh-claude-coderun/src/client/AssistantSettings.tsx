import { useEffect, useRef, useState } from 'react'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AssistantActions, AssistantEngine, AssistantPanel } from '../shared/types.js'
import type { CLAUDE_NS } from './locales.js'
import css from './AssistantSettings.module.css'

export type AssistantSettingsProps = PropsLocale<typeof CLAUDE_NS> & InjectFace<AssistantActions & {
  account(): void
  runtime(): void
}>

/** The suggested route stays a draft until its exact group and rate have been approved. */
export function AssistantSettings({ t, load, authorize, collaborate, prepareCodex, account, runtime }: AssistantSettingsProps) {
  const [panel, setPanel] = useState<AssistantPanel>()
  const [draft, setDraft] = useState<Partial<Record<AssistantEngine, string>>>({})
  const [busy, setBusy] = useState(true)
  const [failed, setFailed] = useState(false)
  const revision = useRef(0)
  const update = async (action: () => Promise<AssistantPanel>) => {
    const version = ++revision.current
    setFailed(false)
    setBusy(true)
    try {
      const next = await action()
      if (version !== revision.current) return
      setPanel(next)
      setDraft({})
    } catch (error) {
      if (version === revision.current) { setPanel(undefined); setFailed(true) }
    } finally { if (version === revision.current) setBusy(false) }
  }
  useEffect(() => {
    void update(load)
    return () => { ++revision.current }
  }, [load])
  return <section className={css.root} aria-busy={busy}>
    <header>
      <div><h2>{t('assistants')}</h2><p>{t('assistantIntro')}</p></div>
      <button disabled={busy} onClick={() => void update(load)}>{t('assistantRefresh')}</button>
    </header>
    {failed && <p role="alert">{t('assistantError')}</p>}
    {busy && <p role="status">{t('assistantLoad')}</p>}
    {panel && <>
      <label className={css.row}>
        <span><strong>{t('assistantAuto')}</strong><span className={css.note}>{t('assistantAutoHint')}</span></span>
        <input type="checkbox" role="switch" checked={panel.collaboration} disabled={busy}
          onChange={event => { const value = event.currentTarget.checked; void update(() => collaborate(value)) }} />
      </label>
      {!panel.connected && <p>{t(panel.outdatedAccount ? 'assistantOld' : 'assistantConnect')}</p>}
      {panel.connected && <div className={css.list}>
        {(['claude', 'codex'] as const).map(engine => {
          const choices = panel.choices.filter(item => item.engine === engine)
          const saved = choices.find(item => item.approved)
          const current = choices.find(item => item.id === draft[engine]) ?? saved ?? choices[0]
          const name = t(engine === 'claude' ? 'assistantClaude' : 'assistantCodex')
          return <div key={engine} className={css.group}>
            <div className={css.row}><h3>{name}</h3><span className={saved ? css.active : css.note}>{t(saved ? 'assistantOn' : 'assistantOff')}</span></div>
            {!current ? <p>{t('assistantMissing')}</p> : <>
              <select value={current.id} disabled={busy} aria-label={name} onChange={event => setDraft({ ...draft, [engine]: event.currentTarget.value })}>
                {choices.map(choice => <option key={choice.id} value={choice.id}>
                  {choice.group} · {choice.model} · {choice.multiplier === undefined ? t('assistantUnknown') : choice.multiplier + '×'}{choice.approved ? ' ✓' : ''}
                </option>)}
              </select>
              <div className={css.actions}>
                {!current.approved && <button className={css.primary} disabled={busy} onClick={() => void update(() => authorize(engine, current.id))}>
                  {t(saved ? 'assistantSwitched' : 'assistantAuth')}</button>}
                {saved && <button disabled={busy} onClick={() => void update(() => authorize(engine, ''))}>{t('assistantRevoke')}</button>}
              </div>
            </>}
          </div>
        })}
      </div>}
      {panel.connected && <p>{t('assistantHint')}</p>}
      <div className={css.actions}>
        <button onClick={account}>{t('assistantAccount')}</button>
        <button onClick={runtime}>{t('assistantClaudeSettings')}</button>
      </div>
      <div className={css.runtime}>
        <h3>{t('assistantRuntime')}</h3>
        {panel.codexFault && <p role="alert">{t('assistantError')}</p>}
        <p>{!panel.desktop ? t('assistantDesktop') : panel.codexInstalled ? t('assistantInstalled') + ' ' + panel.codexVersion : t('assistantRuntimeHint')}</p>
        <div className={css.actions}>
          {panel.desktop && panel.codexVersion !== panel.codexTarget && <button disabled={busy} onClick={() => void update(() => prepareCodex(false))}>
            {t(panel.codexInstalled ? 'assistantUpdate' : 'assistantInstall')} {panel.codexTarget}</button>}
          {panel.rollbackAvailable && <button disabled={busy} onClick={() => void update(() => prepareCodex(true))}>{t('assistantRestore')}</button>}
        </div>
      </div>
    </>}
  </section>
}
