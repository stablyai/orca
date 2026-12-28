import type { Extension as FromMarkdownExtension } from 'mdast-util-from-markdown'
import type { Construct, Extension, State, Tokenizer } from 'micromark-util-types'
import type { Processor } from 'unified'
import {
  CODEX_FILE_CITATION_MAX_LENGTH,
  CODEX_FILE_CITATION_START,
  parseCodexFileCitation,
  parseWebSearchCitationMarker
} from '../native-chat/file-access/codex-file-citation'

declare module 'micromark-util-types' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface.
  interface TokenTypeMap {
    codexFileCitation: 'codexFileCitation'
  }
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Declaration merging extends parser tokens.
  interface Token {
    codexCitation?: { label: string; href?: string }
  }
}

declare module 'mdast' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Generated links do not request image previews.
  interface LinkData {
    nativeChatDetectedPath?: boolean
  }
}

const TOKEN = 'codexFileCitation'
const HORIZONTAL_TAB = -2
const VIRTUAL_SPACE = -1

const tokenize: Tokenizer = (effects, ok, nok) => {
  let text = ''
  let quoted = false

  const read: State = (code) => {
    if (code === null || code < HORIZONTAL_TAB || text.length >= CODEX_FILE_CITATION_MAX_LENGTH) {
      return nok(code)
    }
    if (code === VIRTUAL_SPACE) {
      effects.consume(code)
      return read
    }
    const next = code === HORIZONTAL_TAB ? '\t' : String.fromCharCode(code)
    if (text.length < CODEX_FILE_CITATION_START.length) {
      if (next !== CODEX_FILE_CITATION_START[text.length]) {
        return nok(code)
      }
    } else if (!quoted && !/[a-z0-9_ \t="}]/.test(next)) {
      // Reject malformed attributes before a stray escaped quote can take in later directives.
      return nok(code)
    }
    if (next === '"' && !text.endsWith('\\')) {
      quoted = !quoted
    }
    text += next
    effects.consume(code)
    if (next === '}' && !quoted) {
      const token = effects.exit(TOKEN)
      const citation = parseCodexFileCitation(text)
      if (!citation || citation.end !== text.length) {
        return nok
      }
      token.codexCitation = citation
      return ok
    }
    return read
  }

  return (code) => {
    effects.enter(TOKEN)
    return read(code)
  }
}

const construct: Construct = {
  name: TOKEN,
  tokenize,
  // Raw HTML anchors aren't link nodes yet. Keep their destination just as for Markdown links.
  resolveAll(events) {
    let inAnchor = false
    for (const [action, token, context] of events) {
      if (action !== 'enter') {
        continue
      }
      if (token.type === 'htmlText') {
        const anchor = /^<(\/?)a(?:\s|>)/i.exec(context.sliceSerialize(token))
        if (anchor) {
          inAnchor = !anchor[1]
        }
      } else if (inAnchor && token.codexCitation) {
        token.codexCitation = { label: token.codexCitation.label }
      }
    }
    return events
  }
}
// Web-search citation markers carry no link target, so they render as
// nothing rather than leaking raw private-use characters into the chat.
const webSearchCitationConstruct: Construct = {
  name: TOKEN,
  tokenize(effects, ok, nok) {
    let text = ''
    const read: State = (code) => {
      if (code === null || code < HORIZONTAL_TAB || text.length >= CODEX_FILE_CITATION_MAX_LENGTH) {
        return nok(code)
      }
      if (code === VIRTUAL_SPACE) {
        effects.consume(code)
        return read
      }
      text += code === HORIZONTAL_TAB ? '\t' : String.fromCharCode(code)
      effects.consume(code)
      if (text.endsWith('\uE201')) {
        const token = effects.exit(TOKEN)
        if (parseWebSearchCitationMarker(text) !== text.length) {
          return nok
        }
        token.codexCitation = { label: '' }
        return ok
      }
      return read
    }
    return (code) => {
      effects.enter(TOKEN)
      return read(code)
    }
  }
}
const micromark: Extension = { text: { 58: construct, 0xe200: webSearchCitationConstruct } }
const fromMarkdown: FromMarkdownExtension = {
  enter: {
    [TOKEN](token) {
      const citation = token.codexCitation
      const label = { type: 'text' as const, value: citation?.label ?? this.sliceSerialize(token) }
      const insideLink = this.stack.some(({ type }) => type === 'link' || type === 'linkReference')
      this.enter(
        citation?.href && !insideLink
          ? {
              type: 'link',
              url: citation.href,
              data: { nativeChatDetectedPath: true },
              children: [label]
            }
          : label,
        token
      )
    }
  },
  exit: {
    [TOKEN](token) {
      this.exit(token)
    }
  }
}

export function remarkCodexFileCitations(this: Processor): void {
  const data = this.data()
  data.micromarkExtensions = [...(data.micromarkExtensions ?? []), micromark]
  data.fromMarkdownExtensions = [...(data.fromMarkdownExtensions ?? []), fromMarkdown]
}
