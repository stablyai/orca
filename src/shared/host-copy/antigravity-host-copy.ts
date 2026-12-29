/** Antigravity copy a host sends, part of HOST_COPY. */
export const ANTIGRAVITY_HOST_COPY = {
  antigravityConnectionRetry:
    'Antigravity reported a network problem. The last retry Orca saw was attempt {{attempt}} ({{reason}}). If this keeps happening, try a new chat with a short summary.',
  antigravitySigningInSelectLater:
    'Antigravity is signing in. Select an account after it finishes.',
  antigravityIdentifyUnreachable:
    'Could not reach Google to identify the Antigravity account; nothing was saved.',
  antigravityKeychainUnanswered: "The keychain didn't answer. Unlock it and try again.",
  antigravityKeychainDenied:
    "Orca was denied access to agy's login in the keychain. Allow it when asked to show or switch accounts.",
  antigravityMultipleSignInRequests: 'Antigravity started more than one Google sign-in request.'
} as const
