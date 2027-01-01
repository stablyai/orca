/** `canGroup`: `(text)` is one group, as parentheses balance outside quotes and nothing escapes them. */
export function scanSearchTextForGrouping(text: string): {
  canGroup: boolean
  hasTopLevelOr: boolean
} {
  let depth = 0
  let quoted = false
  let escaped = false
  let hasTopLevelOr = false
  let token = ''
  for (let i = 0; i <= text.length; i += 1) {
    const char = text[i]
    if (quoted) {
      if (escaped) {
        escaped = false
      } else if (char === '\\') {
        escaped = true
      } else if (char === '"') {
        quoted = false
      }
      continue
    }
    if (char === undefined || /\s/.test(char)) {
      if (depth === 0) {
        if (token === 'OR') {
          hasTopLevelOr = true
        }
        token = ''
      }
      continue
    }
    if (char === '\\') {
      return { canGroup: false, hasTopLevelOr: false }
    }
    if (char === '"') {
      quoted = true
    } else if (char === '(') {
      depth += 1
    } else if (char === ')') {
      depth -= 1
      if (depth < 0) {
        return { canGroup: false, hasTopLevelOr: false }
      }
    }
    if (depth === 0 || (char === '(' && depth === 1)) {
      token += char
    }
  }
  return depth === 0 && !quoted
    ? { canGroup: true, hasTopLevelOr }
    : { canGroup: false, hasTopLevelOr: false }
}

export function canGroupSearchText(text: string): boolean {
  return scanSearchTextForGrouping(text).canGroup
}
