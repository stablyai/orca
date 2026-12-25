import type { PersistedOpenFile } from '../workspace-session/workspace-session-state-types'

/** An unsaved text a WSL move left only in this computer's saved session. */
export type WslMoveKeptEdit = {
  /** Names the file on the host and this exact text, without holding either. */
  id: string
  projectName: string
  /** The environment the project moved to. */
  environmentId: string
  /** As the file is named on the host. */
  file: PersistedOpenFile
}

/** Texts the user already opened again, or asked not to hear about, by `WslMoveKeptEdit.id`. */
export type WslMoveKeptEditsSetting = {
  wslMoveKeptEditsAnswered?: readonly string[]
}
