/** Composer submission vocabulary shared by the input and settings domains. */

import type { BusyEnterBehavior } from '../../submission-settings.ts'
import type { SessionFace } from '@deepseek-ai/dsh-api-session-controller/client'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * A dedicated model picker can replace the default model command and check readiness before ordinary sends.
     * The check receives no draft data. A localized reason keeps the draft and its attachments in the editor.
     * @mode bail
     * @param session - Session addressed by the composer or model command.
     * @returns The first owner's check, or undefined to use standard model selection.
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
