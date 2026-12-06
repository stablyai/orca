import { generateKeyPairSync, sign } from 'node:crypto'
import { isIP } from 'node:net'

function tlv(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts)
  const len: number[] = []
  if (body.length < 0x80) {
    len.push(body.length)
  } else {
    for (let rem = body.length; rem > 0; rem >>= 8) {
      len.unshift(rem & 0xff)
    }
    len.unshift(0x80 | len.length)
  }
  return Buffer.concat([Buffer.from([tag, ...len]), body])
}

function derOid(oid: string): Buffer {
  const parts = oid.split('.').map(Number)
  const out = [parts[0]! * 40 + parts[1]!]
  for (const value of parts.slice(2)) {
    const enc = [value & 0x7f]
    for (let rem = value >> 7; rem > 0; rem >>= 7) {
      enc.unshift((rem & 0x7f) | 0x80)
    }
    out.push(...enc)
  }
  return tlv(0x06, Buffer.from(out))
}

/** A CA-flagged self-signed certificate for one DNS name or IPv4 address, made at test time so no
 *  private key is committed. */
export function createSelfSignedTestCertificate(host: string): { key: string; cert: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const ecdsaSha256 = tlv(0x30, derOid('1.2.840.10045.4.3.2'))
  const cn = tlv(0x30, tlv(0x31, tlv(0x30, derOid('2.5.4.3'), tlv(0x0c, Buffer.from(host)))))
  const sanEntry =
    isIP(host) === 4
      ? tlv(0x87, Buffer.from(host.split('.').map(Number)))
      : tlv(0x82, Buffer.from(host, 'ascii'))
  const extensions = tlv(
    0x30,
    tlv(
      0x30,
      derOid('2.5.29.19'),
      Buffer.from([0x01, 0x01, 0xff]),
      tlv(0x04, tlv(0x30, Buffer.from([0x01, 0x01, 0xff])))
    ),
    tlv(0x30, derOid('2.5.29.17'), tlv(0x04, tlv(0x30, sanEntry)))
  )
  const tbs = tlv(
    0x30,
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    tlv(0x02, Buffer.from([1])),
    ecdsaSha256,
    cn,
    tlv(
      0x30,
      tlv(0x17, Buffer.from('200101000000Z', 'ascii')),
      tlv(0x17, Buffer.from('491231235959Z', 'ascii'))
    ),
    cn,
    publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, extensions)
  )
  const certDer = tlv(
    0x30,
    tbs,
    ecdsaSha256,
    tlv(0x03, Buffer.from([0]), sign('sha256', tbs, privateKey))
  )
  const pemBody = certDer
    .toString('base64')
    .match(/.{1,64}/g)!
    .join('\n')
  return {
    key: String(privateKey.export({ type: 'pkcs8', format: 'pem' })),
    cert: `-----BEGIN CERTIFICATE-----\n${pemBody}\n-----END CERTIFICATE-----\n`
  }
}
