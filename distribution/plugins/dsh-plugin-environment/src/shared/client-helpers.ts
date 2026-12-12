import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ZeroWallKey } from '../client/legacy-locales.js'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { 'zerowall.environment.legacy': ZeroWallKey }
}

export const NS = 'zerowall.environment.legacy'

export function unwrapRemoteResult<T>(operation: string, result: RemoteResult<T>): T {
  if (!result.ok) throw new Error(`${operation} failed: ${result.error.code}: ${result.error.message}`)
  return result.value
}
