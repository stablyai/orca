import { expect, it } from 'vitest'
import { fileUriToFilesystemPath, filesystemPathToFileUri } from './file-uri-path'

it('keeps WebDAV @SSL UNC hosts valid in file URIs', () => {
  const uri = filesystemPathToFileUri(String.raw`\\fileserver@SSL\share\docs\readme.md`)

  expect(() => new URL(uri)).not.toThrow()
  expect(fileUriToFilesystemPath(new URL(uri))).toBe('//fileserver@SSL/share/docs/readme.md')
})
