import { expect, test } from 'vitest'
import { extractLinearInlineMedia } from './inline-media'

test('extracts rendered Markdown images with complete destinations, not code examples', () => {
  const markdown = [
    String.raw`![Screenshot \] detail](https://uploads.linear.app/seeded/screen(1).png "Before")`,
    '',
    '![Reference][Evidence]',
    '',
    '[Evidence]: https://uploads.linear.app/seeded/second.png?token=seeded&amp;size=2',
    '',
    '`![Example](https://example.test/inline-example.png)`',
    '',
    '```markdown',
    '![Example](https://example.test/fenced-example.png)',
    '```',
    '',
    '![Duplicate](https://uploads.linear.app/seeded/screen(1).png)',
    '',
    '<video src="https://example.test/clip.mp4"></video>'
  ].join('\n')

  expect(extractLinearInlineMedia(markdown, 'comment', 'seeded-comment')).toEqual([
    {
      source: 'comment',
      sourceId: 'seeded-comment',
      url: 'https://uploads.linear.app/seeded/screen(1).png',
      altText: 'Screenshot ] detail',
      fileName: 'screen(1).png',
      linearUpload: true
    },
    {
      source: 'comment',
      sourceId: 'seeded-comment',
      url: 'https://uploads.linear.app/seeded/second.png?token=seeded&size=2',
      altText: 'Reference',
      fileName: 'second.png',
      linearUpload: true
    },
    {
      source: 'comment',
      sourceId: 'seeded-comment',
      url: 'https://example.test/clip.mp4',
      altText: null,
      fileName: 'clip.mp4',
      linearUpload: false
    }
  ])
})
