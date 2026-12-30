import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Startup policy for optional Electron shell preferences, independent of the Host. */
import { DesktopSettingsFile, type DesktopUpdatePreferences } from './settings-file.ts'

/** Startup preferences for the Linux tray and optional test-auth popup. */
export interface DesktopSettings {
  readonly startup?: { readonly launchAtLogin?: boolean }
  readonly linuxTrayEnabled: boolean
  readonly updates: Pick<DesktopUpdatePreferences, 'allowTestAuthPopupWindow'>
}

/**
 * Initialize the shared document explicitly at startup, then resolve shell preferences independently.
 * @param userData - Electron userData, independent of DSH_HOME.
 * @param defaultChannel - Package default for installations without a saved channel.
 * @returns Resolved startup preferences. The Linux tray defaults on and the test-auth popup defaults off.
 */
export async function readDesktopSettings(userData: string, defaultChannel: 'stable' | 'develop' = 'stable'): Promise<DesktopSettings> {
  const file = new DesktopSettingsFile(userData)
  const initialized = await file.initialize(defaultChannel)
  const writeError = initialized.kind === 'error' && initialized.error.problem.kind === 'write' ? initialized.error : undefined
  const result = writeError ? await file.read() : initialized
  if (writeError) {
    try { console.warn(`desktop settings: initialization failed for ${file.path}, will recheck on next startup`, writeError) } catch (_error) {
      // Logging must not block updates.
    }
  }
  const preference = result.kind === 'ready' ? result.fields.allowTestAuthPopupWindow : undefined
  const tray = result.kind === 'ready' ? result.fields.linuxTrayEnabled : undefined
  if (tray?.kind === 'invalid') {
    try { console.warn(`desktop settings: ${file.path}: linuxTrayEnabled must be a boolean`) } catch (_logError) {
      // An unavailable diagnostic stream must not block startup or discard other preferences.
    }
  }
  const linuxTrayEnabled = tray?.kind === 'valid' ? tray.value : true
  const startup = result.kind === 'ready' ? result.document.startup : undefined
  const launch = record(startup) ? startup.launchAtLogin : undefined
  if (preference?.kind === 'valid' || typeof launch === 'boolean') return {
    linuxTrayEnabled,
    updates: { allowTestAuthPopupWindow: preference?.kind === 'valid' && preference.value },
    ...(typeof launch === 'boolean' ? { startup: { launchAtLogin: launch } } : {}),
  }
  const error = result.kind === 'error' ? result.error : preference?.kind === 'invalid' ? preference.error : undefined
  if (error) {
    try { console.warn(`desktop settings: ${file.path}: using defaults because settings could not be loaded`, error) } catch (_logError) {
      // Optional popup settings remain disabled even when diagnostic output is unavailable.
    }
  }
  return { linuxTrayEnabled, updates: { allowTestAuthPopupWindow: false } }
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
