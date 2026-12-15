import { describe, expect, it } from 'vitest'
import { inboxDisplayText } from './inbox-plain-text'

const MARKDOWN =
  '**Done.** The migration ran in two batches and finished without errors on every shard we have.\n' +
  '- First batch\n- Second batch'

describe('inboxDisplayText', () => {
  it.each([
    [
      'a plain multi-line note',
      'Deploy finished\nAll checks passed\n\tLogs are in the run page ',
      'Deploy finished\n\n- All checks passed\n- Logs are in the run page'
    ],
    [
      'one long paragraph with a number, a dotted path and an abbreviation',
      'The bundle grew to 2.8 MB, e.g. Fonts and the report at ~/work/v2.8/report.final.md. ' +
        'Should I trim it? Version 1.4.2 Was the last one under the limit, nothing else changed.',
      'The bundle grew to 2.8 MB, e.g. Fonts and the report at ~/work/v2.8/report.final.md.\n\n' +
        '- Should I trim it?\n' +
        '- Version 1.4.2 Was the last one under the limit, nothing else changed.'
    ],
    ['Markdown, left untouched', MARKDOWN, MARKDOWN],
    [
      'paragraphs separated by CRLF, left as they are',
      'First paragraph\r\n\r\nSecond paragraph',
      'First paragraph\r\n\r\nSecond paragraph'
    ],
    // The largest text an agent may send; its dots once cost the sentence search time that grew with the square of the length.
    [
      'a 20,000-character run of dots, as one sentence',
      `a${'.'.repeat(19_998)}z`,
      `a${'.'.repeat(19_998)}z`
    ]
  ])('draws %s', (_, text, shown) => {
    expect(inboxDisplayText(text)).toBe(shown)
  })
})
