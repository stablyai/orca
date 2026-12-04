// Session History reads these first lines to hide one-shot text task runs; keep this module dependency-free.

export const CONVERSATION_NAME_PROMPT_OPENING = "Name this chat from the user's first request."

export const DICTATION_CLEANUP_PROMPT_OPENING = 'Clean up text someone dictated by voice.'

export const PROMPT_SUGGESTION_PROMPT_OPENING =
  "Suggest the user's next short follow-up prompt from the latest turn."

// Adding an opening needs a new text_task_files_version repair key so runs indexed earlier are reread.
export const TEXT_TASK_PROMPT_OPENINGS = [
  CONVERSATION_NAME_PROMPT_OPENING,
  DICTATION_CLEANUP_PROMPT_OPENING,
  PROMPT_SUGGESTION_PROMPT_OPENING
] as const
