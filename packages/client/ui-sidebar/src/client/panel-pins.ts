/** Local pin choices for the global panel launchers. */
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'

/** Panel whose launcher always shows and never enters the customization list. */
export const FIXED_PANEL_ID = 'plugins'

const NO_PANELS: readonly string[] = []
const PIN_KEY = 'dsh.sidebar.hidden-panels.v1'

function validPins(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(id => typeof id === 'string' && id.length > 0 && id !== FIXED_PANEL_ID)
    && new Set(value).size === value.length
}

/** Unpinned panel ids and their only mutation. */
export interface PanelPins {
  /** Unpinned panel ids; ids of panels that are not registered stay listed. */
  readonly unpinned: ObservableSnapshot<readonly string[]>
  /**
   * Pin or unpin one panel launcher; the fixed panel is ignored.
   * @param id - Panel id.
   * @param pinned - Whether the launcher is manually pinned.
   */
  readonly setPinned: (id: string, pinned: boolean) => void
}

/**
 * Restore this device’s hidden launchers. Invalid preferences leave all panels visible.
 * @returns Unpinned panel ids and the pin mutation.
 */
export function createPanelPins(): PanelPins {
  const store = createSnapshotStore(NO_PANELS, { persist: { name: PIN_KEY } })
  if (!validPins(store.getSnapshot())) store.set(NO_PANELS)
  return {
    unpinned: store,
    setPinned: (id, pinned) => {
      const current = store.getSnapshot()
      if (id === FIXED_PANEL_ID || pinned !== current.includes(id)) return
      const next = pinned ? current.filter(entry => entry !== id) : [...current, id]
      store.set(next)
    },
  }
}
