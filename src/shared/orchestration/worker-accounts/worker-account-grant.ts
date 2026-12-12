import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** The agents whose logins a coordinator hands to the workers it starts. */
export const WORKER_ACCOUNT_AGENTS = ['claude', 'codex'] as const
export type WorkerAccountAgent = (typeof WORKER_ACCOUNT_AGENTS)[number]

export function isWorkerAccountAgent(
  agent: string | null | undefined
): agent is WorkerAccountAgent {
  return WORKER_ACCOUNT_AGENTS.some((known) => known === agent)
}

/** The login an agent runs on: Claude Agent Teams is Claude Code, so it takes Claude's. */
export function workerAccountAgentOf(agent: string | null | undefined): WorkerAccountAgent | null {
  if (agent === 'claude-agent-teams') {
    return 'claude'
  }
  return isWorkerAccountAgent(agent) ? agent : null
}

/** `--account`: the coordinator's selected account, the one with the most usage left, or an id. */
export const WORKER_ACCOUNT_SELECTED = 'selected'
export const WORKER_ACCOUNT_SPREAD = 'spread'

const GrantId = lazyZodSchema(() => z.string().regex(/^[a-z0-9-]{8,64}$/, 'Invalid grant id'))
const AccountId = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(256)
    .regex(/^[^\0\r\n/\\]+$/, 'Invalid account id')
)

/** What a start names: the grant the coordinator put first, never the credential itself, so the
 *  start's params (hashed for replay, kept in receipts) carry no secret. */
export const WorkerAccountGrantRef = lazyZodSchema(() =>
  z.object({ grantId: GrantId, agent: z.enum(WORKER_ACCOUNT_AGENTS), accountId: AccountId })
)
export type WorkerAccountGrantRefValue = z.infer<typeof WorkerAccountGrantRef>

// Built inside the lazy schema below, not at module load.
const gatewayToken = () =>
  z.string().regex(/^o(cg|rl)_[A-Za-z0-9_-]{20,128}$/, 'Invalid gateway token')
const gatewayAddress = () =>
  z
    .string()
    .max(512)
    .regex(/^https?:\/\/[A-Za-z0-9.:[\]-]+(:\d{1,5})?$/, 'Invalid credential gateway address')

/** A long-lived Claude setup token never refreshes, so a worker using it races no other machine.
 *  A Codex login does refresh: the worker holds it alone under an epoch until it gives it back. */
export const WorkerAccountCredential = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('claude-setup-token'),
      token: z.string().min(20).max(4096).regex(/^\S+$/, 'Invalid token')
    }),
    z.object({
      /** No login at all: the agent sends its model calls to the coordinator's credential gateway
       *  with this per-launch token, and the coordinator attaches its own login there. */
      kind: z.literal('credential-gateway-launch'),
      token: gatewayToken(),
      gatewayUrl: gatewayAddress()
    }),
    // Its name before the rename to credential gateway, from a coordinator still on that build.
    z.object({
      kind: z.literal('model-relay-launch'),
      token: gatewayToken(),
      relayUrl: gatewayAddress()
    }),
    z.object({
      kind: z.literal('codex-auth-lease'),
      authJson: z.string().min(2).max(65_536),
      epoch: z.number().int().nonnegative()
    })
  ])
)
export type WorkerAccountCredentialValue = z.infer<typeof WorkerAccountCredential>

export const AccountGrantPutParams = lazyZodSchema(() =>
  z.object({
    grantId: GrantId,
    agent: z.enum(WORKER_ACCOUNT_AGENTS),
    accountId: AccountId,
    /** Shown in the worker's receipts instead of the id; never a secret. */
    label: z.string().max(256).optional(),
    credential: WorkerAccountCredential
  })
)
export type AccountGrantPutParamsValue = z.infer<typeof AccountGrantPutParams>

/** Credential kind each agent takes; a mismatch is refused, not guessed. */
export function credentialFitsAgent(
  agent: WorkerAccountAgent,
  credential: WorkerAccountCredentialValue
): boolean {
  if (gatewayLaunchUrl(credential) !== null) {
    return true
  }
  return agent === 'claude'
    ? credential.kind === 'claude-setup-token'
    : credential.kind === 'codex-auth-lease'
}

/** The credential gateway address of a gateway launch, under either of its names; null otherwise. */
export function gatewayLaunchUrl(credential: WorkerAccountCredentialValue): string | null {
  if (credential.kind === 'credential-gateway-launch') {
    return credential.gatewayUrl
  }
  return credential.kind === 'model-relay-launch' ? credential.relayUrl : null
}

export const AccountGrantRevokeParams = lazyZodSchema(() =>
  z.object({ accountId: AccountId.optional() })
)

/** The coordinator moves one of its workers here to another account after a usage limit. */
export const WorkerAccountSwitchParams = lazyZodSchema(() =>
  z.object({
    dispatchId: z.string().min(1).max(256),
    /** The grant the coordinator believes the worker runs on; a worker on any other is left alone. */
    expectedGrantId: GrantId,
    /** The rest the usage-limit report was about; a worker that went on since is left alone. */
    expectedRestGeneration: z.number().int().nonnegative(),
    grant: AccountGrantPutParams
  })
)
