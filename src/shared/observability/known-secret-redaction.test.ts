import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { rememberKnownSecret as RememberKnownSecret } from './known-secret-redaction'
import type { redactString as RedactString } from './redactor'

// Remembered values last for the process, so this file uses its own module copies: a shared worker
// would otherwise redact these words in every later file.
let rememberKnownSecret: typeof RememberKnownSecret
let redactString: typeof RedactString

beforeAll(async () => {
  vi.resetModules()
  ;({ rememberKnownSecret } = await import('./known-secret-redaction'))
  ;({ redactString } = await import('./redactor'))
})

afterAll(() => {
  vi.resetModules()
})

describe('known secret redaction', () => {
  it('masks a whole provider token that contains a shorter known value', () => {
    rememberKnownSecret('SHORT_KEY', 'ghp_aa')
    expect(redactString(`token ghp_${'a'.repeat(36)} end`)).toBe(
      'token [redacted:github-token] end'
    )
  })

  it('masks a short value only as a whole token', () => {
    rememberKnownSecret('PIN', '7391')
    expect(redactString('received 7391')).toBe('received [redacted:PIN]')
    expect(redactString('port 17391')).toBe('port 17391')
  })

  it('does not remember an answer shorter than a PIN', () => {
    rememberKnownSecret('ONE_CHAR', 'a')
    expect(redactString('this is a test')).toBe('this is a test')
  })

  it('leaves an earlier mask whole on a repeat pass', () => {
    rememberKnownSecret('TAG_WORD', 'labeled')
    expect(redactString('[redacted:labeled-kv] and labeled')).toBe(
      '[redacted:labeled-kv] and [redacted:TAG_WORD]'
    )
  })

  it('masks a known value inside text shaped like a mask', () => {
    rememberKnownSecret('CANARY', 'canary-secret-value')
    expect(redactString('[redacted:canary-secret-value]')).toBe('[redacted:[redacted:CANARY]]')
  })

  it('keeps assignment coverage when a known value is the credential label', () => {
    rememberKnownSecret('LABEL', 'token')
    expect(redactString('token=opaque-canary end')).toBe('[redacted:labeled-kv] end')
  })

  it('never leaves a value rebuilt from mask edges, overlaps or a partial mask', () => {
    rememberKnownSecret('EDGE', ']edgecase')
    rememberKnownSecret('RUN', 'qqqqqqqq')
    const pem = '-----BEGIN RSA PRIVATE KEY-----\nkey\n-----END RSA PRIVATE KEY-----'
    for (const text of [
      '[redacted]edgecase',
      ']edgecaseedgecase',
      'q'.repeat(15),
      `${pem}edgecase`
    ]) {
      const out = redactString(text)
      expect(out).not.toContain(']edgecase')
      expect(out).not.toMatch(/q/)
    }
  })

  it('keeps flag-argument coverage when a known value is the flag or a prefix of its value', () => {
    rememberKnownSecret('FLAG_NAME', '--token')
    rememberKnownSecret('VALUE_HEAD', 'abc123')
    expect(redactString('run --token zyx987zyx987zyx987')).toBe(
      'run [redacted:FLAG_NAME] [redacted:labeled-kv]'
    )
    expect(redactString('run --api-key abc123def456ghi789')).not.toContain('def456ghi789')
  })

  it('keeps URL userinfo and .env value coverage when a known value is the scheme or key', () => {
    rememberKnownSecret('URL_PREFIX', 'https://')
    rememberKnownSecret('KEY_NAME', 'BUILD_MODE')
    expect(redactString('connect https://alice:opaque-canary@example.test/path')).toBe(
      'connect [redacted:URL_PREFIX][redacted]@example.test/path'
    )
    expect(redactString('BUILD_MODE=opaque-canary')).toBe(
      '[redacted:KEY_NAME]=[redacted:env-value]'
    )
  })

  it('never rebuilds a value from a fallback run or a mask a later pass adds', () => {
    rememberKnownSecret('EDGE', ']edgecase')
    rememberKnownSecret('COLON_EDGE', ']:canary')
    rememberKnownSecret('STAR', '*')
    expect(redactString('Bearer ]:canary:canary')).not.toContain(']:canary')
    expect(redactString('"/tmp/file"edgecase', 'server')).not.toContain(']edgecase')
    rememberKnownSecret('MODE_EDGE', 'MODE=[')
    expect(redactString('MODE=MODE=[')).not.toContain('MODE=[')
  })

  it('keeps short-password and server-path coverage when a known value is the label or path root', () => {
    rememberKnownSecret('PASS_LABEL', 'DB_PASS')
    rememberKnownSecret('ROOT', '/home/')
    expect(redactString('connect DB_PASS=opaque-canary end')).toBe(
      'connect [redacted:PASS_LABEL]=[redacted:labeled-kv] end'
    )
    expect(redactString('cwd /home/alice/private-project/file.txt', 'server')).toBe(
      'cwd [redacted:path]'
    )
  })

  it('keeps a stack frame whose folders hold spaces masked to its end once a value is known', () => {
    rememberKnownSecret('FRAME_CANARY', 'frame-secret-canary')
    expect(
      redactString(
        'Error: x\n    at fn (/home/alice smith/my proj/a.ts:1:2)\n    at C:\\Users\\carol\\my stuff\\y.js:5:6',
        'server'
      )
    ).toBe('Error: x\n    at fn ([redacted:path])\n    at [redacted:path]')
  })
})
