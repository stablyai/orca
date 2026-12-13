import type { Construct, Extension, State } from 'micromark-util-types'
import {
  NATIVE_CHAT_VISUAL_DIRECTIVE_MAX_LINE_LENGTH,
  parseLegacyNativeChatIdeaDirectiveLine,
  parseNativeChatDirectiveLine
} from './native-chat-visual-directive'

declare module 'micromark-util-types' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Declaration merging registers parser tokens.
  interface TokenTypeMap {
    nativeChatVisual: 'nativeChatVisual'
    nativeChatIdea: 'nativeChatIdea'
  }
}

const COLON = 58
const HORIZONTAL_TAB = -2
const VIRTUAL_SPACE = -1

function directiveLine(name: 'nativeChatVisual' | 'nativeChatIdea'): Construct {
  const parse =
    name === 'nativeChatVisual'
      ? parseNativeChatDirectiveLine
      : parseLegacyNativeChatIdeaDirectiveLine
  return {
    name,
    tokenize(effects, ok, nok) {
      let line = ''
      const inside: State = (code) => {
        if (code === null || code < HORIZONTAL_TAB) {
          effects.exit(name)
          return parse(line) ? ok(code) : nok(code)
        }
        if (line.length >= NATIVE_CHAT_VISUAL_DIRECTIVE_MAX_LINE_LENGTH) {
          return nok(code)
        }
        if (code !== VIRTUAL_SPACE) {
          line += code === HORIZONTAL_TAB ? '\t' : String.fromCharCode(code)
        }
        effects.consume(code)
        return inside
      }
      return (code) => {
        effects.enter(name)
        return inside(code)
      }
    }
  }
}

export const visualMicromarkExtension: Extension = {
  flow: { [COLON]: directiveLine('nativeChatVisual') }
}

export const legacyIdeaMicromarkExtension: Extension = {
  flow: { [COLON]: directiveLine('nativeChatIdea') }
}
