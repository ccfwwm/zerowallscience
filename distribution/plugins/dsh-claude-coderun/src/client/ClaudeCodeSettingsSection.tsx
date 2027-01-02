import React from 'react'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ClaudeCodeSettingsApi, ClaudeCodeStatus, ClaudeEffectiveSetting, ClaudeGlobalSetting, ClaudeGlobalSettingOption, ClaudeGlobalSettingsView } from '../shared/types.js'
import { CLAUDE_NS, zh, type ClaudeLocaleKey } from './locales.js'
import {
  Button, IconDatabaseOutlineRegular, IconRefreshOutlineRegular, IconShieldOutlineRegular,
  IconSlidersTwoOutlineRegular, IconTerminalOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './AssistantSettings.module.css'
import { GlobalSettingNumber, GlobalSettingSelect, GlobalSettingText } from './upstream/GlobalSettingControls.js'
import { AssistantSettings, type AssistantSettingsActions } from './AssistantSettings.js'

export type ClaudeCodeSettingsSectionProps = PropsLocale<typeof CLAUDE_NS> & InjectFace<ClaudeCodeSettingsApi & { assistants?: AssistantSettingsActions }>

const GLOBAL_SETTING_KEYS = ['outputStyle', 'permissionSelector', 'permissionMode', 'renderer', 'prose', 'maxProcesses', 'contextWindow', 'autoCompactWindow', 'promptCacheTtl', 'subagentPromptCacheTtl'] as const
const sections = [
  { heading: 'globalSettings', icon: IconShieldOutlineRegular, keys: ['permissionSelector', 'permissionMode', 'maxProcesses'] },
  { heading: 'claudeDisplay', icon: IconSlidersTwoOutlineRegular, keys: ['outputStyle', 'renderer', 'prose'] },
  { heading: 'claudeContext', icon: IconDatabaseOutlineRegular, keys: ['contextWindow', 'autoCompactWindow', 'promptCacheTtl', 'subagentPromptCacheTtl'] },
] as const
const EFFECTS = ['immediate', 'new-session', 'next-turn', 'next-worktree', 'restart'] as const
const SOURCES = ['built-in', 'user', 'configured'] as const
const EFFECT_LABELS: Record<typeof EFFECTS[number], ClaudeLocaleKey> = {
  immediate: 'effect_immediate', 'new-session': 'effect_newSession', 'next-turn': 'effect_nextTurn', 'next-worktree': 'effect_nextWorktree', restart: 'effect_restart',
}
const SOURCE_LABELS: Record<ClaudeEffectiveSetting['source'], ClaudeLocaleKey> = {
  auto: 'source_auto', explicit: 'source_explicit', external: 'source_external', clamped: 'source_clamped', unsupported: 'source_unsupported',
}

export function isGlobalSettingsView(value: unknown): value is ClaudeGlobalSettingsView {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const settings = (value as { settings?: unknown }).settings
  return Array.isArray(settings) && settings.every(setting => {
    if (typeof setting !== 'object' || setting === null || Array.isArray(setting)) return false
    const item = setting as Record<string, unknown>
    if (!GLOBAL_SETTING_KEYS.includes(item.key as typeof GLOBAL_SETTING_KEYS[number]) || typeof item.value !== 'string' || !EFFECTS.includes(item.effect as typeof EFFECTS[number])
      || item.available !== undefined && typeof item.available !== 'boolean'
      || item.unavailableReason !== undefined && typeof item.unavailableReason !== 'string') return false
    if (item.kind === 'text') return typeof item.maxLength === 'number' && Number.isInteger(item.maxLength) && item.maxLength > 0
    if (item.kind === 'number') return typeof item.min === 'number' && Number.isSafeInteger(item.min) && typeof item.max === 'number' && Number.isSafeInteger(item.max)
      && item.min > 0 && item.max >= item.min && typeof item.step === 'number' && Number.isSafeInteger(item.step) && item.step > 0
      && (item.presets === undefined || Array.isArray(item.presets) && item.presets.every(preset => typeof preset === 'object' && preset !== null
        && typeof preset.label === 'string' && typeof preset.value === 'string' && (preset.value === 'auto'
          || Number.isSafeInteger(Number(preset.value)) && Number(preset.value) >= (item.min as number) && Number(preset.value) <= (item.max as number))))
    return item.kind === 'select' && Array.isArray(item.options) && item.options.every(option => {
      if (typeof option !== 'object' || option === null || Array.isArray(option)) return false
      const row = option as Record<string, unknown>
      return typeof row.value === 'string' && typeof row.label === 'string' && SOURCES.includes(row.source as typeof SOURCES[number])
    })
  })
}

function statusLabel(status: ClaudeCodeStatus | undefined, t: ClaudeCodeSettingsSectionProps['t']): string {
  if (!status) return t('unavailable')
  if (!status.desktop) return t('desktopOnly')
  if (status.running) return t('running')
  if (status.readiness === 'installing' || status.readiness === 'verifying' || status.readiness === 'checking' || status.readiness === 'failed') return t(status.readiness)
  return status.installed ? t('ready') : t('notInstalled')
}

/**
 * Render the chat default, runtime and the current Host's supported settings.
 * @param props - Host operations and localized copy.
 * @returns The Claude Code settings page.
 */
export function ClaudeCodeSettingsSection(props: ClaudeCodeSettingsSectionProps) {
  const { t } = props
  const translateSetting = (key: string): string => Object.hasOwn(zh, key) ? t(key as ClaudeLocaleKey) : key
  const [status, setStatus] = React.useState<ClaudeCodeStatus>()
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState('')
  const [settingsError, setSettingsError] = React.useState('')
  const [settings, setSettings] = React.useState<ClaudeGlobalSettingsView>()
  const mutation = React.useRef(false)

  const revision = React.useRef(0)
  const statusRevision = React.useRef(0)
  const { globalSettings, status: getStatus } = props

  const readSettings = React.useCallback(async () => {
    const version = ++revision.current
    try {
      const next = await globalSettings?.()
      if (version !== revision.current) return
      if (!isGlobalSettingsView(next)) { setSettings(undefined); setSettingsError(t('unavailable')); return }
      setSettings(next)
      setSettingsError('')
    } catch {
      if (version === revision.current) { setSettings(undefined); setSettingsError(t('unavailable')) }
    }
  }, [globalSettings, t])

  React.useEffect(() => {
    const refresh = async () => {
      if (mutation.current) return
      const version = ++statusRevision.current
      try {
        const next = await getStatus()
        if (version === statusRevision.current) setStatus(next)
      } catch {
        if (version === statusRevision.current) setStatus(undefined)
      }
    }
    void refresh()
    void readSettings()
    const timer = setInterval(() => void refresh(), 3000)
    return () => { ++statusRevision.current; ++revision.current; clearInterval(timer) }
  }, [getStatus, readSettings])

  const assistants = props.assistants
  const setChatDefault: AssistantSettingsActions['setChatDefault'] = async (engine, id) => {
    const panel = await assistants!.setChatDefault(engine, id)
    await readSettings()
    return panel
  }

  const run = async (operation: () => Promise<ClaudeCodeStatus>, confirm = false) => {
    if (mutation.current) return
    if (confirm && !window.confirm(t('uninstallConfirm'))) return
    mutation.current = true
    setBusy(true)
    setError('')
    ++statusRevision.current
    try { setStatus(await operation()); await readSettings() } catch { setError(t('operationFailed')) } finally { mutation.current = false; setBusy(false) }
  }

  const installed = status?.installed === true && status.readiness !== 'failed'
  const saveSetting = async (key: string, value: string) => {
    // Renderer changes apply next turn and prose/max-process changes may be
    // made while a task is running. Runtime installation retains its own gate.
    if (mutation.current || status?.desktop !== true) return
    mutation.current = true
    setBusy(true)
    setSettingsError('')
    const version = ++revision.current
    try {
      const next = await props.updateGlobalSettings?.({ [key]: value })
      if (version !== revision.current) return
      if (isGlobalSettingsView(next)) setSettings(next)
      else setSettingsError(t('settingsSaveFailed'))
    } catch { setSettingsError(t('settingsSaveFailed')) } finally { mutation.current = false; setBusy(false) }
  }

  const labelForOption = (key: string, option: ClaudeGlobalSettingOption): string => {
    if (key === 'promptCacheTtl' || key === 'subagentPromptCacheTtl') {
      if (option.value === 'auto') return t('settingAuto')
      if (option.value === '5m') return t('cacheFiveMinutes')
      if (option.value === '1h') return t('cacheOneHour')
    }
    const translationKey = `settingOption_${key}_${option.value}`
    const translated = translateSetting(translationKey)
    return translated === translationKey ? option.label : translated
  }

  const visibleSettings = settings?.settings.filter(setting => (setting.key !== 'prose' || settings.settings.find(item => item.key === 'renderer')?.value !== 'native')
    && (setting.key !== 'permissionMode' || settings.settings.find(item => item.key === 'permissionSelector')?.value !== 'native'))
  const field = (setting: ClaudeGlobalSetting) => {
    const key = `setting_${setting.key}`
    const label = translateSetting(key)
    const effectLabel = t(EFFECT_LABELS[setting.effect])
    const hint = translateSetting(`settingHint_${setting.key}`)
    const id = `claude-setting-${setting.key}`
    const disabled = busy || status?.desktop !== true || setting.available === false
    const display = (value: string) => value === 'auto' ? t('settingAuto') : value
    return <div className={css.settingRow} key={setting.key}>
      <div className={css.settingCopy}>
        <label htmlFor={id}>{label}</label>
        <p id={`${id}-hint`}>{setting.available === false ? translateSetting(setting.unavailableReason ?? 'unavailable') : hint === `settingHint_${setting.key}` ? t('settingEffect', { effect: effectLabel }) : `${hint} · ${effectLabel}`}</p>
        {setting.effective && <small>{t('effectiveSetting', { requested: display(setting.effective.requested), effective: display(setting.effective.effective), source: t(SOURCE_LABELS[setting.effective.source]) })}{setting.effective.reason ? ` · ${setting.effective.reason}` : ''}</small>}
      </div>
      {setting.kind === 'select' ? <GlobalSettingSelect id={id} describedBy={`${id}-hint`} setting={setting} label={label} disabled={disabled} labelFor={option => labelForOption(setting.key, option)} onChange={value => void saveSetting(setting.key, value)} />
        : setting.kind === 'number' ? <GlobalSettingNumber id={id} describedBy={`${id}-hint`} setting={setting} label={label} disabled={disabled} autoLabel={t('settingAuto')} invalidMessage={t('numericInputInvalid')} presetLabel={t('numericPresets')} customLabel={t('numericCustom')} onChange={value => void saveSetting(setting.key, value)} />
          : <GlobalSettingText id={id} describedBy={`${id}-hint`} setting={setting} label={label} disabled={disabled} onChange={value => void saveSetting(setting.key, value)} />}
    </div>
  }
  return <section className={css.root} aria-label={t('title')} aria-busy={busy}>
    <header className={css.pageHeader}>
      <div><h2>{t('title')}</h2><p>{t('description')}</p></div>
      <span className={css.status} data-ready={installed} role="status">{statusLabel(status, t)}</span>
    </header>
    {assistants && <AssistantSettings {...assistants} engine="claude" t={t}
      setChatDefault={setChatDefault} />}
    {settingsError && <p role="alert">{settingsError}</p>}
    {!settings && !settingsError && <p>{t('globalSettingsLoading')}</p>}
    {sections.map(({ heading, icon: Icon, keys }) => {
      const rows = keys.flatMap(key => visibleSettings?.filter(setting => setting.key === key) ?? [])
      if (!rows.length) return null
      return <article className={css.card} key={heading}>
        <h3><Icon />{t(heading)}</h3>
        {rows.map(field)}
      </article>
    })}
    <article className={css.card}>
      <div className={css.row}>
        <h3><IconTerminalOutlineRegular />{t('runtimeTitle')}</h3>
        <Button size="sm" icon={<IconRefreshOutlineRegular size={14} />} variant="outline" disabled={busy}
          onClick={() => void run(() => props.status())}>{t('refreshDiagnostics')}</Button>
      </div>
      {status?.desktop && <div className={css.diagnostics}>
        <span>{t('runtimeVersion')}</span><code>{status.version ?? t('unknown')}</code>
        <span>{t('path')}</span><code>{status.executablePath ?? t('pathUnavailable')}</code>
      </div>}
      {status?.diagnostic && <p role="alert">{status.diagnostic}</p>}
      <div className={css.actions}>
        {status?.desktop && <Button variant={installed ? 'outline' : 'primary'} disabled={busy || status.running || status.readiness === 'installing' || status.readiness === 'verifying'}
          onClick={() => void run(() => props.install())}>{status.readiness === 'failed' ? t('repair') : installed ? t('update') : t('install')}</Button>}
        {status?.rollbackAvailable && <Button variant="outline" disabled={busy || status.running} onClick={() => void run(() => props.rollback())}>{t('rollback')}</Button>}
        {installed && <Button disabled={busy || status.running} onClick={() => void run(() => props.uninstall(), true)}>{t('uninstall')}</Button>}
      </div>
      {status?.desktop && <p>{t('note')}</p>}
      {error && <p role="alert">{error}</p>}
    </article>
  </section>
}
