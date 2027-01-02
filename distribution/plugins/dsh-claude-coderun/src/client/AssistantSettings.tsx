/** Model defaults, delegation and Codex runtime controls shared by assistant settings. */
import { useEffect, useId, useRef, useState } from 'react'
import {
  Button, Switch, IconAgentPresetOutlineRegular, IconChevronRightOutlineRegular, IconCodeOutlineRegular,
  IconGlobeOutlineRegular, IconRefreshOutlineRegular, IconShieldOutlineRegular,
  IconTerminalOutlineRegular, IconUsersOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AssistantActions, AssistantChoice, AssistantEngine, AssistantPanel, CodexSettings } from '../shared/types.js'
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

type Translate = AssistantSettingsProps['t']
type Effort = NonNullable<CodexSettings['effort']>
const effortLabels = { low: 'effortLow', medium: 'effortMedium', high: 'effortHigh', xhigh: 'effortMax' } as const satisfies Record<Effort, string>
const engines = ['claude', 'codex'] as const

function ChatModelField({ t, choices, value, disabled, onChange }: {
  t: Translate; choices: AssistantChoice[]; value?: string; disabled: boolean
  onChange(value: string): void
}) {
  const id = useId()
  const missing = value && !choices.some(choice => choice.id === value)
  return <div className={css.settingRow}>
    <div className={css.settingCopy}>
      <label htmlFor={id}>{t('assistantChatModel')}</label>
      <p id={id + '-hint'}>{t('assistantChatHint')}</p>
    </div>
    {!choices.length && !value ? <p>{t('assistantMissing')}</p> :
      <select id={id} value={value ?? ''} disabled={disabled} aria-describedby={id + '-hint'}
        onChange={event => { if (event.currentTarget.value !== value) onChange(event.currentTarget.value) }}>
        <option value="">{t('assistantFollow')}</option>
        {missing && <option value={value} disabled>{t('assistantMissing')}</option>}
        {choices.map(choice => <option key={choice.id} value={choice.id}>
          {choice.group} · {choice.model} · {choice.multiplier === undefined ? t('assistantUnknown') : choice.multiplier + '×'}
        </option>)}
      </select>}
  </div>
}

function EffortField({ t, settings, disabled, save }: CodexFieldProps) {
  const id = useId()
  const { effort, ...other } = settings
  return <div className={css.settingRow}>
    <div className={css.settingCopy}>
      <label htmlFor={id}>{t('codexEffort')}</label>
      <p id={id + '-hint'}>{t('codexEffortHint')}</p>
    </div>
    <select id={id} aria-describedby={id + '-hint'} value={effort ?? ''} disabled={disabled}
      onChange={event => {
        const value = event.currentTarget.value
        const next = (Object.keys(effortLabels) as Effort[]).find(item => item === value)
        save(next ? { ...other, effort: next } : other)
      }}>
      <option value="">{t('effortAuto')}</option>
      {Object.entries(effortLabels).map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}
    </select>
  </div>
}

type CodexFieldProps = {
  t: Translate; settings: CodexSettings; disabled: boolean; save(settings: CodexSettings): void
}

