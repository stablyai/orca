import type { SshTarget } from './ssh-types'

/** Everything that decides where and how a target connects; equal strings mean the same connection. */
export function serializeSshTargetConnectionSettings(target: SshTarget): string {
  return JSON.stringify({
    host: target.host,
    port: target.port,
    portPinned: target.portPinned,
    username: target.username,
    configHost: target.configHost,
    identityFile: target.identityFile,
    identityFiles: target.identityFiles,
    identityFileNone: target.identityFileNone,
    identityAgent: target.identityAgent,
    identitiesOnly: target.identitiesOnly,
    gssapiAuthentication: target.gssapiAuthentication,
    proxyCommand: target.proxyCommand,
    jumpHost: target.jumpHost,
    systemSshConnectionReuse: target.systemSshConnectionReuse,
    systemSshProxyConnectionReuse: target.systemSshProxyConnectionReuse
  })
}
