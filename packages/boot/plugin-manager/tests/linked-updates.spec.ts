import { expect, it } from 'vitest'
import { linkedUpdates, validateLinkedUpdates } from '../src/linked-updates.ts'

const installed = new Map([['image', '1.0.0'], ['cloud', '1.1.0'], ['tools', '1.0.0']])
const requested = { name: 'image', version: '2.0.0' }
const releases = new Map([
  ['image', [{ version: '2.0.0', requires: { cloud: '>=2.0.0' } }]],
  ['cloud', [{ version: '3.0.0' }, { version: '2.0.0', requires: { tools: '>=1.2.0' } }]],
  ['tools', [{ version: '1.2.0', requires: { image: '>=2.0.0' } }]],
])

it('links only the smallest compatible transitive updates and closes a cycle', () => {
  expect(linkedUpdates(requested, installed, releases)).toEqual({ linkedUpdates: [
    { name: 'cloud', version: '2.0.0' }, { name: 'tools', version: '1.2.0' },
  ] })
  expect(linkedUpdates(requested, new Map(installed).set('cloud', '2.1.0'), releases)).toEqual({})
})

it('refuses missing releases and refuses changes to the requested version', () => {
  const missing = new Map(releases)
  missing.delete('tools')
  expect(linkedUpdates(requested, installed, missing)).toEqual({ dependencyConflict: 'tools@>=1.2.0' })
  const cycle = new Map(releases)
  cycle.set('tools', [{ version: '1.2.0', requires: { image: '>=3.0.0' } }])
  expect(linkedUpdates(requested, installed, cycle)).toEqual({ dependencyConflict: 'image@>=3.0.0' })
})

it('checks unchanged dependents before sealing a staged generation', () => {
  const graph = new Map([['image', { version: '1.0.0', peerDependencies: { cloud: '^1.0.0' } }], ['cloud', { version: '2.0.0' }]])
  expect(() => validateLinkedUpdates(graph, new Set(installed.keys()))).toThrow('image requires cloud')
})
