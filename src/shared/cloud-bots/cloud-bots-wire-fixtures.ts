// Example payloads for every C1 and C1d request and response schema, keyed by the schema's export
// name. Plain JSON data: the connector mirror (conn:src/cloud-bots/wire/) and the private-apps.yml
// contract test parse each one through both the pinned desktop schemas and the mirror, and fail on
// any drift (DESIGN 1.3). Every value here must parse and round-trip unchanged.

import { CLOUD_BOTS_MEMORY_EXPORT_FIXTURES } from './cloud-bots-memory-export-fixtures'
import { CLOUD_BOTS_RUN_WIRE_FIXTURES } from './cloud-bots-run-wire-fixtures'
import { CLOUD_BOTS_SCHEDULE_WIRE_FIXTURES } from './cloud-bots-schedule-wire-fixtures'
import { CLOUD_BOTS_SLACK_WIRE_FIXTURES } from './cloud-bots-slack-wire-fixtures'
import {
  BOT,
  CONV,
  DIFF,
  EVENT,
  RUN,
  SHA_HEAD,
  T0,
  TURN,
  USER_A,
  USER_B,
  approval,
  bot,
  grant,
  holder,
  me,
  policyInput,
  policyView,
  publication,
  req,
  route,
  routeInput,
  runSummary
} from './cloud-bots-wire-fixture-samples'