function RunnerFields({ t, settings, disabled, save }: CodexFieldProps) {
  const id = useId()
  const [draft, setDraft] = useState<string>()
  const [invalid, setInvalid] = useState(false)
  const seconds = settings.startupSeconds
  return <>
    <div className={css.row}>
      <div className={css.settingCopy}>
        <strong>{t('codexAutoInstall')}</strong>
        <p id={id + '-install'}>{t('codexAutoInstallHint')}</p>
      </div>
      <Switch label={t('codexAutoInstall')} describedBy={id + '-install'} checked={settings.autoInstall ?? true}
        disabled={disabled} onChange={autoInstall => save({ ...settings, autoInstall })} />
    </div>
    <div className={css.settingRow}>
      <div className={css.settingCopy}>
        <label htmlFor={id}>{t('codexStartup')}</label>
        <p id={id + '-hint'}>{t('codexStartupHint')}</p>
      </div>
      <div className={css.control}>
        <input type="number" id={id} aria-describedby={id + '-hint'} min={15} max={180} step={1} inputMode="numeric"
          value={draft ?? seconds} disabled={disabled} aria-invalid={invalid || undefined}
          onChange={event => { setDraft(event.currentTarget.value); setInvalid(false) }}
          onKeyDown={event => {
            if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() }
            if (event.key === 'Escape') { event.stopPropagation(); setDraft(undefined); setInvalid(false) }
          }}
          onBlur={event => {
            if (draft === undefined || disabled) return
            const startupSeconds = event.currentTarget.valueAsNumber
            if (!Number.isInteger(startupSeconds) || startupSeconds < 15 || startupSeconds > 180) { setInvalid(true); return }
            setDraft(undefined)
            if (startupSeconds !== seconds) save({ ...settings, startupSeconds })
          }} />
        {invalid && <small role="alert">{t('codexStartupInvalid')}</small>}
      </div>
    </div>
  </>
}

/**
 * Display model preferences and apply each change to the selected action only.
 * @param props - Current engine, translations, and Host operations.
 * @returns The selected engine settings or the combined collaboration page.
 */
