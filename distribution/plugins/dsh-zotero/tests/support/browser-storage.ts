/** Isolated browser storage for jsdom workers without a Node localStorage file. */
import { vi } from 'vitest'

if (typeof window !== 'undefined') {
  const values = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    get length() { return values.size },
    key: (index: number) => Array.from(values.keys())[index] ?? null,
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    removeItem: (key: string) => { values.delete(key) },
    setItem: (key: string, value: string) => { values.set(key, String(value)) },
  } satisfies Storage)
}
