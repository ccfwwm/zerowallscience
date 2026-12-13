/** Check the wrapper and native libraries against their own release pins. */

/**
 * Read the exact wrapper and native package versions from an isolated pnpm lock.
 * @param records - Lockfile package records.
 * @param version - Wrapper pin from the DSH Office package.
 * @param wrapper - Installed wrapper manifest from the frozen workspace.
 * @returns Verified package versions by name.
 */
export function verifyOfficeVersions(records, version, wrapper) {
  const kit = '@deepseek-ai/libreoffice-kit'
  if (wrapper.name !== kit || wrapper.version !== version) throw new Error('Unexpected Office wrapper')
  const expected = new Map([[kit, version]])
  for (const [name, pin] of Object.entries(wrapper.optionalDependencies)) {
    if (name.startsWith(kit + '-')) expected.set(name, pin)
  }
  if (expected.size === 1) throw new Error('Office wrapper has no native engine declarations')
  const actual = new Map()
  for (const key of Object.keys(records)) {
    if (!key.startsWith(kit + '@') && !key.startsWith(kit + '-')) continue
    const at = key.indexOf('@', 1)
    const name = key.slice(0, at)
    const resolved = key.slice(at + 1)
    if (expected.get(name) !== resolved) throw new Error('Unexpected Office dependency ' + key)
    actual.set(name, resolved)
  }
  for (const name of expected.keys()) {
    if (!actual.has(name)) throw new Error('Missing Office dependency ' + name)
  }
  return Object.fromEntries(actual)
}
