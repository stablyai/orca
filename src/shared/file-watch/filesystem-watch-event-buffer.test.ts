import { expect, it } from 'vitest'
import { FileWatchEventBuffer } from './filesystem-watch-event-buffer'

it('keeps a watch restart that races a burst overflow only until the batch is taken', () => {
  const buffer = new FileWatchEventBuffer()
  buffer.push([{ kind: 'overflow', absolutePath: '/repo/a' }])
  buffer.push([{ kind: 'overflow', absolutePath: '/repo', resync: true }])
  buffer.push([{ kind: 'update', absolutePath: '/repo/b' }])
  expect(buffer.take()).toEqual([{ kind: 'overflow', absolutePath: '/repo', resync: true }])

  buffer.push([{ kind: 'overflow', absolutePath: '/repo/c' }])
  expect(buffer.take()).toEqual([{ kind: 'overflow', absolutePath: '/repo/c' }])
})
