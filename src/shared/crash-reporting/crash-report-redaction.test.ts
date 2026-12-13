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

it('caps without splitting an emoji that straddles the limit', () => {
  const sanitized = sanitizeCrashReportString(`${'a'.repeat(239)}\u{1F600}tail`)

  expect(sanitized).toBe(`${'a'.repeat(239)}...`)
})

it('redacts credentials before dropping an emoji split by an earlier field cap', () => {
  const capped = 'user:pass@\u{1F600}'.slice(0, -1)
  expect(sanitizeCrashReportString(capped)).toBe('[redacted-credential]@')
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
