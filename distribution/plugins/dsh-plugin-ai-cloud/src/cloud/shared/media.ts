import type { AiCloudMediaModel } from '../../account/shared/types.js'

export interface MediaSelection { groupId: string; modelId: string; profileId: string; operation: string }
export type MediaReference = { mediaType: string; name?: string; role?: string; duration?: number; properties?: Record<string, unknown> } & (
  { base64: string; url?: never } | { url: string; base64?: never }
)
export interface MediaRequest extends MediaSelection {
  requestId: string
  prompt: string
  parameters?: { size?: string; quality?: string; duration?: number; resolution?: string; aspect_ratio?: string; n?: number; seed?: number; [key: string]: unknown }
  references?: MediaReference[]
  mask?: MediaReference
  async?: boolean
}
export interface MediaArtifact {
  key: string; mediaType: string; bytes?: number; duration?: number; sha256?: string
  revisedPrompt?: string; quality?: string
}
export interface MediaTask {
  requestId: string; taskId?: string; account: string; gateway: string; selection: MediaSelection
  parametersHash: string; status: string; artifacts: MediaArtifact[]; artifactsPending?: boolean; createdAt: string; updatedAt: string
  diagnostics?: MediaDiagnostics
  error?: string
}
export interface MediaDiagnostics {
  stage: 'prepared' | 'attempted' | 'accepted'
  requestHash: string; request: Record<string, unknown>; response?: unknown
  references: Record<string, number>; upstream?: unknown
}
export interface MediaCatalog { models: AiCloudMediaModel[]; status: string; error?: string }

export interface ZeroWallMedia {
  preview?(input: MediaRequest): Promise<MediaDiagnostics>
  catalog(refresh?: boolean): Promise<MediaCatalog>
  estimate(input: MediaRequest): Promise<{ currency: string; maximumCharge?: string; total?: string }>
  submit(input: MediaRequest, signal?: AbortSignal): Promise<MediaTask>
  query(requestId: string, signal?: AbortSignal): Promise<MediaTask>
  wait(requestId: string, timeoutMs?: number, signal?: AbortSignal): Promise<MediaTask>
  list(): Promise<MediaTask[]>
  download(requestId: string, artifactKey: string, signal?: AbortSignal): Promise<{ bytes: Uint8Array; mediaType: string; sha256: string; duration?: number }>
}
