const SIGN_IN_FAILURE_KINDS: ReadonlySet<string> = new Set([
  'notSignedIn',
  'claudeAccountFolderMissing'
])

/** Failure kinds fixable by sign-in (including `modelNotSelected` when the agent uses `/login`). */
export function isNativeChatSignInFailureKind(
  kind: string | undefined,
  hasLoginCommand = false
): boolean {
  return (
    kind !== undefined &&
    (SIGN_IN_FAILURE_KINDS.has(kind) || (kind === 'modelNotSelected' && hasLoginCommand))
  )
}
