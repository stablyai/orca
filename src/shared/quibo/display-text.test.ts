import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { brandDisplayText, ORCA_DISPLAY_PHRASES } from './display-text'

describe('brandDisplayText', () => {
  it('leaves user names, paths and ids alone', () => {
    for (const text of [
      "Couldn't delete Orca",
      "Orca can't be deleted while a terminal runs",
      'Moved the task from Orca to Orca web',
      '/Users/me/Orca/file.ts not found',
      'orca auth login',
      'Pull request "Update Orca docs" failed'
    ]) {
      expect(brandDisplayText(text)).toBe(text)
    }
  })

  it('renames only the fixed words of a message', () => {
    expect(brandDisplayText('Could not connect to the remote Orca runtime at /srv/Orca.')).toBe(
      'Could not connect to the remote Quibo runtime at /srv/Orca.'
    )
    expect(brandDisplayText('The desktop needs an Orca version that supports it.')).toBe(
      'The desktop needs a Quibo version that supports it.'
    )
    expect(brandDisplayText("Orca couldn't open /srv/Orca/a.ts. Restart Orca.")).toBe(
      "Quibo couldn't open /srv/Orca/a.ts. Restart Quibo."
    )
  })

  // An upstream rewording would silently show "Orca" again.
  it('matches phrases that still exist upstream', () => {
    const source = execFileSync(
      'git',
      [
        'grep',
        '-hF',
        'Orca',
        '--',
        'shared',
        'main',
        'renderer/src',
        'preload',
        ':!shared/quibo',
        ':!renderer/src/i18n',
        ':!*.test.*'
      ],
      {
        cwd: join(import.meta.dirname, '../..'),
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024
      }
    ).replaceAll("\\'", "'")
    expect(ORCA_DISPLAY_PHRASES.filter((phrase) => !source.includes(phrase))).toEqual([])
  })
})
