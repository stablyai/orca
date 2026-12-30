import type { Construct, State, TokenizeContext } from 'micromark-util-types'
import type { Processor } from 'unified'
import {
  endsAtWindowsPathRoot,
  isRelativeWindowsName,
  MAX_WINDOWS_PATH_LENGTH,
  MAX_WINDOWS_PATH_ROOT_LENGTH,
  startsRelativeWindowsPath,
  windowsPathLength
} from './windows-path-text'

const BACKSLASH = 92
const SPACE = 32
const LAST_LINE_ENDING = -3
// `"`, `:`, `?` and a backtick: no path goes on past them, so a line of many paths stays cheap.
const NEVER_IN_PATH = new Set([34, 58, 63, 96])

/** The word right before the backslash; the parser can have cut it into several tokens. */
function wordBefore(context: TokenizeContext): string {
  let text = ''
  for (let i = context.events.length - 1; i > 0; i -= 2) {
    const token = context.events[i][1]
    if (text.length >= MAX_WINDOWS_PATH_ROOT_LENGTH || /[\s\\]/.test(text)) {
      break
    }
    if (token.type !== 'data' && token.type !== 'attentionSequence') {
      if (
        (token.type === 'characterEscape' || token.type === 'characterReference') &&
        !endsAtWindowsPathRoot(text)
      ) {
        text = context.sliceSerialize(token) + text
      }
      break
    }
    text = context.sliceSerialize(token) + text
  }
  return text.slice(-MAX_WINDOWS_PATH_ROOT_LENGTH)
}

/** Reads a Windows path as plain text, as GFM does a bare URL, so `\.` and `\_` stay as written. */
const windowsPath = (inDestination: boolean): Construct => ({
  name: 'windowsPath',
  tokenize(effects, ok, nok) {
    const before = wordBefore(this)
    const isRooted = endsAtWindowsPathRoot(before)
    const isRelative = !isRooted && startsRelativeWindowsPath(before)
    let line = ''
    let left = 0
    const restOfLine: Construct = {
      partial: true,
      tokenize(ahead, _found, done) {
        const read: State = (code) => {
          if (
            code === null ||
            code <= LAST_LINE_ENDING ||
            line.length === MAX_WINDOWS_PATH_LENGTH ||
            NEVER_IN_PATH.has(code) ||
            (!isRooted && !isRelative && line === '\\' && code !== BACKSLASH) ||
            (isRelative &&
              line.length > 1 &&
              !line.startsWith('\\\\') &&
              (code <= SPACE ||
                (code === BACKSLASH &&
                  !isRelativeWindowsName(line.slice(line.lastIndexOf('\\') + 1))))) ||
            (line === '\\' && (code < 0 || code === SPACE)) ||
            // No path goes on past a doubled backslash; only a share starts with one.
            (line.endsWith('\\\\') && line.length > (isRooted ? 1 : 2))
          ) {
            return done(code)
          }
          line += code < 0 ? ' ' : String.fromCharCode(code)
          ahead.consume(code)
          return read
        }
        ahead.enter('data')
        return read
      }
    }
    const path: State = (code) => {
      if (left === 0) {
        effects.exit('data')
        return ok(code)
      }
      left -= 1
      effects.consume(code)
      return path
    }
    return effects.check(restOfLine, nok, (code) => {
      left = windowsPathLength(before, line, inDestination)
      if (left === 0) {
        return nok(code)
      }
      effects.enter('data')
      return path(code)
    })
  }
})

/** Agent text only: GitHub and the other hosts drop these backslashes, so their bodies must too. */
export function remarkWindowsPaths(this: Processor): void {
  ;(this.data().micromarkExtensions ??= []).push({
    text: { [BACKSLASH]: windowsPath(false) },
    string: { [BACKSLASH]: windowsPath(true) }
  })
}