export function AssistantSettings({ t, load, setChatDefault, saveCodexSettings, collaborate, prepareCodex, account, runtime, engine }: AssistantSettingsProps) {
  const [panel, setPanel] = useState<AssistantPanel>()
  const [pending, setPending] = useState<'assistantLoad' | 'assistantSaving' | 'assistantInstalling'>('assistantLoad')
  const [busy, setBusy] = useState(true)
  const [failed, setFailed] = useState(false)
  const revision = useRef(0)
  const mutation = useRef(false)
  const collaborationHint = useId()
  const update = async (action: () => Promise<AssistantPanel>, message: typeof pending = 'assistantSaving') => {
    if (mutation.current) return
    mutation.current = true
    const version = ++revision.current
    setPending(message)
    setFailed(false)
    setBusy(true)
    try {
      const next = await action()
      if (version === revision.current) setPanel(next)
    } catch {
      if (version === revision.current) setFailed(true)
    } finally {
      if (version === revision.current) { mutation.current = false; setBusy(false) }
    }
  }
  useEffect(() => {
    void update(load, 'assistantLoad')
    return () => { ++revision.current; mutation.current = false }
  }, [load])
  const embedded = engine === 'claude'
  const unavailable = failed || busy
  const preferencesDisabled = unavailable || panel?.preferencesUnavailable === true
  const refresh = <Button size="sm" variant="outline" disabled={busy} icon={<IconRefreshOutlineRegular size={14} />}
    onClick={() => void update(load, 'assistantLoad')}>{t(embedded ? 'assistantRefreshModels' : 'assistantRefresh')}</Button>
  const accountButton = <Button size="sm" icon={<IconGlobeOutlineRegular />} onClick={account}>{t('assistantAccount')}</Button>
  const codexFields: CodexFieldProps = {
    t, disabled: preferencesDisabled,
    settings: { startupSeconds: 45, autoInstall: true, ...panel?.codexSettings },
    save: settings => { void update(() => saveCodexSettings(settings)) },
  }
  return <section className={embedded ? css.embedded : css.root} aria-busy={busy}>
    {!embedded && <header className={css.pageHeader}>
      <div><h2>{t(engine ? 'assistantCodex' : 'assistants')}</h2>
        <p>{t(engine ? 'assistantCodexIntro' : 'assistantIntro')}</p></div>
      {refresh}
    </header>}
    {busy && <p role="status">{t(pending)}</p>}
    {failed && <div className={css.actions}>
      <p role="alert">{t('assistantError')}</p>
      {!panel && embedded && refresh}
      {!panel && accountButton}
    </div>}
    {panel && <>
      {panel.preferencesUnavailable && <p role="alert">{t('assistantPreferencesUnavailable')}</p>}
      {!engine && <article className={css.card}>
        <div className={css.row}>
          <div className={css.settingCopy}>
            <h3><IconUsersOutlineRegular />{t('assistantAuto')}</h3>
            <p id={collaborationHint}>{t('assistantAutoHint')}</p>
          </div>
          <Switch label={t('assistantAuto')} describedBy={collaborationHint} checked={!panel.preferencesUnavailable && panel.collaboration}
            disabled={preferencesDisabled} onChange={value => void update(() => collaborate(value))} />
        </div>
      </article>}
      <article className={css.card}>
        <div className={css.row}>
          <h3><IconAgentPresetOutlineRegular />{t(engine ? 'assistantModelPreferences' : 'assistantFollowsChat')}</h3>
          {embedded && refresh}
        </div>
        {!engine && <div className={css.settingCopy}>
          <p>{t('assistantDelegationModel')}</p>
          <p>{t('assistantDelegationFirst')}</p>
          <p>{t('assistantDelegationNext')}</p>
        </div>}
        {!panel.connected ? <p>{t(panel.outdatedAccount ? 'assistantOld' : 'assistantConnect')}</p> :
          engine && <ChatModelField t={t} choices={panel.choices.filter(row => row.engine === engine)}
            value={panel.chatDefaults?.[engine]} disabled={preferencesDisabled}
            onChange={id => void update(() => setChatDefault(engine, id))} />}
        {engine === 'codex' && <EffortField {...codexFields} />}
        <div className={css.actions}>
          {accountButton}
          {engine && <Button size="sm" icon={<IconUsersOutlineRegular />} onClick={() => runtime()}>{t('assistantManage')}</Button>}
        </div>
      </article>
      {!engine && <article className={css.card}>
        <h3><IconCodeOutlineRegular />{t('assistantDetails')}</h3>
        {engines.map(item => <button type="button" key={item} className={css.link} onClick={() => runtime(item)}>
          <span>{t(item === 'claude' ? 'assistantClaudeSettings' : 'assistantCodexSettings')}</span><IconChevronRightOutlineRegular />
        </button>)}
      </article>}
      {engine === 'codex' && <>
        <article className={css.card}>
          <div className={css.row}>
            <h3><IconTerminalOutlineRegular />{t('assistantRuntime')}</h3>
            {panel.desktop && <span className={css.status} data-ready={panel.codexInstalled && !panel.codexFault}>
              {t(panel.codexFault ? 'failed' : panel.codexInstalled ? 'ready' : 'notInstalled')}</span>}
          </div>
          {!panel.desktop ? <p>{t('assistantDesktop')}</p> : <>
            {panel.codexFault ? <p role="alert">{t('assistantUnavailable')}</p> :
              <div className={css.versions}>
                {panel.codexInstalled && <span>{t('assistantInstalled')} {panel.codexVersion ?? t('unknown')}</span>}
                <span>{t('assistantTarget')} {panel.codexTarget}</span>
              </div>}
            <RunnerFields {...codexFields} />
            <div className={css.actions}>
              {(panel.codexFault || !panel.codexInstalled || panel.codexVersion !== panel.codexTarget) &&
                <Button variant="primary" disabled={unavailable} onClick={() => void update(() => prepareCodex(false), 'assistantInstalling')}>
                  {t(panel.codexFault ? 'repair' : panel.codexInstalled ? 'assistantUpdate' : 'assistantInstall')} {panel.codexTarget}</Button>}
              {panel.rollbackAvailable && <Button variant="outline" disabled={unavailable} onClick={() => void update(() => prepareCodex(true), 'assistantInstalling')}>{t('assistantRestore')}</Button>}
            </div>
          </>}
        </article>
        <article className={css.card}>
          <h3><IconShieldOutlineRegular />{t('assistantCodexAccess')}</h3>
          <p>{t('assistantCodexAccessHint')}</p>
        </article>
      </>}
    </>}
  </section>
}
