import { APP_NAME, brandName } from './branding'

// German writes the possessive as one word.
const brandText = (text: string): string => brandName(text).replace(/\bOrcas\b/g, `${APP_NAME}s`)

/** Orca's catalog with Quibo's name in every string. The input is not changed. */
export function brandLocaleCatalog(
  catalog: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const branded: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(catalog)) {
    if (typeof value === 'string') {
      branded[key] = brandText(value)
    } else if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      branded[key] = brandLocaleCatalog({ ...value })
    } else {
      branded[key] = value
    }
  }
  return branded
}
