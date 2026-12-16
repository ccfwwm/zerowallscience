/** Low-overhead Desktop startup milestones and event-loop stall evidence. */
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export type DesktopStartupMilestone = 'main-started' | 'window-created' | 'first-paint'
  | 'host-started' | 'host-ready' | 'workspace-ready' | 'renderer-ready' | 'input-ready'

interface MilestoneRecord {
  readonly milestone: DesktopStartupMilestone
  readonly elapsedMs: number
}

interface StartupReport {
  readonly schemaVersion: 1
  readonly startedAt: string
  readonly platform: NodeJS.Platform
  readonly arch: string
  readonly milestones: readonly MilestoneRecord[]
  readonly eventLoop: { readonly maxDelayMs: number; readonly meanDelayMs: number; readonly exceeds100ms: boolean; readonly stalls: number }
}

/** Collect startup timings without retaining user data or stack traces. */
export class DesktopStartupDiagnostics {
  private readonly started = performance.now()
  private readonly startedAt = new Date().toISOString()
  private readonly milestones: MilestoneRecord[] = []
  private readonly delay = monitorEventLoopDelay({ resolution: 20 })
  private finished: Promise<void> | undefined
  private stalls = 0
  private tick = performance.now()
  private readonly sampler = setInterval(() => {
    const now = performance.now()
    if (now - this.tick > 120) this.stalls++
    this.tick = now
  }, 20).unref()
  private readonly deadline = setTimeout(() => { this.finish() }, 120_000).unref()

  /** @param path - Absolute report path under the Desktop logs directory. */
  constructor(private readonly path: string) {
    this.delay.enable()
  }

  /** @param milestone - User-visible startup phase. */
  mark(milestone: DesktopStartupMilestone): void {
    if (this.finished || this.milestones.some(record => record.milestone === milestone)) return
    this.milestones.push({ milestone, elapsedMs: Math.round((performance.now() - this.started) * 100) / 100 })
  }

  /** @returns The same pending report write for every end-of-startup signal. */
  finish(): Promise<void> {
    if (this.finished) return this.finished
    clearTimeout(this.deadline)
    clearInterval(this.sampler)
    this.delay.disable()
    const maxDelayMs = Number.isFinite(this.delay.max) ? this.delay.max / 1e6 : 0
    const meanDelayMs = Number.isFinite(this.delay.mean) ? this.delay.mean / 1e6 : 0
    const report: StartupReport = {
      schemaVersion: 1, startedAt: this.startedAt, platform: process.platform, arch: process.arch,
      milestones: this.milestones,
      eventLoop: {
        stalls: this.stalls, maxDelayMs: Math.round(maxDelayMs * 100) / 100, meanDelayMs: Math.round(meanDelayMs * 100) / 100,
        exceeds100ms: maxDelayMs > 100,
      },
    }
    this.finished = mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
      .then(() => writeFile(this.path, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 }))
      .catch(error => console.warn('Desktop startup diagnostics could not be saved', error))
    return this.finished
  }
}
