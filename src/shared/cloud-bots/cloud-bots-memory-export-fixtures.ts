// Example payloads for the memory and export wire. See cloud-bots-wire-fixtures.ts.
import {
  BOT,
  RUN,
  T0,
  USER_A,
  USER_B,
  bot,
  policyView,
  publication,
  req,
  route,
  runSummary,
  task
} from './cloud-bots-wire-fixture-samples'

// A stored policy revision as the export writes it: no secretNames.
const { secretNames: _secretNames, ...policyRevisionExported } = policyView

const memory = {
  memoryId: 'cby_0123456789abcdef01234567',
  botId: BOT,
  text: 'The payments service tests need TZ=UTC.',
  why: 'Two runs failed on the clock.',
  state: 'proposed',
  sourceRunId: RUN,
  sourceAudience: 'shared',
  approvalId: 'cbp_0123456789abcdef01234568',
  proposedAt: T0,
  decidedByUserId: null,
  decidedAt: null
}

export const CLOUD_BOTS_MEMORY_EXPORT_FIXTURES: Readonly<Record<string, readonly unknown[]>> = {
  // cloud-bots-memory-wire.ts
  ListMemoryResponse: [{ memory: [memory] }],
  DecideMemoryRequest: [
    req({ decision: 'approve' }),
    req({ decision: 'approve', text: 'Run the payments tests with TZ=UTC.' }),
    req({ decision: 'reject' })
  ],
  DecideMemoryResponse: [
    { memory: { ...memory, state: 'approved', decidedByUserId: USER_B, decidedAt: T0 + 1 } }
  ],
  DeleteMemoryRequest: [req()],
  DeleteMemoryResponse: [{ deleted: true }],
  // cloud-bots-handback-wire.ts
  DismissHandbackSavedRequest: [req(), req({ sandboxId: 'sbx_old' })],
  DismissHandbackSavedResponse: [{ dismissed: true }],
  // cloud-bots-slack-wire.ts
  ListSlackChannelsQuery: [{ teamId: 'T0123' }, { teamId: 'T0123', cursor: 'dGVhbTpD', limit: 50 }],
  ListSlackChannelsResponse: [
    {
      channels: [
        { id: 'C0123', name: 'eng', isPrivate: false, isShared: false },
        { id: 'C0456', name: 'partner-x', isPrivate: true, isShared: true }
      ],
      nextCursor: 'dGVhbTpD'
    },
    { channels: [], nextCursor: null }
  ],
  ListSlackAppsResponse: [
    {
      apps: [
        { teamId: 'T0123', appId: 'A0123', installed: true, expiresAt: null },
        { teamId: 'T0456', appId: null, installed: false, expiresAt: T0 + 600_000 }
      ]
    },
    { apps: [] }
  ],
  CreateSlackGrantRequest: [req({ teamId: 'T0123' })],
  CreateSlackGrantResponse: [{ installUrl: 'https://slack.com/oauth/v2/authorize?state=abc' }],
  // cloud-bots-export-wire.ts
  ExportBotQuery: [{}, { before: T0 }],
  ExportBotResponse: [
    {
      v: 1,
      exportedAt: T0,
      bot: { ...bot, pauseReason: null },
      policyRevisions: [policyRevisionExported],
      grants: [
        {
          principal: { kind: 'org_role', ref: 'member' },
          capability: 'ask',
          grantedByUserId: USER_A,
          createdAt: T0,
          revokedAt: null
        }
      ],
      routes: [
        {
          routeId: route.routeId,
          source: 'slack',
          scope: route.scope,
          eventPolicy: route.eventPolicy,
          conversationMode: 'thread',
          state: 'enabled',
          createdAt: T0,
          updatedAt: T0
        }
      ],
      agentLogin: { holderUserId: USER_A, agent: 'claude', state: 'active', consentedAt: T0 },
      runs: [
        {
          runId: RUN,
          conversationId: runSummary.conversationId,
          policyRev: 3,
          requesterUserId: USER_A,
          phase: 'finished',
          waitReason: null,
          repoFullName: 'acme/payments',
          baseRef: 'main',
          baseSha: null,
          stoppedAt: null,
          outcomeSummary: null,
          createdAt: T0,
          updatedAt: T0,
          finishedAt: T0 + 9000,
          tasks: [
            {
              key: task.taskKey,
              title: task.title,
              kind: 'code',
              state: 'succeeded',
              acceptedCommitSha: task.acceptedCommitSha,
              createdAt: T0,
              settledAt: T0 + 4000
            }
          ],
          publications: [
            {
              prKey: publication.prKey,
              trigger: 'auto',
              prState: 'draft',
              state: 'created',
              prNumber: 12,
              prUrl: publication.prUrl,
              createdAt: T0,
              updatedAt: T0
            }
          ],
          mergeIntents: [],
          transcript: [
            {
              seq: 1,
              kind: 'message',
              audience: 'members',
              authorUserId: USER_A,
              body: { text: 'Fix the retry test.' },
              artifactId: null,
              createdAt: T0
            }
          ],
          artifacts: [
            {
              artifactId: 'cbx_0123456789abcdef01234567',
              kind: 'transcript',
              bytes: 2048,
              sha256: null,
              state: 'available',
              retainUntil: T0 + 30 * 86_400_000,
              createdAt: T0
            }
          ]
        }
      ],
      nextBefore: null
    }
  ]
}
