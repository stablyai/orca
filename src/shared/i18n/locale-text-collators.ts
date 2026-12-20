let baseSensitivityCollator: Intl.Collator | undefined
let numericCollator: Intl.Collator | undefined
let naturalCollator: Intl.Collator | undefined

export function compareBaseSensitivityLocaleText(a: string, b: string): number {
  // Resolve ICU options once, lazily like localeCompare.
  baseSensitivityCollator ??= new Intl.Collator(undefined, { sensitivity: 'base' })
  return baseSensitivityCollator.compare(a, b)
}

export function compareNumericLocaleText(a: string, b: string): number {
  numericCollator ??= new Intl.Collator(undefined, { numeric: true })
  return numericCollator.compare(a, b)
}
/** Case- and accent-insensitive, with digit runs compared as numbers ("Chat 2" before "Chat 10"). */
export function compareNaturalLocaleText(a: string, b: string): number {
  naturalCollator ??= new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })
  return naturalCollator.compare(a, b)
}
