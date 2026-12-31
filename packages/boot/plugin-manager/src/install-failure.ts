/**
 * What a failed pnpm run was, read off how it ended and what it printed:
 * pnpm names its failures with stable `ERR_PNPM_*` codes and Node's errno
 * names, which the run's captured tail carries whatever the locale.
 * @module @deepseek-ai/dsh-plugin-manager/install-failure
 */

import type { PluginInstallFailureKind } from './types.ts'

/** How a run ended, beyond its exit code. */
export interface InstallFailureFacts {
  /** The output tail the failure reports. */
  readonly log: string
  /** The spawn error, when the child never ran. */
  readonly cause?: unknown
  /** Whether the run outlived its bound. */
  readonly timedOut?: boolean
}

/**
 * Read the missing exact spec from a registry diagnostic, excluding paths, URLs and credential-bearing specs.
 * @param log - Captured output of an install that reported no matching version.
 * @returns A scoped or unscoped package with its version, or undefined when the source cannot be identified.
 */
export function unavailableVersion(log: string): string | undefined {
  const spec = /\bNo matching version found for ((?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*@\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?)(?=\s|$)/iu
  return spec.exec(log)?.[1]
}

/** Patterns in the order they decide: a specific code before the generic network family. */
const LOG_KINDS: readonly [PluginInstallFailureKind, RegExp][] = [
  ['build-blocked', /ERR_PNPM_IGNORED_BUILDS|Ignored build scripts|ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED/],
  ['not-found', /ERR_PNPM_FETCH_404|\bE404\b|404 Not Found|Not Found - GET/],
  ['no-matching-version', /ERR_PNPM_NO_MATCHING_VERSION|\bETARGET\b|No matching version/],
  ['disk-full', /\bENOSPC\b|no space left on device/i],
  ['permission', /\bEACCES\b|\bEPERM\b|permission denied/i],
  ['integrity', /ERR_PNPM_TARBALL_INTEGRITY|ERR_PNPM_BAD_TARBALL_SIZE|\bEINTEGRITY\b/],
  ['unknown', /The requested URL returned error: 40[134]\b/],
  ['network', /\bUND_ERR_(?:DESTROYED|SOCKET|CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT)\b/u],
  ['network', /\bENOTFOUND\b|\bECONNRESET\b|\bETIMEDOUT\b|\bECONNREFUSED\b|\bEAI_AGAIN\b|ERR_PNPM_META_FETCH_FAIL|ERR_PNPM_FETCH_5\d\d|ERR_PNPM_FETCH_TIMEOUT|\bFETCH_ERROR\b|socket hang up|Could not resolve host|unable to access/],
]

/**
 * Classify a failed run.
 * @param facts - how the run ended and what it printed.
 * @returns the kind, `unknown` when nothing in the facts names one.
 */
export function classifyInstallFailure(facts: InstallFailureFacts): PluginInstallFailureKind {
  if (facts.timedOut === true) return 'timeout'
  if ((facts.cause as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return 'pnpm-missing'
  for (const [kind, pattern] of LOG_KINDS) {
    if (pattern.test(facts.log)) return kind
  }
  return 'unknown'
}
