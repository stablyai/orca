export type OrcaAccountAvatarIdentity = {
  signInOrigin: string | null
  userId: string
}

export type OrcaAccountAvatarLifecyclePhase =
  | 'sign-out-started'
  | 'sign-out-failed'
  | 'signed-out'
  | 'signed-in'

export type OrcaAccountAvatarLifecycle = {
  authorityId: string
  generation: number
  account: OrcaAccountAvatarIdentity
  phase: OrcaAccountAvatarLifecyclePhase
}
