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
    [['glpat', 'a1B2c3D4e5F6g7H8i9J0'].join('-'), GONE],
    [['glpat', 'AbCdEfGhIjKlMnOpQrSt'].join('-'), GONE],
    [['glpat', 'a1B2c3D4e5F6g7H8i9J-'].join('-'), GONE],
    [['glpat', 'a1B2c3D4e5F6g7H8i9J_'].join('-'), GONE],
    [['xoxb', '123456789012', 'aBcDeFgHiJkLmNoP'].join('-'), '[Slack token removed]'],
    [['xoxe', '1', '123456789012', 'aBcDeFgHiJkLmNoP'].join('-'), '[Slack token removed]'],
    [['xoxe.xoxb', '1', '123456789012', 'aBcDeFgHiJkLmNoP'].join('-'), '[Slack token removed]'],
    [['xoxe.xoxp', '1', '123456789012', 'aBcDeFgHiJkLmNoP'].join('-'), '[Slack token removed]'],
    [['sk', 'proj', 'AbCdEfGhIjKlMnOpQrSt0123456789'].join('-'), '[API key removed]'],
    [['AIza', 'SyAbCdEfGhIjKlMnOpQrStUvWxYz0123456'].join(''), '[API key removed]'],
    [['xai', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T0'].join('-'), '[API key removed]'],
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

  it('takes out a webhook key whose underscores are escaped or encoded', () => {
    const key = `orcawh_${'made_up-'.repeat(6).slice(0, 43)}`
    for (const underscore of ['\\_', '%5F', '\\u005f']) {
      const written = key.replaceAll('_', underscore)
      expect(redactPostText(`key ${written} ok`)).toBe('key [orca webhook key] ok')
    }
  })

  it('takes out keys whose "_" or "-" is escaped or encoded, and keeps the escapes around them', () => {
    const body = 'Made0Up1'.repeat(8)
    const github = ['github', 'pat', body.slice(0, 22), body.slice(0, 59)].join('_')
    const gitlab = ['glpat', body.slice(0, 20)].join('-')
    for (const [underscore, dash] of [
      ['\\_', '\\-'],
      ['%5F', '%2d'],
      ['\\u005f', '\\u002D']
    ] as const) {
      const written = [github.replaceAll('_', underscore), gitlab.replaceAll('-', dash)]
      expect(redactPostText(`my\\_key=${written.join(' a\\-b ')}\\n%20c\\_d`)).toBe(
        `my\\_key=[GitHub token removed] a\\-b ${GONE}\\n%20c\\_d`
      )
    }
    const placeholder = 'Set ghp\\_your\\_token\\_here in C:\\my\\_app.'
    expect(redactPostText(placeholder)).toBe(placeholder)

    // Unescaped, the Slack token runs on into the login token and would leave the rest of it.
    const slack = ['xoxb', '123456789012', body.slice(0, 24)].join('-')
    expect(redactPostText(`${slack}\\-${JWT}`)).toBe('[Slack token removed]')
  })

  it('takes out a key right after an escape and keeps the escape', () => {
    const key = ['ghp', 'Made0Up1'.repeat(5).slice(0, 36)].join('_')
    for (const escape of ['\\n', '\\t', '\\u0022', '\\x22', '%2F', '%3D', '%20', '%252F']) {
      expect(redactPostText(`a${escape}${key}${escape}b`)).toBe(
        `a${escape}[GitHub token removed]${escape}b`
      )
      expect(redactPostText(`a${escape}Bearer ${OPAQUE}${escape}b`)).toBe(
        `a${escape}Bearer ${GONE}${escape}b`
      )
    }
    for (const space of ['%20', '+', '%2520', '\\u0020']) {
      expect(redactPostText(`?auth=Bearer${space}${OPAQUE}&b=1, Bearer${space}${OPAQUE}.`)).toBe(
        `?auth=Bearer${space}${GONE}&b=1, Bearer${space}${GONE}.`
      )
    }
    for (const word of [
      `my${key} C:\\new\\nghp_your_token_here myBearer ${OPAQUE} \\nBearer tokens are fine`,
      `?q=bearer+token+authentication+oauth+2 Bearer%20tokens%20in%202%20steps myBearer%20${OPAQUE}`
    ]) {
      expect(redactPostText(word)).toBe(word)
    }
  })

  it('counts "-", "_" and "~" as part of a Bearer token, also as its last character', () => {
    for (const last of '-_~') {
      const of = (length: number) => `Bearer ${'a1b2c3d4e5f6g7h8i9j0'.slice(0, length - 1)}${last}`
      expect(redactPostText(of(19))).toBe(of(19))
      expect(redactPostText(`${of(20)}.`)).toBe(`Bearer ${GONE}.`)
      expect(redactPostText(`${of(21)}, ok`)).toBe(`Bearer ${GONE}, ok`)
    }
  })

  it.each([
    ['spaces at line ends', ' \n', '', '\n\nNext'],
    ['a quote', '\n> ', '', '\n>\n> Next'],
    ['written-out breaks', '\\n', '', '"}'],
    ['a short last line', '\n', 'ABCD1234', '\n\nNext'],
    ['a short last line in a code block', '\n', 'SHORT==', '\n```\nNext'],
    ['a short last line cut with dots', '\n', 'ABCD1234', '…']
  ])('takes out a cut-off private key with %s', (_what, lineEnd, last, after) => {
    const begin = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ')
    const lines = [begin, 'MIIEfake'.repeat(8), 'FAKEbody'.repeat(8), ...(last ? [last] : [])]
    expect(redactPostText(`Key: ${lines.join(lineEnd)}${after}`)).toBe(
      `Key: [private key removed]${after}`
    )
  })

  it('takes out the secret address of a webhook, also escaped or encoded', () => {
    const url = `https://hooks.example.com/hooks/wh_a1B2c3D4e5F6g7H8/${'secret'.repeat(4)}`
    for (const written of [url, url.replaceAll('/', '\\/'), encodeURIComponent(url)]) {
      expect(redactPostText(`Call ${written}.`)).toBe('Call [orca webhook URL].')
    }
    expect(redactPostText('src/hooks/wh_handler/index.ts')).toBe('src/hooks/wh_handler/index.ts')
  })

  it('keeps Chinese, Japanese or Korean text right after a webhook address, but no part of its key', () => {
    const key = `orcawh_${'madeup'.repeat(8).slice(0, 43)}`
    const url = `https://hooks.example.com/hooks/wh_a1B2c3D4e5F6g7H8/${key}`
    for (const after of ['，填进GitHub仓库设置。', 'です。古い方は削除。', '을 지우세요']) {
      expect(redactPostText(`${url}${after}`)).toBe(`[orca webhook URL]${after}`)
    }
    expect(redactPostText(`${url}和${url}。`)).toBe('[orca webhook URL]和[orca webhook URL]。')

    const broken = [url.replace(/.{9}$/, '…$&'), url.replace(/.{9}$/, '，$&')]
    const queries = ['？key=madeup', '?名字=madeup', '？名字=madeup'].map(
      (query) => `${url}${query}`
    )
    for (const written of [...broken, ...queries]) {
      expect(redactPostText(`${written}。`)).toBe('[orca webhook URL]。')
    }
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
    'glpat-your-example-token-here',
    'glpat-dev-123',
    `The file starts with ${['-----BEGIN', 'PRIVATE KEY-----'].join(' ')} and the rest follows.`
  ])('leaves %j as written', (text) => {
    expect(redactPostText(text)).toBe(text)
  })

  it('takes out Google and Gemini API keys in URLs and emphasis', () => {
    const key = ['AIza', 'SyAbCdEfGhIjKlMnOpQrStUvWxYz0123456'].join('')
    expect(
      redactPostText(`https://generativelanguage.googleapis.com/v1/models?key=${key}&alt=json`)
    ).toBe('https://generativelanguage.googleapis.com/v1/models?key=[API key removed]&alt=json')
    expect(redactPostText(`_${key}_`)).toBe('_[API key removed]_')
  })

  it('takes out xAI (Grok) API keys in URLs and emphasis without touching lookalikes', () => {
    const key80 = ['xai', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T0'.repeat(2)].join('-')
    expect(redactPostText(`https://api.x.ai/v1/chat?key=${key80}&model=grok-4`)).toBe(
      'https://api.x.ai/v1/chat?key=[API key removed]&model=grok-4'
    )
    expect(redactPostText(`_${key80}_`)).toBe('_[API key removed]_')
    expect(redactPostText(`${key80}-suffix`)).toBe('[API key removed]-suffix')
    const prose = [
      '@xai-official/grok',
      'xai-grok-cli',
      'xai-short123',
      `my${key80}`,
      ['xai', 'x'.repeat(40)].join('-')
    ].join(' ')
    expect(redactPostText(prose)).toBe(prose)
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
