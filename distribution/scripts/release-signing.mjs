/** Read the release credential in memory without printing its contents or decoder diagnostics. */
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'

function readPem(value) {
  const normalized = value.trim().replaceAll('\\r', '').replaceAll('\\n', '\n')
  const match = /^-----BEGIN PRIVATE KEY-----([a-zA-Z0-9+/=\s]+)-----END PRIVATE KEY-----$/.exec(normalized)
  if (!match) throw new Error('Expected PKCS#8 PEM')
  return createPrivateKey({ key: Buffer.from(match[1], 'base64'), type: 'pkcs8', format: 'der' })
}

function decode(value, trusted) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Missing release credential')
  let source = value.trim()
  if (source.startsWith('"') && source.endsWith('"')) source = JSON.parse(source)
  else if (source.startsWith("'") && source.endsWith("'")) source = source.slice(1, -1)
  if (source.startsWith('{')) {
    const object = JSON.parse(source)
    if (object.kty === 'OKP' && object.crv === 'Ed25519') return createPrivateKey({ key: object, format: 'jwk' })
    source = object.privateKey ?? object.private_key
  }
  source = source.replaceAll('\\r', '').replaceAll('\\n', '\n').trim()
  if (source.startsWith('-----BEGIN PRIVATE KEY-----')) return readPem(source)
  const text = source.replace(/\s/g, '')
  if (!/^[a-zA-Z0-9_+/-]+={0,2}$/.test(text)) throw new Error('Expected an encoded release key')
  const bytes = Buffer.from(text, /^(?:[a-f0-9]{64}|[a-f0-9]{96}|[a-f0-9]{128})$/i.test(text) ? 'hex' : 'base64')
  const pem = bytes.toString(bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf16le' : 'utf8').trim()
  if (pem.startsWith('-----BEGIN PRIVATE KEY-----')) return readPem(pem)
  if (bytes.length === 32 || bytes.length === 64) {
    const publicKey = trusted.export({ format: 'jwk' })
    if (bytes.length === 64 && bytes.subarray(32).toString('base64url') !== publicKey.x) throw new Error('Mismatched public key')
    return createPrivateKey({ format: 'jwk', key: { ...publicKey, d: bytes.subarray(0, 32).toString('base64url') } })
  }
  return createPrivateKey({ key: bytes, format: 'der', type: 'pkcs8' })
}

/**
 * Require the same Ed25519 identity already trusted by installed desktops for every credential encoding.
 * @param {string} value - Deployment secret containing the signing credential.
 * @param {string} publicKey - Embedded PEM verification key.
 * @returns {import('node:crypto').KeyObject} Verified signing key.
 */
export function releaseSigningKey(value, publicKey) {
  const trusted = createPublicKey(publicKey)
  let key
  try { key = decode(value, trusted) } catch (error) {
    // Decoder errors can contain private input; surface only a configuration instruction.
    throw new Error('Cannot read the release signing credential. Configure the stable-4 Ed25519 private key as PKCS#8 PEM or Base64.')
  }
  const message = Buffer.from('ZeroWall desktop release signing check')
  if (key.asymmetricKeyType !== 'ed25519' || !createPublicKey(key).equals(trusted) || !verify(null, message, trusted, sign(null, message, key))) {
    throw new Error('Release credential does not match the stable-4 public key. No release files changed.')
  }
  return key
}
