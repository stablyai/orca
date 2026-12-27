import { describe, expect, it } from 'vitest'
import { redactPostText } from './connector-post-redaction'

// Invented, and put together at runtime so no secret scanner takes them for real ones.
const JWT = [`eyJ${'FAKEheader1'}`, `eyJ${'FAKEpayload2'}`, 'FAKE_signature-3'].join('.')
const OPAQUE = ['made', 'up', 'token', '0123456789', 'abcdef'].join('.')
const GONE = '[login token removed]'

describe('redactPostText', () => {
  it.each([
    ['prose', `It printed ${JWT}, then stopped.`, `It printed ${GONE}, then stopped.`],
    ['emphasis', `_${JWT}_ and **${JWT}**`, `_${GONE}_ and **${GONE}**`],
    ['inline code', `Use \`${JWT}\` here.`, `Use \`${GONE}\` here.`],
    ['a code block', `\`\`\`\nID=${JWT}\nok\n\`\`\``, `\`\`\`\nID=${GONE}\nok\n\`\`\``],
    [
      'a link',
      `Open [the page](https://example.com/a?t=${JWT}&b=1) now.`,
      `Open [the page](https://example.com/a?t=${GONE}&b=1) now.`
    ],
    ['an encoded link', `https://example.com/?u=t%3D${JWT}`, `https://example.com/?u=t%3D${GONE}`],
    ['a header', `Authorization: Bearer ${OPAQUE}.`, `Authorization: Bearer ${GONE}.`],
    ['an emphasized one', `_Bearer ${JWT}_`, `_Bearer ${GONE}_`],
    ['a quoted header', `-H "authorization: bearer ${JWT}"`, `-H "authorization: bearer ${GONE}"`]
  ])('takes a login token out of %s and leaves the rest', (_where, text, posted) => {
    expect(redactPostText(text)).toBe(posted)
    expect(redactPostText(posted)).toBe(posted)
  })

  it.each([
    [['ghp', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('_'), '[GitHub token removed]'],
    [['xoxb', '123456789012', 'aBcDeFgHiJkLmNoP'].join('-'), '[Slack token removed]'],
    [['sk', 'proj', 'AbCdEfGhIjKlMnOpQrSt0123456789'].join('-'), '[API key removed]'],
    [['AKIA', '0123456789ABCDEF'].join(''), '[AWS key removed]'],
    [`orcawh_${'k'.repeat(43)}`, '[orca webhook key]'],
    [
      ['-----BEGIN', 'RSA PRIVATE KEY-----\nMIIEfake\n-----END', 'RSA PRIVATE KEY-----'].join(' '),
      '[private key removed]'
    ]
  ])('takes out the keys the cloud takes out: %#', (key, marker) => {
    expect(redactPostText(`a ${key} b`)).toBe(`a ${marker} b`)
    expect(redactPostText(marker)).toBe(marker)
  })

  it('takes out a private key that was cut off before its end', () => {
    const begin = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ')
    const cut = `Key:\n${begin}\n${'MIIEfake'.repeat(8)}\n${'FAKEbody'.repeat(5)}\n\nInternationalization is next.`
    expect(redactPostText(cut)).toBe('Key:\n[private key removed]\n\nInternationalization is next.')
  })

  it.each([
    'Use a Bearer token, or Bearer authentication.',
    'Bearer authentication/authorization-middleware is on.',
    'Bearer YOUR_ACCESS_TOKEN_GOES_HERE',
    'A JWT starts with eyJ and reads eyJhbGciOi.payload.sig.',
    'See www.long-subdomain-name.example-company-site.co.uk/eyJ',
    'risk-assessment-for-the-new-deployment-pipeline-2',
    `The file starts with ${['-----BEGIN', 'PRIVATE KEY-----'].join(' ')} and the rest follows.`
  ])('leaves %j as written', (text) => {
    expect(redactPostText(text)).toBe(text)
  })

  it('never shows enough of a token to sign in with while a post is still being written', () => {
    const signatureAt = JWT.lastIndexOf('.') + 1
    for (let end = 1; end <= JWT.length; end++) {
      const shown = redactPostText(`Found ${JWT.slice(0, end)}`)
      // Without its signature a JWT signs nobody in.
      expect(shown.length - 'Found '.length).toBeLessThan(signatureAt + 10)
    }
    const opaque = OPAQUE.replaceAll('.', '')
    for (let end = 1; end <= opaque.length; end++) {
      const written = `Bearer ${opaque.slice(0, end)}`
      expect(redactPostText(written)).toBe(end < 20 ? written : `Bearer ${GONE}`)
    }
  })
})
