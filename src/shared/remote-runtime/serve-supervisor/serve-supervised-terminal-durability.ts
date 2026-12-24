/** Set by `orca serve` on its orcad child: '1' when a service manager supervises it, '' otherwise. */
export const ORCA_SERVE_SUPERVISED_ENV = 'ORCA_SERVE_SUPERVISED'

/** Set to 1 when the terminal daemon dies with the server (a container); 0 forces the relay back on. */
export const ORCA_EPHEMERAL_DAEMON_ENV = 'ORCA_EPHEMERAL_DAEMON'

/** Carry PID-1 container detection into a child env without overriding explicit 0/1 settings. */
export function withPid1EphemeralDaemonEnv(
  env: NodeJS.ProcessEnv,
  pid: number = process.pid
): NodeJS.ProcessEnv {
  if (pid !== 1) {
    return env
  }
  const existing = env[ORCA_EPHEMERAL_DAEMON_ENV]?.trim()
  if (existing === '0' || existing === '1') {
    return env
  }
  return { ...env, [ORCA_EPHEMERAL_DAEMON_ENV]: '1' }
}

/** EX_TEMPFAIL: a supervised orcad had no terminal daemon, so its terminals would die on restart. */
export const ORCAD_EXIT_TERMINALS_NOT_DURABLE = 75
