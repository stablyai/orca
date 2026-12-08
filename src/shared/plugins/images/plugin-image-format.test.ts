import { expect, it } from 'vitest'
import { readPluginImageHeader } from './plugin-image-format'

// A complete 48×32 JPEG; APP0 starts at byte 2 and SOF0 at byte 158.
const jpeg = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwg' +
    'JC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIy' +
    'MjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAgADADASIAAhEBAxEB/8QA' +
    'FQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAA' +
    'AAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCaAKyYAAAAAAAAAA//2Q==',
  'base64'
)

it.each([2, 158])('reads plugin JPEGs with legal marker padding at byte %s', (offset) => {
  const padded = Buffer.concat([
    jpeg.subarray(0, offset),
    Buffer.from([0xff, 0xff]),
    jpeg.subarray(offset)
  ])

  expect(readPluginImageHeader(jpeg)).toEqual({ format: 'jpeg', width: 48, height: 32 })
  expect(readPluginImageHeader(padded)).toEqual({ format: 'jpeg', width: 48, height: 32 })
})
