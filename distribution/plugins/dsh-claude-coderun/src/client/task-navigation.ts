/** Each Session's active Chat view owns one set of starts for the current turn. */
export class TaskNavigation {
  private readonly seen = new WeakMap<object, { turn: number, calls: Set<string> }>()

  /**
   * Consume a start even when the user is reading another tab or the window is narrow.
   * @param view - Live Chat node store, replaced when its Session binding ends.
   * @param turn - Turn containing this start.
   * @param call - Tool call id.
   * @param surface - Current foreground Session and panel availability.
   * @returns Whether this start should reveal the task panel.
   */
  shouldReveal(view: object, turn: number, call: string, surface: { foreground: boolean, wide: boolean, occupied: boolean }): boolean {
    let current = this.seen.get(view)
    if (!current || current.turn < turn) {
      current = { turn, calls: new Set() }
      this.seen.set(view, current)
    }
    if (current.turn !== turn || current.calls.has(call)) return false
    current.calls.add(call)
    return surface.foreground && surface.wide && !surface.occupied
  }
}
