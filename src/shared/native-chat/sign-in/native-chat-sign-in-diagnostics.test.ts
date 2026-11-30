import { describe, expect, it } from 'vitest'
import { sanitizeSignInDiagnostic } from './native-chat-sign-in-diagnostics'

describe('sanitizeSignInDiagnostic security boundary', () => {
  it('strips nested Error.cause, structured JSON secrets, Google tokens, headers, custom-scheme/encoded URLs, and paths as [hidden] while preserving benign prose', () => {
    const rootCause = new Error(
      'HTTP 401 from https://auth.example.com/cb?Code=abc123&code=dup999&state=ok#/login?access_token=tok_hash&foo=bar\n' +
        'Callback wss://ws.example.com/rt?token=wss_secret_1 and orca://auth/cb?code=orca_code_2#access_token%3Dencoded_frag_3\n' +
        'Authorization: Bearer sk-ant-api03-adjacentSecret1234567890\n' +
        'Cookie: theme=dark; session_id=cookie_secret_val\n' +
        'Mid-sentence failure with Cookie: sid=mid_cookie_val and Set-Cookie: auth=mid_set_cookie\n' +
        'Token: ya29.splitPartOne\n  splitPartTwoXYZ\n' +
        'Spaced POSIX: Failed reading /Users/Alice Smith/project and /Users/Alice and Smith/project and /Users/Alice while Smith/project and /Users/Bob Jones/My Repo/auth.json while checking /etc/motd.\n' +
        'Spaced Windows: Failed reading C:\\Users\\Alice Smith\\project and C:\\Users\\Alice and Smith\\project and C:\\Users\\Alice while Smith\\project and C:\\Users\\Bob Jones\\My Docs\\auth.json while opening D:\\bar.\n' +
        'Lowercase homes: Failed reading /users/loweruser/cfg and c:\\users\\lowerwin\\cfg while checking /etc/issue.\n' +
        'Home: "/Users/Jane Doe/repo" and Failed reading /Users/alice while checking /etc/hosts and C:\\Users\\alice while opening D:\\foo and \\\\filesrv\\share\\secret.txt and /root/creds.json.\n' +
        'Remote: deploy@prod.example.com:/srv/app and acct_12345678 and org_abcdef99\n' +
        'Benign: Exit code 1. Invalid key format in config.'
    )
    const outer = new Error('Provider sign-in failed for personal@example.com', {
      cause: {
        statusCode: 401n,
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

    // Never expose internal redaction rule names; all redactions use [hidden].
    expect(out).not.toMatch(/\[redacted/i)
    expect(out).toContain('[hidden]')

    expect(out).not.toContain('abc123')
    expect(out).not.toContain('dup999')
    expect(out).not.toContain('tok_hash')
    expect(out).not.toContain('wss_secret_1')
    expect(out).not.toContain('orca_code_2')
    expect(out).not.toContain('encoded_frag_3')
    expect(out).not.toContain('adjacentSecret1234567890')
    expect(out).not.toContain('cookie_secret_val')
    expect(out).not.toContain('mid_cookie_val')
    expect(out).not.toContain('mid_set_cookie')
    expect(out).not.toContain('raw_json_cookie_secret')
    expect(out).not.toContain('splitPartOne')
    expect(out).not.toContain('splitPartTwoXYZ')
    expect(out).not.toContain('AIzaSyD-0123456789abcdef0123456789abcde')
    expect(out).not.toContain('sk-proj-1234567890abcdef1234567890abcdef')
    expect(out).not.toContain('encodedSecret')
    expect(out).not.toContain('Jane Doe')
    expect(out).not.toContain('Alice Smith')
    expect(out).not.toContain('Alice and Smith')
    expect(out).not.toContain('Alice while Smith')
    expect(out).not.toContain('Smith/project')
    expect(out).not.toContain('Smith\\project')
    expect(out).not.toContain('Bob Jones')
    expect(out).not.toContain('My Repo')
    expect(out).not.toContain('My Docs')
    expect(out).not.toContain('loweruser')
    expect(out).not.toContain('lowerwin')
    expect(out).not.toContain('/Users/alice')
    expect(out).not.toContain('C:\\Users\\alice')
    expect(out).not.toContain('\\\\filesrv\\share')
    expect(out).not.toContain('/root/creds.json')
    expect(out).not.toContain('deploy@prod.example.com:/srv/app')
    expect(out).not.toContain('acct_12345678')
    expect(out).not.toContain('org_abcdef99')
    expect(out).not.toContain('personal@example.com')

    // Benign prose, bigint status, non-secret params, and non-home paths on the same line remain intact.
    expect(out).toContain('"401"')
    expect(out).toContain('state=ok')
    expect(out).toContain('foo=bar')
    expect(out).toContain('while checking /etc/hosts')
    expect(out).toContain('while checking /etc/motd')
    expect(out).toContain('while checking /etc/issue')
    expect(out).toContain('while opening D:\\foo')
    expect(out).toContain('while opening D:\\bar')
    expect(out).toContain('Exit code 1. Invalid key format in config.')
    expect(out).toContain('~/repo')
    expect(out).toContain('[hidden].')
  })

  it('sanitizes secrets straddling the 4000-char output cap before truncating', () => {
    const prefix = 'a'.repeat(3_990)
    const input = `${prefix} Bearer sk-proj-straddleSecret1234567890abcdef`
    const out = sanitizeSignInDiagnostic(input)

    expect(out.length).toBeLessThanOrEqual(4_000)
    expect(out).not.toContain('straddleSecret')
    expect(out).not.toContain('sk-proj-')
  })

  it('enforces linear PEM handling and fails closed to [hidden] on wide objects, primitive arrays, aggregate byte overflow, cycles, throwing getters, and malformed secret JSON', () => {
    const pemNoise = '-----BEGIN PRIVATE KEY-----\n'.repeat(400)
    expect(sanitizeSignInDiagnostic(pemNoise)).toBe('[hidden]')

    // Wide object (2000 keys) fails closed without full key-array allocation (N6).
    const wideObj: Record<string, string> = {}
    for (let i = 0; i < 2_000; i += 1) {
      wideObj[`k${i}`] = `v${i}`
    }
    expect(sanitizeSignInDiagnostic(wideObj)).toBe('[hidden]')

    // Wide Error (2000 extra own properties) fails closed cleanly (N6).
    const wideErr = new Error('wide error')
    const wideErrProps: Record<string, string> = {}
    for (let i = 0; i < 2_000; i += 1) {
      wideErrProps[`e${i}`] = `v${i}`
    }
    Object.assign(wideErr, wideErrProps)
    expect(sanitizeSignInDiagnostic(wideErr)).toBe('[hidden]')

    // Wide enumerable prototype fails closed without unbounded inherited-key spinning (C3-F2).
    const wideProto: Record<string, number> = {}
    for (let i = 0; i < 500; i += 1) {
      wideProto[`p${i}`] = i
    }
    const inheritedWide = Object.create(wideProto)
    inheritedWide.own = 'ok'
    expect(sanitizeSignInDiagnostic(inheritedWide)).toBe('[hidden]')

    // Oversized object key (>32 KiB) fails closed before TextEncoder allocation (C3-F2).
    const hugeKeyObj = { ['k'.repeat(40_000)]: 'val' }
    expect(sanitizeSignInDiagnostic(hugeKeyObj)).toBe('[hidden]')

    // C4-F2 + C5-3S + C5-4S + C5-5T regressions: single decode-first pass with ZERO pre-decode scrubbing.
    const regressionPayloads: readonly {
      input: string
      forbidden: readonly string[]
      preserved?: readonly string[]
    }[] = [
      // C4-F2: POSIX home path + escaped newline + credential headers (both orders)
      {
        input: 'Failed reading /Users/alice\\nCookie: sid=live_cookie_secret_99',
        forbidden: ['live_cookie_secret_99', '/Users/alice']
      },
      {
        input: 'Failed reading /Users/alice\\nSet-Cookie: auth=live_set_cookie_99',
        forbidden: ['live_set_cookie_99', '/Users/alice']
      },
      {
        input: 'Failed reading /Users/alice\\nX-Api-Key: opaque_api_key_99',
        forbidden: ['opaque_api_key_99', '/Users/alice']
      },
      {
        input: 'Failed reading /Users/alice\\nAuthorization: Basic dXNlcjpwYXNz',
        forbidden: ['dXNlcjpwYXNz', '/Users/alice']
      },
      {
        input: 'Cookie: sid=reversed_cookie_99\\nFailed reading /Users/alice',
        forbidden: ['reversed_cookie_99', '/Users/alice']
      },
      {
        input: 'Authorization: Basic cmV2ZXJzZWQ6cGFzcw==\\nFailed reading /Users/alice',
        forbidden: ['cmV2ZXJzZWQ6cGFzcw==', '/Users/alice']
      },
      // C5-3S: raw single-backslash Windows home paths with usernames starting with n, r, t, u+4hex (raw + quoted + header + JSON-escaped)
      {
        input:
          'Raw win: C:\\Users\\nathan\\project and C:\\Users\\ryan\\project and C:\\Users\\tom\\project and C:\\Users\\u0041lice\\project and c:\\users\\nick\\config.json and "C:\\Users\\nathan\\repo"',
        forbidden: [
          'nathan',
          'athan\\project',
          'ryan',
          'yan\\project',
          'tom',
          'om\\project',
          'u0041lice',
          'Alice\\project',
          'nick'
        ]
      },
      {
        input: 'Failed reading C:\\Users\\nathan\\nCookie: sid=win_cookie_99',
        forbidden: ['nathan', 'win_cookie_99']
      },
      {
        input: 'Cookie: sid=win_rev_99\\nFailed reading C:\\Users\\nathan\\project',
        forbidden: ['nathan', 'win_rev_99']
      },
      {
        input: JSON.stringify({
          err: 'Failed reading C:\\Users\\nathan\nCookie: sid=json_win_cookie_99'
        }),
        forbidden: ['nathan', 'json_win_cookie_99']
      },
      // C5-4S: raw UNC path + escaped newline + credential headers (and JSON-escaped UNC)
      {
        input: 'Failed reading \\\\filesrv\\share\\nCookie: sid=unc_cookie_99',
        forbidden: ['filesrv', 'share', 'unc_cookie_99']
      },
      {
        input: 'Failed reading \\\\filesrv\\share\\nSet-Cookie: auth=unc_set_99',
        forbidden: ['filesrv', 'share', 'unc_set_99']
      },
      {
        input: 'Failed reading \\\\filesrv\\share\\nX-Api-Key: unc_api_key_99',
        forbidden: ['filesrv', 'share', 'unc_api_key_99']
      },
      {
        input: 'Failed reading \\\\filesrv\\share\\nAuthorization: Basic dW5jOnNlY3JldA==',
        forbidden: ['filesrv', 'share', 'dW5jOnNlY3JldA==']
      },
      {
        input: 'Failed reading \\\\\\\\filesrv\\\\share\\nCookie: sid=json_unc_cookie_99',
        forbidden: ['filesrv', 'share', 'json_unc_cookie_99']
      },
      // C5-5T: long spaced usernames beyond 4 tokens on both POSIX and Windows while preserving prose + absolute roots
      {
        input:
          'Failed reading /Users/Alice and Bob Carol Dave Eve Frank/project while checking /etc/hosts',
        forbidden: ['Alice', 'Bob', 'Carol', 'Dave', 'Eve', 'Frank/project'],
        preserved: ['while checking /etc/hosts']
      },
      {
        input:
          'Failed reading C:\\Users\\Alice and Bob Carol Dave Eve Frank\\project while opening D:\\foo',
        forbidden: ['Alice', 'Bob', 'Carol', 'Dave', 'Eve', 'Frank\\project'],
        preserved: ['while opening D:\\foo']
      }
    ]
    for (const item of regressionPayloads) {
      const scrubbed = sanitizeSignInDiagnostic(item.input)
      for (const secret of item.forbidden) {
        expect(scrubbed).not.toContain(secret)
      }
      for (const kept of item.preserved ?? []) {
        expect(scrubbed).toContain(kept)
      }
    }

    // Revoked Proxy and stateful Proxy (succeeds once on getPrototypeOf, throws on second) fail closed (C3-F2).
    const revocable = Proxy.revocable({ a: 1 }, {})
    revocable.revoke()
    expect(sanitizeSignInDiagnostic(revocable.proxy)).toBe('[hidden]')

    let protoCalls = 0
    const statefulProxy = new Proxy(
      {},
      {
        getPrototypeOf() {
          protoCalls += 1
          if (protoCalls === 1) {
            return Error.prototype
          }
          throw new Error('stateful proxy boom')
        }
      }
    )
    expect(sanitizeSignInDiagnostic(statefulProxy)).toBe('[hidden]')

    // Own keys named toString/constructor/__proto__ are preserved safely without prototype pollution (C3-F2).
    const specialKeys: Record<string, unknown> = {}
    Object.defineProperty(specialKeys, '__proto__', { value: 'safe-proto-val', enumerable: true })
    Object.defineProperty(specialKeys, 'toString', { value: 'safe-toString', enumerable: true })
    Object.defineProperty(specialKeys, 'constructor', { value: 'safe-ctor', enumerable: true })
    const specialOut = sanitizeSignInDiagnostic(specialKeys)
    expect(specialOut).toContain('safe-proto-val')
    expect(specialOut).toContain('safe-toString')
    expect(specialOut).toContain('safe-ctor')

    // Wide primitive array (>64 items) fails closed.
    const wideArray = Array.from({ length: 80 }, (_, i) => i)
    expect(sanitizeSignInDiagnostic(wideArray)).toBe('[hidden]')

    // Aggregate byte overflow across many small strings (>32 KiB total) fails closed.
    const manySmallStrings = Array.from({ length: 40 }, () => 'x'.repeat(1_000))
    expect(sanitizeSignInDiagnostic(manySmallStrings)).toBe('[hidden]')

    // Cycles + throwing getters do not crash or leak.
    const cyclic: Record<string, unknown> = { ok: 'safe' }
    cyclic.self = cyclic
    Object.defineProperty(cyclic, 'boom', {
      enumerable: true,
      get() {
        throw new Error('getter failed')
      }
    })
    const cyclicOut = sanitizeSignInDiagnostic(cyclic)
    expect(cyclicOut).toContain('[Circular]')
    expect(cyclicOut).toContain('[hidden]')
    expect(cyclicOut).not.toMatch(/\[redacted/i)

    // Oversized single string fails closed.
    expect(sanitizeSignInDiagnostic('x'.repeat(40_000))).toBe('[hidden]')

    // Malformed truncated JSON carrying a secret fails closed.
    expect(sanitizeSignInDiagnostic('{"authorization":"Bearer sk-ant-secret1234567890')).toBe(
      '[hidden]'
    )
  })
})
