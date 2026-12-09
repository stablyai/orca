import {
  classifyDelimiter,
  findDunderEnd,
  indexCodeSpans,
  resolveDelimiters,
  type InlineToken
} from './markdown-plain-delimiters'

const ESCAPABLE_ASCII_PUNCT = new Set('\\`*_{}[]()#+-.!~|<>'.split(''))
const WHITESPACE = /\s/
const ASCII_ALNUM = /[A-Za-z0-9]/
const BR_TAG = /<br\s*\/?>/iy
const AUTOLINK = /<((?:https?:\/\/|mailto:)[^\s<>]+)>/iy
const SLACK_LABELED_LINK = /<(?:https?:\/\/|mailto:)[^\s<>|]+\|([^<>]+)>/iy
const BARE_URL = /https?:\/\/[^\s<>()[\]]+/iy
const WINDOWS_PATH = /(?:[A-Za-z]:\\|\\\\[A-Za-z0-9._-]+\\)[^\s<>()]*/y
const TRUNCATED_URL_TAIL = /^(?:https?:\/\/|mailto:)[^\s)]*$/i
const FLATTENED_FENCE_LANG = /^([a-z][a-z0-9_+.#-]{0,23})(?:\s+|$)/i

// Common fenced code block info tags so flattened single-line summaries drop ` ```ts ` without eating real code.
const KNOWN_FENCE_LANGUAGES = new Set(
  'astro bash c cmake console cpp cs csharp css csv dart diff dockerfile elixir env fish go graphql hcl html http ini java javascript js json jsonc jsx kotlin latex log lua make makefile markdown md mermaid nix objc output perl php plaintext powershell prisma proto protobuf ps1 py python r rb regex rs ruby rust scala sh shell solidity sql svelte swift terraform tex text toml ts tsx txt vue xml yaml yml zig zsh'.split(
    ' '
  )
)

type ParenMeta = { close: number; firstAfterSpace: number; angleWrapped: boolean }

function execAt(regex: RegExp, text: string, index: number): RegExpExecArray | null {
  regex.lastIndex = index
  return regex.exec(text)
}

function scanRunEnd(text: string, start: number, ch: string): number {
  let end = start
  while (end < text.length && text[end] === ch) {
    end += 1
  }
  return end
}

function stripInlineMarkdownImpl(text: string, depth: number): string {
  if (!text) {
    return ''
  }
  const codeSpans = indexCodeSpans(text)
  const { closeBracket, parenMeta } = precomputeLinkDelimiters(text, codeSpans)
  let lastStopIndex = closeBracket.size > 0 ? text.lastIndexOf(')') : -1
  for (let i = text.length - 1; closeBracket.size > 0 && i > lastStopIndex; i -= 1) {
    if (WHITESPACE.test(text[i])) {
      lastStopIndex = i
      break
    }
  }
  const tokens: InlineToken[] = []
  const pushText = (value: string): void => {
    if (!value) {
      return
    }
    const last = tokens.at(-1)
    if (last?.kind === 'text') {
      last.text += value
    } else {
      tokens.push({ kind: 'text', text: value })
    }
  }

  for (let index = 0; index < text.length;) {
    const ch = text[index]

    // Keep Windows drive/UNC paths (including globs like `C:\repo\*.ts`) verbatim before backslash unescaping.
    const startsWinPath =
      (ch === '\\' && text[index + 1] === '\\') ||
      (ASCII_ALNUM.test(ch) &&
        text[index + 1] === ':' &&
        text[index + 2] === '\\' &&
        (index === 0 || !ASCII_ALNUM.test(text[index - 1])))
    if (startsWinPath) {
      const cleanPath = trimTrailingEmphasisMarks(execAt(WINDOWS_PATH, text, index)?.[0] ?? '')
      if (cleanPath) {
        pushText(cleanPath)
        index += cleanPath.length
        continue
      }
    }

    if (ch === '\\' && index + 1 < text.length && ESCAPABLE_ASCII_PUNCT.has(text[index + 1])) {
      pushText(text[index + 1])
      index += 2
      continue
    }

    if (ch === '`') {
      const runEnd = scanRunEnd(text, index, '`')
      const runLen = runEnd - index
      const spanEnd = codeSpans.get(index)
      if (spanEnd !== undefined) {
        let code = text.slice(runEnd, spanEnd - runLen)
        if (runLen >= 3) {
          // Flattened multiline fences had `\n``` ` -> trailing space before closer; keep tight inline ` ```go build``` `.
          code = code.endsWith(' ') ? stripFlattenedFenceLanguage(code) : code.trim()
        } else if (
          code.length >= 2 &&
          code.startsWith(' ') &&
          code.endsWith(' ') &&
          /[^ ]/.test(code)
        ) {
          code = code.slice(1, -1)
        }
        pushText(code)
        index = spanEnd
        continue
      }
      if (runLen >= 3) {
        pushText(stripFlattenedFenceLanguage(text.slice(runEnd)))
        break
      }
      const prev = text[index - 1] ?? ''
      const next = text[runEnd] ?? ''
      if (
        runLen !== 1 ||
        (prev && !WHITESPACE.test(prev) && prev !== '(') ||
        !next ||
        WHITESPACE.test(next)
      ) {
        pushText(text.slice(index, runEnd))
      }
      index = runEnd
      continue
    }

    if ((ch === '!' && text[index + 1] === '[') || ch === '[') {
      const openBracket = ch === '!' ? index + 1 : index
      const closeIdx = closeBracket.get(openBracket)
      if (closeIdx !== undefined && text[closeIdx + 1] === '(') {
        const openParen = closeIdx + 1
        const meta = parenMeta.get(openParen)
        const label = text.slice(openBracket + 1, closeIdx)
        const valid =
          meta &&
          (meta.angleWrapped ||
            meta.firstAfterSpace === -1 ||
            `"'(`.includes(text[meta.firstAfterSpace]))
        if (valid) {
          pushText(depth < 8 ? stripInlineMarkdownImpl(label, depth + 1) : label)
          index = meta.close + 1
          continue
        }
        if (
          !meta &&
          openParen + 1 > lastStopIndex &&
          TRUNCATED_URL_TAIL.test(text.slice(openParen + 1))
        ) {
          pushText(depth < 8 ? stripInlineMarkdownImpl(label, depth + 1) : label)
          break
        }
      }
    }

    if (ch === '<') {
      const brMatch = execAt(BR_TAG, text, index)
      const linkMatch = brMatch
        ? null
        : (execAt(SLACK_LABELED_LINK, text, index) ?? execAt(AUTOLINK, text, index))
      if (brMatch || linkMatch) {
        pushText(brMatch ? ' ' : linkMatch![1].trim())
        index += (brMatch ?? linkMatch)![0].length
        continue
      }
    }

    if ((ch === 'h' || ch === 'H') && (index === 0 || !ASCII_ALNUM.test(text[index - 1]))) {
      const url = trimTrailingEmphasisMarks(execAt(BARE_URL, text, index)?.[0] ?? '')
      if (url) {
        pushText(url)
        index += url.length
        continue
      }
    }

    // Flattened summaries turn `\n## Heading` into ` ## Heading`; drop mid-line ATX heading marks (`##`..`######`).
    if (ch === '#' && index > 0 && WHITESPACE.test(text[index - 1])) {
      const hashEnd = scanRunEnd(text, index, '#')
      const count = hashEnd - index
      if (count >= 2 && count <= 6 && hashEnd < text.length && WHITESPACE.test(text[hashEnd])) {
        index = hashEnd + 1
        while (index < text.length && WHITESPACE.test(text[index])) {
          index += 1
        }
        continue
      }
    }

    if (ch === '*' || ch === '_' || ch === '~') {
      const runEnd = scanRunEnd(text, index, ch)
      if (ch === '_' && runEnd - index === 2) {
        const dunderEnd = findDunderEnd(text, index)
        if (dunderEnd !== -1) {
          pushText(text.slice(index, dunderEnd))
          index = dunderEnd
          continue
        }
      }
      const delim = classifyDelimiter(text, index, runEnd, ch)
      if (delim) {
        tokens.push(delim)
      } else {
        pushText(text.slice(index, runEnd))
      }
      index = runEnd
      continue
    }

    pushText(ch)
    index += 1
  }

  return resolveDelimiters(tokens)
}

function trimTrailingEmphasisMarks(value: string): string {
  let end = value.length
  while (end > 0 && ',.;:!?'.includes(value[end - 1])) {
    end -= 1
  }
  const punctStart = end
  while (end > 0 && '*_~'.includes(value[end - 1])) {
    end -= 1
  }
  return end < punctStart ? value.slice(0, end) : value
}

function precomputeLinkDelimiters(
  text: string,
  codeSpans: ReadonlyMap<number, number>
): { closeBracket: Map<number, number>; parenMeta: Map<number, ParenMeta> } {
  const closeBracket = new Map<number, number>()
  const parenMeta = new Map<number, ParenMeta>()
  if (!text.includes('[') || !text.includes('(')) {
    return { closeBracket, parenMeta }
  }
  let nextCloseAngle = -1
  let nextAfterAngle = -1
  type ParenFrame = {
    open: number
    sawContent: boolean
    firstSpace: number
    firstAfterSpace: number
  }
  const bracketStack: number[] = []
  const parenStack: ParenFrame[] = []

  for (let index = 0; index < text.length;) {
    const ch = text[index]
    const topParen = parenStack.at(-1)
    if (topParen && ch !== ')' && !WHITESPACE.test(ch)) {
      topParen.sawContent = true
      if (topParen.firstSpace !== -1 && topParen.firstAfterSpace === -1) {
        topParen.firstAfterSpace = index
      }
    }
    const spanEnd = ch === '\\' && index + 1 < text.length ? index + 2 : codeSpans.get(index)
    if (spanEnd !== undefined) {
      index = spanEnd
      continue
    }
    if (ch === '[') {
      bracketStack.push(index)
    } else if (ch === ']') {
      const open = bracketStack.pop()
      if (open !== undefined) {
        closeBracket.set(open, index)
      }
    } else if (ch === '(') {
      if (text[index + 1] === '<') {
        if (nextCloseAngle < index + 2) {
          const found = text.indexOf('>', index + 2)
          nextCloseAngle = found === -1 ? text.length : found
          nextAfterAngle =
            nextCloseAngle < text.length ? scanRunEnd(text, nextCloseAngle + 1, ' ') : -1
        }
        if (nextAfterAngle !== -1 && text[nextAfterAngle] === ')') {
          parenMeta.set(index, { close: nextAfterAngle, firstAfterSpace: -1, angleWrapped: true })
          index = nextAfterAngle + 1
          continue
        }
      }
      parenStack.push({ open: index, sawContent: false, firstSpace: -1, firstAfterSpace: -1 })
    } else if (ch === ')') {
      const frame = parenStack.pop()
      if (frame) {
        parenMeta.set(frame.open, {
          close: index,
          firstAfterSpace: frame.firstAfterSpace,
          angleWrapped: false
        })
        const parent = parenStack.at(-1)
        if (parent && parent.firstSpace === -1 && frame.firstSpace !== -1) {
          parent.firstSpace = frame.firstSpace
          parent.firstAfterSpace = frame.firstAfterSpace
        }
      }
    } else if (topParen?.sawContent && topParen.firstSpace === -1 && WHITESPACE.test(ch)) {
      topParen.firstSpace = index
    }
    index += 1
  }
  return { closeBracket, parenMeta }
}

function stripFlattenedFenceLanguage(content: string): string {
  const match = FLATTENED_FENCE_LANG.exec(content)
  return match && KNOWN_FENCE_LANGUAGES.has(match[1].toLowerCase())
    ? content.slice(match[0].length).trim()
    : content.trim()
}

export function stripInlineMarkdown(text: string): string {
  return stripInlineMarkdownImpl(text, 0)
}
