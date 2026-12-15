// Anchored check for Antigravity replies that open with NO_REPLY followed by agy's own input tags.
const ANTIGRAVITY_RUNAWAY_ECHO =
  /^(?:[ \t]*\r?\n)* {0,3}NO_REPLY[ \t]*\r?\n {0,3}<(?:SYSTEM_MESSAGE|USER_REQUEST|\/USER_REQUEST|ADDITIONAL_METADATA)>/

export function antigravityRunawayEcho(text: string): boolean {
  return ANTIGRAVITY_RUNAWAY_ECHO.test(text)
}
