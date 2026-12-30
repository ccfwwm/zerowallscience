import { test } from 'node:test'
import { generateKeyPairSync } from 'node:crypto'
import assert from 'node:assert/strict'
import { releaseSigningKey } from './release-signing.mjs'

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' })
const trust = publicKey.export({ type: 'spki', format: 'pem' })
const jwk = privateKey.export({ format: 'jwk' })

test('encoded deployment credentials resolve to the existing desktop signing identity', () => {
  for (const value of [pem, pem.replaceAll('\n', '\\n'), JSON.stringify(pem), JSON.stringify({ privateKey: pem }),
    pem.replaceAll('\n', ' '), Buffer.from('\uFEFF' + pem, 'utf16le').toString('base64'),
    Buffer.from(pem).toString('base64'), privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
    JSON.stringify(jwk), jwk.d, Buffer.concat([Buffer.from(jwk.d, 'base64url'), Buffer.from(jwk.x, 'base64url')]).toString('base64')]) {
    assert(releaseSigningKey(value, trust).equals(privateKey))
  }
})

test('other keys and malformed credentials fail without printing private input', () => {
  const other = generateKeyPairSync('ed25519').privateKey
  const encoded = other.export({ type: 'pkcs8', format: 'pem' })
  assert.throws(() => releaseSigningKey(encoded, trust), /does not match/)
  assert.throws(() => releaseSigningKey(other.export({ format: 'jwk' }).d, trust), /Cannot read|does not match/)
  for (const input of [undefined, 'invalid credential', '{"malformed":']) {
    assert.throws(() => releaseSigningKey(input, trust), error => error.message.includes('Cannot read') && !error.message.includes(input))
  }
})
