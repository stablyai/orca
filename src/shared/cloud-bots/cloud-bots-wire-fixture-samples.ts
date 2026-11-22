// Shared sample values for cloud-bots-wire-fixtures.ts and cloud-bots-run-wire-fixtures.ts.

export const BOT = 'cb_0123456789abcdef01234567'
export const RUN = 'cbr_0123456789abcdef01234567'
export const CONV = 'cbc_0123456789abcdef01234567'
export const TURN = 'cbt_0123456789abcdef01234567'
export const ATTEMPT = 'cba_0123456789abcdef01234567'
export const WORKSPACE = 'cbw_0123456789abcdef01234567'
export const APPROVAL = 'cbp_0123456789abcdef01234567'
export const GRANT = 'cbg_0123456789abcdef01234567'
export const ROUTE = 'cbo_0123456789abcdef01234567'
export const EVENT = 'cbv_0123456789abcdef01234567'
export const PUBLICATION = 'cbq_0123456789abcdef01234567'
export const DELEGATION = 'cbd_0123456789abcdef01234567'
export const SHA_BASE = '1111111111111111111111111111111111111111'
export const SHA_HEAD = '2222222222222222222222222222222222222222'
export const DIFF = 'a'.repeat(64)
export const T0 = 1_795_000_000_000
export const USER_A = 'user_requester'
export const USER_B = 'user_reviewer'

export const policyInput = {
  instructions: 'Fix flaky tests in the payments service.',
  repo: { githubRepoId: 4242, fullName: 'acme/payments', installationId: 77, baseBranch: 'main' },
  environment: { environmentId: 'env_abc', buildId: null, machineSize: 'standard' },
  harness: { agent: 'claude', model: 'claude-opus-5-5' },
  payer: { kind: 'agent_login', agent: 'claude' },
  egress: { preset: 'bot-default', extraHosts: [] },
  budgets: {
    runMaxComputeMin: 120,
    runMaxModelUsd: 20,
    botDailyModelUsd: 100,
    maxConcurrentWorkers: 2,
    maxTasksPerRun: 6
  }
}

export const bot = {
  botId: BOT,
  name: 'Payments bot',
  handle: 'payments-bot',
  avatarRef: null,
  state: 'enabled',
  activePolicyRev: 3,
  createdByUserId: USER_A,
  createdAt: T0,
  updatedAt: T0 + 1000
}

export const policyView = {
  ...policyInput,
  rev: 3,
  secretNames: [],
  publish: {
    mode: 'approval_required',
    prState: 'draft',
    merge: {
      standing: 'off',
      bases: ['main'],
      method: 'squash',
      allowChatIntents: true,
      enabledByUserId: null,
      enabledAt: null
    },
    requireDifferentApprover: false,
    workRefPrefix: 'orca-bot-wip/',
    publishedRefPrefix: 'orca/bot/'
  },
  results: { publicThread: 'status_and_link' },
  createdByUserId: USER_A,
  createdAt: T0,
  changeNote: null
}

export const grant = {
  grantId: GRANT,
  principal: { kind: 'org_role', ref: 'member' },
  capability: 'ask',
  grantedByUserId: USER_A,
  createdAt: T0
}

export const routeInput = {
  scope: { source: 'slack', teamId: 'T0001', appId: 'A0001', channelIds: ['C0001'] },
  eventPolicy: { mention: 'react', message: 'context' },
  conversationMode: 'thread',
  state: 'enabled'
}

export const route = {
  routeId: ROUTE,
  source: 'slack',
  ...routeInput,
  createdAt: T0,
  updatedAt: T0
}

export const runSummary = {
  runId: RUN,
  botId: BOT,
  botName: 'Payments bot',
  conversationId: CONV,
  source: 'slack',
  phase: 'needs_you',
  waitReason: 'review',
  requesterUserId: USER_A,
  repoFullName: 'acme/payments',
  baseRef: 'main',
  outcomeSummary: null,
  needsMe: true,
  createdAt: T0,
  updatedAt: T0 + 5000,
  finishedAt: null
}

export const task = {
  taskKey: 'fix-retry-test',
  title: 'Fix the retry test',
  kind: 'code',
  dependsOn: [],
  state: 'succeeded',
  currentAttemptNo: 1,
  acceptedCommitSha: SHA_HEAD,
  result: { summary: 'Stabilized the clock in the retry test.', tests: { passed: true } },
  createdAt: T0,
  settledAt: T0 + 4000
}

export const workspace = {
  workspaceId: WORKSPACE,
  taskKey: 'fix-retry-test',
  workRef: `refs/heads/orca-bot-wip/${RUN}/fix-retry-test`,
  publishedRef: `refs/heads/orca/bot/${RUN}/fix-retry-test`,
  workHeadSha: SHA_HEAD,
  writer: { holder: 'bot', userId: null, generation: 1 },
  takeoverState: 'none',
  pushFrozen: true,
  retention: { intent: 'keep_asleep', until: T0 + 86_400_000 },
  allocation: 'original'
}

export const approval = {
  approvalId: APPROVAL,
  runId: RUN,
  taskKey: 'fix-retry-test',
  kind: 'publish',
  state: 'pending',
  prompt: 'Publish a draft PR for "Fix the retry test"?',
  binding: {
    repoFullName: 'acme/payments',
    baseRef: 'main',
    baseSha: SHA_BASE,
    headSha: SHA_HEAD,
    diffSha256: DIFF,
    filesChanged: 2,
    reviewId: 'rev_1'
  },
  requestedAt: T0 + 4500,
  decidedByUserId: null,
  decidedAt: null,
  decision: null
}

export const publication = {
  publicationId: PUBLICATION,
  runId: RUN,
  taskKey: 'fix-retry-test',
  prKey: `${RUN}:fix-retry-test`,
  opKey: `${RUN}:fix-retry-test:${SHA_HEAD}`,
  state: 'created',
  trigger: 'approval',
  prState: 'draft',
  mergeIntents: [],
  prNumber: 12,
  prUrl: 'https://github.com/acme/payments/pull/12',
  headSha: SHA_HEAD,
  createdAt: T0 + 6000,
  updatedAt: T0 + 7000
}

export const me = { capabilities: ['ask', 'inspect', 'operate'] }
export const req = (extra: Record<string, unknown> = {}) => ({
  v: 1,
  requestId: 'req_00000001',
  ...extra
})

export const delegationAttempt = {
  attemptId: DELEGATION,
  state: 'succeeded',
  consumer: 'install_0001',
  consumerGeneration: 1,
  consumedGeneration: null,
  sandboxId: 'sbx_1',
  result: { outcome: 'succeeded', commitSha: SHA_HEAD, summary: 'Done.' },
  failure: null,
  createdAt: T0,
  updatedAt: T0 + 1000,
  finishedAt: T0 + 1000
}

export const holder = {
  userId: USER_A,
  name: 'Alex',
  agent: 'claude',
  state: 'active',
  consentedAt: T0,
  consentRev: 1,
  designatedByUserId: USER_A,
  stateAt: T0
}

export const mergeIntent = {
  intentId: 'cbn_0123456789abcdef01234567',
  source: 'chat',
  requestedBy: USER_A,
  headSha: SHA_HEAD,
  path: 'direct',
  state: 'blocked',
  blockers: [{ kind: 'check', name: 'ci/test', detail: 'failing' }],
  mergeSha: null,
  expiresAt: T0 + 86_400_000
}
