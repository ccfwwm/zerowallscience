/**
 * Framework-free boot page and failure report. It remains available when a
 * client plugin fails because React arrives only with the UI renderer.
 * @module @deepseek-ai/dsh-client-web/src/boot-page
 */
import type { LoaderEntryState } from './loader-status.ts'
import css from './boot-page.module.css'
import { bootLocales } from './boot-locales.ts'

/** Carrier-owned branding available before plugin activation. */
export interface BootPageOptions {
  readonly name: string
  readonly locale: string
  readonly artwork?: string
  readonly logo?: string
}

/** Create a div with one module class and optional text. */
function div(className: string | undefined, text?: string): HTMLDivElement {
  const el = document.createElement('div')
  el.className = className ?? ''
  if (text !== undefined) el.textContent = text
  return el
}

const stages = ['services', 'modules', 'plugins', 'interface'] as const
type Stage = typeof stages[number]

/** Kernel-owned page mounted below the application's root element. */
export class BootPage {
  private readonly root: HTMLDivElement
  private readonly card: HTMLDivElement
  private readonly wordmark: HTMLDivElement
  private readonly spinner: HTMLDivElement
  private readonly hint: HTMLDivElement
  private readonly progress: HTMLDivElement
  private readonly stageLabel: HTMLDivElement
  private readonly stepLabel: HTMLDivElement
  private readonly bar: HTMLDivElement
  private readonly fill: HTMLDivElement
  private readonly entries: HTMLDivElement
  private readonly elapsed: HTMLDivElement
  private readonly slow: HTMLDivElement
  private readonly startedAt = performance.now()
  private timer: ReturnType<typeof setInterval> | undefined
  private readonly steps: HTMLLIElement[] = []
  private stage: Stage = 'services'
  private readonly states = new Map<string, LoaderEntryState>()
  private readonly active = new Set<string>()
  private total = 0
  private failure: string | undefined
  private readonly labels: typeof bootLocales.en | typeof bootLocales.zh

  /**
   * Build and attach the boot page.
   * @param container - Application mount point.
   * @param options - Optional carrier branding and initial language.
   */
  constructor(container: HTMLElement, options?: BootPageOptions) {
    this.labels = (options?.locale ?? document.documentElement.lang).startsWith('zh') ? bootLocales.zh : bootLocales.en
    this.root = div(css.boot)
    this.root.dataset.dshBoot = ''
    this.root.setAttribute('role', 'status')
    if (options) this.root.dataset.branded = ''
    if (options?.artwork !== undefined) {
      const artwork = document.createElement('img')
      artwork.className = css.artwork ?? ''
      artwork.src = options.artwork
      artwork.alt = ''
      artwork.addEventListener('error', () => { artwork.hidden = true }, { once: true })
      this.root.append(artwork)
    }
    this.card = div(css.card)
    this.wordmark = div(css.identity)
    if (options?.logo !== undefined) {
      const logo = document.createElement('img')
      logo.className = css.logo ?? ''
      logo.src = options.logo
      logo.alt = ''
      logo.addEventListener('error', () => { logo.parentElement?.remove() }, { once: true })
      const mark = div(css.mark)
      mark.append(logo)
      this.wordmark.append(mark)
    }
    this.wordmark.append(div(css.wordmark, options?.name ?? 'HARNESS'), div(css.description, this.labels.description))
    this.spinner = div(css.spinner)
    this.spinner.dataset.dshBootSpinner = ''
    this.hint = div(css.hint, options === undefined ? this.labels.genericLoading : this.labels.loading)
    this.progress = div(css.progress)
    this.stageLabel = div(css.stage)
    this.stepLabel = div(css.meta)
    const heading = div(css.progressRow)
    heading.append(this.stageLabel, this.stepLabel)
    this.bar = div(css.progressBar)
    this.bar.setAttribute('role', 'progressbar')
    this.fill = div(css.progressFill)
    this.bar.append(this.fill)
    this.entries = div(css.meta)
    this.elapsed = div(css.meta)
    this.elapsed.setAttribute('aria-live', 'off')
    const detail = div(css.progressRow)
    detail.append(this.entries, this.elapsed)
    this.slow = div(css.slow, this.labels.slow)
    this.slow.hidden = true
    if (options) {
      const steps = document.createElement('ol')
      steps.className = css.steps ?? ''
      for (const label of this.labels.steps) {
        const step = document.createElement('li')
        step.textContent = label
        steps.append(step)
        this.steps.push(step)
      }
      this.progress.append(steps)
    }
    this.progress.append(heading, this.bar, detail, this.slow)
    this.card.append(this.wordmark, this.spinner, this.hint, this.progress)
    this.root.append(this.card)
    container.append(this.root)
    this.updateProgress()
    this.updateElapsed()
    this.timer = setInterval(() => { this.updateElapsed() }, 1000)
  }

