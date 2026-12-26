import type { TOptions } from 'i18next'
import { isCatalogObject } from './i18n-catalog-object'
import { DEFAULT_UI_LOCALE } from './ui-locale'

const PLURAL_SUFFIX_RE = /_(zero|one|two|few|many|other)$/
const ENGLISH_PLURAL_RULES = new Intl.PluralRules(DEFAULT_UI_LOCALE)

// Mobile callers still name a literal `_one`/`_other` key; with a count, let CLDR pick the form.
export function resolvePluralFamilyKey(key: string, options?: TOptions): string {
  return typeof options?.count === 'number' ? key.replace(PLURAL_SUFFIX_RE, '') : key
}

// i18next would pick the English default by the active language's rule (ru 21 -> _one); English text needs English's.
export function withEnglishPluralDefault(fallback: string, options?: TOptions): TOptions {
  const { defaultValue_one: one, count, ...others } = options ?? {}
  // A pass-through `count: undefined` must interpolate like an absent count.
  const rest = count === undefined ? others : { ...others, count }
  const defaultValue =
    typeof one === 'string' &&
    typeof count === 'number' &&
    ENGLISH_PLURAL_RULES.select(count) === 'one'
      ? one
      : fallback
  return { defaultValue, ...rest }
}

// Plugin packs often ship only _one/_other; reuse _other so few/many stay in-language (built-ins commit these forms).
export function withPluralCategoriesFromOther(
  catalog: Record<string, unknown>,
  categories: readonly string[]
): Record<string, unknown> {
  const filled: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(catalog)) {
    filled[key] = isCatalogObject(value) ? withPluralCategoriesFromOther(value, categories) : value
    if (typeof value === 'string' && key.endsWith('_other')) {
      const base = key.slice(0, -'_other'.length)
      for (const category of categories) {
        filled[`${base}_${category}`] ??= value
      }
    }
  }
  return filled
}
