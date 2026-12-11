// Example payloads for the run and delegation wire. See cloud-bots-wire-fixtures.ts.
import {
  APPROVAL,
  ATTEMPT,
  BOT,
  DIFF,
  SHA_BASE,
  SHA_HEAD,
  T0,
  WORKSPACE,
  delegationAttempt,
  me,
  mergeIntent,
  publication,
  req,
  runSummary,
  task,
  workspace
} from './cloud-bots-wire-fixture-samples'

export const CLOUD_BOTS_RUN_WIRE_FIXTURES: Readonly<Record<string, readonly unknown[]>> = {
  // cloud-bots-run-wire.ts
  ListRunsQuery: [{}, { botId: BOT, phase: 'needs_you', needsMe: '1', limit: 20 }],
  RunDetail: [
    {
      ...runSummary,
      policyRev: 3,
      baseSha: SHA_BASE,
      tasks: [task],
      attempts: [
        {
          attemptId: ATTEMPT,
          taskKey: 'fix-retry-test',
          role: 'worker',
          attemptNo: 1,
          state: 'succeeded',
          imageRevision: 'img_2026_11_20',
          toolVersions: { claude: '2.4.1', git: '2.47.0' },
          environmentBuildId: null,
          commitSha: SHA_HEAD,
          failure: null,
          createdAt: T0,
          startedAt: T0 + 10,
          endedAt: T0 + 4000
        }
      ],
      workspaces: [
        {
          ...workspace,
          lastStart: { attemptNo: 1, allocation: 'original', startSha: SHA_BASE },
          diskUntil: T0 + 7 * 86_400_000,
          handbackSaved: [
            {
              sandboxId: 'sbx_old',
              retainUntil: T0 + 7 * 86_400_000,
              writerGeneration: 2,
              dirtyFiles: 3,
              unpushedCommits: 1,
              at: T0,
              userId: 'user_requester',
              dismissedAt: null
            }
          ]
        }
      ],
      approvals: [{ approvalId: APPROVAL, kind: 'publish', state: 'pending' }],
      publications: [publication],
      usage: {
        computeMs: 240000,
        modelUsdMicros: 1500000,
        modelInputTokens: 120000,
        modelOutputTokens: 8000
      },
      provenance: {
        source: 'slack',
        policyRev: 3,
        repoFullName: 'acme/payments',
        baseRef: 'main',
        baseSha: SHA_BASE
      },
      payer: {
        kind: 'agent_login',
        agent: 'claude',
        holderUserId: 'user_requester',
        holderName: 'Alex'
      },
      stop: null,
      artifacts: [
        {
          artifactId: 'cbx_0123456789abcdef01234567',
          kind: 'review_diff',
          attemptId: ATTEMPT,
          state: 'available',
          retainUntil: T0 + 30 * 86_400_000
        }
      ],
      me
    }
  ],
  StopRunRequest: [req()],
  ListRunsResponse: [
    { runs: [runSummary], nextBefore: null },
    {
      runs: [
        {
          ...runSummary,
          phase: 'waiting_review',
          harness: { agent: 'codex', model: 'gpt-codex' },
          waitReason: 'review',
          reviewWindowEndsAt: T0 + 14 * 86_400_000
        },
        {
          ...runSummary,
          phase: 'finished',
          waitReason: null,
          outcome: 'review_window_ended',
          finishedAt: T0 + 9000
        }
      ],
      nextBefore: T0
    }
  ],
  StopRunResponse: [
    { run: { ...runSummary, phase: 'stopped', waitReason: null, finishedAt: T0 + 9000 } }
  ],
  RetryTaskRequest: [
    req({ seenAttemptNo: 1 }),
    req({ seenAttemptNo: 1, instructions: 'Also update the changelog.' })
  ],
  RetryTaskResponse: [{ task: { ...task, state: 'ready', currentAttemptNo: 2 } }],
  PublishTaskRequest: [req()],
  PublishTaskResponse: [
    { state: 'reviewing' },
    { publication },
    {
      publication: {
        ...publication,
        trigger: 'auto',
        prState: 'ready',
        mergeIntents: [mergeIntent]
      }
    }
  ],
  // cloud-bots-merge-wire.ts
  MergeTaskRequest: [req({ when: 'checks_pass' }), req({ when: 'now' })],
  MergeTaskResponse: [
    { intent: mergeIntent },
    { intent: { ...mergeIntent, state: 'merged', blockers: [], mergeSha: SHA_BASE } },
    { intent: { ...mergeIntent, source: 'app' } }
  ],
  ReverifyMergeRequest: [req()],
  ReverifyMergeResponse: [{ intent: { ...mergeIntent, state: 'pending', blockers: [] } }],
  CancelMergeRequest: [req()],
  CancelMergeResponse: [
    { intent: { ...mergeIntent, state: 'disarmed', blockers: [], disarmedBy: 'orca' } }
  ],
  // cloud-bots-board-wire.ts
  RunBoardQuery: [{}, { after: 7, waitMs: 25000 }],
  RunBoard: [
    {
      version: 8,
      phase: 'working',
      caps: { maxConcurrentWorkers: 4, active: 2, queued: 1 },
      tasks: [
        {
          taskKey: 'api',
          title: 'API change',
          kind: 'code',
          dependsOn: [],
          startFrom: 'base',
          state: 'running',
          workspaceId: WORKSPACE,
          attempt: { no: 1, state: 'running', startedAt: T0, sandboxState: 'running' }
        },
        {
          taskKey: 'integrate',
          title: 'Integrate',
          kind: 'integration',
          dependsOn: ['api'],
          startFrom: { task: 'api' },
          state: 'planned',
          blockedReason: 'waiting on api'
        }
      ],
      integration: { taskKey: 'integrate', state: 'planned' },
      publication: null,
      merge: mergeIntent
    }
  ],
  ListRepoOptionsResponse: [
    {
      repos: [
        {
          githubRepoId: 4242,
          fullName: 'acme/payments',
          installationId: 77,
          defaultBranch: 'main',
          environments: [
            {
              environmentId: 'env_abc',
              name: 'Payments',
              activeBuildId: null,
              machineSize: 'standard',
              hasSecrets: false
            }
          ]
        }
      ],
      installUrl: 'https://github.com/apps/orca/installations/new'
    }
  ],
  TakeoverRequest: [req()],
  TakeoverResponse: [{ workspace: { takeoverState: 'fencing', writerGeneration: 2 } }],
  HandbackRequest: [req({ expectedWriterGeneration: 2 })],
  HandbackResponse: [{ workspace }],
  InspectQuery: [{ sha: SHA_HEAD }, { sha: SHA_HEAD, path: 'src/retry.test.ts' }],
  InspectTreeResponse: [
    {
      sha: SHA_HEAD,
      path: '',
      entries: [{ name: 'src', path: 'src', type: 'tree' }],
      truncated: false
    }
  ],
  InspectBlobResponse: [
    {
      sha: SHA_HEAD,
      path: 'README.md',
      size: 6,
      encoding: 'utf8',
      content: '# Docs',
      truncated: false
    }
  ],
  ReviewDiffResponse: [
    {
      reviewId: 'rev_1',
      baseSha: SHA_BASE,
      headSha: SHA_HEAD,
      diffSha256: DIFF,
      filesChanged: 1,
      files: [
        {
          path: 'src/retry.test.ts',
          status: 'modified',
          additions: 3,
          deletions: 1,
          patch: '@@ -1 +1 @@'
        }
      ]
    }
  ],
  WorkspaceAccessRequest: [
    { v: 1, action: 'open' },
    { v: 1, action: 'wake', sandboxId: 'sbx_old' }
  ],
  WorkspaceAccessResponse: [{ assertion: 'eyJhbGciOi.payload.sig', expiresAt: T0 + 60000 }],
  // bot-delegation-wire.ts
  PutDelegationAttemptRequest: [
    req({
      consumer: 'install_0001',
      consumerGeneration: 1,
      originRun: { runRef: 'run_local_1', taskRef: 'task_local_1' },
      repo: { url: 'https://github.com/acme/payments.git', ref: SHA_BASE },
      environment: { environmentId: 'env_abc' },
      machineSize: 'standard',
      agent: { id: 'claude', model: 'claude-opus-5-5' },
      prompt: 'Fix the retry test.',
      maxRuntimeMs: 3_600_000
    })
  ],
  DelegationAttemptResponse: [{ attempt: delegationAttempt }],
  ListDelegationAttemptsQuery: [{ unconsumed: '1', consumer: 'install_0001' }],
  ListDelegationAttemptsResponse: [{ attempts: [delegationAttempt], ownedElsewhere: 0 }],
  ConsumeDelegationAttemptRequest: [req({ consumer: 'install_0001', generation: 1 })],
  CancelDelegationAttemptRequest: [req({ consumer: 'install_0001', reason: 'parent stopped' })]
}
