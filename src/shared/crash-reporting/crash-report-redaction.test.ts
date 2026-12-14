import { expect, it } from 'vitest'
import {
  redactSecretLike,
  sanitizeCrashReportBreadcrumbs,
  sanitizeCrashReportString
} from './crash-report-redaction'

it('redacts env-style secret assignments whose key word has a prefix', () => {
  expect(
    redactSecretLike(
      'NOTION_TOKEN=ntn_abc123 MY_API_KEY=k1 DB_PASSWORD=p AWS_SECRET_ACCESS_KEY=s private_key: pk access-key=ak'
    )
  ).toBe(
    'NOTION_TOKEN=[redacted] MY_API_KEY=[redacted] DB_PASSWORD=[redacted] AWS_SECRET_ACCESS_KEY=[redacted] private_key=[redacted] access-key=[redacted]'
  )
})

it('leaves prose and non-secret assignments alone', () => {
  const text =
    'max_tokens=4096 used; MY_TOKEN_COUNT is 3; sort_key=name; mytoken=abc; the secret is out'
  expect(redactSecretLike(text)).toBe(text)
})

it('redacts Slack xoxe- refresh tokens', () => {
  expect(redactSecretLike('refresh xoxe-1-made-up-example-token')).toBe('refresh [redacted-secret]')
})

it.each([
  {
    name: 'unquoted //wsl.localhost and //wsl$ roots',
    input: 'open //wsl.localhost/Ubuntu/home/alice/secret.txt and //wsl$/Debian/home/bob/x now',
    expected: 'open [redacted-path] and [redacted-path] now'
  },
  {
    name: "Orca's own //wsl/<distro> alias",
    input: 'remap //wsl/ubuntu/home/alice/repo done',
    expected: 'remap [redacted-path] done'
  },
  {
    name: 'quoted roots with spaces',
    input:
      'read "//wsl.localhost/Ubuntu/My Docs/alice/secret.txt" and \'//wsl/ubuntu/My Docs/b.txt\' done',
    expected: 'read [redacted-path] and [redacted-path] done'
  },
  {
    name: 'escaped spaces',
    input: 'read //wsl.localhost/Ubuntu/My\\ Docs/alice/secret.txt done',
    expected: 'read [redacted-path] done'
  },
  {
    name: 'label:// refusal codes',
    input: 'folder_workspace_path_missing://wsl.localhost/Ubuntu/home/alice/repo',
    expected: 'folder_workspace_path_missing:[redacted-path]'
  },
  {
    name: 'lookalike hosts and https URLs',
    input:
      'keep //wsl.localhost.example.com/share, //wslfoo/x, https://wsl.localhost.example.com/a, https://example.com//wsl.localhost/x and https://github.com/stablyai/orca',
    expected:
      'keep //wsl.localhost.example.com/share, //wslfoo/x, https://wsl.localhost.example.com/a, https://example.com//wsl.localhost/x and https://github.com/stablyai/orca'
  }
])('redacts forward-slash WSL paths in crash reports: $name', ({ input, expected }) => {
  const once = sanitizeCrashReportString(input)
  expect(once).toBe(expected)
  expect(sanitizeCrashReportString(once)).toBe(once)
})

it('redacts file:// URLs like server-bound diagnostics do', () => {
  const input =
    'at file:///Users/alice/projects/app/index.html:3:7 and FILE://server/share/alice/x.log (file:///C:/Users/bob/a.js)'
  const once = sanitizeCrashReportString(input)
  expect(once).toBe('at [redacted-path] and [redacted-path] ([redacted-path])')
  expect(sanitizeCrashReportString(once)).toBe(once)
})

it('caps without splitting an emoji that straddles the limit', () => {
  const sanitized = sanitizeCrashReportString(`${'a'.repeat(239)}\u{1F600}tail`)

  expect(sanitized).toBe(`${'a'.repeat(239)}...`)
})

it('caps a breadcrumb name and origin without splitting an emoji', () => {
  const [breadcrumb] = sanitizeCrashReportBreadcrumbs([
    {
      createdAt: '2026-01-01T00:00:00.000Z',
      name: `${'a'.repeat(79)}\u{1F600}tail`,
      origin: `${'b'.repeat(79)}\u{1F600}tail`
    }
  ])!

  expect(breadcrumb.name).toBe('a'.repeat(79))
  expect(breadcrumb.origin).toBe('b'.repeat(79))
})
