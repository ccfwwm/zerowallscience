import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import { bundlePatchPaths, composeEntries, createRuntimeResolution, loadOverlayPatches, readProfileManifest, type ProfileLayer } from '@deepseek-ai/dsh-app-boot'
import { desktopMarketDefaults, desktopModeDefaults, loadDesktopProfile } from '../src/profile.ts'

const directories: string[] = []
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }) })

it('resolves built-in plugins declared by Desktop Host and preserves the existing profile', async () => {
  const root = mkdtempSync(join(tmpdir(), 'zerowall-desktop-profile-'))
  directories.push(root)
  const write = (path: string, value: object | string) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value))
  }
  write(join(root, 'node_modules/@deepseek-ai/dsh-desktop-host/package.json'), { name: '@deepseek-ai/dsh-desktop-host', version: '0.2.2-alpha.2', dependencies: { '@zerowall/test-plugin': '1.0.0' } })
  write(join(root, 'node_modules/@zerowall/test-plugin/package.json'), { name: '@zerowall/test-plugin', version: '1.0.0', dsh: { bundle: { patch: './cordis.patch.yml' } } })
  write(join(root, 'node_modules/@zerowall/test-plugin/cordis.patch.yml'), '- insert:\n    - id: test\n      name: "@zerowall/test-plugin"\n')
  const profileDir = join(root, 'home/profiles/desktop')
  write(join(profileDir, 'package.json'), { name: 'desktop', private: true, dsh: { profile: { bundles: ['@zerowall/test-plugin'] } } })
  const patchPath = join(profileDir, 'cordis.patch.yml')
  const original = '- id: existing\n  config: { value: retained }\n'
  write(patchPath, original)
  const { profile, installAnchor } = loadDesktopProfile(root, profileDir)
  const resolution = await createRuntimeResolution({ installAnchor, profile, home: join(root, 'home') })
  expect(resolution.entries).toContainEqual(expect.objectContaining({ name: '@zerowall/test-plugin', scope: 'installation' }))
  expect(profile.patches).not.toContainEqual({ id: 'ui-settings-account', disabled: true })
  expect(readFileSync(patchPath, 'utf8')).toBe(original)
})

it('uses the desktop client packages rather than published peers of bundled plugins', async () => {
  const root = mkdtempSync(join(tmpdir(), 'zerowall-desktop-peers-'))
  directories.push(root)
  const write = (path: string, value: object) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(value))
  }
  const client = '@deepseek-ai/dsh-client-ui-layout'
  const plugin = '@zerowall/test-plugin'
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { dependencies: Record<string, string> }
  expect(manifest.dependencies[client]).toBe('workspace:*')
  write(join(root, 'node_modules/@deepseek-ai/dsh-desktop-host/package.json'), {
    name: '@deepseek-ai/dsh-desktop-host', version: '0.2.2-alpha.2',
    dependencies: { [plugin]: '1.0.0', [client]: '0.2.2-alpha.2' },
  })
  const desktopClient = join(root, 'node_modules', client)
  write(join(desktopClient, 'package.json'), { name: client, version: '0.2.2-alpha.2' })
  write(join(root, 'node_modules', plugin, 'package.json'), { name: plugin, version: '1.0.0', peerDependencies: { [client]: '0.2.2-alpha.2' } })
  write(join(root, 'node_modules', plugin, 'node_modules', client, 'package.json'), { name: client, version: '0.2.2-alpha.2' })
  const profileDir = join(root, 'home/profiles/desktop')
  write(join(profileDir, 'package.json'), { name: 'desktop', private: true, dsh: { profile: { bundles: [] } } })
  const { profile, installAnchor } = loadDesktopProfile(root, profileDir)
  const resolution = await createRuntimeResolution({ installAnchor, profile, home: join(root, 'home') })
  expect(resolution.entries.find(entry => entry.name === client)?.packageDir).toBe(realpathSync.native(desktopClient))
})

