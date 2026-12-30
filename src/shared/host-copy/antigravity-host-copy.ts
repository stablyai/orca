/** Antigravity account copy a host sends, part of HOST_COPY. */
export const ANTIGRAVITY_HOST_COPY = {
  antigravitySigningInSelectLater:
    'Antigravity is signing in. Select an account after it finishes.',
  antigravityIdentifyUnreachable:
    'Could not reach Google to identify the Antigravity account; nothing was saved.',
  antigravityKeychainUnanswered: "The keychain didn't answer. Unlock it and try again.",
  antigravityKeychainDenied:
    "Orca was denied access to agy's login in the keychain. Allow it when asked to show or switch accounts.",
  antigravityKeychainShowDenied:
    "Orca was denied access to agy's login in the keychain. Allow it when asked to show accounts.",
  antigravityMultipleSignInRequests: 'Antigravity started more than one Google sign-in request.'
} as const
