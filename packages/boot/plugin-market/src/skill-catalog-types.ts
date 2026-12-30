/** An immutable ZIP shared by one or more independently versioned releases. */
export interface SkillArchive {
  readonly url: string
  readonly bytes: number
  readonly sha256: string
}

/** Exact release selected by a user. */
export interface SkillTarget {
  readonly id: string
  readonly version: string
}

/** Online skill listings and the application's existing skill importer. */
export interface MarketSkill extends SkillArchive, SkillTarget {
  readonly title: Record<string, string>
  readonly description: Record<string, string>
  readonly names: string[]
  readonly publishedAt?: string | undefined
  /** Old indexes publish only archive metadata. */
  readonly source?: string | undefined
  readonly notes?: Record<string, string> | undefined
  readonly instructionSha256?: string | undefined
  readonly suite?: { id: string; title: Record<string, string>; names: string[] }
  /** Offer a first installation in the update center for this catalog release. */
  readonly includeInUpdates?: boolean | undefined
}

/** Catalog state retains successful listings when a refresh fails. */
export interface MarketSkillCatalog {
  readonly available: boolean
  readonly fetchedAt: string
  readonly entries: readonly (MarketSkill & {
    readonly status: 'available' | 'installed' | 'update' | 'local'
    readonly installedVersion?: string
    readonly removable?: boolean
  })[]
  readonly error?: { readonly code: 'catalog' | 'integrity' | 'changed' | 'install' | 'partial' | 'unavailable'; readonly diagnostic: string }
}

/** A verified archive may contain more skills than the user selected. */
export interface SkillSelection extends SkillTarget {
  readonly name: string
  readonly instructionSha256?: string | undefined
  readonly source: string
  readonly notes?: Record<string, string> | undefined
}

/** One confirmed change in the existing market. */
export type SkillChange = { action: 'install'; targets: readonly SkillTarget[] } | { action: 'remove'; target: SkillTarget }

/** An application's effective global skill or an explicit removal of a bundled skill. */
export interface InstalledSkill {
  readonly name: string
  readonly origin: 'local' | 'bundled' | 'market' | 'removed'
  readonly version?: string | undefined
}

/** The application's skill manager owns imports and enablement. */
export interface MarketSkillInstaller {
  /** @returns Effective global skills, including disabled entries. */
  installed(): Promise<readonly (InstalledSkill | string)[]>
  /**
   * Import verified bytes through the existing skill manager and retain prior enablement.
   * @param path - Temporary verified ZIP file, valid until the promise settles.
   * @param names - Complete set of archive members declared by the manifest.
   * @param selected - Exact releases to publish, leaving unselected skills untouched.
   * @returns Completion after import and enablement are committed.
   */
  install(path: string, names: readonly string[], selected: readonly SkillSelection[]): Promise<void>
  /**
   * Withdraw only the confirmed market import, retaining its files.
   * @param name - Skill name.
   * @param version - Installed version shown at confirmation.
   * @returns Completion after management state is saved.
   */
  remove?(name: string, version: string): Promise<void>
}
