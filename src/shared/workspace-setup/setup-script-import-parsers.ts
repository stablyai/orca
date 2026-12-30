import { parse as parseJsonc, type ParseError } from '../jsonc/jsonc'
import { parseToml } from '../toml/toml-parser'
import { parseDocument } from 'yaml'
import { withoutByteOrderMark } from '../text/byte-order-mark'
import { MAX_ORCA_YAML_ALIAS_COUNT } from './orca-yaml-file-limit'
import { isOrcaYamlConversionWithinLimit } from './orca-yaml-merge-expansion'
import { asPlainRecord } from '../validation/plain-record'

// Data-only parsers: imports never evaluate repo content, they only read values out of it.

export function parseJsonObject(content: string | null): Record<string, unknown> | null {
  if (!content) {
    return null
  }
  try {
    return asPlainRecord(JSON.parse(withoutByteOrderMark(content)))
  } catch {
    return null
  }
}

/** JSON with comments and trailing commas, as devcontainer.json and environment.json allow. */
export function parseJsoncObject(content: string | null): Record<string, unknown> | null {
  if (!content) {
    return null
  }
  try {
    const errors: ParseError[] = []
    const value: unknown = parseJsonc(withoutByteOrderMark(content), errors, {
      allowTrailingComma: true,
      disallowComments: false
    })
    return errors.length === 0 ? asPlainRecord(value) : null
  } catch {
    // The parser recurses, so pathological nesting can overflow the stack.
    return null
  }
}

export function parseTomlObject(content: string | null): Record<string, unknown> | null {
  if (!content) {
    return null
  }
  try {
    return asPlainRecord(parseToml(content, { maxDepth: 32, unsafeKeyBehaviour: 'drop' }))
  } catch {
    return null
  }
}

export function parseYamlObject(content: string | null): Record<string, unknown> | null {
  if (!content) {
    return null
  }
  try {
    const document = parseDocument(content, {
      keepSourceTokens: false,
      merge: true,
      logLevel: 'silent',
      prettyErrors: false,
      uniqueKeys: true
    })
    // Alias and merge expansion are bounded so a hostile workflow file cannot blow up conversion.
    if (document.errors.length > 0 || !isOrcaYamlConversionWithinLimit(document)) {
      return null
    }
    return asPlainRecord(document.toJS({ maxAliasCount: MAX_ORCA_YAML_ALIAS_COUNT }))
  } catch {
    return null
  }
}

/** Fields that carry a value, so empty placeholders like `"startup": []` are not reported as skipped. */
export function collectPresentFields(
  source: Record<string, unknown>,
  fieldNames: readonly string[],
  prefix = ''
): string[] {
  return fieldNames.filter((field) => hasValue(source[field])).map((f) => `${prefix}${f}`)
}

function hasValue(value: unknown): boolean {
  if (value === undefined || value === null || value === '') {
    return false
  }
  if (Array.isArray(value)) {
    return value.length > 0
  }
  const record = asPlainRecord(value)
  return record ? Object.keys(record).length > 0 : true
}
