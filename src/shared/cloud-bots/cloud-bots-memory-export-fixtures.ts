// Example payloads for the memory and export wire. See cloud-bots-wire-fixtures.ts.
import {
  BOT,
  RUN,
  T0,
  USER_A,
  USER_B,
  bot,
  grant,
  policyView,
  publication,
  req,
  route,
  runSummary,
  task
} from './cloud-bots-wire-fixture-samples'

const memory = {
  memoryId: 'mem_1',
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

const artifact = {
  artifactId: 'cbx_0123456789abcdef01234567',
  kind: 'transcript',
  attemptId: null,
  state: 'available',
  retainUntil: T0 + 30 * 86_400_000,
  bytes: 2048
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
  // cloud-bots-export-wire.ts
  ExportBotResponse: [
    {
      exportedAt: T0,
      bot,
      policyRevisions: [policyView],
      grants: [grant],
      routes: [route],
      runs: [
        {
          run: runSummary,
          tasks: [task],
          publications: [publication],
          transcript: [
            {
              seq: 1,
              kind: 'message',
              audience: 'members',
              body: 'Fix the retry test.',
              author: { kind: 'user', userId: USER_A, display: 'Alex' },
              createdAt: T0
            }
          ],
          artifacts: [
            artifact,
            {
              ...artifact,
              artifactId: 'cbx_0123456789abcdef01234568',
              kind: 'test_log',
              state: 'expired'
            }
          ]
        }
      ]
    }
  ]
}
