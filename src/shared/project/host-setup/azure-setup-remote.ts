import { isAzureDevOpsOrganizationName } from '../../git/remotes/azure-devops-organization-name'
import {
  normalizeGitRemoteUrl,
  type GitRemoteIdentity
} from '../../git/remotes/git-remote-identity'
import { GIT_REMOTE_PROJECT_ID_PREFIX } from './project-host-setup-projection'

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

function matchesAzureAlias(url: string, rawKey: string, selectedKey: string): boolean {
  if (!url.includes('://')) {
    return matchesAzureHttpsKey(rawKey, selectedKey)
  }
  try {
    const parsed = new URL(url)
    if (parsed.search || parsed.hash) {
      return false
    }
    if (parsed.protocol === 'https:' && !parsed.port) {
      return matchesAzureHttpsKey(selectedKey, rawKey)
    }
    return (
      (parsed.protocol === 'ssh:' || parsed.protocol === 'git+ssh:') &&
      (!parsed.port || parsed.port === '22') &&
      matchesAzureHttpsKey(rawKey, selectedKey)
    )
  } catch {
    return false
  }
}

/** Only new explicit host setups may take the selected project's key. Existing projects keep their ids. */
export function remoteForProjectSetup(
  remote: GitRemoteIdentity,
  projectId: string | undefined
): GitRemoteIdentity {
  if (!projectId?.startsWith(GIT_REMOTE_PROJECT_ID_PREFIX)) {
    return remote
  }
  const canonicalKey = projectId.slice(GIT_REMOTE_PROJECT_ID_PREFIX.length)
  return matchesAzureAlias(remote.remoteUrl, remote.canonicalKey, canonicalKey)
    ? { ...remote, canonicalKey }
    : remote
}

/** A linked copy keeps its actual fetch URL. Accept its raw key only while that URL proves the alias. */
export function isLinkedAzureRemote(remote: GitRemoteIdentity, key: string): boolean {
  return (
    matchesAzureAlias(remote.remoteUrl, key, remote.canonicalKey) &&
    normalizeGitRemoteUrl(remote.remoteUrl) === key
  )
}
