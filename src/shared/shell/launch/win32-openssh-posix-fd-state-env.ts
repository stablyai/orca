// Win32-OpenSSH exports this internal variable from sshd to transfer POSIX fd tables to its own
// immediate child (PowerShell/openssh-portable contrib/win32/win32compat/w32fd.c, Win32-OpenSSH#2037).
// When left in a Windows SSH host's environment, later nested ssh.exe processes (e.g. Git over SSH)
// misread the stale handle metadata and hang.
export const WIN32_OPENSSH_POSIX_FD_STATE_ENV = 'c28fc6f98a2c44abbbd89d6a3037d0d9_POSIX_FD_STATE'

const WIN32_OPENSSH_POSIX_FD_STATE_UPPER = WIN32_OPENSSH_POSIX_FD_STATE_ENV.toUpperCase()

/** Remove Win32-OpenSSH's inherited POSIX fd-transfer variable on Windows (case-insensitively). */
export function removeWin32OpenSshPosixFdStateEnv(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform = process.platform
): void {
  if (platform !== 'win32') {
    return
  }
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === WIN32_OPENSSH_POSIX_FD_STATE_UPPER) {
      delete env[key]
    }
  }
}
