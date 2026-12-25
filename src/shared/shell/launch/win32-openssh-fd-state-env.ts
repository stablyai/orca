// Win32-OpenSSH sshd stamps <hash>_POSIX_FD_STATE on its session child to hand over fd flags;
// a nested OpenSSH client (Git's SSH transport) misreads the sshd's fd numbers and hangs (#82030).
const WIN32_OPENSSH_FD_STATE_ENV_KEY_RE = /_POSIX_FD_STATE$/i

export function isWin32OpenSshFdStateEnvKey(key: string): boolean {
  return WIN32_OPENSSH_FD_STATE_ENV_KEY_RE.test(key)
}

/** Copy without any *_POSIX_FD_STATE hand-off keys; only meaningful on Windows, untouched elsewhere. */
export function withoutWin32OpenSshFdStateEnv(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const next = { ...env }
  removeWin32OpenSshFdStateEnv(next, platform)
  return next
}

/** Delete every *_POSIX_FD_STATE key in place on Windows; a no-op on other platforms. */
export function removeWin32OpenSshFdStateEnv(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform = process.platform
): void {
  if (platform !== 'win32') {
    return
  }
  for (const key of Object.keys(env)) {
    if (isWin32OpenSshFdStateEnvKey(key)) {
      delete env[key]
    }
  }
}
