/** Type declarations for the Windows package coordinator. */

/**
 * Select the application, NSIS installer and generated uninstaller, preserving third-party signatures.
 * @param directory Windows output directory.
 * @param version Stable product version.
 * @param certificate Base64 public DER certificate.
 * @returns Electron-builder signing hook.
 */
export function createWindowsSelfSigner(
  directory: string,
  version: string,
  certificate: string,
): (configuration: { path: string, hash: string, isNest: boolean }) => Promise<void>

/**
 * Destroy the private key before checking the resulting files or writing public evidence.
 * @param directory Windows output directory.
 * @param version Stable product version.
 * @param build Electron-builder invocation with only a public certificate.
 * @returns Resolves after both signatures are checked and the receipt is written.
 */
export function withWindowsSelfSigning(
  directory: string,
  version: string,
  build: (certificate: string) => Promise<void>,
): Promise<void>
