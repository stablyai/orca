import { expect, it } from 'vitest'
import { parseBotOpenTarget } from './bot-open-request'

const file = { kind: 'file', path: '/notes.md', confined: true }
it('accepts only bounded HTTP(S) web targets with a host and explicit background choice', () => {
  const web = { kind: 'web', url: 'https://example.org/pull/7', background: false }
  expect(parseBotOpenTarget(web)).toEqual(web)
  for (const url of [
    'file:///x',
    'javascript:alert(1)',
    'https://',
    'https://a\nb',
    `https://a/${'x'.repeat(16384)}`
  ]) {
    expect(parseBotOpenTarget({ ...web, url })).toBeNull()
  }
  expect(parseBotOpenTarget({ ...web, background: 1 })).toBeNull()
  expect(parseBotOpenTarget({ ...web, groupId: 'sender' })).toBeNull()
})
it.each(['/notes.md', 'C:/notes.md', 'C:\\notes.md', '\\\\server\\share\\notes.md'])(
  'parses only known file fields for %s',
  (path) => {
    const target = { ...file, path, line: 2, column: 1, destination: 'editor' }
    const raw = { ...target, grantId: 'ignored' }
    const parsed = parseBotOpenTarget(raw)
    expect(parsed).toEqual(target)
    expect(parsed).not.toBe(raw)
  }
)
it('parses optional bot item provenance on file opens', () => {
  const target = {
    ...file,
    path: '/bots/cos/report.md',
    itemUid: 'item-1',
    itemTitle: 'Draft report'
  }
  expect(parseBotOpenTarget({ ...target, grantId: 'ignored' })).toEqual(target)
  expect(parseBotOpenTarget({ ...file, path: '/bots/cos/report.md', itemUid: '' })).toBeNull()
})
it('rejects invalid file paths and options', () => {
  for (const path of [
    '/',
    'C:\\',
    'C:/',
    '\\\\',
    'C:x',
    'x',
    '/a\0b',
    '/a\nb',
    '/a\x7f',
    `/${'x'.repeat(4096)}`
  ]) {
    expect(parseBotOpenTarget({ ...file, path })).toBeNull()
  }
  for (const line of [0, -1, 1.5, 2 ** 53]) {
    expect(parseBotOpenTarget({ ...file, line })).toBeNull()
    expect(parseBotOpenTarget({ ...file, line: 1, column: line })).toBeNull()
  }
  for (const invalid of [{ column: 1 }, { confined: 0 }, { destination: 'system' }]) {
    expect(parseBotOpenTarget({ ...file, ...invalid })).toBeNull()
  }
})
