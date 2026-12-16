/** Check the isolated plugin install against the current DSH release. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import manifest from '../../package.json' with { type: 'json' }
import { dshOverrides } from './isolated-versions.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))

test('pins the CLI and DSH packages even without a direct plugin dependency', () => {
  const pins = dshOverrides(root, manifest.version)
  assert.equal(pins['@deepseek-ai/dsh'], manifest.version)
  assert.equal(pins['@deepseek-ai/dsh-brand'], manifest.version)
  assert.equal(pins['@deepseek-ai/dsh-desktop'], undefined)
  assert.equal(pins['@deepseek-ai/libreoffice-kit'], undefined)
  assert.deepEqual([...new Set(Object.values(pins))], [manifest.version])
})

test('rejects a root version that differs from the DSH release', () => {
  assert.throws(() => dshOverrides(root, '0.0.0-other'), /root manifest/)
})
