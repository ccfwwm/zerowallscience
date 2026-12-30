import { expect, it } from 'vitest'
import { acceptsRuntime, componentChanges, runtimeVersions } from '../src/runtime-components.ts'
import type { HostRuntimeManifest } from '../src/host-runtime.ts'

const carrier = { productVersion: '9.2.8', dshVersion: '0.4.1-alpha.1', hostProtocolVersion: '4', electronVersion: '44.7.0',
  nodeAbi: '137', nodeVersion: '24.22.3', toolNodeVersion: '24.22.3', frontendVersion: '0.4.1-alpha.1',
  libreOfficeKitVersion: '0.1.5', pnpmVersion: '11.28.5', pythonVersion: '3.12.14', platform: 'darwin' as const, arch: 'arm64' as const }

const candidate: HostRuntimeManifest = { ...carrier, schemaVersion: 1, product: 'zerowall-science', runtimeVersion: '9.2.9',
  payload: { path: '.update/host-runtime.tgz', bytes: 10, sha256: 'a'.repeat(64) },
  signature: { algorithm: 'ed25519', keyId: 'test', value: 'test' },
  components: { target: 'host-node', frontend: carrier.frontendVersion, hostNode: '24.22.4', toolNode: carrier.toolNodeVersion,
    includeHostNode: true, includeTools: false } }

it('changes the Host independently and reports every linked component', () => {
  expect(acceptsRuntime(candidate, carrier)).toBe(true)
  const active = runtimeVersions(carrier)
  expect(componentChanges(active, candidate, carrier)).toEqual([{ name: 'host-node', from: '24.22.3', to: '24.22.4' }])
  expect(componentChanges(active, { ...candidate, dshVersion: '0.4.1' }, carrier).map(row => row.name)).toEqual(['dsh', 'host-node'])
  expect(() => componentChanges({ ...active, python: '3.12.15' }, candidate, carrier)).toThrow('downgrade')
  expect(() => componentChanges(runtimeVersions(carrier, candidate), candidate, carrier)).toThrow('unchanged')
})

it('rejects incompatible carriers and missing executables', () => {
  for (const change of [{ nodeAbi: '149' }, { hostProtocolVersion: '5' }, { arch: 'x64' }, { productVersion: '9.3.0' },
    { dshVersion: '0.5.0' }, { pythonVersion: '3.12.15' }, { components: { ...candidate.components!, includeHostNode: false } }] as const) {
    expect(acceptsRuntime({ ...candidate, ...change }, carrier)).toBe(false)
  }
})
