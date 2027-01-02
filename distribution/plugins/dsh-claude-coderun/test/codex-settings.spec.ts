import { describe, expect, it } from 'vitest'
import { parseCodexSettings, resolveCodexSettings } from '../src/host/codex-settings.js'

describe('Codex settings', () => {
  it('keeps deployment defaults out of persisted overrides and preserves the configured time range', () => {
    const saved = parseCodexSettings({})
    expect(resolveCodexSettings(saved, {})).toEqual({ startupMs: 45_000, autoInstall: true })
    expect(resolveCodexSettings(saved, { codexStartupMs: 1_500, autoInstall: false })).toEqual({ startupMs: 1_500, autoInstall: false })
    expect(resolveCodexSettings(saved, { codexStartupMs: 300_000 })).toEqual({ startupMs: 300_000, autoInstall: true })
    expect(saved).toEqual({})
  })

  it.each(['low', 'medium', 'high', 'xhigh'])('applies %s reasoning with explicit installation and timeout overrides', (effort) => {
    for (const [startupSeconds, autoInstall] of [[15, false], [180, true]] as const) {
      const saved = parseCodexSettings({ effort, startupSeconds, autoInstall })
      expect(resolveCodexSettings(saved, { codexStartupMs: 60_000, autoInstall: !autoInstall })).toEqual({
        effort, startupMs: startupSeconds * 1000, autoInstall,
      })
    }
  })

  it('rejects invalid files and remote values without reflecting their content', () => {
    for (const value of [
      null, [], 'invalid', { effort: 'off' }, { effort: 'auto' }, { effort: null }, { autoInstall: 1 }, { autoInstall: 'false' },
      { startupSeconds: 14 }, { startupSeconds: 181 }, { startupSeconds: 15.5 }, { startupSeconds: '30' },
      { startupSeconds: Number.NaN }, { startupSeconds: Number.POSITIVE_INFINITY }, { model: 'do-not-echo' },
    ]) {
      expect(() => parseCodexSettings(value)).toThrow(expect.objectContaining({
        code: 'ZEROWALL_CODEX_SETTINGS', message: expect.not.stringContaining('do-not-echo'),
      }))
    }
  })
})
