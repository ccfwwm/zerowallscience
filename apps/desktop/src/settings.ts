import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Startup policy for optional Electron shell preferences, independent of the Host. */
import { DesktopSettingsFile, type DesktopUpdatePreferences } from './settings-file.ts'

/** Resolved popup preference; channel failures do not disable a valid popup preference. */
export interface DesktopSettings {
  readonly startup?: { readonly launchAtLogin?: boolean }
  readonly updates: Pick<DesktopUpdatePreferences, 'allowTestAuthPopupWindow'>
}

/**
 * Initialize the shared document explicitly at startup, then resolve the popup preference.
 * @param userData - Electron userData, independent of DSH_HOME.
 * @returns Validated popup preference, or false with a diagnostic on failure; changes require restart.
 */
export async function readDesktopSettings(userData: string): Promise<DesktopSettings> {
  const file = new DesktopSettingsFile(userData)
  const result = await file.initialize()
  const preference = result.kind === 'ready' ? result.fields.allowTestAuthPopupWindow : undefined
  const startup = result.kind === 'ready' ? result.document.startup : undefined
  const launch = record(startup) ? startup.launchAtLogin : undefined
  if (preference?.kind === 'valid' || typeof launch === 'boolean') return {
    updates: { allowTestAuthPopupWindow: preference?.kind === 'valid' && preference.value },
    ...(typeof launch === 'boolean' ? { startup: { launchAtLogin: launch } } : {}),
  }
  const error = result.kind === 'error' ? result.error : preference?.kind === 'invalid' ? preference.error : undefined
  if (error) {
    try { console.warn(`desktop settings: ${file.path}: using defaults because settings could not be loaded`, error) } catch (_logError) {
      // Optional popup settings remain disabled even when diagnostic output is unavailable.
    }
  }
  return { updates: { allowTestAuthPopupWindow: false } }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Persist the user's startup preference without replacing unrelated shell settings. */
export function writeDesktopLaunchAtLogin(userData: string, enabled: boolean): void {
  const directory = join(userData, 'desktop')
  const path = join(directory, 'settings.json')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  let value: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (!record(parsed) || (parsed.startup !== undefined && !record(parsed.startup))) {
      throw new Error('expected a JSON object with an optional startup object')
    }
    value = parsed
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const startup = record(value.startup) ? value.startup : {}
  const temporary = `${path}.${randomUUID()}.tmp`
  writeFileSync(temporary, `${JSON.stringify({ ...value, startup: { ...startup, launchAtLogin: enabled } }, null, 2)}\n`,
    { flag: 'wx', mode: 0o600 })
  try {
    renameSync(temporary, path)
  } catch (error) {
    try { unlinkSync(temporary) } catch (_cleanupError) { /* The original write error remains authoritative. */ }
    throw error
  }
}
