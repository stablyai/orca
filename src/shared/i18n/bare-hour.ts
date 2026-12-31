const standsAloneByLocale = new Map<string, boolean>()

/** Whether an hour without minutes still reads as a time: "5 PM" or "17 Uhr", never a bare "17". */
export function bareHourReadsAsTime(locale: string): boolean {
  let standsAlone = standsAloneByLocale.get(locale)
  if (standsAlone === undefined) {
    standsAlone = new Intl.DateTimeFormat(locale, { hour: 'numeric' })
      .formatToParts(0)
      .some(
        ({ type, value }) => type === 'dayPeriod' || (type === 'literal' && value.trim() !== '')
      )
    standsAloneByLocale.set(locale, standsAlone)
  }
  return standsAlone
}
