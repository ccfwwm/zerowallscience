/** Select one DSH release for direct, transitive and peer dependencies of isolated plugins. */
import { releaseFamily } from '../../scripts/release/families.ts'

/**
 * Pin every published DSH package independently of its depth in the resolved tree.
 * @param root - Repository root.
 * @param version - DSH version declared by the root manifest.
 * @returns Exact pnpm overrides for the DSH release.
 */
export function dshOverrides(root, version) {
  const family = releaseFamily('dsh')
  const members = family.members(root)
  family.verifyVersions(members)
  if (members[0]?.version !== version) throw new Error('DSH release differs from the root manifest')
  return Object.fromEntries(members.map(member => [member.name, version]))
}