export const CLOUD_BOTS_WIRE_FIXTURES: Readonly<Record<string, readonly unknown[]>> = {
  // cloud-bots-errors.ts
  CloudBotsErrorBody: [
    { error: { code: 'artifact_expired', message: 'This log has expired.', expiredAt: T0 } },
    { error: { code: 'approval_stale', message: 'The diff changed since you opened it.' } },
    {
      error: {
        code: 'capacity',
        message: 'All workers are busy.',
        retryable: true,
        retryAfterMs: 5000
      }
    }
  ],
  // cloud-bots-wire.ts
  ListBotsResponse: [{ bots: [{ ...bot, me }] }],
  CreateBotRequest: [
    req({
      name: 'Payments bot',
      policy: policyInput,
      grants: [{ principal: { kind: 'user', ref: USER_B }, capability: 'approve' }]
    })
  ],
  CreateBotResponse: [{ bot, policyRev: 3 }],
  GetBotResponse: [
    {
      bot,
      policy: policyView,
      grants: [grant],
      grantsEtag: 'etag_1',
      routes: [route],
      agentLogin: { holder, invitation: null },
      availableHarnesses: ['claude'],
      effective: {
        botRunsOn: 'orca_cloud',
        workersRunOn: 'orca_cloud',
        reach: [{ source: 'slack', label: '#payments' }],
        holders: {
          ask: [{ kind: 'org_role', ref: 'member', implicit: false }],
          approve: [
            { kind: 'user', userId: USER_B, implicit: false },
            { kind: 'org_role', ref: 'admin', implicit: true, via: 'role' }
          ],
          operate: [
            { kind: 'org_role', ref: 'admin', implicit: true, via: 'configure' },
            { kind: 'requester', implicit: true, via: 'run' }
          ],
          inspect: [{ kind: 'user', userId: USER_B, implicit: true, via: 'approve' }]
        }
      },
      me
    }
  ],
  PatchBotRequest: [
    req({ expectedPolicyRev: 3, state: 'enabled' }),
    req({ expectedPolicyRev: 3, policy: policyInput, changeNote: 'Raise budget' })
  ],
  PatchBotResponse: [
    { bot, policyRev: 4 },
    { bot: { ...bot, state: 'paused', pauseReason: 'agent_login_needed' }, policyRev: 4 },
    { bot: { ...bot, state: 'paused', pauseReason: 'setup_required' }, policyRev: 5 }
  ],
  // cloud-bots-agent-login-wire.ts
  PutAgentLoginRequest: [req({ agent: 'claude' })],
  PutAgentLoginResponse: [{ holder }],
  DesignateAgentLoginRequest: [req({ userId: USER_B, agent: 'codex' })],
  DesignateAgentLoginResponse: [
    {
      invitation: {
        userId: USER_B,
        name: 'Riley Reviewer',
        agent: 'codex',
        invitedByUserId: USER_A,
        invitedAt: T0,
        expiresAt: null
      }
    }
  ],
  WithdrawAgentLoginResponse: [{ withdrawn: true }],
  PutOrgSettingsRequest: [req({ blockBotMerges: true })],
  GetOrgSettingsResponse: [
    { settings: { blockBotMerges: false, setByUserId: null, setAt: null } },
    {
      settings: {
        blockBotMerges: false,
        setByUserId: null,
        setAt: null,
        availableHarnesses: ['claude', 'codex']
      }
    }
  ],
  PutOrgSettingsResponse: [{ settings: { blockBotMerges: true, setByUserId: USER_A, setAt: T0 } }],
  MutationOnlyRequest: [req()],
  DeleteBotResponse: [{ deleted: true }],
  PutGrantsRequest: [
    req({
      expectedEtag: 'etag_1',
      grants: [{ principal: { kind: 'org_role', ref: 'member' }, capability: 'inspect' }]
    })
  ],
  PutGrantsResponse: [{ grants: [grant], etag: 'etag_2' }],
  StartSetupChecksRequest: [
    req(),
    req({ steps: ['repo_access', 'approval_check'] }),
    req({ steps: ['spend_cap'], confirmProviderCap: true })
  ],
  StartSetupChecksResponse: [{ checkId: 'chk_1' }],
  GetSetupChecksResponse: [
    {
      state: 'passed',
      steps: [{ id: 'agent_login', state: 'passed', retryable: false }],
      baseline: {
        pinnedSha: SHA_HEAD,
        imageRevision: 'img_1',
        environmentBuildId: null,
        toolVersions: { claude: '2.4.1', git: '2.47.0' }
      }
    },
    {
      state: 'failed',
      steps: [
        { id: 'repo_access', state: 'passed', retryable: false },
        {
          id: 'merge_policy',
          state: 'failed',
          output: 'main has no required checks, so merging would wait on nothing.',
          fixHint: 'Require a status check on main',
          retryable: true
        }
      ]
    }
  ],
  CreateSlackAppRequest: [req({ teamId: 'T0001' })],
  CreateSlackAppResponse: [{ installUrl: 'https://slack.com/oauth/v2/authorize?client_id=1' }],
  PutRouteRequest: [req(routeInput)],
  PutRouteResponse: [{ route }],
  StartConversationRequest: [
    req({ text: 'Please fix the flaky retry test.' }),
    req({ text: 'Try a fix, but no PR yet.', publish: 'off' })
  ],
  StartConversationResponse: [
    {
      conversationId: CONV,
      runId: RUN,
      turnId: TURN,
      receipt: { eventId: EVENT, receivedAt: T0, disposition: 'accepted' }
    }
  ],
  PostMessageRequest: [req({ text: 'Also check the timeout test.' })],
  PostMessageResponse: [
    { turnId: null, receipt: { eventId: EVENT, receivedAt: T0, disposition: 'duplicate' } }
  ],
  ConversationEventsQuery: [{}, { after: 3, waitMs: 25000 }],
  RunLinkResponse: [{ runId: RUN, botId: BOT, conversationId: CONV }],
  ConversationEventsResponse: [
    {
      events: [
        {
          seq: 1,
          kind: 'message',
          audience: 'members',
          body: 'Please fix the flaky retry test.',
          turnId: TURN,
          runId: RUN,
          author: { kind: 'user', userId: USER_A, display: 'Alex' },
          createdAt: T0
        },
        {
          seq: 2,
          kind: 'reply',
          audience: 'members',
          body: 'On it. Planning one task.',
          turnId: TURN,
          runId: RUN,
          createdAt: T0 + 100
        }
      ],
      next: 2,
      run: runSummary
    }
  ],
  NeedsYouResponse: [
    {
      items: [
        {
          kind: 'review',
          botId: BOT,
          runId: RUN,
          title: 'Review "Fix the retry test"',
          createdAt: T0,
          approval,
          actions: ['approve', 'reject']
        },
        {
          kind: 'handback_saved',
          botId: BOT,
          runId: RUN,
          taskKey: 'fix-retry-test',
          workspaceId: 'cbw_0123456789abcdef01234567',
          saved: {
            sandboxId: 'sbx_old',
            retainUntil: T0 + 7 * 86_400_000,
            dirtyFiles: 3,
            unpushedCommits: 1
          },
          title:
            'Your old workspace is kept read-only until Nov 29. Open it to recover unpushed work.',
          createdAt: T0,
          actions: ['open_saved_work', 'dismiss']
        },
        {
          kind: 'slack_grant_needed',
          botId: BOT,
          slackTeamId: 'T02LABS',
          title: 'Slack setup needs a new connection from a current member',
          createdAt: T0,
          actions: ['open_settings']
        },
        {
          kind: 'takeover_ended',
          botId: BOT,
          runId: RUN,
          taskKey: 'fix-retry-test',
          title: "A teammate's access to Fix the retry test ended; the bot resumed.",
          createdAt: T0,
          actions: []
        },
        {
          kind: 'memory_proposal',
          botId: BOT,
          runId: RUN,
          memoryId: 'cby_0123456789abcdef01234567',
          title: 'Keep a memory note?',
          createdAt: T0,
          actions: ['approve', 'reject']
        },
        {
          kind: 'agent_login_unverified',
          botId: BOT,
          runId: RUN,
          taskKey: 'fix-retry-test',
          title: 'Payments bot could not verify the Claude login',
          createdAt: T0,
          actions: ['retry', 'recheck_login']
        },
        {
          kind: 'agent_login_invitation',
          botId: BOT,
          title: 'Run Payments bot on your Claude login?',
          createdAt: T0,
          actions: ['accept']
        }
      ]
    }
  ],
  DecideApprovalRequest: [
    req({ decision: 'approve', expectedHeadSha: SHA_HEAD, expectedDiffSha256: DIFF })
  ],
  DecideApprovalResponse: [
    {
      approval: {
        ...approval,
        state: 'publishing',
        decidedByUserId: USER_B,
        decidedAt: T0 + 5000,
        decision: 'approve'
      },
      publication: { ...publication, state: 'claimed', prNumber: null, prUrl: null }
    }
  ],
  AnswerQuestionRequest: [req({ answer: 'Use the staging database.' })],
  AnswerQuestionResponse: [
    { approval: { ...approval, kind: 'question', state: 'answered', binding: null } }
  ],
  ...CLOUD_BOTS_RUN_WIRE_FIXTURES,
  ...CLOUD_BOTS_MEMORY_EXPORT_FIXTURES,
  ...CLOUD_BOTS_SCHEDULE_WIRE_FIXTURES,
  ...CLOUD_BOTS_SLACK_WIRE_FIXTURES
}
