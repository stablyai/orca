/** Why a host could not switch or create a branch, part of HOST_COPY. */
export const BRANCH_SWITCH_HOST_COPY = {
  branchChanged: 'The branch changed on your computer.',
  branchNameInvalid: 'This branch name is invalid. Choose a different name.',
  branchNoLongerAvailable:
    'This branch is no longer available. Refresh the branch list and choose another branch.',
  branchRemotesUnreadable:
    "Orca couldn't read this repository's remotes. Check its remote settings in a terminal, then try again.",
  branchRemoteNotConfigured:
    'This remote is no longer configured. Fetch from a configured remote, then try again.',
  branchAlreadyExists:
    'A local branch named {{branch}} already exists. Switch to that branch instead.',
  branchCheckedOutElsewhere:
    'Checked out in {{path}}. Open that workspace or switch its branch in a terminal, then try again.',
  branchTrackingNotFetched:
    "Orca couldn't set up tracking for {{branch}} because this remote branch isn't included in the remote's fetch settings. Update that remote's fetch settings, fetch the branch, then try again.",
  branchTrackingBusy:
    "Orca couldn't set up tracking because another Git action is updating this repository. Wait for it to finish, then try again.",
  branchSwitchFailed:
    "Orca couldn't switch branches. Check this repository in a terminal, then try again."
} as const
