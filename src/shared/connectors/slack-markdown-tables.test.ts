import { describe, expect, it } from 'vitest'
import { convertMarkdownTablesForSlack } from './slack-markdown-tables'

describe('convertMarkdownTablesForSlack', () => {
  it('converts a standard 3-column table into grouped blocks', () => {
    const input = [
      '| Service | Status | Region |',
      '| --- | --- | --- |',
      '| API | Healthy | us-east-1 |',
      '| Worker | Degraded | eu-west-1 |'
    ].join('\n')

    expect(convertMarkdownTablesForSlack(input)).toBe(
      [
        '**API**',
        '- Status: Healthy',
        '- Region: us-east-1',
        '',
        '**Worker**',
        '- Status: Degraded',
        '- Region: eu-west-1'
      ].join('\n')
    )
  })

  it('converts a 2-column table into compact single-line bullets', () => {
    const input = [
      '| Service | Status |',
      '| --- | --- |',
      '| API | Healthy |',
      '| Worker | Degraded |'
    ].join('\n')

    expect(convertMarkdownTablesForSlack(input)).toBe(
      ['- **API** — Status: Healthy', '- **Worker** — Status: Degraded'].join('\n')
    )
  })

  it('converts a 1-column pipe table into a titled bullet list', () => {
    const input = ['| Service |', '| --- |', '| API |', '| Worker |'].join('\n')

    expect(convertMarkdownTablesForSlack(input)).toBe(
      ['**Service**', '- API', '- Worker'].join('\n')
    )
  })

  it('handles alignment markers, single-hyphen delimiters, and omitted outer pipes', () => {
    const input = [
      'Service | Status | Region',
      ':--- | :---: | ---:',
      'API | Healthy | us-east-1',
      'Scheduler | Paused | ap-south-1'
    ].join('\n')

    expect(convertMarkdownTablesForSlack(input)).toBe(
      [
        '**API**',
        '- Status: Healthy',
        '- Region: us-east-1',
        '',
        '**Scheduler**',
        '- Status: Paused',
        '- Region: ap-south-1'
      ].join('\n')
    )

    const minimalDelimiter = ['Service | Status', '-|-', 'API | Healthy'].join('\n')
    expect(convertMarkdownTablesForSlack(minimalDelimiter)).toBe('- **API** — Status: Healthy')
  })

  it('unescapes escaped pipes while preserving backslashes and Windows paths', () => {
    const input = [
      '| Item | Value | Notes |',
      '| --- | --- | --- |',
      String.raw`| Expr | foo \| bar | a\\|b |`,
      String.raw`| Path | C:\app\bin | trailing \| |`
    ].join('\n')

    expect(convertMarkdownTablesForSlack(input)).toBe(
      [
        '**Expr**',
        String.raw`- Value: foo | bar`,
        String.raw`- Notes: a\\`,
        '- b',
        '',
        '**Path**',
        String.raw`- Value: C:\app\bin`,
        '- Notes: trailing |'
      ].join('\n')
    )
  })

  it('omits empty cells, falls back for empty first column, skips blank rows, and keeps all-empty tables', () => {
    const grouped = [
      '| Item | Owner | Due |',
      '| --- | --- | --- |',
      '| Audit | | Fri |',
      '| | Sam | |',
      '| | | |',
      '| Cleanup | Pat | Mon |'
    ].join('\n')

    expect(convertMarkdownTablesForSlack(grouped)).toBe(
      [
        '**Audit**',
        '- Due: Fri',
        '',
        '**Row 2**',
        '- Owner: Sam',
        '',
        '**Cleanup**',
        '- Owner: Pat',
        '- Due: Mon'
      ].join('\n')
    )

    const twoCol = ['| Service | Status |', '| --- | --- |', '| | Degraded |', '| API | |'].join(
      '\n'
    )

    expect(convertMarkdownTablesForSlack(twoCol)).toBe(
      ['- Status: Degraded', '- **API**'].join('\n')
    )

    const allEmpty = ['| Item | Owner |', '| --- | --- |', '| | |'].join('\n')
    expect(convertMarkdownTablesForSlack(allEmpty)).toBe(allEmpty)
  })

  it('handles ragged rows without dropping extra cells', () => {
    const input = [
      '| Item | Owner | Due |',
      '| --- | --- | --- |',
      '| Alpha | Sam |',
      '| Beta | Pat | Tue | Urgent | P1 |'
    ].join('\n')

    expect(convertMarkdownTablesForSlack(input)).toBe(
      [
        '**Alpha**',
        '- Owner: Sam',
        '',
        '**Beta**',
        '- Owner: Pat',
        '- Due: Tue',
        '- Urgent',
        '- P1'
      ].join('\n')
    )
  })

  it('handles inline Markdown in headers and cells and protects Slack tokens from pipe splitting', () => {
    const input = [
      '| Item | **Status** | `env` | [Docs](https://example.com) | Owner: |',
      '| --- | --- | --- | --- | --- |',
      '| **API** | `string | null` | `ls | wc -l` | <https://example.com/api|API Guide> | <@U12345|Alex> |',
      '| **API** (prod) | Healthy | prod | Guide | Sam |'
    ].join('\n')

    expect(convertMarkdownTablesForSlack(input)).toBe(
      [
        '**API**',
        '- **Status**: `string | null`',
        '- `env`: `ls | wc -l`',
        '- [Docs](https://example.com): <https://example.com/api|API Guide>',
        '- Owner: <@U12345|Alex>',
        '',
        '**API** (prod)',
        '- **Status**: Healthy',
        '- `env`: prod',
        '- [Docs](https://example.com): Guide',
        '- Owner: Sam'
      ].join('\n')
    )
  })

  it('converts multiple and back-to-back tables while preserving surrounding prose', () => {
    const input = [
      '### Summary',
      '',
      '| Service | Status |',
      '| --- | --- |',
      '| API | Healthy |',
      'Next line right after table.',
      '',
      '| Item | Owner | Due |',
      '| --- | --- | --- |',
      '| Rollout | Alex | Fri |',
      '| Item | Owner |',
      '| --- | --- |',
      '| Follow-up | Sam |',
      '',
      'Done.'
    ].join('\n')

    expect(convertMarkdownTablesForSlack(input)).toBe(
      [
        '### Summary',
        '',
        '- **API** — Status: Healthy',
        'Next line right after table.',
        '',
        '**Rollout**',
        '- Owner: Alex',
        '- Due: Fri',
        '- **Follow-up** — Owner: Sam',
        '',
        'Done.'
      ].join('\n')
    )
  })

  it('preserves tables inside fenced code blocks while converting surrounding tables', () => {
    const input = [
      '| Service | Status |',
      '| --- | --- |',
      '| Before | Up |',
      '',
      '```markdown',
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
      '```',
      '',
      '~~~text',
      '| C | D |',
      '| --- | --- |',
      '| 3 | 4 |',
      '~~~',
      '',
      '````md',
      '```',
      '| E | F |',
      '| --- | --- |',
      '| 5 | 6 |',
      '```',
      '````',
      '',
      '| Service | Status |',
      '| --- | --- |',
      '| After | Up |',
      '',
      '```',
      '| Unclosed | Table |',
      '| --- | --- |',
      '| 7 | 8 |'
    ].join('\n')

    expect(convertMarkdownTablesForSlack(input)).toBe(
      [
        '- **Before** — Status: Up',
        '',
        '```markdown',
        '| A | B |',
        '| --- | --- |',
        '| 1 | 2 |',
        '```',
        '',
        '~~~text',
        '| C | D |',
        '| --- | --- |',
        '| 3 | 4 |',
        '~~~',
        '',
        '````md',
        '```',
        '| E | F |',
        '| --- | --- |',
        '| 5 | 6 |',
        '```',
        '````',
        '',
        '- **After** — Status: Up',
        '',
        '```',
        '| Unclosed | Table |',
        '| --- | --- |',
        '| 7 | 8 |'
      ].join('\n')
    )
  })

  it('preserves pipe tables inside multi-line and single-line inline code spans', () => {
    const singleBacktick = 'Example: `| A | B |\n| --- | --- |\n| 1 | 2 |`'
    expect(convertMarkdownTablesForSlack(singleBacktick)).toBe(singleBacktick)

    const doubleBacktick = 'Example: ``| A | `B` |\n| --- | --- |\n| 1 | 2 |``'
    expect(convertMarkdownTablesForSlack(doubleBacktick)).toBe(doubleBacktick)

    const wrappedRows = ['`| A | B |`', '`| --- | --- |`', '`| 1 | 2 |`'].join('\n')
    expect(convertMarkdownTablesForSlack(wrappedRows)).toBe(wrappedRows)
  })

  it('leaves non-table pipe lines, malformed delimiters, headings, lists, and indented code untouched', () => {
    const nonTables = [
      'Run cmd1 | cmd2',
      '| A | B |\n| --- |\n| 1 | 2 |',
      '| A | B |\n| --- | --- |',
      '| A | B |\n| === | === |\n| 1 | 2 |',
      '| A | B |\n| --- | text |\n| 1 | 2 |',
      '| A | B |\n| : | : |\n| 1 | 2 |',
      'Title | Subtitle\n---',
      '- a | b\n- | -',
      '    | A | B |\n    | --- | --- |\n    | 1 | 2 |'
    ]

    for (const sample of nonTables) {
      expect(convertMarkdownTablesForSlack(sample)).toBe(sample)
    }
  })

  it('preserves Unicode, CJK, emoji cells, and full-width colons in headers', () => {
    const input = [
      '| 服务 | 状态： | 区域 |',
      '| --- | --- | --- |',
      '| 网关 | 正常 ✅ | 东京 |'
    ].join('\n')

    expect(convertMarkdownTablesForSlack(input)).toBe(
      ['**网关**', '- 状态： 正常 ✅', '- 区域: 东京'].join('\n')
    )
  })

  it('preserves CRLF line endings across surrounding text and converted tables', () => {
    const input = [
      'Intro',
      '| Service | Status | Region |',
      '| --- | --- | --- |',
      '| API | Healthy | us-east-1 |',
      'Outro'
    ].join('\r\n')

    expect(convertMarkdownTablesForSlack(input)).toBe(
      ['Intro', '**API**', '- Status: Healthy', '- Region: us-east-1', 'Outro'].join('\r\n')
    )
  })

  it('is idempotent when run again on converted output containing pipe characters', () => {
    const input = [
      '| Item | Rule |',
      '| --- | --- |',
      String.raw`| Pattern | a \| b |`,
      String.raw`| Sep | --- \| --- |`
    ].join('\n')

    const once = convertMarkdownTablesForSlack(input)
    expect(once).toBe(['- **Pattern** — Rule: a | b', '- **Sep** — Rule: --- | ---'].join('\n'))
    expect(convertMarkdownTablesForSlack(once)).toBe(once)
  })
})
