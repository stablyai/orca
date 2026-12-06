import { afterEach, describe, expect, it, vi } from 'vitest'
import { cliCommand } from './invoked-cli-command'

const platform = process.platform
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  vi.unstubAllEnvs()
})

describe('cliCommand', () => {
  it.each([
    ['the Linux app launcher', 'linux', '/usr/bin/orca-ide', undefined, 'orca-ide host list'],
    ['the Linux dev launcher', 'linux', undefined, '1', 'orca-dev host list'],
    [
      'the Linux terminal shim',
      'linux',
      '/home/me/.config/Orca/linux-orca-cli-shim/orca',
      '1',
      'orca host list'
    ],
    ['macOS, whatever the launcher says', 'darwin', 'orca-ide', undefined, 'orca host list'],
    ['Windows', 'win32', 'orca-ide', undefined, 'orca host list']
  ] as const)('on %s renders %s', (_name, os, launcher, dev, expected) => {
    Object.defineProperty(process, 'platform', { value: os })
    vi.stubEnv('ORCA_CLI_COMMAND', launcher)
    vi.stubEnv('ORCA_DEV_CLI_INVOCATION', dev)
    vi.stubEnv('ORCA_USER_DATA_PATH', undefined)
    expect(cliCommand('host list')).toBe(expected)
  })

  it('names an Electron-run Linux CLI orca-ide and the bare command without a subcommand', () => {
    Object.defineProperty(process, 'platform', { value: 'linux' })
    vi.stubEnv('ORCA_CLI_COMMAND', undefined)
    vi.stubEnv('ELECTRON_RUN_AS_NODE', '1')
    vi.stubEnv('ORCA_DEV_CLI_INVOCATION', undefined)
    vi.stubEnv('ORCA_USER_DATA_PATH', undefined)
    expect(cliCommand()).toBe('orca-ide')
  })
})
