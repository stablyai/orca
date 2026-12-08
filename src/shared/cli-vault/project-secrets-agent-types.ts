import type { ProjectSecretAgentExposure } from '../project/project-config-types'

export type ProjectSecretAgentItem = {
  name: string
  description?: string
  required: boolean
  agentExposure: ProjectSecretAgentExposure
  bound: boolean
  scope?: 'global' | 'project' | 'folder'
  pathScope?: string
}

export type ProjectSecretsListResult =
  | { status: 'ok'; projectId: string; projectName: string; secrets: ProjectSecretAgentItem[] }
  | { status: 'denied' | 'no_project' | 'failed'; detail: string }

export type ProjectSecretsRunResult =
  | {
      status: 'ok'
      exitCode: number
      stdout: string
      stderr: string
      truncated: boolean
      injectedNames: string[]
    }
  | { status: 'denied' | 'no_project' | 'missing_secrets' | 'timeout' | 'failed'; detail: string }
