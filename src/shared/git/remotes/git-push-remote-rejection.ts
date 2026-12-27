// Why: transport.c prints " ! [remote rejected] <src> -> <dst> (<reason>)" when the server refuses.
const REMOTE_REJECTED_REF_PATTERN = /^[ \t]*![ \t]+(\[remote rejected\].*)/m
// Why: GitHub can print Trace/See lines before the GHnnn line that names the rule.
const GITHUB_ERROR_CODE_LINE_PATTERN = /^remote:[ \t]*error: GH\d{3}:.*/m
const REMOTE_ERROR_LINE_PATTERN = /^remote:[ \t]*(?:error|fatal)\b.*/im
// Why: receive-pack's own refusal names only the hook; a specific reason (Gerrit) is the cause.
const GENERIC_HOOK_DECLINED_PATTERN = /\((?:[\w-]+ )?hook declined\)\s*$/
// Why: skips blank and `=====` banner lines.
const REMOTE_MESSAGE_LINE_PATTERN = /^remote:[ \t]*[^\s=].*/m
// Why: matches the renderer's case-sensitive `error:`/`fatal:` prefixes so both strip them alike.
const REMOTE_GIT_ERROR_PREFIX_PATTERN = /^remote:[ \t]*(?=(?:error|fatal):)/

export type RemoteRejection = {
  refStatus: string
  reason: string
}

export function findRemoteRejection(stderr: string): RemoteRejection | null {
  const refStatus = REMOTE_REJECTED_REF_PATTERN.exec(stderr)?.[1]?.trimEnd()
  if (!refStatus) {
    return null
  }
  const remoteErrorLine =
    GITHUB_ERROR_CODE_LINE_PATTERN.exec(stderr)?.[0] ?? REMOTE_ERROR_LINE_PATTERN.exec(stderr)?.[0]
  const reason =
    remoteErrorLine ??
    (GENERIC_HOOK_DECLINED_PATTERN.test(refStatus)
      ? (REMOTE_MESSAGE_LINE_PATTERN.exec(stderr)?.[0] ?? refStatus)
      : refStatus)
  return { refStatus, reason: reason.replace(REMOTE_GIT_ERROR_PREFIX_PATTERN, '') }
}
