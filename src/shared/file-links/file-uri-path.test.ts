import { expect, it } from 'vitest'
import {
  filesystemPathHrefToFileUri,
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

it.each([
  [
    String.raw`\\localhost\share\docs\readme.md`,
    'file:///%2Flocalhost/share/docs/readme.md',
    '//localhost/share/docs/readme.md'
  ],
  [
    String.raw`\\LOCALHOST\C$\Users\readme.md`,
    'file:///%2FLOCALHOST/C%24/Users/readme.md',
    '//LOCALHOST/C$/Users/readme.md'
  ],
  [
    '//localhost/share/docs/readme.md',
    'file:///%2Flocalhost/share/docs/readme.md',
    '//localhost/share/docs/readme.md'
  ]
])('keeps localhost UNC host valid in file URI for %s', (input, expectedUri, expectedPath) => {
  const uri = filesystemPathToFileUri(input)

  expect(uri).toBe(expectedUri)
  expect(fileUriToFilesystemPath(new URL(uri))).toBe(expectedPath)
})

it.each([
  ['./img.png', '//localhost/share/docs/img.png'],
  ['/share/img.png', '//localhost/share/img.png'],
  ['../../../share/img.png', '//localhost/share/img.png'],
  ['file:///C:/img.png', 'C:/img.png'],
  ['file://localhost/C:/img.png', 'C:/img.png']
])('resolves %s from a document on a localhost UNC share', (href, expected) => {
  const resolved = resolveHrefFromFilesystemPath(href, String.raw`\\localhost\share\docs\readme.md`)
  expect(fileUriToFilesystemPath(resolved)).toBe(expected)
})

it('keeps localhost UNC host and fragment in filesystemPathHrefToFileUri', () => {
  const uri = filesystemPathHrefToFileUri(String.raw`\\localhost\share\docs\readme.md#L10`)

  expect(uri).toBe('file:///%2Flocalhost/share/docs/readme.md#L10')
  expect(fileUriToFilesystemPath(new URL(uri))).toBe('//localhost/share/docs/readme.md')
})

it('preserves RFC 8089 local file://localhost URIs and ordinary UNC authorities', () => {
  expect(fileUriToFilesystemPath(new URL('file://localhost/Users/dev/a.md'))).toBe(
    '/Users/dev/a.md'
  )
  expect(fileUriToFilesystemPath(new URL('file://localhost/C:/repo/a.md'))).toBe('C:/repo/a.md')
  expect(filesystemPathToFileUri(String.raw`\\server\share\a.md`)).toBe('file://server/share/a.md')
  expect(filesystemPathToFileUri(String.raw`\\127.0.0.1\share\a.md`)).toBe(
    'file://127.0.0.1/share/a.md'
  )
  expect(filesystemPathToFileUri(String.raw`\\wsl.localhost\Ubuntu\a.md`)).toBe(
    'file://wsl.localhost/Ubuntu/a.md'
  )
})
