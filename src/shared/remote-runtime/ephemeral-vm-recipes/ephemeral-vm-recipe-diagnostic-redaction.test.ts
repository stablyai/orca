import { describe, expect, it } from 'vitest'
import { redactEphemeralVmRecipeDiagnosticText } from './ephemeral-vm-recipe-diagnostic-redaction'

describe('redactEphemeralVmRecipeDiagnosticText', () => {
  it('redacts sensitive JSON string values containing escaped quotes', () => {
    const input =
      '{"proxyCommand": "ssh -o \\"ProxyJump=bastion\\" -i /keys/id %h:%p", "host": "dev-vm"}'

    expect(redactEphemeralVmRecipeDiagnosticText(input)).toBe(
      '{"proxyCommand": "[redacted]", "host": "dev-vm"}'
    )
  })

  it('keeps following fields intact when a redacted value ends with an escaped backslash', () => {
    const input = '{"secret": "abc\\\\", "apiKey": "def\\\\\\"tail", "host": "dev-vm"}'

    expect(redactEphemeralVmRecipeDiagnosticText(input)).toBe(
      '{"secret": "[redacted]", "apiKey": "[redacted]", "host": "dev-vm"}'
    )
  })

  it('redacts a streamed chunk that ends right after an escaped quote', () => {
    expect(redactEphemeralVmRecipeDiagnosticText('{"password": "ab\\"')).toBe(
      '{"password": "[redacted]"'
    )
  })

  it('redacts a raw Windows path whose trailing backslash precedes the closing quote', () => {
    expect(redactEphemeralVmRecipeDiagnosticText('{"identityFile": "C:\\keys\\"}')).toBe(
      '{"identityFile": "[redacted]"}'
    )
    expect(
      redactEphemeralVmRecipeDiagnosticText('{"identityFile": "C:\\keys\\", "token": "tok-1"}')
    ).not.toContain('tok-1')
  })

  it.each([
    'orca://pair/?code=eyJzZWNyZXQ',
    'orca://pair#eyJzZWNyZXQ',
    'orca://pair/#eyJzZWNyZXQ',
    'ORCA://PAIR?code=eyJzZWNyZXQ',
    'orca://pair?code=eyJ+c2Vj/cmV0==',
    'orca://pair?code=eyJzZWNyZXQ%2B%2F%3D',
    'orca://pair?v=1.2&code=eyJzZWNyZXQ',
    'orca://pair?scope=*&code=eyJzZWNyZXQ',
    'orca://pair?label=dev!box&code=eyJzZWNyZXQ',
    "orca://pair?label=a$b'c(d),e;f@g&code=eyJzZWNyZXQ",
    'orca://pair?code=#eyJzZWNyZXQ'
  ])('redacts the pairing URL %s and leaves the surrounding text', (url) => {
    const prose =
      'Expected orca://pair?... or orca://pair?code=... or orca://pair?code=<code>, ' +
      'orca://pair?code= or orca://pair?code=# or orca://pair?code=#... ' +
      'not orca://pairing?code=abc or orca://pair?code=[redacted]'

    expect(
      redactEphemeralVmRecipeDiagnosticText(
        `Pair (${url}), then "${url}" or '${url}'! Retry ${url}? orca://pair?code=eyJwbGFpbg, ${prose}`
      )
    ).toBe(
      `Pair (orca://pair?code=[redacted]), then "orca://pair?code=[redacted]" or 'orca://pair?code=[redacted]'! Retry orca://pair?code=[redacted]? orca://pair?code=[redacted], ${prose}`
    )
  })
})
