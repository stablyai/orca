import { describe, expect, it } from 'vitest'
import { parseOpenShellRuleChunks } from './openshell-access-requests'

// Captured from `openshell rule get <sandbox> --status pending` on OpenShell 0.1.9, plus a
// flagged chunk; approving the wrong chunk id would grant access the user never reviewed.
const PENDING = `Network Rules:  (version 1, 3 chunks)

  Chunk: 4c98d898-d124-4e4b-a4ce-40a3a4056cef
  Status: pending
  Rule: allow_github_com_443
  Binary: /usr/lib/git-core/git-remote-http
  Confidence: 65%
  Rationale: Allow git-remote-http to connect to github.com:443 (HTTPS).
  Prover: prover: no new findings
  Candidate: c0795b97cbb0
  Endpoints: github.com:443 [L4]
  Binaries: /usr/lib/git-core/git-remote-http

  Chunk: 45b2fa26-a1e6-4b4b-9506-9a8f0b893aed
  Status: pending
  Rule: allow_db_internal_5432
  Binary: /usr/local/bin/node
  Rationale: Allow node to connect to db.internal:5432.
  Prover: credential_reach_expansion
  Security: well-known database port
  Endpoints: db.internal:5432 [L4]
  Binaries: /usr/local/bin/node

  Chunk: not a valid id; rm -rf
  Status: pending
`

describe('parseOpenShellRuleChunks', () => {
  it('keeps each chunk id with its own rule and findings', () => {
    expect(parseOpenShellRuleChunks(PENDING)).toEqual([
      {
        chunkId: '4c98d898-d124-4e4b-a4ce-40a3a4056cef',
        status: 'pending',
        rule: 'allow_github_com_443',
        endpoints: 'github.com:443 [L4]',
        binaries: '/usr/lib/git-core/git-remote-http',
        rationale: 'Allow git-remote-http to connect to github.com:443 (HTTPS).',
        findings: []
      },
      {
        chunkId: '45b2fa26-a1e6-4b4b-9506-9a8f0b893aed',
        status: 'pending',
        rule: 'allow_db_internal_5432',
        endpoints: 'db.internal:5432 [L4]',
        binaries: '/usr/local/bin/node',
        rationale: 'Allow node to connect to db.internal:5432.',
        findings: ['Prover: credential_reach_expansion', 'Security: well-known database port']
      }
    ])
    expect(parseOpenShellRuleChunks("No network rules for sandbox 'x'")).toEqual([])
  })
})
