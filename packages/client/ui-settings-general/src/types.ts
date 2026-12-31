/** Type-only Electron update declarations shared by the settings UI and Desktop compatibility checks. */

/** Classified failure copy selected by the Web locale without exposing raw updater diagnostics. */
export type DesktopUpdateFailureKind =
  | 'configuration'
  | 'check'
  | 'check-network'
  | 'download'
  | 'download-network'
  | 'download-space'
  | 'download-permission'
  | 'download-busy'
  | 'install'
  | 'install-network'
  | 'stop-failed'
  | 'tasks-unavailable'
  | 'fullscreen-timeout'

/** Public semantic preload fields consumed by the settings row. */
export interface DesktopUpdatePresentation {
  /** Whether the installed application supplies an update source. */
  readonly installedVersion?: string
  readonly prompt?: 'available' | 'ready'
  readonly configured?: boolean
  /** Time of the last successful metadata check. */
  readonly checkedAt?: string
  readonly phase: 'idle' | 'checking' | 'available' | 'downloading' | 'verifying' | 'installing' | 'ready' | 'error'
  readonly version?: string
  readonly releaseDate?: string
  readonly releaseNotes?: string
  readonly percent?: number
  readonly failure?: DesktopUpdateFailureKind
  readonly hostRuntime?: HostRuntimeUpdateState
  readonly configurationError?: DesktopChannelState['error']
}

/** Independent Host Runtime update state shown beside the Desktop release state. */
export interface HostRuntimeUpdateState {
  readonly phase: 'idle' | 'checking' | 'available' | 'downloading' | 'extracting' | 'verifying' | 'staged' | 'error'
  /** Typed recovery reason. The renderer never displays raw runtime diagnostics. */
  readonly failure?: 'trust-unconfigured'
  readonly activeVersion?: string
  readonly candidateVersion?: string
  readonly changes?: readonly { readonly name: string; readonly from: string; readonly to: string }[]
  readonly message?: string
  readonly downloadedBytes?: number
  readonly totalBytes?: number
  readonly percent?: number
}

/** Optional carrier API; it cannot select artifacts or authorize installation. */
export interface DesktopUpdateBridge {
  readonly channels?: DesktopChannelBridge
  status(): Promise<DesktopUpdatePresentation>
  open(): Promise<void>
  check?(): Promise<void>
  prepare?(): Promise<void>
  restart?(): Promise<void>
  dismiss?(): Promise<void>
  website?(): Promise<void>
  hostRuntimeCheck(component?: string): Promise<void>
  hostRuntimeStage(): Promise<void>
  hostRuntimeRestart(): Promise<void>
  subscribe(listener: (state: DesktopUpdatePresentation) => void): () => void
}

/** Shared carrier status for the account row and collapsed sidebar badge. */
export interface DesktopUpdateView {
  readonly presentation?: DesktopUpdatePresentation
  readonly failed: boolean
  readonly opening: boolean
}

/** Shell-owned channel choices exposed through the isolated preload. */
export type DesktopUpdateChannel = 'nightly' | 'stable' | 'develop'

/** Current runtime selection and application status; failure never implies a successful switch. */
export interface DesktopChannelState {
  readonly channel: DesktopUpdateChannel | null
  readonly unlocked: boolean
  readonly changing: boolean
  readonly error?: 'read' | 'format' | 'channel' | 'cleanup'
}

/** Outcome of one UI action; failures are not global updater state. */
export type DesktopChannelChangeResult =
  | { readonly kind: 'applied' | 'unchanged'; readonly state: DesktopChannelState }
  | { readonly kind: 'failed'; readonly state: DesktopChannelState; readonly reason: 'save' | 'format' | 'permission' | 'apply' | 'uncertain' }

/** UI choices persist in the shell configuration, independently of Host settings. */
export interface DesktopChannelBridge {
  /** @returns Current shell selection and application status, without reading disk again. */
  get(): Promise<DesktopChannelState>
  /**
   * @param channel - Explicit user choice to persist and apply.
   * @returns The resulting selection or failure; it does not authorize installation.
   */
  set(channel: DesktopUpdateChannel): Promise<DesktopChannelChangeResult>
  /** @returns The result of explicitly confirming nightly eligibility and selecting nightly. */
  unlockNightly(): Promise<DesktopChannelChangeResult>
  /**
   * @param listener - Receives changes made from any Desktop window.
   * @returns Removes this window's subscription.
   */
  subscribe(listener: (state: DesktopChannelState) => void): () => void
}
