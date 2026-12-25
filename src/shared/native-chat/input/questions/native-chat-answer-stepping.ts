export const NATIVE_CHAT_SUBMIT_DELAY_MS = 500
// Allow 500ms for the next question to render on slow machines or SSH before writing its body.
export const NATIVE_CHAT_ADVANCE_BUFFER_MS = 500
export const NATIVE_CHAT_QUESTION_STEP_MS =
  NATIVE_CHAT_SUBMIT_DELAY_MS + NATIVE_CHAT_ADVANCE_BUFFER_MS