  /**
   * Display the startup stage reached by the boot kernel; elapsed time does not advance it.
   * @param stage - Services, resource loading, plugin activation, or renderer handoff.
   */
  setStage(stage: Stage): void {
    this.stage = stage
    this.updateProgress()
    if (!this.slow.hidden) this.updateElapsed()
  }

  /**
   * Set the complete loader roster used by the plugin count and progress bar.
   * @param total - Complete boot roster size.
   */
  setTotal(total: number): void {
    this.total = total
    this.updateProgress()
  }

  /**
   * Project one loader entry's fiber state.
   * @param id - Loader entry name.
   * @param state - Projected fiber state.
   */
  setState(id: string, state: LoaderEntryState): void {
    this.states.set(id, state)
    if (state === 'active') this.active.add(id)
    this.updateProgress()
    this.render()
  }

  /**
   * Display the boot failure report.
   * @param message - Failure report text.
   */
  fail(message: string): void {
    this.failure = message
    this.stop()
    this.render()
  }

  /** Stop elapsed-time updates before renderer handoff or native recovery without detaching the page. */
  stop(): void {
    clearInterval(this.timer)
    this.timer = undefined
    this.root.dataset.stopped = ''
  }

  /** Detach the page before or after the UI renderer takes the mount point. */
  dispose(): void {
    this.stop()
    this.root.remove()
  }

  /** Redraw the state-dependent content below the wordmark. */
  private render(): void {
    const failed = [...this.states].filter(([, state]) => state === 'failed').map(([id]) => id)
    if (this.failure === undefined && failed.length === 0) {
      if (this.spinner.parentElement !== this.card) {
        this.card.replaceChildren(this.wordmark, this.spinner, this.hint, this.progress)
      }
      return
    }
    const report = div(css.failed)
    this.stop()
    const details = document.createElement('details')
    const summary = document.createElement('summary')
    summary.textContent = this.labels.details
    details.append(summary)
    for (const id of failed) details.append(div(css.failedItem, id))
    if (this.failure !== undefined) details.append(div(css.failedItem, this.failure))
    report.append(div(css.failedTitle, this.labels.failed))
    if (this.failure !== undefined) {
      const reload = document.createElement('button')
      reload.type = 'button'
      reload.textContent = this.labels.reload
      reload.addEventListener('click', () => { window.location.reload() })
      report.append(div(css.hint, this.labels.recovery), reload)
    }
    report.append(details)
    this.card.replaceChildren(this.wordmark, report)
  }

  /** Grow the rotating arc monotonically as loader entries activate. */
  private updateProgress(): void {
    const ratio = this.total === 0 ? 0 : Math.min(this.active.size / this.total, 1)
    this.spinner.style.setProperty('--dsh-boot-arc', `${String(Math.round(72 + ratio * 216))}deg`)
    const current = stages.indexOf(this.stage)
    if (this.progress.dataset.dshBootStage !== this.stage) {
      this.progress.dataset.dshBootStage = this.stage
      this.steps.forEach((step, index) => {
        step.toggleAttribute('data-complete', index < current)
        if (index === current) step.setAttribute('aria-current', 'step')
        else step.removeAttribute('aria-current')
      })
    }
    this.stageLabel.textContent = this.labels[this.stage]
    this.stepLabel.textContent = this.labels.step(current + 1)
    this.bar.setAttribute('aria-label', this.labels[this.stage])
    const counted = this.total > 0 && (this.stage === 'plugins' || this.stage === 'interface')
    this.bar.dataset.indeterminate = String(!counted)
    if (counted) {
      this.bar.setAttribute('aria-valuemin', '0')
      this.bar.setAttribute('aria-valuemax', String(this.total))
      this.bar.setAttribute('aria-valuenow', String(Math.min(this.active.size, this.total)))
      this.fill.style.width = `${String(Math.round(ratio * 100))}%`
      this.entries.textContent = this.labels.entries(Math.min(this.active.size, this.total), this.total)
    } else {
      this.bar.removeAttribute('aria-valuemin')
      this.bar.removeAttribute('aria-valuemax')
      this.bar.removeAttribute('aria-valuenow')
      this.fill.style.removeProperty('width')
      this.entries.textContent = ''
    }
  }

  private updateElapsed(): void {
    const seconds = Math.max(0, Math.floor((performance.now() - this.startedAt) / 1000))
    this.elapsed.textContent = this.labels.elapsed(seconds)
    this.slow.hidden = seconds < 20
    if (this.slow.hidden) return
    let waiting: string | undefined
    if (this.stage === 'plugins') {
      for (const [name, state] of this.states) {
        if (state === 'loading') { waiting = name; break }
        if (state === 'pending') waiting ??= name
      }
    }
    const hint = waiting === undefined ? this.labels.slow : this.labels.waiting(waiting) + ' ' + this.labels.slow
    if (this.slow.textContent !== hint) this.slow.textContent = hint
  }
}
