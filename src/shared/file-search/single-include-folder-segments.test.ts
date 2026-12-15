import { expect, it } from 'vitest'
import { singleIncludeFolderSegments } from './text-search-glob-patterns'

it('reads a backslash in a folder name as a separator only on Windows', () => {
  expect(singleIncludeFolderSegments('..\\\\outside/**', 'win32')).toBeNull()
  expect(singleIncludeFolderSegments('..\\\\outside/**', 'linux')).toEqual(['..\\outside'])
})
