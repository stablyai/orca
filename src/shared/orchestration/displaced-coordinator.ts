import type { PtyLivenessVerdict } from '../terminal/pty/lifecycle/pty-liveness-verdict'

/** Who coordinated a Run before `run-use` moved it to another caller. */
export type DisplacedCoordinator = {
  address: string
  consumerGeneration: number
  /** Its terminal or chat, not its agent: a live terminal may sit at a shell prompt. */
  liveness: PtyLivenessVerdict['status']
}
