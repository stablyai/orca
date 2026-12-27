import { expect, it } from 'vitest'
import { extractTerminalAppSchemeLinks } from './terminal-app-scheme-links'

it('links an allowed scheme in prose and ends it at sentence punctuation', () => {
  expect(extractTerminalAppSchemeLinks('Wrote s3://my-bucket/prefix/.', ['S3://'])).toEqual([
    { url: 's3://my-bucket/prefix/', startIndex: 6, endIndex: 28 }
  ])
})

it.each([
  ['no allowed schemes', 's3://my-bucket/prefix/', undefined],
  ['an empty allowlist', 's3://my-bucket/prefix/', []],
  ['a scheme that is not allowed', 'gs://my-bucket/prefix/', ['s3']],
  ['a scheme glued to a word', 'xs3://my-bucket/prefix/', ['s3']],
  // Main refuses these schemes, so the setting must never turn them into links.
  [
    'scripts, data, files and web schemes',
    'javascript://%0aalert(1) data://text/html,x file:///etc/passwd https://example.com',
    ['javascript', 'data:', 'file', 'https']
  ]
])('links nothing for %s', (_case, line, schemes) => {
  expect(extractTerminalAppSchemeLinks(line, schemes)).toEqual([])
})