it('retires the duplicate catalog page while retaining its package and skill receipts', () => {
  const root = mkdtempSync(join(tmpdir(), 'zerowall-retired-catalog-'))
  directories.push(root)
  const write = (path: string, value: object | string) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value))
  }
  const oldCatalog = '@zerowall/dsh-plugin-online-catalog'
  write(join(root, 'node_modules/@deepseek-ai/dsh-desktop-host/package.json'), { name: '@deepseek-ai/dsh-desktop-host', version: '0.2.2-alpha.2', dependencies: {} })
  const profileDir = join(root, 'home/profiles/desktop')
  write(join(profileDir, 'package.json'), { name: 'desktop', private: true, dependencies: { [oldCatalog]: '0.1.1' }, dsh: { profile: { bundles: [oldCatalog] } } })
  const patchPath = join(profileDir, 'cordis.patch.yml')
  write(patchPath, '- id: retained\n  config: { value: true }\n')
  const receipts = join(root, 'home/zerowall-online-catalog/skills.json')
  write(receipts, { 'literature-review': '0.5.7' })

  loadDesktopProfile(root, profileDir)

  const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8')) as {
    dependencies: Record<string, string>
    dsh: { profile: { bundles: string[] } }
  }
  expect(manifest.dsh.profile.bundles).toEqual([])
  expect(manifest.dependencies[oldCatalog]).toBe('0.1.1')
  expect(readFileSync(patchPath, 'utf8')).toContain('retained')
  expect(readFileSync(receipts, 'utf8')).toContain('literature-review')
})


it('ships one market using live catalogs and reuses existing skill receipts', () => {
  expect(desktopMarketDefaults('C:/isolated-home').filter(entry => entry.id === 'plugin-market')).toEqual([{ id: 'plugin-market', config: {
    indexes: ['https://zerowall.chengxunkeji.cn/stable/catalog/dsh-0.4/plugins.json'],
    skillIndexUrl: 'https://zerowall.chengxunkeji.cn/stable/catalog/skills.json',
    skillReceiptDir: join('C:/isolated-home', 'zerowall-online-catalog'),
  } }])
})

function modeLayer(relative: string): ProfileLayer {
  const packageDir = fileURLToPath(new URL('../../../' + relative, import.meta.url))
  const manifest = readProfileManifest('dsh', packageDir)
  if (!manifest.name || !manifest.dsh?.bundle) throw new Error('Missing mode bundle in ' + relative)
  const patchPaths = bundlePatchPaths(packageDir, manifest.dsh.bundle)
  return { packageName: manifest.name, packageDir, patchPaths, patches: patchPaths.flatMap(path => loadOverlayPatches('dsh', path)) }
}

it('offers all four installed DSH modes alongside the managed engines while preserving plugin declarations and user choices', () => {
  const layers = ['packages/bundle/base', 'packages/bundle/web-app', 'distribution/science',
    'distribution/plugins/dsh-claude-coderun'].map(modeLayer)
  const bundles = layers.map(layer => layer.patches)
  const defaults = desktopModeDefaults(layers)
  const source = composeEntries(bundles)
  const desktop = composeEntries([...bundles, defaults])
  const config = (entries: typeof source, id: string) => entries.find(entry => entry.id === id)?.config as Record<string, unknown>
  expect(config(desktop, 'agent-preset-registry')).toMatchObject({ default: 'ptc', legacyEnabled: true })
  expect(config(desktop, 'ui-agent-preset')).toMatchObject({ chatEnabled: true })
  expect(config(source, 'preset-minimal')).toHaveProperty('availability', 'hidden')
  expect(config(desktop, 'preset-minimal')).not.toHaveProperty('availability')
  expect(config(desktop, 'preset-standard')).toHaveProperty('availability', 'legacy')
  for (const [row, id, tool] of [
    ['preset-ptc', 'ptc', 'tool-registry-ptc'],
    ['preset-chat', 'chat', 'tool-registry-native'],
    ['preset-standard', 'standard', 'tool-fs'],
    ['preset-minimal', 'minimal', 'persistent-shell'],
    ['preset-claude', 'claude', 'persona'],
    ['preset-zerowall-codex', 'codex', 'persona'],
  ] as const) {
    const mode = config(desktop, row)
    expect(mode.id).toBe(id)
    expect(mode.plugins).toEqual(config(source, row).plugins)
    expect(mode.plugins).toContainEqual(expect.objectContaining({ id: tool }))
  }
  const saved = composeEntries([...bundles, defaults, [
    { id: 'agent-preset-registry', config: { default: 'ptc', selectedDefault: 'codex', legacyEnabled: false } },
    { id: 'ui-agent-preset', config: { chatEnabled: false } },
  ]])
  expect(config(saved, 'agent-preset-registry')).toMatchObject({ selectedDefault: 'codex', legacyEnabled: false })
  expect(config(saved, 'ui-agent-preset')).toHaveProperty('chatEnabled', false)
  expect(desktopModeDefaults([])).toEqual([])
})
