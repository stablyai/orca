import type { Repo } from '../../repository/repo-types'
import { isAzureDevOpsOrganizationName } from '../../git/remotes/azure-devops-organization-name'
import {
  normalizeGitRemoteUrl,
  type GitRemoteIdentity
} from '../../git/remotes/git-remote-identity'

function isAzurePathSegment(part: string): boolean {
  try {
    const name = decodeURIComponent(part)
    return (
      !!name &&
      name.trim() === name &&
      name !== '.' &&
      name !== '..' &&
      !/[\\/?#\p{Cc}]/u.test(name)
    )
  } catch {
    return false
  }
}

function matchesAzureHttpsKey(ssh: string, https: string): boolean {
  const [host, version, org, project, repo, extra] = ssh.split('/', 6)
  const legacy = host === 'vs-ssh.visualstudio.com'
  if (
    (!legacy && host !== 'ssh.dev.azure.com') ||
    version?.toLowerCase() !== 'v3' ||
    !org ||
    !isAzureDevOpsOrganizationName(org) ||
    !project ||
    !isAzurePathSegment(project) ||
    !repo ||
    !isAzurePathSegment(repo) ||
    extra !== undefined
  ) {
    return false
  }
  const base = legacy ? `${org.toLowerCase()}.visualstudio.com` : `dev.azure.com/${org}`
  // Git's scp spelling can use raw spaces. Encode the path the same way an HTTPS remote does.
  const url = new URL('https://dev.azure.com')
  const matches = (path: string): boolean => {
    url.pathname = path
    return (
      https === `${base}${url.pathname}` ||
      (legacy && https === `${base}/DefaultCollection${url.pathname}`)
    )
  }
  return matches(`/${project}/_git/${repo}`) || (project === repo && matches(`/_git/${repo}`))
}

export type AzureSetupTransport = 'https' | 'ssh'

export function isAzureSetupKey(key: string): boolean {
  const host = key.split('/', 1)[0]
  return (
    host === 'dev.azure.com' || host === 'ssh.dev.azure.com' || host.endsWith('.visualstudio.com')
  )
}

function endpointTransport(url: string, key: string): AzureSetupTransport | undefined {
  if (typeof url !== 'string' || typeof key !== 'string' || !isAzureSetupKey(key)) {
    return undefined
  }
  const host = key.split('/', 1)[0]
  const ssh = host === 'ssh.dev.azure.com' || host === 'vs-ssh.visualstudio.com'
  if (!url.includes('://')) {
    return ssh ? 'ssh' : undefined
  }
  try {
    const parsed = new URL(url)
    if (parsed.search || parsed.hash) {
      return undefined
    }
    if (ssh) {
      return (parsed.protocol === 'ssh:' || parsed.protocol === 'git+ssh:') &&
        (!parsed.port || parsed.port === '22')
        ? 'ssh'
        : undefined
    }
    return parsed.protocol === 'https:' && !parsed.port ? 'https' : undefined
  } catch {
    return undefined
  }
}

/** Only the saved project and its Azure equivalent need the alias's stricter endpoint checks. */
export function matchesAzureProjectKey(key: string, selected: string): boolean {
  return (
    key === selected || matchesAzureHttpsKey(key, selected) || matchesAzureHttpsKey(selected, key)
  )
}

/** A stored link remains valid only while the actual checkout still names the same Azure repo. */
export function matchesAzureProjectUrl(
  url: string,
  selectedKey: string,
  allowSameTransport = false
): boolean {
  if (typeof url !== 'string' || typeof selectedKey !== 'string') {
    return false
  }
  const raw = normalizeGitRemoteUrl(url)
  if (!raw) {
    return false
  }
  const transport = endpointTransport(url, raw)
  if (allowSameTransport && raw === selectedKey) {
    return transport !== undefined
  }
  return transport === 'ssh'
    ? matchesAzureHttpsKey(raw, selectedKey)
    : transport === 'https' && matchesAzureHttpsKey(selectedKey, raw)
}

export function activeAzureRemoteKey(
  repo: Pick<Repo, 'linkedAzureRemoteKey' | 'gitRemoteIdentity'>
): string | undefined {
  const key = repo.linkedAzureRemoteKey
  const remote = repo.gitRemoteIdentity
  return key &&
    remote?.remoteName === 'origin' &&
    matchesAzureProjectUrl(remote.remoteUrl, key, true)
    ? key
    : undefined
}

/** Only send the verified transport to a new host. The URL itself can carry credentials. */
export function azureSetupTransport(
  remote: GitRemoteIdentity | null | undefined,
  key: string
): AzureSetupTransport | undefined {
  if (
    remote?.remoteName !== 'origin' ||
    typeof remote.remoteUrl !== 'string' ||
    remote.canonicalKey !== key ||
    !isAzureSetupKey(key)
  ) {
    return undefined
  }
  if (normalizeGitRemoteUrl(remote.remoteUrl) === key) {
    return endpointTransport(remote.remoteUrl, key)
  }
  // The source project may itself be projected from a linked copy.
  if (matchesAzureProjectUrl(remote.remoteUrl, key)) {
    return key.startsWith('ssh.dev.azure.com/') || key.startsWith('vs-ssh.visualstudio.com/')
      ? 'ssh'
      : 'https'
  }
  return undefined
}

export function canLinkAzureProject(
  remote: GitRemoteIdentity,
  selectedKey: string,
  selectedTransport: AzureSetupTransport | undefined
): boolean {
  const transport = endpointTransport(remote.remoteUrl, remote.canonicalKey)
  return (
    remote.remoteName === 'origin' &&
    !!selectedTransport &&
    !!transport &&
    selectedTransport !== transport &&
    normalizeGitRemoteUrl(remote.remoteUrl) === remote.canonicalKey &&
    matchesAzureProjectUrl(remote.remoteUrl, selectedKey)
  )
}
