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
  googleSignInNotStarted: 'The Google sign-in did not start.',
  googleReadOnlyGrantUnconfirmed:
    'Google did not report the granted permissions. Reconnect the account to confirm read-only Gmail access.',
  googleReadOnlyGrantTooBroad:
    'Google granted broader Gmail access than requested. Reconnect and allow only read-only access.',
  googleExistingGrantAtRisk:
    'This sign-in would change the account’s existing access. Reconnect that account to keep its current permissions.',
  googleReadOnlyPhoneUpdateRequired: 'Update Orca on your phone to continue this Google setup.',
  // `{{page}}` is GOOGLE_CREDENTIALS_PAGE, which every reader fills from its own copy of the constant.
  desktopClientSteps:
    'In Google Cloud Console, open Credentials ({{page}}), choose Create credentials › OAuth client ID › Desktop app, then click Download JSON in the "OAuth client created" dialog.',
  // `{{steps}}` is desktopClientSteps, which every reader fills in its own language.
  googleClientFileTooLarge: 'This file is too large to be a Google client file. {{steps}}',
  googleClientFileNotJson: "This isn't a Google client file (it isn't JSON). {{steps}}",
  googleClientFileNotClient: "This isn't a Google client file. {{steps}}",
  googleClientFileServiceAccount:
    "This is a service-account key, which can't sign a person in. Choose a Desktop app client instead. {{steps}}",
  googleClientFileSavedSignIn:
    "This is a saved Google sign-in, not a client file. Don't share it; Orca signs you in itself. {{steps}}",
  googleClientFileWebClient: 'This is a Web app client. Choose a Desktop app client. {{steps}}',
  googleClientFileNotOAuth: "This isn't a Google OAuth client file. {{steps}}",
  googleClientFileNoSecret:
    'This Desktop app client file has no client secret. Google includes it only in the file you download right after creating a client. {{steps}}',
  googleClientFileDamaged: 'This Desktop app client file is damaged. {{steps}}',
  googleReadinessUnreachable: "Couldn't reach Google."
} as const
