import { delimiter } from 'node:path'
import { expect, it } from 'vitest'
import { desktopNodeEnvironment } from '../src/node-environment.ts'

it('keeps private Desktop launchers out of the Host environment inherited by PTC', () => {
  const environment = { PATH: '/user/bin', HOME: '/user', ELECTRON_RUN_AS_NODE: '1', DSH_DESKTOP_NODE_EXECUTABLE: 'stale' }
  expect(desktopNodeEnvironment('/desktop/node', undefined, environment)).toEqual({
    PATH: '/user/bin', HOME: '/user',
  })
  expect(environment).toMatchObject({ ELECTRON_RUN_AS_NODE: '1', DSH_DESKTOP_NODE_EXECUTABLE: 'stale' })
})

it('provides private launchers only to package installation processes', () => {
  expect(desktopNodeEnvironment('/desktop/node', '/desktop/bin', { PATH: '/user/bin' })).toEqual({
    DSH_DESKTOP_NODE_EXECUTABLE: '/desktop/node',
    PATH: `/desktop/bin${delimiter}/user/bin`,
  })
})
