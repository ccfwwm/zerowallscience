import type { AiCloudAccountView } from './AiCloudAccountButton.js'

export function gatewayPlatformUrl(baseUrl = 'https://code.aicodeme.xyz'): string | undefined {
  try {
    const url = new URL(baseUrl)
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !['hkcode.aicodeme.xyz', 'code.aicodeme.xyz', 'code.aicodeme.cn'].includes(url.hostname)) return undefined
    return url.origin
  } catch { return undefined }
}

export function accountConnection(account?: AiCloudAccountView, unavailable = false): 'loading' | 'online' | 'offline' | 'expired' | 'unavailable' {
  if (account === undefined) return unavailable ? 'unavailable' : 'loading'
  if (account.autoLoginRetryable) return 'unavailable'
  if (account.status === 'authExpired') return 'expired'
  return account.status === 'signedIn' ? 'online' : 'offline'
}

export function openPlatform(url: string): void { window.open(url, '_blank', 'noopener,noreferrer') }
