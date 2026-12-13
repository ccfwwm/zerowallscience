import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verifyOfficeVersions } from './office-versions.mjs'

const kit = '@deepseek-ai/libreoffice-kit'
const native = kit + '-win32-x64'
const wrapper = { name: kit, version: '0.2.5', optionalDependencies: { [native]: '0.2.4', koffi: '3.1.1' } }
const valid = { [kit + '@0.2.5']: {}, [native + '@0.2.4']: {} }

test('accepts the exact native dependency pinned by the wrapper', () => {
  assert.deepEqual(verifyOfficeVersions(valid, '0.2.5', wrapper), { [kit]: '0.2.5', [native]: '0.2.4' })
})

test('rejects duplicate, missing and unknown Office versions', () => {
  for (const invalid of [{}, { [kit + '@0.2.5']: {} }, { ...valid, [kit + '@0.2.4']: {} },
    { ...valid, [native + '@0.2.5']: {} }, { ...valid, [kit + '-other@0.2.4']: {} }]) {
    assert.throws(() => verifyOfficeVersions(invalid, '0.2.5', wrapper), /Office/)
  }
  assert.throws(() => verifyOfficeVersions(valid, '0.2.4', wrapper), /wrapper/)
})
