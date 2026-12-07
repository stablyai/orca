export const SSH_REMOVE_MANAGED_ACTIVE = 'ssh-remove-managed-active'

export type SshTargetRemovalRefusal = {
  code: typeof SSH_REMOVE_MANAGED_ACTIVE
  requiredActions: readonly ['stop', 'forget']
}

export type SshTargetRemovalReply = void | { refused: SshTargetRemovalRefusal }

export class SshTargetRemovalError extends Error {
  readonly code = SSH_REMOVE_MANAGED_ACTIVE
  readonly data: SshTargetRemovalRefusal = {
    code: SSH_REMOVE_MANAGED_ACTIVE,
    requiredActions: ['stop', 'forget']
  }

  constructor() {
    super(
      'Orca runs on this host. In Settings › Remote Orca Servers, choose Stop…, or Forget… if the host is gone.'
    )
    this.name = 'SshTargetRemovalError'
  }
}

// Electron drops custom fields on thrown errors; carry the refusal as a value instead.
export async function sshTargetRemovalReply(
  operation: () => Promise<void>
): Promise<SshTargetRemovalReply> {
  try {
    await operation()
  } catch (error) {
    if (error instanceof SshTargetRemovalError) {
      return { refused: error.data }
    }
    throw error
  }
}

export function unwrapSshTargetRemovalReply(reply: SshTargetRemovalReply): void {
  if (reply?.refused) {
    throw new SshTargetRemovalError()
  }
}
