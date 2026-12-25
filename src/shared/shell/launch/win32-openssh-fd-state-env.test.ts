import { expect, it } from 'vitest'
import {
  isWin32OpenSshFdStateEnvKey,
  removeWin32OpenSshFdStateEnv,
  withoutWin32OpenSshFdStateEnv
} from './win32-openssh-fd-state-env'

const FD_STATE_KEY = 'c28fc6f98a2c44abbbd89d6a3037d0d9_POSIX_FD_STATE'

it('removes only the OpenSSH fd-state hand-off keys on Windows, case-insensitively', () => {
  const env = {
    PATH: 'C:\\Windows',
    [FD_STATE_KEY]: '0:1',
    my_posix_fd_state: '2:3',
    POSIX_FD_STATE_FOO: 'keep',
    MY_POSIX_FD_STATE_X: 'keep'
  }

  expect(withoutWin32OpenSshFdStateEnv(env, 'win32')).toEqual({
    PATH: 'C:\\Windows',
    POSIX_FD_STATE_FOO: 'keep',
    MY_POSIX_FD_STATE_X: 'keep'
  })
  // The caller's env is not mutated.
  expect(env[FD_STATE_KEY]).toBe('0:1')

  const owned = { ...env }
  removeWin32OpenSshFdStateEnv(owned, 'win32')
  expect(owned).not.toHaveProperty(FD_STATE_KEY)
  expect(owned.my_posix_fd_state).toBeUndefined()
})

it('leaves every key untouched off Windows', () => {
  const env = { PATH: '/usr/bin', [FD_STATE_KEY]: '0:1' }

  expect(withoutWin32OpenSshFdStateEnv(env, 'linux')).toEqual(env)
  const owned = { ...env }
  removeWin32OpenSshFdStateEnv(owned, 'darwin')
  expect(owned).toEqual(env)
})

it('names only keys ending in the fd-state suffix', () => {
  expect(isWin32OpenSshFdStateEnvKey(FD_STATE_KEY)).toBe(true)
  expect(isWin32OpenSshFdStateEnvKey('a_posix_fd_state')).toBe(true)
  expect(isWin32OpenSshFdStateEnvKey('POSIX_FD_STATE')).toBe(false)
  expect(isWin32OpenSshFdStateEnvKey('POSIX_FD_STATE_FOO')).toBe(false)
})
