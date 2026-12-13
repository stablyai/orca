import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getSystemCliInstallDirectories } from './system-cli-install-dirs'

describe('Step Code installation discovery', () => {
  it.each(['darwin', 'linux'] as const)(
    'finds the official install directory on %s',
    (platform) => {
      const home = join(homedir(), 'step-home')

      expect(getSystemCliInstallDirectories(platform, home)).toContain(
        join(home, '.stepcode', 'bin')
      )
    }
  )
})
