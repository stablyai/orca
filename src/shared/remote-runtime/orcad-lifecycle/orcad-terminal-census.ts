/** Terminal census for lifecycle planning; null is unverifiable, never zero. Lost contact cannot prove process death
 * (docs/agents-md-refs/ssh-execution-boundary.md). */
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const CountSchema = lazyZodSchema(() => z.number().int().nonnegative().nullable())

const ORCAD_TERMINAL_CENSUS_FAILURE_STAGES = [
  'no_daemon_provider',
  'current_daemon_unavailable',
  'budget_exceeded',
  'generation_inventory_failed',
  'generation_identity_missing',
  'relay_inventory_failed',
  'relay_inventory_mismatch',
  'retained_relay_inventory_failed',
  'held_newer_relay_failed',
  'owned_relay_start_uncovered',
  'census_snapshot_changed',
  'in_process_count_failed'
] as const

export type OrcadTerminalCensusFailureStage = (typeof ORCAD_TERMINAL_CENSUS_FAILURE_STAGES)[number]

export type OrcadTerminalCensusFailure = {
  stage: OrcadTerminalCensusFailureStage
  protocolVersion?: number | null
}

export function formatOrcadTerminalCensusFailure(cause: OrcadTerminalCensusFailure): string {
  return typeof cause.protocolVersion === 'number'
    ? `${cause.stage}, daemon v${cause.protocolVersion}`
    : cause.stage
}

export const OrcadTerminalCensusSchema = lazyZodSchema(() =>
  z.object({
    /** Sessions the live daemon owns right now. */
    liveSessions: CountSchema,
    /** Of those, how many started at or after the active version's activation. */
    startedSinceActivation: CountSchema,
    /** Protocol of the daemon that owns those sessions; null unless exactly one generation owns them. */
    daemonProtocolVersion: z.number().int().positive().nullable(),
    /** Protocol of every daemon generation owning those sessions; absent on older hosts. */
    daemonProtocolVersions: z.array(z.number().int().positive()).optional(),
    /** In-process fallback sessions end with orcad, unlike daemon sessions; absent on older hosts. */
    inProcessSessions: CountSchema.optional(),
    /** Of liveSessions, kept chats with work still owned by a daemon. */
    liveRelays: CountSchema.optional(),
    /** All loaded or starting chats, including those kept by a daemon. */
    chatSessions: CountSchema.optional(),
    /** Explicit update only. A failed assessment is unknown, never an idle host. */
    updateBlockingChats: CountSchema.optional(),
    firstBlockingChatTitle: z.string().optional(),
    /** Admission-fence expiry, epoch ms; 0 means reopened. Absence never proves older servers fenced admission. */
    admissionClosedUntil: z.number().finite().nonnegative().optional(),
    /** First failing census stage when counts are unverifiable; closed enum + integer protocol. */
    unverifiableCause: z
      .object({
        stage: z.enum(ORCAD_TERMINAL_CENSUS_FAILURE_STAGES),
        protocolVersion: z.number().int().positive().nullable().optional()
      })
      .optional()
      .catch(undefined)
  })
)

export type OrcadTerminalCensus = z.infer<typeof OrcadTerminalCensusSchema> & {
  /** Client-side stamp, never on the wire: the desktop's census client parsed a server reply. */
  answered?: true
  /** Client-only. Legacy quit impact verified current relays, but cannot close chat admission. */
  legacyChatHandoff?: true
  /** Client-side, never on the wire: the check that left an unanswered census uncounted. */
  unansweredBecause?: string
  /** Client-side, never on the wire: the incumbent orcad is proven not running, so it runs no terminals itself. */
  incumbentStopped?: true
}

export function orcadUpdateChatBlockers(census: OrcadTerminalCensus): number | null | undefined {
  return census.updateBlockingChats === undefined ? census.chatSessions : census.updateBlockingChats
}

export function countOrcadTerminals(census: OrcadTerminalCensus): number | null {
  return census.liveSessions === null
    ? null
    : Math.max(0, census.liveSessions - (census.liveRelays ?? 0))
}

export function describeOrcadLiveWork(liveSessions: number, liveRelays?: number | null): string {
  const chats = Math.min(liveSessions, liveRelays ?? 0)
  const terminals = liveSessions - chats
  return [
    ...(terminals > 0 ? [`${terminals} live terminal${terminals === 1 ? '' : 's'}`] : []),
    ...(chats > 0 ? [`${chats} kept chat${chats === 1 ? '' : 's'}`] : [])
  ].join(' and ')
}

/** A daemon that could not answer: unknown, never zero. */
export const UNVERIFIABLE_ORCAD_TERMINAL_CENSUS: Readonly<OrcadTerminalCensus> = Object.freeze({
  liveSessions: null,
  startedSinceActivation: null,
  daemonProtocolVersion: null
})

/** Whether a server answered this census; anything else, however it was built, reads as unanswered. */
export function isAnsweredOrcadTerminalCensus(census: OrcadTerminalCensus): boolean {
  return census.answered === true
}

/** The longest a census may close terminal admission; the stop that follows takes seconds. */
const ORCAD_TERMINAL_ADMISSION_MAX_FENCE_MS = 5 * 60_000

/** What an update's last census asks for; it lapses on its own if the desktop never returns. */
export const ORCAD_UPDATE_ADMISSION_FENCE_MS = 60_000

/** How long after its recount an update may still send the stop: the fence, less signal latency. */
export const ORCAD_UPDATE_ADMISSION_STOP_BY_MS = ORCAD_UPDATE_ADMISSION_FENCE_MS - 15_000

/** RPC a managed orcad answers with its census; clients call it only when advertised. */
export const ORCAD_TERMINAL_CENSUS_METHOD = 'orcad.terminalCensus'

export const OrcadTerminalCensusParamsSchema = lazyZodSchema(() =>
  z.object({
    /** The active version's activation time, epoch ms; sessions created at or after it count. */
    activatedAt: z.number().finite().nonnegative(),
    /** Managed decommission can release only the fence its transaction acquired. */
    admissionFenceId: z.uuid().optional(),
    /** Before restart, release unused finished automation terminals; older servers ignore this optional request. */
    releaseFinishedAutomationTerminals: z.literal(true).optional(),
    /** Inspect chat safety without detaching providers, including during the fenced recount. */
    assessChatRestart: z.literal(true).optional(),
    /** A running turn blocks even if it could resume after the restart; older servers ignore this. */
    keepRunningTurns: z.literal(true).optional(),
    /** A stop that counts all chats instead of assessing individual turns also pauses direct sends. */
    pauseChatSends: z.literal(true).optional(),
    /** Fence new terminals before the final census/stop; 0 reopens. Older servers ignore this optional request. */
    closeAdmissionForMs: z
      .number()
      .int()
      .min(0)
      .max(ORCAD_TERMINAL_ADMISSION_MAX_FENCE_MS)
      .optional()
  })
)
