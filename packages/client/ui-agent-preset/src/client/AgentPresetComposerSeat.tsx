/**
 * Offers a preset until a turn runs under the recorded choice. Profiles may offer a separate new Session after that.
 * Closing the notice or selecting a preset
 * dismisses it browser-wide. Typing through it hides it only for that Session until reload.
 * @see [Use this package](../../README.md#use-this-package)
 */

import { useCallback, useEffect } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: pulls the ui-conversation SlotMap merge (the composer tool row).
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-agent-preset-registry/types'
import type { AgentPresetSeatInjected } from './AgentPresetSeat.tsx'
import { isBuiltInPreset, presetDisplayText } from './locales.ts'
import { currentPreset } from './settings-store.ts'
import { PresetPicker } from './PresetPicker.tsx'
import css from './AgentPresetComposerSeat.module.css'

/** Registration-side business face of the composer chip: the chip face plus the notice's dismissal. */
export interface AgentPresetComposerSeatInjected extends AgentPresetSeatInjected {
  hooks: AgentPresetSeatInjected['hooks'] & {
    /** True once the notice was dismissed in this browser; bound by the renderer as useComposerNoticeDismissed. */
    composerNoticeDismissed: ObservableSnapshot<boolean>
    /** Sessions whose notice stepped aside for the editor; bound by the renderer as useComposerNoticeYielded. */
    composerNoticeYielded: ObservableSnapshot<readonly SessionId[]>
  }
  /** Start a separate conversation in the current workspace, keeping the original Session intact. */
  startWithMode: ((id: string) => void) | undefined
  /** Remember the dismissal: the notice's close button, or a pick from this chip's menu. */
  dismissComposerNotice: () => void
  /** Hide the notice in this Session without dismissing it: the user turned to the editor it covers. */
  yieldComposerNotice: () => void
}

/** Full component props. */
export type AgentPresetComposerSeatProps =
  PropsRuntime<'conversation.input.left'>
  & PropsLocale<'settings.agentPreset'>
  & InjectFace<AgentPresetComposerSeatInjected>

/**
 * Render the composer agent-preset chip.
 * @param props - composed slot props.
 * @returns the chip, its notice until dismissed, and any pending selection refusal, or null for a Session whose log
 * has no started turn, a fixed Session without the new-session option, or a view other than the main one.
 */
export function AgentPresetComposerSeat({
  sessionId, useSessions, useSessionRetainInfo, load, select, dismissRefusal, dismissComposerNotice, yieldComposerNotice,
  useAgentPresetSeat, useComposerNoticeDismissed, useComposerNoticeYielded, startWithMode, t,
}: AgentPresetComposerSeatProps) {
  const noticeDismissed = useComposerNoticeDismissed(value => value)
  const noticeYielded = useComposerNoticeYielded(sessions => sessions.includes(sessionId))
  const state = useAgentPresetSeat(snapshot => snapshot)
  // The chip controller follows the main view's Session, as the new-session chip does.
  const main = useSessionRetainInfo(info => (info?.retainedBy.mainView ?? 0) > 0)
  const selectable = useSessions((sessions) => {
    const values = sessions.byId[sessionId]?.projectionValues
    // `sessionListMetadata.blank`, not the summary's `blank`: it changes with `agentPresetSelectable`, in the frame
    // of the Session's first `turn/start`. The summary's `blank` clears earlier, when this page's first prompt is
    // accepted, and a new Session would show the chip until that frame arrives.
    return values?.sessionListMetadata?.blank === false ? values.agentPresetSelectable : undefined
  })
  const startNew = selectable === false && startWithMode !== undefined
  const offered = main && (selectable === true || startNew)

  useEffect(() => {
    if (offered) void load()
  }, [offered, load])

  // A pick shows that the user found the menu, so the notice has done its work.
  const pick = useCallback((id: string): Promise<string | undefined> => {
    if (startNew) {
      startWithMode(id)
      return Promise.resolve(undefined)
    }
    dismissComposerNotice()
    return select(id)
  }, [dismissComposerNotice, select, startNew, startWithMode])

  if (!offered) return null

  const name = presetDisplayText(currentPreset(state, state.current), t).name
  // The notice names Agent Mode and Chat mode, so it shows only where the menu offers both.
  const namesOfferedPresets = state.options.some(option => option.id === 'ptc' && isBuiltInPreset(option))
    && state.options.some(option => option.id === 'chat' && isBuiltInPreset(option))
  return (
    <PresetPicker
      key={startNew ? 'new' : 'current'}
      state={startNew ? { ...state, current: '' } : state}
      chooseMode={startNew}
      select={pick}
      dismissRefusal={dismissRefusal}
      hint={startNew ? t('newSessionHint') : t('composerSeatHint')}
      menuHeading={startNew ? t('newSessionHint') : undefined}
      triggerLabel={startNew ? t('newSessionLabel') : t('composerSeatLabel', { name })}
      side="top"
      classes={{ trigger: css.seat, icon: css.seatIcon, label: css.seatLabel, chevron: css.chevron }}
      label={startNew ? t('newSessionLabel') : name}
      notice={startNew || noticeDismissed || !namesOfferedPresets || noticeYielded
        ? undefined
        : {
          title: t('composerNoticeTitle'),
          body: t('composerNoticeBody'),
          closeLabel: t('close'),
          onClose: dismissComposerNotice,
          onYield: yieldComposerNotice,
        }}
      t={t}
    />
  )
}
