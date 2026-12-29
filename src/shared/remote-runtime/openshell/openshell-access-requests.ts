// OpenShell drafts a network rule for each connection its policy blocks; Orca lists those pending
// proposals per sandbox so the user can approve or reject them. `openshell rule get` has no JSON
// output in 0.1.x, so its text blocks are parsed here.

export type OpenShellRuleChunk = {
  chunkId: string
  status: string
  rule: string
  /** e.g. `registry.npmjs.org:443 [L4]` */
  endpoints: string
  binaries: string
  rationale: string
  /** Prover and security findings, verbatim; empty when OpenShell reported none. */
  findings: string[]
}

export type OpenShellAccessRequest = {
  runtimeId: string
  sandboxName: string
  workspaceName: string | null
  rules: OpenShellRuleChunk[]
}

export type OpenShellAccessRequestList = {
  /** False when no OpenShell sandbox is running, so callers can stop polling. */
  hasSandboxes: boolean
  requests: OpenShellAccessRequest[]
  /** Sandboxes whose rules could not be read, with the CLI's reason. */
  errors: { sandboxName: string; error: string }[]
}

const FIELD = /^\s*([A-Za-z][A-Za-z ]*):\s*(.*)$/

/** Parses `openshell rule get` text into chunks; lines outside a `Chunk:` block are ignored. */
export function parseOpenShellRuleChunks(text: string): OpenShellRuleChunk[] {
  const chunks: OpenShellRuleChunk[] = []
  let current: OpenShellRuleChunk | null = null
  for (const line of text.split(/\r?\n/)) {
    const match = FIELD.exec(line)
    if (!match) {
      continue
    }
    const key = match[1]!.trim().toLowerCase()
    const value = match[2]!.trim()
    if (key === 'chunk') {
      current = {
        chunkId: value,
        status: '',
        rule: '',
        endpoints: '',
        binaries: '',
        rationale: '',
        findings: []
      }
      chunks.push(current)
      continue
    }
    if (!current) {
      continue
    }
    if (key === 'status') {
      current.status = value.toLowerCase()
    } else if (key === 'rule') {
      current.rule = value
    } else if (key === 'endpoints') {
      current.endpoints = value
    } else if (key === 'binaries') {
      current.binaries = value
    } else if (key === 'rationale') {
      current.rationale = value
    } else if ((key === 'prover' || key === 'security') && !/no new findings$/i.test(value)) {
      current.findings.push(`${match[1]!.trim()}: ${value}`)
    }
  }
  return chunks.filter((chunk) => /^[A-Za-z0-9-]+$/.test(chunk.chunkId))
}
