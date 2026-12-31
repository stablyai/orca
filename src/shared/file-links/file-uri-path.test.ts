import { expect, it } from 'vitest'
import {
  fileUriToFilesystemPath,
  filesystemPathToFileUri,
  resolveHrefFromFilesystemPath
} from './file-uri-path'

it('keeps WebDAV @SSL UNC hosts valid in file URIs', () => {
  const uri = filesystemPathToFileUri(String.raw`\\fileserver@SSL\share\docs\readme.md`)

  // Exact form: only Chromium on Windows rejects file:////host.
  expect(uri).toBe('file:///%2Ffileserver%40SSL/share/docs/readme.md')
  expect(fileUriToFilesystemPath(new URL(uri))).toBe('//fileserver@SSL/share/docs/readme.md')
})

it.each([
  ['./img.png', '//fileserver@SSL/share/docs/img.png'],
  ['/share/img.png', '//fileserver@SSL/share/img.png'],
  ['../../../share/img.png', '//fileserver@SSL/share/img.png'],
  ['file:///C:/img.png', 'C:/img.png']
])('resolves %s from a document on a WebDAV @SSL share', (href, expected) => {
  const resolved = resolveHrefFromFilesystemPath(
    href,
    String.raw`\\fileserver@SSL\share\docs\readme.md`
  )
  expect(fileUriToFilesystemPath(resolved)).toBe(expected)
})
