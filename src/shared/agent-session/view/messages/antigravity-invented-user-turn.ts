// Gemini in agy can write past its own turn: agy's `USER_REQUEST_WAIT_END` marker, a `user` line and
// an invented `<USER_REQUEST>` with made-up output. Everything from the marker on is not the reply.
const MARKER = 'USER_REQUEST_WAIT_END'
const MARKER_LINE = /^[ \t]*USER_REQUEST_WAIT_END[ \t]*\r?$/
const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})(.*?)\r?$/

/** The reply up to agy's wait marker on a line of its own outside code fences; unchanged without one. */
export function withoutAntigravityInventedUserTurn(text: string): string {
  if (!text.includes(MARKER)) {
    return text
  }
  let fence = ''
  for (let start = 0; start < text.length;) {
    const newline = text.indexOf('\n', start)
    const end = newline === -1 ? text.length : newline
    const line = text.slice(start, end)
    const run = FENCE_LINE.exec(line)
    if (run) {
      const [, marker = '', info = ''] = run
      const closes = marker[0] === fence[0] && marker.length >= fence.length && !info.trim()
      fence = !fence ? marker : closes ? '' : fence
    } else if (!fence && MARKER_LINE.test(line)) {
      return text.slice(0, start).trimEnd()
    }
    start = end + 1
  }
  return text
}
