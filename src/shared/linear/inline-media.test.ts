import { expect, it } from 'vitest'
import { extractLinearInlineMedia } from './inline-media'

it('extracts Markdown images with balanced parentheses and titles', () => {
  expect(
    extractLinearInlineMedia(
      '![diagram](https://cdn.example/plot_(v2).png) ![chart](https://cdn.example/chart.png "Chart")',
      'comment'
    )
  ).toEqual([
    {
      source: 'comment',
      url: 'https://cdn.example/plot_(v2).png',
      altText: 'diagram',
      fileName: 'plot_(v2).png',
      linearUpload: false
    },
    {
      source: 'comment',
      url: 'https://cdn.example/chart.png',
      altText: 'chart',
      fileName: 'chart.png',
      linearUpload: false
    }
  ])
})
