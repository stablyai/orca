/** Failed Claude and Codex sign-in copy a host sends, part of HOST_COPY. */
export const ACCOUNT_SIGN_IN_HOST_COPY = {
  codexCliNotFound: 'Codex CLI not found.',
  codexCliCannotRun: 'Codex CLI found but could not run — Node.js may not be in your PATH.',
  codexLoginExited: 'Codex login exited with code {{code}}.',
  codexLoginExitedWithoutCode: 'Codex login exited with code unknown.',
  codexNoSignInLink: 'Codex did not return a sign-in link.',
  codexLoginWithoutEmail: 'Codex login completed, but Orca could not resolve the account email.',
  codexCustomProviderPinned:
    'Orca cannot add a Codex OAuth account while ~/.codex/config.toml pins the custom provider {{provider}}. Keep using the system-default account for this provider, or remove model_provider (or set it to "openai") before adding an OAuth account. Orca left your config unchanged.',
  codexSignInTimedOut: 'Codex sign-in took too long to finish. Please try again.',
  codexSignInClosedEarly: "Codex sign-in didn't finish",
  codexSignInFailed: 'Codex sign-in failed. Please try again.',
  claudeCliNotFound:
    'Claude Code CLI not found. Install Claude Code and make sure `claude` is on your PATH (restart Orca if you just installed it), then try again.',
  claudeCommandExited: 'Claude command exited with code {{code}}.',
  claudeCommandExitedWithoutCode: 'Claude command exited with code unknown.',
  claudeSignInDenied: 'Claude sign-in was denied. Please try again.',
  claudeSignInTimedOut: 'Claude sign-in took too long to finish.',
  claudePastedCodeRejected: 'Claude did not accept that code. Start the sign-in again.',
  claudeLoginWithoutEmail: 'Claude login completed, but Orca could not resolve the account email.',
  claudeSignInFailed: 'Claude sign-in failed. Please try again.'
} as const
