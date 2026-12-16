import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { DesktopStartupDiagnostics } from '../src/startup-diagnostics.ts'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

it('writes bounded startup milestones without user data', async () => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-startup-diagnostics-'))
  roots.push(root)
  const path = join(root, 'nested', 'startup.json')
  const diagnostics = new DesktopStartupDiagnostics(path)
  diagnostics.mark('main-started')
  diagnostics.mark('window-created')
  diagnostics.mark('first-paint')
  diagnostics.mark('host-ready')
  diagnostics.mark('renderer-ready')
  diagnostics.mark('input-ready')
  const written = diagnostics.finish()
  expect(diagnostics.finish()).toBe(written)
  await written
  const report = JSON.parse(await readFile(path, 'utf8')) as {
    milestones: Array<{ milestone: string; elapsedMs: number }>
    eventLoop: { maxDelayMs: number; meanDelayMs: number; exceeds100ms: boolean }
  }
  expect(report.milestones.map(row => row.milestone)).toEqual([
    'main-started', 'window-created', 'first-paint', 'host-ready', 'renderer-ready', 'input-ready',
  ])
  expect(report.milestones.every(row => Number.isFinite(row.elapsedMs) && row.elapsedMs >= 0)).toBe(true)
  expect(Number.isFinite(report.eventLoop.maxDelayMs)).toBe(true)
  expect(Number.isFinite(report.eventLoop.meanDelayMs)).toBe(true)
})
