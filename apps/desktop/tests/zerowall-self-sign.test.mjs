/** Release-runner signing and cross-platform checks for the Windows update payload. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes, X509Certificate } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { devNull, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { rootCertificates } from 'node:tls'
import { buildBlockMap } from 'app-builder-lib/out/targets/blockmap/blockmap.js'
import { createWindowsSelfSigner, verifySignedBlockmap, verifyWindowsSelfSignedAssets, withWindowsSelfSigning } from '../scripts/zerowall-self-sign.mjs'

const version = '9.3.4'
const hosted = process.platform === 'win32' && process.env.RUNNER_ENVIRONMENT === 'github-hosted'

async function fixture(t) {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'zerowall signing-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const base = join(directory, 'zerowall-science-' + version + '-win-x64')
  const main = join(directory, 'win-unpacked', 'ZeroWallScience.exe')
  await mkdir(join(directory, 'win-unpacked'))
  return { directory, base, main, installer: base + '.exe' }
}

test('rejects other identities and unstable installer names', () => {
  const unrelated = new X509Certificate(rootCertificates[0]).raw.toString('base64')
  assert.throws(() => createWindowsSelfSigner('.', version, unrelated), /Unexpected ZeroWall Science/)
  assert.throws(() => createWindowsSelfSigner('.', version + '-rc.1', unrelated), /stable ZeroWall version/)
})

test('compares all block map chunks against the final installer bytes', async t => {
  const { installer } = await fixture(t)
  const data = randomBytes(1024 * 1024)
  await writeFile(installer, data)
  await buildBlockMap(installer, 'gzip', installer + '.blockmap')
  assert.equal(await verifySignedBlockmap(installer), createHash('sha512').update(data).digest('base64'))
  data[4096] ^= 1
  await writeFile(installer, data)
  await assert.rejects(verifySignedBlockmap(installer), /differs from signed installer/)
})

test('refuses to provision a key outside a disposable Windows runner', { skip: hosted }, async t => {
  const { directory } = await fixture(t)
  await assert.rejects(withWindowsSelfSigning(directory, version, () => assert.fail('unexpected build')), /GitHub-hosted Windows/)
})

test('restricts signing to the app and installer family', { skip: process.platform === 'win32' }, async t => {
  const { directory, main } = await fixture(t)
  const der = execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:3072', '-nodes', '-days', '1',
    '-subj', '/CN=ZeroWall Science', '-addext', 'extendedKeyUsage=codeSigning', '-keyout', devNull, '-outform', 'DER'],
  { stdio: ['ignore', 'pipe', 'ignore'] })
  const sign = createWindowsSelfSigner(directory, version, der.toString('base64'))
  const request = { path: main, hash: 'sha256', isNest: false }
  await writeFile(main, 'fixture')
  await sign({ ...request, path: join(directory, 'third-party.exe') })
  await assert.rejects(sign({ ...request, hash: 'sha1' }), /Unexpected Windows signing/)
  await assert.rejects(sign({ ...request, isNest: true }), /Unexpected Windows signing/)
  await assert.rejects(sign(request), /GitHub-hosted Windows/)
})

test('signs both executables with one temporary key, verifies after cleanup and rejects tampering', { skip: !hosted }, async t => {
  const { directory, base, main, installer } = await fixture(t)
  const compiler = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  const source = join(directory, 'App.cs')
  await writeFile(source, 'class App { static void Main() { } }')
  execFileSync(compiler, ['/nologo', '/target:winexe', '/out:' + main, source])
  await copyFile(main, installer)
  const uninstaller = base + '.__uninstaller.exe'
  await copyFile(main, uninstaller)
  await withWindowsSelfSigning(directory, version, async certificate => {
    const sign = createWindowsSelfSigner(directory, version, certificate)
    for (const path of [main, uninstaller, installer]) await sign({ path, hash: 'sha256', isNest: false })
    await buildBlockMap(installer, 'gzip', installer + '.blockmap')
  })
  const result = await verifyWindowsSelfSignedAssets(directory, directory, version)
  const publicCertificate = new X509Certificate(await readFile(base + '.cer'))
  assert.equal(result.certificateSha256, publicCertificate.fingerprint256.replaceAll(':', ''))
  assert.equal(result.type, 'self-signed')
  const bytes = await readFile(installer)
  bytes[1024] ^= 1
  await writeFile(installer, bytes)
  await assert.rejects(verifyWindowsSelfSignedAssets(directory, directory, version), /WinVerifyTrust/)
})
