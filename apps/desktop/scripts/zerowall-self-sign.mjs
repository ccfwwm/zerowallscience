/** Sign only ZeroWall executables with one hosted Windows build's certificate. */
import { execFile } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual, promisify } from 'node:util'
import { repairDanglingAuthenticodeDirectory } from './windows-sign.mjs'

const script = join(import.meta.dirname, 'zerowall-self-sign.ps1')
const exec = promisify(execFile)

function artifacts(directory, version) {
  if (!/^9\.\d+\.\d+$/u.test(version)) throw new Error('Windows self-signing requires a stable ZeroWall version')
  const base = resolve(directory, 'zerowall-science-' + version + '-win-x64')
  return {
    main: resolve(directory, 'win-unpacked', 'ZeroWallScience.exe'),
    installer: base + '.exe',
    uninstaller: base + '.__uninstaller.exe',
    certificate: base + '.cer',
    receipt: base + '.signing.json',
  }
}

function readCertificate(encoded) {
  const der = Buffer.from(encoded, 'base64')
  const cert = new X509Certificate(der)
  if (!cert.raw.equals(der) || cert.subject !== 'CN=ZeroWall Science' || cert.issuer !== cert.subject
    || !cert.keyUsage?.includes('1.3.6.1.5.5.7.3.3') || cert.publicKey.asymmetricKeyType !== 'rsa'
    || !(cert.publicKey.asymmetricKeyDetails?.modulusLength >= 3072)
    || Date.now() < cert.validFromDate || Date.now() > cert.validToDate || !cert.verify(cert.publicKey)) {
    throw new Error('Unexpected ZeroWall Science self-signed certificate')
  }
  return cert
}

async function run(action, certificate, file) {
  if (process.platform !== 'win32' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted'
    || process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_OS !== 'Windows') {
    throw new Error('ZeroWall self-signing requires a GitHub-hosted Windows runner')
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(APPDATA|CommonProgramFiles(\(x86\))?|COMSPEC|LOCALAPPDATA|PATH|PATHEXT|ProgramData|ProgramFiles(\(x86\))?|ProgramW6432|SystemDrive|SystemRoot|TEMP|TMP|USERPROFILE|WINDIR)$/iu.test(name)))
  const args = ['-NoProfile', '-NonInteractive', '-File', script, '-Action', action]
  if (certificate) args.push('-Certificate', certificate)
  if (file) args.push('-File', file)
  const { stdout } = await exec(join(process.env.ProgramFiles, 'PowerShell', '7', 'pwsh.exe'), args,
    { env, windowsHide: true, timeout: 180_000, maxBuffer: 64 * 1024 })
  return stdout.trim()
}

/**
 * Select the application, NSIS installer and generated uninstaller, preserving third-party signatures.
 * @param {string} directory Windows output directory.
 * @param {string} version Stable product version.
 * @param {string} certificate Base64 public DER certificate.
 * @returns {(configuration: { path: string, hash: string, isNest: boolean }) => Promise<void>} Electron-builder signing hook.
 */
export function createWindowsSelfSigner(directory, version, certificate) {
  const { main, installer, uninstaller } = artifacts(directory, version)
  readCertificate(certificate)
  return async ({ path, hash, isNest }) => {
    const file = resolve(path)
    if (![main, installer, uninstaller].includes(file)) return
    const info = await lstat(file)
    if (hash !== 'sha256' || isNest || !info.isFile() || info.nlink !== 1 || await realpath(file) !== file) {
      throw new Error('Unexpected Windows signing request for ' + file)
    }
    await repairDanglingAuthenticodeDirectory(file)
    await run('Sign', certificate, file)
  }
}

/**
 * Compare the complete electron-builder block map with a fresh read of the signed installer.
 * @param {string} installer Final installer.
 * @returns {Promise<string>} Base64 SHA-512 of the mapped bytes.
 */
export async function verifySignedBlockmap(installer) {
  const { buildBlockMap } = await import('app-builder-lib/out/targets/blockmap/blockmap.js')
  const scratch = await mkdtemp(join(tmpdir(), 'zerowall-blockmap-'))
  try {
    const file = join(scratch, 'expected.blockmap')
    const { sha512 } = await buildBlockMap(installer, 'gzip', file)
    if (!(await readFile(file)).equals(await readFile(installer + '.blockmap'))) {
      throw new Error('Windows block map differs from signed installer')
    }
    return sha512
  } finally { await rm(scratch, { recursive: true, force: true }) }
}

async function digest(file, algorithm, encoding) {
  const hash = createHash(algorithm)
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest(encoding)
}

async function verifySignatures(files, certificate) {
  const cert = readCertificate(certificate)
  await run('Verify', certificate, files.main)
  await run('Verify', certificate, files.installer)
  return { type: 'self-signed', subject: cert.subject, certificateSha256: cert.fingerprint256.replaceAll(':', ''),
    applicationSha256: await digest(files.main, 'sha256', 'hex'),
    installerSha512: await digest(files.installer, 'sha512', 'base64') }
}

/**
 * Destroy the private key before checking the resulting files or writing public evidence.
 * @param {string} directory Windows output directory.
 * @param {string} version Stable product version.
 * @param {(certificate: string) => Promise<void>} build Electron-builder invocation with only a public certificate.
 * @returns {Promise<void>} Resolves after both signatures are checked and the receipt is written.
 */
export async function withWindowsSelfSigning(directory, version, build) {
  const files = artifacts(directory, version)
  await rm(files.receipt, { force: true })
  const certificate = await run('Create')
  try {
    readCertificate(certificate)
    await build(certificate)
  } finally { await run('Remove', certificate) }
  const receipt = await verifySignatures(files, certificate)
  await writeFile(files.certificate, Buffer.from(certificate, 'base64'))
  await writeFile(files.receipt, JSON.stringify(receipt, null, 2) + '\n')
}

/**
 * Reject stale evidence, tampering or a pre-signing block map before upload.
 * @param {string} directory Windows output directory with the unpacked application.
 * @param {string} release Staged release directory.
 * @param {string} version Stable product version.
 * @returns {Promise<object>} Verified public signing information for the release inventory.
 */
export async function verifyWindowsSelfSignedAssets(directory, release, version) {
  const files = artifacts(release, version)
  const certificate = (await readFile(files.certificate)).toString('base64')
  const receipt = await verifySignatures({ ...files, main: artifacts(directory, version).main }, certificate)
  if (!isDeepStrictEqual(receipt, JSON.parse(await readFile(files.receipt, 'utf8')))
    || await verifySignedBlockmap(files.installer) !== receipt.installerSha512) {
    throw new Error('Windows signing receipt does not match the staged release')
  }
  return receipt
}
