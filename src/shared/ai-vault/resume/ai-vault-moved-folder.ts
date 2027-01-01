/** Where a chat goes on after its workspace moved from a distro to a Windows drive. */
import type { AiVaultAgent, AiVaultSession } from '../contracts/ai-vault-types'

// Claude Code finds a chat by id in every project since 2.1.223, and Codex takes the folder it starts in.
// Any other agent may miss, refuse or fork a chat it saved in another folder.
const RESUMES_IN_NEW_FOLDER: ReadonlySet<AiVaultAgent> = new Set(['claude', 'codex'])

/** Whether a resume runs in the folder the workspace moved out of, which only the user may choose. */
export function aiVaultResumeUsesOldFolder(
  session: Pick<AiVaultSession, 'agent' | 'movedTo'>
): boolean {
  return (
    session.movedTo !== undefined &&
    (session.movedTo === null || !RESUMES_IN_NEW_FOLDER.has(session.agent))
  )
}

/** The session as it resumes: in the new folder where its agent can. */
export function aiVaultSessionInNewFolder<
  S extends Pick<AiVaultSession, 'agent' | 'cwd'> &
    Partial<Pick<AiVaultSession, 'movedTo' | 'resumeCommand'>>
>(session: S, form: 'terminal' | 'command-line' = 'terminal'): S {
  const { movedTo } = session
  if (!movedTo || aiVaultResumeUsesOldFolder(session)) {
    return session
  }
  return {
    ...session,
    cwd: form === 'terminal' ? movedTo.cwd : movedTo.cwdInDistro,
    resumeCommand: movedTo.resumeCommand,
    movedTo: undefined
  }
}

/** Where another agent takes the chat over, and the folder its prompt names: never the old one. */
export function aiVaultHandOffFolder(session: Pick<AiVaultSession, 'cwd' | 'movedTo'>): {
  start: string | null
  named: string | null
} {
  const { cwd, movedTo } = session
  return movedTo === undefined
    ? { start: cwd, named: cwd }
    : { start: movedTo?.cwd ?? null, named: movedTo?.cwdInDistro ?? null }
}
