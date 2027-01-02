/** Validated Codex overrides for the managed runtime and delegated requests. */
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'
import type { CodexSettings } from '../shared/types.js'

/** Startup deadline when neither the user nor the deployment specifies one. */
export const DEFAULT_CODEX_STARTUP_MS = 45_000

const overrides = z.strictObject({
  effort: z.enum(['low', 'medium', 'high', 'xhigh']).optional(),
  startupSeconds: z.number().int().min(15).max(180).optional(),
  autoInstall: z.boolean().optional(),
})

/**
 * @param value - Complete settings document from disk or the settings form.
 * @returns Validated overrides. An empty document restores deployment and model defaults.
 * @throws HarnessError if a key or value is unsupported. The error never includes input data.
 */
export function parseCodexSettings(value: unknown): CodexSettings {
  const parsed = overrides.safeParse(value)
  if (!parsed.success) {
    throw new HarnessError('Codex 设置无效。请检查推理强度、启动超时（15–180 秒）和自动安装选项，或恢复默认设置。', 'ZEROWALL_CODEX_SETTINGS')
  }
  return parsed.data
}

/**
 * @param settings - Validated user overrides, with the startup timeout in whole seconds.
 * @param config - Deployment defaults. Its millisecond timeout retains the full configured range.
 * @returns Effective runtime options. Omitted effort leaves the choice to the model.
 */
export function resolveCodexSettings(settings: CodexSettings, config: { codexStartupMs?: number; autoInstall?: boolean }): {
  startupMs: number
  autoInstall: boolean
  effort?: CodexSettings['effort']
} {
  return {
    startupMs: settings.startupSeconds === undefined ? config.codexStartupMs ?? DEFAULT_CODEX_STARTUP_MS : settings.startupSeconds * 1000,
    autoInstall: settings.autoInstall ?? config.autoInstall ?? true,
    ...(settings.effort === undefined ? {} : { effort: settings.effort }),
  }
}
