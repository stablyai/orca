/** The command a verified OSC 7577 report says brings its program back; never run as given. */
export type ProgramResumeCommand = {
  argv: string[]
  cwd?: string
}

/** A terminal's current command. `quit`: the last command of a program that took it back, then exited. */
export type ProgramResumeChange = {
  command: ProgramResumeCommand | null
  quit?: ProgramResumeCommand
}

export const PROGRAM_RESUME_TOKEN_ENV = 'OSC7577_TOKEN'

/** Main asks the daemon for a token with this; the daemon removes it from the terminal's environment. */
export const PROGRAM_RESUME_REQUEST_ENV = 'ORCA_PROGRAM_RESUME'
