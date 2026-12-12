import { expect, it } from 'vitest'
import { parseCodexFileCitation, protectCodexFileCitations } from './codex-file-citation'
import { routeNativeChatHref } from './native-chat-href-routing'

it('keeps web citations external and local citations literal across Markdown repair', () => {
  const url = 'https://docs.google.com/spreadsheets/d/example-sheet/edit?gid=42#gid=42'
  const source = `:codex-file-citation{path="${url}" purpose="source"}`
  const citation = parseCodexFileCitation(source)
  expect(citation).toEqual({ path: url, href: url, label: 'docs.google.com', end: source.length })
  expect(routeNativeChatHref(citation?.href)).toEqual({ kind: 'web', url })
  expect(
    protectCodexFileCitations(`${source} **Ready`, (text) => text.replace('Ready', 'Done'))
  ).toBe(`${source} **Done`)
  const local = parseCodexFileCitation(
    ':codex-file-citation{path="/tmp/Budget [Q4.xlsx:12" purpose="output"}'
  )
  expect(routeNativeChatHref(local?.href)).toEqual({
    kind: 'file',
    pathText: '/tmp/Budget [Q4.xlsx:12',
    line: null,
    column: null,
    pathKind: 'literal'
  })
  const windows = parseCodexFileCitation(
    ':codex-file-citation{path="C:\\Exports\\Budget.xlsx" purpose="source"}'
  )
  expect(routeNativeChatHref(windows?.href)).toEqual({
    kind: 'file',
    pathText: 'C:\\Exports\\Budget.xlsx',
    line: null,
    column: null,
    pathKind: 'literal'
  })
  expect(
    parseCodexFileCitation(
      ':codex-file-citation{path="http://example.org:8080/file" purpose="output"}'
    )?.href
  ).toBe('http://example.org:8080/file')
  for (const target of [
    'javascript:alert(1)',
    'data:text/html,hello',
    'file:///tmp/report.xlsx',
    'https://',
    'https:/example.org/file',
    'https://user:secret@example.org/file'
  ]) {
    expect(
      parseCodexFileCitation(`:codex-file-citation{path="${target}" purpose="source"}`)
    ).toBeNull()
  }
  expect(
    parseCodexFileCitation(source.replace(' purpose=', ' path="/tmp/other" purpose='))
  ).toBeNull()
  expect(parseCodexFileCitation(source.replace('}', ' mode="live"}'))).toBeNull()
})
