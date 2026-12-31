import { describe, expect, it } from 'vitest'
import { redactEphemeralVmRecipeDiagnosticText } from './ephemeral-vm-recipe-diagnostic-redaction'

describe('redactEphemeralVmRecipeDiagnosticText', () => {
  it('preserves useful recipe diagnostics while redacting literal and JSON-escaped resolved values', () => {
    const value = ' fixture-first\nfixture-second '
    expect(
      redactEphemeralVmRecipeDiagnosticText(
        `Starting worker\nReceived ${value}\n{"detail":${JSON.stringify(value)}}\nRetry the VM recipe`,
        [value]
      )
    ).toBe('Starting worker\nReceived [redacted]\n{"detail":"[redacted]"}\nRetry the VM recipe')
  })

  it('withholds ambiguous whitespace output and still redacts short nonempty values', () => {
    const withheld = '[Recipe diagnostic withheld because it may contain a whitespace-only secret.]'
    expect(redactEphemeralVmRecipeDiagnosticText('Worker emitted: ', [' '])).toBe(withheld)
    expect(redactEphemeralVmRecipeDiagnosticText('{"detail":"\\t"}', ['\t'])).toBe(withheld)
    expect(redactEphemeralVmRecipeDiagnosticText('worker:#', [' ', '#', ''])).toBe(
      'worker:[redacted]'
    )
  })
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

  it('keeps credential matches when a resolved secret is a fragment of those controls', () => {
    expect(redactEphemeralVmRecipeDiagnosticText('{"token":"abc-xyz"}', ['t'])).not.toContain(
      'abc-xyz'
    )
    expect(
      redactEphemeralVmRecipeDiagnosticText('https://user:s3cret-pass@host', ['https'])
    ).not.toContain('s3cret-pass')
    expect(
      redactEphemeralVmRecipeDiagnosticText('orca://pair?code=ABC123', ['pair'])
    ).not.toContain('ABC123')
  })

  it('redacts every HTTPS URL token when project secrets are also scanned', () => {
    expect(
      redactEphemeralVmRecipeDiagnosticText('https://first@one.test https://second@two.test', [
        'unrelated-project-secret'
      ])
    ).toBe('https://one.test https://two.test')
    expect(
      redactEphemeralVmRecipeDiagnosticText(
        'https://user:s3cret@one.test https://tokensecret@two.test',
        ['unrelated-project-secret']
      )
    ).toBe('https://one.test https://two.test')
  })
})
