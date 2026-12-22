type TimeZoneChoice = { zone: string; city: string; region?: string }

/** Every zone Intl lists, by city under its region, plus a saved one it doesn't. */
export function timeZoneChoices(current?: string): TimeZoneChoice[] {
  const listed =
    typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []
  const zones = current === undefined || listed.includes(current) ? listed : [current, ...listed]
  return zones.map((zone) => {
    const parts = zone.split('/')
    return {
      zone,
      city: (parts.at(-1) ?? zone).replaceAll('_', ' '),
      ...(parts.length > 1 ? { region: parts[0] } : {})
    }
  })
}
