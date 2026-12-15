// Org membership roster/mutation types, split out of topo-profiles.ts to keep that file under the line ratchet.

// Mirror the server’s fixed role enum so UI options cannot drift from accepted API values.
export type TopoOrgRole = 'owner' | 'admin' | 'member'

export type TopoOrgMember = {
  // Provisioned teammates without sign-in have no userId; disable mutations requiring that key.
  userId: string | null
  email: string
  displayName?: string
  role: TopoOrgRole
}

export type TopoOrgPendingInvite = {
  email: string
  role: TopoOrgRole
  createdAt: number
}

export type TopoOrgMembersRoster = {
  members: TopoOrgMember[]
  pendingInvites: TopoOrgPendingInvite[]
  viewerRole: TopoOrgRole
  canManageMembers: boolean
}

export type TopoProfileOrgMembersListArgs = {
  orgId: string
}

export type TopoProfileOrgMemberInviteArgs = {
  orgId: string
  email: string
  role: TopoOrgRole
}

export type TopoProfileOrgInviteRevokeArgs = {
  orgId: string
  email: string
}

export type TopoProfileOrgMemberChangeRoleArgs = {
  orgId: string
  userId: string
  role: TopoOrgRole
}

export type TopoProfileOrgMemberRemoveArgs = {
  orgId: string
  userId: string
}

export type TopoProfileOrgMembersListResult =
  | { status: 'ok'; roster: TopoOrgMembersRoster }
  | { status: 'unconfigured' | 'reconnect-required' }
  | { status: 'failed'; error: string }

export type TopoOrgInviteConflictReason = 'already_member' | 'already_invited'
export type TopoOrgMutationInvalidReason = 'cannot_change_own_role' | 'cannot_remove_self'

export type TopoProfileOrgMemberMutationResult =
  | { status: 'ok' }
  | { status: 'unconfigured' | 'reconnect-required' | 'forbidden' | 'not-found' }
  | { status: 'conflict'; reason: TopoOrgInviteConflictReason }
  | { status: 'invalid'; reason: TopoOrgMutationInvalidReason }
  | { status: 'failed'; error: string }
