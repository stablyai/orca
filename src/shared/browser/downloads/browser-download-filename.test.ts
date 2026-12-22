import { expect, it } from 'vitest'
import {
  buildBrowserDownloadCollisionCandidate,
  downloadFilenameLimit,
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

const linuxLimit = downloadFilenameLimit('linux')

it('numbers a .tar.gz download before its whole extension, as Chrome does', () => {
  const candidate = (name: string, suffix: number): string =>
    buildBrowserDownloadCollisionCandidate(name, suffix, linuxLimit)
  expect(candidate('archive.tar.gz', 1)).toBe('archive (1).tar.gz')
  expect(candidate('logs.tar.XZ', 2)).toBe('logs (2).tar.XZ')
  expect(candidate('release.v1.2.zip', 1)).toBe('release.v1.2 (1).zip')
  expect(candidate('notes.backup.gz', 1)).toBe('notes.backup (1).gz')
})

it('keeps numbered copies of a 255-byte download name within 255 bytes', () => {
  expect(buildBrowserDownloadCollisionCandidate(`${'a'.repeat(251)}.txt`, 1, linuxLimit)).toBe(
    `${'a'.repeat(247)} (1).txt`
  )
  expect(buildBrowserDownloadCollisionCandidate(`${'学'.repeat(82)}.tar.gz`, 999, linuxLimit)).toBe(
    `${'学'.repeat(80)} (999).tar.gz`
  )
})

it('fits a long download name, and its numbered copies, within the saving platform limit', () => {
  const long = `${'文'.repeat(300)}.tar.gz`
  // Chromium on Windows fails to save a 255-unit name; APFS counts UTF-16 units; ext4 counts bytes.
  expect(normalizeBrowserDownloadFilename(long, 'win32')).toBe(`${'文'.repeat(247)}.tar.gz`)
  expect(normalizeBrowserDownloadFilename(long, 'darwin')).toBe(`${'文'.repeat(248)}.tar.gz`)
  expect(normalizeBrowserDownloadFilename(long, 'linux')).toBe(`${'文'.repeat(82)}.tar.gz`)
  const windowsName = normalizeBrowserDownloadFilename(long, 'win32')
  expect(
    buildBrowserDownloadCollisionCandidate(windowsName, 1, downloadFilenameLimit('win32'))
  ).toBe(`${'文'.repeat(243)} (1).tar.gz`)
  const script = normalizeBrowserDownloadFilename(`${'文'.repeat(300)}.USER.js`, 'win32')
  expect(script).toBe(`${'文'.repeat(246)}.USER.js`)
  expect(buildBrowserDownloadCollisionCandidate(script, 1, downloadFilenameLimit('win32'))).toBe(
    `${'文'.repeat(242)} (1).USER.js`
  )
  expect(normalizeIncomingDownloadFilename(`..${'a'.repeat(300)} .pdf`, 'linux')).toBe(
    `${'a'.repeat(249)}.pdf`
  )
  expect(normalizeBrowserDownloadFilename(`${'a'.repeat(254)} ${'b'.repeat(50)}`, 'linux')).toBe(
    'a'.repeat(254)
  )
  expect(normalizeBrowserDownloadFilename(`${'a'.repeat(300)}.tar.gz. .`, 'win32')).toBe(
    `${'a'.repeat(247)}.tar.gz`
  )
})

it('strips trailing dots and Unicode spaces in any order, so a cleaned name stays put', () => {
  for (const name of ['report.\u00a0', 'report\u3000.', 'report. \u2003.']) {
    const cleaned = normalizeBrowserDownloadFilename(name, 'linux')
    expect(cleaned).toBe('report')
    expect(normalizeBrowserDownloadFilename(cleaned, 'linux')).toBe(cleaned)
  }
})

it('escapes a Windows device name that shortening leaves behind', () => {
  const ext = `.${'e'.repeat(249)}`
  expect(normalizeBrowserDownloadFilename(`CONSOLE.${'e'.repeat(250)}`, 'win32')).toBe(
    `_CO.${'e'.repeat(250)}`
  )
  expect(normalizeBrowserDownloadFilename(`COM1zzzzzz${ext}`, 'win32')).toBe(`_COM${ext}`)
})
