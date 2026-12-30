/** Resolve compatible desktop plugin releases without installing a package during discovery. */
import semver from 'semver'

interface Release {
  readonly version: string
  readonly requires?: Readonly<Record<string, string>>
}

interface Target {
  readonly name: string
  readonly version: string
}

/**
 * Keep compatible installed dependencies and choose the smallest stable upgrade for each unsatisfied floor.
 * Revisit raised floors until all dependencies agree, including cyclic references.
 * @param requested - Explicitly selected version, which may never be substituted.
 * @param installed - Active versions of the installation's updatable bundles.
 * @param available - DSH-compatible, registry-backed releases.
 * @returns Additional targets for confirmation or the first unsatisfied requirement.
 */
export function linkedUpdates(requested: Target, installed: ReadonlyMap<string, string>,
  available: ReadonlyMap<string, readonly Release[]>): { linkedUpdates?: Target[]; dependencyConflict?: string } {
  const selected = new Map([[requested.name, requested.version]])
  const queue = [requested]
  for (const target of queue) {
    const release = available.get(target.name)?.find(item => item.version === target.version)
    if (!release) return { dependencyConflict: target.name + '@' + target.version }
    for (const [name, floor] of Object.entries(release.requires ?? {})) {
      const current = selected.get(name) ?? installed.get(name)
      if (current !== undefined && semver.satisfies(current, floor, { includePrerelease: true })) continue
      const next = current === undefined || name === requested.name ? undefined : semver.minSatisfying(
        (available.get(name) ?? []).map(item => item.version).filter(version => semver.gt(version, current)), floor)
      if (!next) return { dependencyConflict: name + '@' + floor }
      selected.set(name, next)
      queue.push({ name, version: next })
    }
  }
  selected.delete(requested.name)
  return selected.size === 0 ? {} : { linkedUpdates: Array.from(selected, ([name, version]) => ({ name, version })) }
}

/**
 * Check actual dependencies of every active bundle against the final generation, including unchanged dependents.
 * @param manifests - Package metadata read from candidate and installed package directories.
 * @param managed - Names supplied by the Desktop installation and eligible for overrides.
 */
export function validateLinkedUpdates(manifests: ReadonlyMap<string, {
  readonly version?: string
  readonly peerDependencies?: Readonly<Record<string, string>>
  readonly dependencies?: Readonly<Record<string, string>>
}>, managed: ReadonlySet<string>): void {
  for (const [owner, pkg] of manifests) {
    for (const [name, range] of Object.entries({ ...pkg.dependencies, ...pkg.peerDependencies })) {
      if (!managed.has(name)) continue
      const version = manifests.get(name)?.version
      if (!version || !semver.satisfies(version, range, { includePrerelease: true })) {
        throw new Error(owner + ' requires ' + name + '@' + range + ' (selected ' + String(version) + ')')
      }
    }
  }
}
