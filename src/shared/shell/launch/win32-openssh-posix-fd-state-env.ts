// Windows sshd exports this to hand fd state to its own child; a later nested ssh.exe misreads it and hangs.
const WIN32_OPENSSH_POSIX_FD_STATE_UPPER =
  'c28fc6f98a2c44abbbd89d6a3037d0d9_POSIX_FD_STATE'.toUpperCase()

/** Windows env names are case-insensitive, but copies of process.env are not. */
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
