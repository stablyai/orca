import { describe, expect, it } from 'vitest'
import { sanitizeSignInDiagnostic } from './native-chat-sign-in-diagnostics'

describe('sanitizeSignInDiagnostic security boundary', () => {
  it('strips nested Error.cause, structured JSON secrets, Google tokens, headers, URLs, and paths while preserving benign prose', () => {
    const rootCause = new Error(
      'HTTP 401 from https://auth.example.com/cb?Code=abc123&code=dup999&state=ok#/login?access_token=tok_hash&foo=bar\n' +
        'Authorization: Bearer sk-ant-api03-adjacentSecret1234567890\n' +
        'Cookie: theme=dark; session_id=cookie_secret_val\n' +
        'Set-Cookie: sid=set_cookie_val; HttpOnly\n' +
        'Token: ya29.splitPartOne\n  splitPartTwoXYZ\n' +
        'Home: /Users/Jane Doe/repo and C:\\\\Users\\\\Jane\\\\app and \\\\filesrv\\share\\secret.txt and /root/creds.json.\n' +
        'Remote: deploy@prod.example.com:/srv/app and acct_12345678 and org_abcdef99\n' +
        'Benign: Exit code 1. Invalid key format in config.'
    )
    const outer = new Error('Provider sign-in failed for personal@example.com', {
      cause: {
        Authorization: 'Bearer sk-proj-1234567890abcdef1234567890abcdef',
        nestedJson: JSON.stringify({
          headers: {
            Cookie: 'raw_json_cookie_secret',
            'X-Api-Key': 'AIzaSyD-0123456789abcdef0123456789abcde'
          },
          detail: 'API error at https://api.example.com/v1?api_key%3DencodedSecret%26ok%3D1'
        })
      }
    })
    Object.assign(outer, { underlying: rootCause })

    const out = sanitizeSignInDiagnostic(outer, {
      knownIdentifiers: ['personal@example.com', 'ab'] // short <4 ignored
    })

    expect(out).not.toContain('abc123')
    expect(out).not.toContain('dup999')
    expect(out).not.toContain('tok_hash')
    expect(out).not.toContain('adjacentSecret1234567890')
    expect(out).not.toContain('cookie_secret_val')
    expect(out).not.toContain('set_cookie_val')
    expect(out).not.toContain('raw_json_cookie_secret')
    expect(out).not.toContain('splitPartOne')
    expect(out).not.toContain('splitPartTwoXYZ')
    expect(out).not.toContain('AIzaSyD-0123456789abcdef0123456789abcde')
    expect(out).not.toContain('sk-proj-1234567890abcdef1234567890abcdef')
    expect(out).not.toContain('encodedSecret')
    expect(out).not.toContain('Jane Doe')
    expect(out).not.toContain('C:\\Users\\Jane')
    expect(out).not.toContain('\\\\filesrv\\share')
    expect(out).not.toContain('/root/creds.json')
    expect(out).not.toContain('deploy@prod.example.com:/srv/app')
    expect(out).not.toContain('acct_12345678')
    expect(out).not.toContain('org_abcdef99')
    expect(out).not.toContain('personal@example.com')

    // Benign prose and non-secret params remain intact, and trailing punctuation isn't swallowed.
    expect(out).toContain('state=ok')
    expect(out).toContain('foo=bar')
    expect(out).toContain('Exit code 1. Invalid key format in config.')
    expect(out).toContain('~/repo')
    expect(out).toContain('[redacted:path].')
  })

  it('sanitizes secrets straddling the 4000-char output cap before truncating', () => {
    const pad = 'x'.repeat(3_990)
    const input = `${pad} ya29.straddlingSecretTokenValue9876543210 tail`
    const out = sanitizeSignInDiagnostic(input)
    expect(out.length).toBeLessThanOrEqual(4_000)
    expect(out).toContain('…[truncated]')
    expect(out).not.toContain('straddlingSecretTokenValue')
  })

  it('handles repeated unmatched BEGIN markers linearly, cycles, throwing getters, and fails closed on oversized or malformed secret payloads', () => {
    // Repeated unmatched BEGIN markers (under 32 KiB) must complete quickly and leave no secret.
    const pemSpam = `${'-----BEGIN PRIVATE KEY-----\n'.repeat(300)}supersecretpayload`
    const pemOut = sanitizeSignInDiagnostic(pemSpam)
    expect(pemOut).toBe('[redacted:pem]')

    // Oversized > 32 KiB fails closed without echoing any slice.
    const huge = `Bearer secret_at_start ${'a'.repeat(35_000)}`
    expect(sanitizeSignInDiagnostic(huge)).toBe('[redacted:oversized-diagnostic]')

    // Malformed JSON carrying a secret hint fails closed.
    const malformedJson = '{"Authorization": "Bearer leak_me_please"'
    expect(sanitizeSignInDiagnostic(malformedJson)).toBe('[redacted:malformed-diagnostic]')

    // Malformed unicode escape near a secret fails closed.
    const malformedEscape = 'Authorization: Bearer \\uZZZZsecret'
    expect(sanitizeSignInDiagnostic(malformedEscape)).toBe('[redacted:malformed-diagnostic]')

    // Cyclic object + throwing getter never crashes.
    const cyclic: Record<string, unknown> = { ok: 'benign message' }
    cyclic.self = cyclic
    Object.defineProperty(cyclic, 'boom', {
      enumerable: true,
      get() {
        throw new Error('getter blew up')
      }
    })
    const cyclicOut = sanitizeSignInDiagnostic(cyclic)
    expect(cyclicOut).toContain('benign message')
    expect(cyclicOut).toContain('[Circular]')
    expect(cyclicOut).toContain('[redacted:unreadable]')
  })
})
