type TimeZoneChoice = { zone: string; city: string; region?: string }

/** Every zone Intl lists, by city under its region, plus a saved one and UTC, which it doesn't list. */
export function timeZoneChoices(current?: string): TimeZoneChoice[] {
  const listed =
    typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []
  const saved = current === undefined || listed.includes(current) ? [] : [current]
  return [...new Set([...saved, 'UTC', ...listed])].map((zone) => {
    const parts = zone.split('/')
    return {
      zone,
      city: (parts.at(-1) ?? zone).replaceAll('_', ' '),
      ...(parts.length > 1 ? { region: parts[0] } : {})
    }
  })
}
