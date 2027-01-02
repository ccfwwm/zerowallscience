/** Composer submission vocabulary shared by the input and settings domains. */

import type { BusyEnterBehavior } from '../../submission-settings.ts'
import type { ModelSelection } from '@deepseek-ai/dsh-agent/types'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { SessionFace } from '@deepseek-ai/dsh-api-session-controller/client'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Offer compatible engines within one recorded preset. A switch changes the selected model only.
     * @mode bail
     * @param session - The original Session, including its durable model projection.
     * @returns Supported roster ids, a live selection or undefined while incompatible, and a selection operation.
     */
    'conversation/preset-switch'(session: SessionFace): {
      readonly ids: readonly string[]
      readonly current: ObservableSnapshot<string | undefined>
      select(id: string): Promise<string | undefined>
    } | undefined


    /**
     * Resolve the read-only header label for a preset with more than one execution engine.
     * @mode bail
     * @param preset - Recorded Session preset.
     * @param selection - Actual step selection, excluding deferred choices in the composer.
     * @returns A roster id for display only, or undefined to keep the recorded name.
     */
    'conversation/preset-label'(preset: string, selection: ModelSelection | null | undefined): string | undefined

    /**
     * Check readiness before ordinary sends without replacing the Session's model controls.
     * The check receives no draft data. A localized reason keeps the draft and its attachments in the editor.
     * @mode bail
     * @param session - Session addressed by the composer.
     * @returns The first owner's check, or undefined to proceed without a check.
     */
    'conversation/model-control'(session: SessionFace): ((signal: AbortSignal) => Promise<string | undefined>) | undefined
  }
}

export type { BusyEnterBehavior } from '../../submission-settings.ts'

/** Delivery mode requested for one ordinary composer message. */
export type InputSubmitMode = BusyEnterBehavior

/** Keyboard gesture whose delivery mode the submission policy resolves. */
export type ComposerSubmitGesture = 'enter' | 'accelerated'

/** Session facts captured when a message submission starts, before asynchronous command arbitration. */
export interface MessageSubmissionState {
  readonly sessionId?: import('@deepseek-ai/dsh-session/types').SessionId
  readonly model?: { readonly provider: string; readonly name: string; readonly effort?: string }
  readonly runMode: 'default' | 'plan' | 'goal'
  readonly running: boolean
  /** Whether the Session is still blank, so this message is its first. */
  readonly newSession: boolean
  /** Agent preset id the Session records, when known. */
  readonly agentPreset?: string
}

/** Immutable occurrence and delivery intent carried by one composer attempt. */
export interface MessageSubmission {
  readonly timestamp: number
  readonly source?: 'click' | 'enter'
  readonly mode: InputSubmitMode
  readonly state?: MessageSubmissionState
}
