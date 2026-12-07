import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getVersionManagerBinPaths } from './node-cli-command-resolution'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('getVersionManagerBinPaths on Windows', () => {
  it('probes redirected profile folders before the home defaults', () => {
    vi.stubEnv('APPDATA', 'D:\\Roaming')
    vi.stubEnv('LOCALAPPDATA', 'D:\\Local')

    const dirs = getVersionManagerBinPaths({ platform: 'win32', homePath: 'C:\\Users\\me' })

    expect(dirs).toContain(join('D:\\Roaming', 'npm'))
    expect(dirs).toContain(join('D:\\Local', 'pnpm'))
    expect(dirs).toContain(join('D:\\Local', 'Programs', 'OpenAI', 'Codex', 'bin'))
    expect(dirs).toContain(join('C:\\Users\\me', 'AppData', 'Roaming', 'npm'))
  })

  it('falls back to the home defaults when a profile folder is relative', () => {
    vi.stubEnv('APPDATA', 'Roaming')
    vi.stubEnv('LOCALAPPDATA', '')

    const dirs = getVersionManagerBinPaths({ platform: 'win32', homePath: 'C:\\Users\\me' })

    expect(dirs).not.toContain(join('Roaming', 'npm'))
    expect(dirs).toContain(join('C:\\Users\\me', 'AppData', 'Local', 'pnpm'))
  })

  it('treats a casing or separator variant of the home default as the same folder', () => {
    vi.stubEnv('APPDATA', 'c:\\users\\me\\appdata\\roaming\\')
    vi.stubEnv('LOCALAPPDATA', 'C:\\Users\\me\\AppData\\Local\\')

    const dirs = getVersionManagerBinPaths({ platform: 'win32', homePath: 'C:\\Users\\me' })
    const named = (name: string): string[] =>
      dirs.filter((dir) => dir.split(/[\\/]/).pop() === name)

    expect(named('npm')).toEqual([join('C:\\Users\\me', 'AppData', 'Roaming', 'npm')])
    expect(named('pnpm')).toEqual([join('C:\\Users\\me', 'AppData', 'Local', 'pnpm')])
  })
})
