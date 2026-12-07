import { expect, it } from 'vitest'
import {
  buildBrowserDownloadCollisionCandidate,
  normalizeBrowserDownloadFilename,
  normalizeIncomingDownloadFilename
} from './browser-download-filename'

it('escapes Windows device names even when spaces precede the extension', () => {
  for (const name of ['NUL .txt', 'COM1 .log', 'con  .tar.gz', 'NUL.txt', 'aux']) {
    expect(normalizeBrowserDownloadFilename(name, 'win32')).toBe(`_${name}`)
    expect(normalizeIncomingDownloadFilename(name, 'win32')).toBe(`_${name}`)
  }
  expect(normalizeBrowserDownloadFilename('NUL .txt', 'linux')).toBe('NUL .txt')
  expect(normalizeBrowserDownloadFilename('nullable .txt', 'win32')).toBe('nullable .txt')
})

it('numbers a .tar.gz download before its whole extension, as Chrome does', () => {
  expect(buildBrowserDownloadCollisionCandidate('archive.tar.gz', 1)).toBe('archive (1).tar.gz')
  expect(buildBrowserDownloadCollisionCandidate('logs.tar.XZ', 2)).toBe('logs (2).tar.XZ')
  expect(buildBrowserDownloadCollisionCandidate('release.v1.2.zip', 1)).toBe('release.v1.2 (1).zip')
  expect(buildBrowserDownloadCollisionCandidate('notes.backup.gz', 1)).toBe('notes.backup (1).gz')
})

it('leaves room for the collision number without splitting a filename character', () => {
  expect(buildBrowserDownloadCollisionCandidate(`${'a'.repeat(251)}.txt`, 1)).toBe(
    `${'a'.repeat(247)} (1).txt`
  )
  expect(buildBrowserDownloadCollisionCandidate(`${'学'.repeat(83)}.txt`, 1)).toBe(
    `${'学'.repeat(82)} (1).txt`
  )
  expect(buildBrowserDownloadCollisionCandidate(`${'😀'.repeat(62)}.tar.gz`, 10)).toBe(
    `${'😀'.repeat(60)} (10).tar.gz`
  )
  expect(buildBrowserDownloadCollisionCandidate(`${'学'.repeat(251)}.txt`, 1)).toBe(
    `${'学'.repeat(247)} (1).txt`
  )
  expect(buildBrowserDownloadCollisionCandidate(`x.${'a'.repeat(253)}`, 1)).toBe(
    `x.${'a'.repeat(249)} (1)`
  )
})
