/** Build the owned registry subpath without republishing a modified official package. */
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import './sync-registry.mjs'
const target = new URL('../src/host/registry.ts', import.meta.url)
await import('../../../scripts/build-plugin.mjs')
await build({ entryPoints: [fileURLToPath(target)], outfile: 'lib/registry.js', bundle: true, platform: 'node', format: 'esm', target: 'node24', packages: 'external' })
