/** Desktop profile composition anchored in the package that carries desktop plugins. */
import { join } from 'node:path'
import { composeEntries, loadProfileDirectory, type ProfileLayer } from '@deepseek-ai/dsh-app-boot'
import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'

/**
 * Load built-in plugins from Desktop Host without rewriting user settings.
 * @param runtimeDir - Runtime project containing Desktop Host and its dependencies.
 * @param profileDir - User-owned desktop profile directory.
 * @returns Profile and installation anchor consumed by the normal DSH launcher.
 */
export function loadDesktopProfile(runtimeDir: string, profileDir: string) {
  const installAnchor = join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'package.json')
  const loaded = loadProfileDirectory('dsh', profileDir, installAnchor)
  return { profile: loaded, installAnchor }
}

/**
 * Offer the installed DSH modes before explicit profile settings take precedence.
 * @param layers - Active Desktop bundles, in application order.
 * @returns Default patches preserving each declaration's own plugins and the deployment default.
 */
export function desktopModeDefaults(layers: readonly ProfileLayer[]): PatchOptions[] {
  const defaults: PatchOptions[] = []
  for (const entry of composeEntries(layers.map(layer => layer.patches))) {
    const config = entry.config as Record<string, unknown> | undefined
    if (entry.id === 'agent-preset-registry' && entry.name === '@deepseek-ai/dsh-agent-preset-registry') {
      defaults.push({ id: entry.id, config: { legacyEnabled: true, ...config } })
    }
    if (entry.id === 'ui-agent-preset' && entry.name === '@deepseek-ai/dsh-client-ui-agent-preset') {
      defaults.push({ id: entry.id, config: { chatEnabled: true, ...config } })
    }
    if (entry.id === 'preset-minimal' && entry.name === '@deepseek-ai/dsh-agent-preset'
      && config?.id === 'minimal' && config.name === undefined && config.availability === 'hidden') {
      // Cordis replaces the whole config, including the original platform-specific tool rows.
      const { availability: _availability, ...visible } = config
      defaults.push({ id: entry.id, config: visible })
    }
  }
  return defaults
}

/**
 * Configure Desktop's existing Discover market with independently published catalogs.
 * @param home - Selected Harness home containing previous online skill receipts.
 * @returns Launcher defaults below explicit user configuration.
 */
export function desktopMarketDefaults(home: string): PatchOptions[] {
  return [
    ...['creation-recommendations', 'client-ui-creation-recommendations', 'plugin-recommendations',
      'client-ui-plugin-recommendations', 'remote-connection'].map(id => ({ id, disabled: true })),
    { id: 'plugin-market', config: {
      indexes: ['https://zerowall.chengxunkeji.cn/stable/catalog/dsh-0.4/plugins.json'],
      skillIndexUrl: 'https://zerowall.chengxunkeji.cn/stable/catalog/skills.json',
      skillReceiptDir: join(home, 'zerowall-online-catalog'),
    } }]
}
