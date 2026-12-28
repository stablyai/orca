import { describe, expect, it } from 'vitest'
import { extractLinearInlineMedia } from './inline-media'

describe('extractLinearInlineMedia', () => {
  it('preserves balanced and escaped parentheses in Markdown image URLs without truncating query signatures', () => {
    const signedUrl = 'https://uploads.linear.app/org/file/Screenshot_(1).png?signature=abc123'
    const nestedUrl = 'https://example.com/diagrams/flow_(v2(final)).png'
    const titledUrl = 'https://uploads.linear.app/org/file/shot_(2).png?signature=xyz'
    const markdown = [
      `![Screenshot](${signedUrl})`,
      `![Diagram](${nestedUrl}) (see note)`,
      `![Titled](${titledUrl} "Shot (2)")`,
      '![Escaped](https://example.com/file_\\(1\\).png)',
      '![Angle](<https://uploads.linear.app/org/file/My Shot (3).png?signature=qwe>)'
    ].join('\n')

    expect(extractLinearInlineMedia(markdown, 'description')).toEqual([
      {
        source: 'description',
        url: signedUrl,
        altText: 'Screenshot',
        fileName: 'Screenshot_(1).png',
        linearUpload: true
      },
      {
        source: 'description',
        url: nestedUrl,
        altText: 'Diagram',
        fileName: 'flow_(v2(final)).png',
        linearUpload: false
      },
      {
        source: 'description',
        url: titledUrl,
        altText: 'Titled',
        fileName: 'shot_(2).png',
        linearUpload: true
      },
      {
        source: 'description',
        url: 'https://example.com/file_(1).png',
        altText: 'Escaped',
        fileName: 'file_(1).png',
        linearUpload: false
      },
      {
        source: 'description',
        url: 'https://uploads.linear.app/org/file/My Shot (3).png?signature=qwe',
        altText: 'Angle',
        fileName: 'My Shot (3).png',
        linearUpload: true
      }
    ])
  })

  it('extracts multiple Markdown images on one line and HTML media tags', () => {
    const markdown =
      '![A](https://example.com/a(1).png) and ![B](https://example.com/b(2).png) <img src="https://uploads.linear.app/org/c.png">'

    expect(extractLinearInlineMedia(markdown, 'comment', 'c-1')).toEqual([
      {
        source: 'comment',
        sourceId: 'c-1',
        url: 'https://example.com/a(1).png',
        altText: 'A',
        fileName: 'a(1).png',
        linearUpload: false
      },
      {
        source: 'comment',
        sourceId: 'c-1',
        url: 'https://example.com/b(2).png',
        altText: 'B',
        fileName: 'b(2).png',
        linearUpload: false
      },
      {
        source: 'comment',
        sourceId: 'c-1',
        url: 'https://uploads.linear.app/org/c.png',
        altText: null,
        fileName: 'c.png',
        linearUpload: true
      }
    ])
  })
})
