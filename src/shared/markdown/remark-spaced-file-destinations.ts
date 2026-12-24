import type {
  Construct,
  Event,
  Extension,
  Resolver,
  State,
  Token,
  TokenizeContext,
  Tokenizer
} from 'micromark-util-types'
import type { Processor } from 'unified'
import {
  isSpacedLocalFileDestination,
  MAX_SPACED_FILE_DESTINATION_LENGTH,
  MAX_SPACED_FILE_DESTINATION_PAREN_DEPTH
} from './markdown-spaced-file-destination'

function resolveInsideSpan(
  constructs: readonly Pick<Construct, 'resolveAll'>[] | undefined,
  events: Event[],
  context: TokenizeContext
): Event[] {
  if (!constructs || constructs.length === 0) {
    return events
  }
  const called: Resolver[] = []
  let resolved = events
  for (const construct of constructs) {
    if (construct.resolveAll && !called.includes(construct.resolveAll)) {
      called.push(construct.resolveAll)
      resolved = construct.resolveAll(resolved, context)
    }
  }
  return resolved
}

const resolveToSpacedFileLabelEnd: Resolver = (events, context) => {
  let index = events.length
  let offset = 0
  let open: number | undefined
  let close: number | undefined

  while (index--) {
    const token = events[index][1]
    if (open !== undefined) {
      if (token.type === 'link' || (token.type === 'labelLink' && token._inactive)) {
        break
      }
      if (events[index][0] === 'enter' && token.type === 'labelLink') {
        token._inactive = true
      }
    } else if (close !== undefined) {
      if (
        events[index][0] === 'enter' &&
        (token.type === 'labelImage' || token.type === 'labelLink') &&
        !token._balanced
      ) {
        open = index
        if (token.type !== 'labelLink') {
          offset = 2
          break
        }
      }
    } else if (token.type === 'labelEnd') {
      close = index
    }
  }

  if (open === undefined || close === undefined) {
    return events
  }

  const group: Token = {
    type: events[open][1].type === 'labelLink' ? 'link' : 'image',
    start: { ...events[open][1].start },
    end: { ...events.at(-1)![1].end }
  }
  const label: Token = {
    type: 'label',
    start: { ...events[open][1].start },
    end: { ...events[close][1].end }
  }
  const text: Token = {
    type: 'labelText',
    start: { ...events[open + offset + 2][1].end },
    end: { ...events[close - 2][1].start }
  }

  const insideSpan = context.parser.constructs.insideSpan.null
  const between = resolveInsideSpan(insideSpan, events.slice(open + offset + 4, close - 3), context)

  const media: Event[] = [
    ['enter', group, context],
    ['enter', label, context],
    ...events.slice(open + 1, open + offset + 3),
    ['enter', text, context],
    ...between,
    ['exit', text, context],
    events[close - 2],
    events[close - 1],
    ['exit', label, context],
    ...events.slice(close + 1),
    ['exit', group, context]
  ]

  events.splice(open, events.length - open)
  for (const event of media) {
    events.push(event)
  }
  return events
}

function createEscapedParenConstruct(onParen: (char: string) => void): Construct {
  const tokenize: Tokenizer = (effects, ok, nok) => {
    const afterSlash: State = (code) => {
      if (code === 40 || code === 41) {
        effects.enter('characterEscapeValue')
        effects.consume(code)
        effects.exit('characterEscapeValue')
        effects.exit('characterEscape')
        onParen(String.fromCharCode(code))
        return ok
      }
      return nok(code)
    }

    return (code) => {
      effects.enter('characterEscape')
      effects.enter('escapeMarker')
      effects.consume(code)
      effects.exit('escapeMarker')
      return afterSlash
    }
  }
  return { tokenize }
}

const tokenizeSpacedFileLabelEnd: Tokenizer = function (effects, ok, nok) {
  let index = this.events.length
  let labelStart: Token | undefined
  while (index--) {
    const token = this.events[index][1]
    if ((token.type === 'labelImage' || token.type === 'labelLink') && !token._balanced) {
      labelStart = token
      break
    }
  }

  let destination = ''
  let balance = 0
  let sawSpace = false
  let dataOpen = false

  const closeData = (): void => {
    if (dataOpen) {
      effects.exit('data')
      dataOpen = false
    }
  }

  const escapedParen = createEscapedParenConstruct((char) => {
    destination += char
  })

  const consumeLiteralBackslash: State = (code) => {
    if (!dataOpen) {
      effects.enter('data')
      dataOpen = true
    }
    destination += '\\'
    effects.consume(code)
    return readDestination
  }

  const readDestination: State = (code) => {
    if (
      code === null ||
      code < 32 ||
      code === 60 ||
      code === 62 ||
      code === 127 ||
      destination.length > MAX_SPACED_FILE_DESTINATION_LENGTH
    ) {
      return nok(code)
    }
    if (code === 92) {
      closeData()
      return effects.attempt(escapedParen, readDestination, consumeLiteralBackslash)(code)
    }
    if (code === 40) {
      balance += 1
      if (balance > MAX_SPACED_FILE_DESTINATION_PAREN_DEPTH) {
        return nok(code)
      }
      if (!dataOpen) {
        effects.enter('data')
        dataOpen = true
      }
      destination += '('
      effects.consume(code)
      return readDestination
    }
    if (code === 41) {
      if (balance === 0) {
        if (!sawSpace || !isSpacedLocalFileDestination(destination)) {
          return nok(code)
        }
        closeData()
        effects.exit('resourceDestinationString')
        effects.exit('resourceDestinationRaw')
        effects.exit('resourceDestination')
        effects.enter('resourceMarker')
        effects.consume(code)
        effects.exit('resourceMarker')
        effects.exit('resource')
        return ok
      }
      balance -= 1
      if (!dataOpen) {
        effects.enter('data')
        dataOpen = true
      }
      destination += ')'
      effects.consume(code)
      return readDestination
    }
    if (code === 32) {
      sawSpace = true
    }
    if (!dataOpen) {
      effects.enter('data')
      dataOpen = true
    }
    destination += String.fromCharCode(code)
    effects.consume(code)
    return readDestination
  }

  const resourceOpen: State = (code) => {
    if (code === null || code <= 32 || code === 41 || code === 60 || code === 62 || code === 127) {
      return nok(code)
    }
    effects.enter('resourceDestination')
    effects.enter('resourceDestinationRaw')
    effects.enter('resourceDestinationString')
    return readDestination(code)
  }

  const afterLabelEnd: State = (code) => {
    if (code !== 40) {
      return nok(code)
    }
    effects.enter('resource')
    effects.enter('resourceMarker')
    effects.consume(code)
    effects.exit('resourceMarker')
    return resourceOpen
  }

  return (code) => {
    if (!labelStart || labelStart._inactive) {
      return nok(code)
    }
    effects.enter('labelEnd')
    effects.enter('labelMarker')
    effects.consume(code)
    effects.exit('labelMarker')
    effects.exit('labelEnd')
    return afterLabelEnd
  }
}

const spacedFileLabelEndConstruct: Construct = {
  name: 'spacedFileLabelEnd',
  resolveTo: resolveToSpacedFileLabelEnd,
  tokenize: tokenizeSpacedFileLabelEnd
}

const spacedFileDestinationExtension: Extension = {
  text: { 93: spacedFileLabelEndConstruct }
}

/** Parses bare Markdown image and link destinations for local file paths containing spaces (e.g. macOS Application Support). */
export function remarkSpacedFileDestinations(this: Processor): void {
  const data = this.data()
  data.micromarkExtensions = [...(data.micromarkExtensions ?? []), spacedFileDestinationExtension]
}
