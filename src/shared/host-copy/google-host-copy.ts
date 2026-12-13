/** Google sign-in copy a host sends, part of HOST_COPY. */
export const GOOGLE_HOST_COPY = {
  googleSignInNetwork:
    'Orca couldn’t reach Google from this computer. Check your VPN, proxy or HTTPS inspection, then try again.',
  googleSignInInvalidClient:
    'Google rejected this app’s client secret. Download the client file again and import it in Orca.',
  googleSignInInvalidGrant:
    'Google says this sign-in was already used or has expired. Start again in Orca.',
  googleSignInRefused: 'Google didn’t finish the sign-in. Start again in Orca.',
  googleSignInNoAccount: 'Google didn’t say which account signed in. Try again.',
  googleSignInNoRefreshToken: 'Google didn’t return a lasting sign-in. Try again.',
  googleSignInSaveFailed: 'Orca couldn’t save the Google account on this computer. Try again.',
  googleSignInExpired: 'The Google sign-in expired. Start again in Orca.',
  googleSignInCancelled: 'The Google sign-in was cancelled.',
  googleSignInPortUnavailable: "Orca couldn't open a local port for Google to return to.",
  googleSignInFailed: 'The Google sign-in failed. Start again in Orca.',
  googleSignInNotStarted: 'The Google sign-in did not start.'
} as const
