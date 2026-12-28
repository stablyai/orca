// A host that serves `ownerMessages.owner.*` to its owner's other Orca windows; a client reads that host's
// messages in Activity only where this is advertised.
export const OWNER_MESSAGES_RUNTIME_CAPABILITY = 'owner-messages.v1' as const
