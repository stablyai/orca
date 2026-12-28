/** Set by `orca serve` on its orcad child: '1' when a service manager supervises it, '0' otherwise.
 * Unset on any other start: the app's own backend, a managed server, `orcad` run by hand. */
export const ORCA_SERVE_SUPERVISED_ENV = 'ORCA_SERVE_SUPERVISED'

/** EX_TEMPFAIL: a supervised orcad had no terminal daemon, so its terminals would die on restart. */
export const ORCAD_EXIT_TERMINALS_NOT_DURABLE = 75
