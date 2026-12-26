const SSH_GIT_FAILURES = ['keyRejected', 'hostKeyUntrusted', 'hostKeyMismatch'] as const
export type SshGitFailure = (typeof SSH_GIT_FAILURES)[number]

// Why one keyRejected step: under BatchMode a locked key and a rejected key print the same stderr.
const SSH_GIT_NEXT_STEPS: Record<SshGitFailure, string> = {
  keyRejected:
    "Check that the server accepts your SSH key. If the key has a passphrase, Orca can't ask for it: load the key with ssh-add on the machine that runs Git.",
  hostKeyUntrusted:
    "Connect once with ssh on the machine that runs Git, and add the server's key to known_hosts only after confirming its fingerprint.",
  hostKeyMismatch:
    "The host's key changed or was revoked. Ask the server's owner for the correct key before you connect again from the machine that runs Git."
}

// Why anchored: a commit subject or `remote:` line can end in the same words.
const KEY_REJECTED_PATTERN = /^(?:[^\s:]+@\S+: )?Permission denied \([^)]*publickey[^)]*\)\.$/
// Why: ssh ends an unknown, a changed and a revoked host key with the same line.
const HOST_KEY_MISMATCH_PATTERN =
  /REMOTE HOST IDENTIFICATION HAS CHANGED|REVOKED HOST KEY|Host key .{1,200} revoked by file /

/** Append the next step to ssh's cause line, which stays first so older clients still show it. */
export function addSshGitNextStep(causeLine: string, stderr: string): string {
  const keyRejected = KEY_REJECTED_PATTERN.test(causeLine)
  if (!keyRejected && causeLine !== 'Host key verification failed.') {
    return causeLine
  }
  let failure: SshGitFailure = keyRejected ? 'keyRejected' : 'hostKeyUntrusted'
  // Why also for a rejected key: with StrictHostKeyChecking=no, ssh warns and still tries to log in.
  // Why cut there: a later submodule's warning is about another server.
  if (HOST_KEY_MISMATCH_PATTERN.test(stderr.split('fatal: Could not read', 1)[0])) {
    failure = 'hostKeyMismatch'
  }
  return `${causeLine} ${SSH_GIT_NEXT_STEPS[failure]}`
}

/** Split a message built above, so the client can translate the next step. */
export function parseSshGitFailureMessage(
  message: string
): { cause: string; failure: SshGitFailure } | null {
  for (const failure of SSH_GIT_FAILURES) {
    const suffix = ` ${SSH_GIT_NEXT_STEPS[failure]}`
    if (message.endsWith(suffix)) {
      return { cause: message.slice(0, -suffix.length), failure }
    }
  }
  return null
}
