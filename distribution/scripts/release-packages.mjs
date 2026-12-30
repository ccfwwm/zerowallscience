import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { RETIRED_DESKTOP_PLUGINS as retiredPackages } from '../../packages/util/official-bundles/src/bundles.ts'

export { retiredPackages }

/**
 * Resolve the immutable icon files referenced by the desktop catalog.
 * @param {string} root - Repository directory.
 * @param {Array<{icon?: string}>} plugins - Published catalog rows.
 * @returns {Promise<Map<string, Buffer>>} Relative names and verified file contents.
 */
export async function catalogIcons(root, plugins) {
  const icons = new Map()
  for (const { icon } of plugins) {
    if (icon === undefined || icons.has(icon)) continue
    if (!/^icons\/[a-f0-9]{16}\.png$/.test(icon)) throw new Error('Invalid catalog icon path')
    const bytes = await readFile(join(root, 'market', icon))
    const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
    if (icon !== 'icons/' + hash + '.png') throw new Error('Catalog icon digest mismatch for ' + icon)
    icons.set(icon, bytes)
  }
  return icons
}

/**
 * Enumerate the same live package roots for release validation and archive creation.
 * @param {string} root - Repository directory.
 * @returns {Promise<string[]>} Plugin directories followed by their Science bundle.
 */
export async function releasePackageDirectories(root) {
  const plugins = join(root, 'distribution', 'plugins')
  const entries = await readdir(plugins, { withFileTypes: true })
  // Older checkouts can still have ignored build outputs in retired plugin directories.
  const directories = entries
    .filter(entry => entry.isDirectory() && !retiredPackages.has(entry.name) && !retiredPackages.has('@zerowall/' + entry.name))
    .map(entry => join(plugins, entry.name))
  return [...directories, join(root, 'distribution', 'science')]
}
