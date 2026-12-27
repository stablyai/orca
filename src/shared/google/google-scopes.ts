// What Orca asks Google for at sign-in. The person picks services (Gmail, Calendar, Files); name
// lookup and the signed-in address are always asked for. Adding a service later asks again for the
// union, so nothing already allowed is lost.

/** The services a bot's tools call; readiness reads each one. */
export const GOOGLE_SERVICES = ['gmail', 'calendar', 'drive', 'docs', 'sheets', 'contacts'] as const
export type GoogleService = (typeof GOOGLE_SERVICES)[number]

/** What a person picks at Connect: Files is Drive, Docs and Sheets together. */
export const GOOGLE_SERVICE_CHOICES = ['gmail', 'gmail-readonly', 'calendar', 'files'] as const
export type GoogleServiceChoice = (typeof GOOGLE_SERVICE_CHOICES)[number]
export const GOOGLE_DEFAULT_CHOICES = [
  'gmail',
  'calendar',
  'files'
] as const satisfies readonly GoogleServiceChoice[]

const SCOPE = 'https://www.googleapis.com/auth/'
const GMAIL_READONLY_SCOPE = `${SCOPE}gmail.readonly`

export type GoogleServiceInfo = {
  label: string
  /** The scopes the service's tools need; any one missing is "Needs permission". */
  scopes: readonly string[]
  /** Google's API name, for the Console page that turns the API on. */
  api: string
}

/** Every scope Orca asks for is listed here, once, under the service that needs it. */
export const GOOGLE_SERVICE_INFO: Record<GoogleService, GoogleServiceInfo> = {
  // gmail.modify covers read, draft, send, labels and archive.
  gmail: { label: 'Gmail', scopes: [`${SCOPE}gmail.modify`], api: 'gmail.googleapis.com' },
  calendar: {
    label: 'Calendar',
    // calendarlist.readonly: which calendars there are, their names and time zones;
    // events.freebusy: when other people are busy, for suggest-time.
    scopes: [
      `${SCOPE}calendar.events`,
      `${SCOPE}calendar.calendarlist.readonly`,
      `${SCOPE}calendar.events.freebusy`
    ],
    api: 'calendar-json.googleapis.com'
  },
  drive: { label: 'Drive', scopes: [`${SCOPE}drive`], api: 'drive.googleapis.com' },
  docs: { label: 'Docs', scopes: [`${SCOPE}documents`], api: 'docs.googleapis.com' },
  sheets: { label: 'Sheets', scopes: [`${SCOPE}spreadsheets`], api: 'sheets.googleapis.com' },
  // Name lookup, read-only: the person's contacts, people they emailed, and the company directory.
  contacts: {
    label: 'Contacts',
    scopes: [
      `${SCOPE}contacts.readonly`,
      `${SCOPE}contacts.other.readonly`,
      `${SCOPE}directory.readonly`
    ],
    api: 'people.googleapis.com'
  }
}

/** The services each choice covers. */
export const GOOGLE_CHOICE_SERVICES: Record<GoogleServiceChoice, readonly GoogleService[]> = {
  gmail: ['gmail'],
  'gmail-readonly': ['gmail'],
  calendar: ['calendar'],
  files: ['drive', 'docs', 'sheets']
}

const servicesScopes = (services: readonly GoogleService[]) =>
  services.flatMap((service) => GOOGLE_SERVICE_INFO[service].scopes)

/** Asked for whatever is picked: who signed in, and name lookup. */
export const GOOGLE_BASE_SCOPES: readonly string[] = [
  'openid',
  'email',
  ...servicesScopes(['contacts'])
]

/** Choices in their canonical order, each once. */
export function googleChoices(choices: Iterable<GoogleServiceChoice>): GoogleServiceChoice[] {
  const picked = new Set(choices)
  if (picked.has('gmail-readonly')) {
    picked.delete('gmail')
  }
  return GOOGLE_SERVICE_CHOICES.filter((choice) => picked.has(choice))
}

export function googleChoicesForSignIn(
  requested: readonly GoogleServiceChoice[],
  existing: readonly GoogleServiceChoice[]
): GoogleServiceChoice[] {
  const hasGmail = requested.includes('gmail') || requested.includes('gmail-readonly')
  return googleChoices([
    ...requested,
    ...existing.filter((choice) => !hasGmail || (choice !== 'gmail' && choice !== 'gmail-readonly'))
  ])
}

export function conflictingGmailChoices(choices: readonly string[]): boolean {
  return choices.includes('gmail') && choices.includes('gmail-readonly')
}

export function googleServiceScopes(
  service: GoogleService,
  choices: readonly GoogleServiceChoice[]
): readonly string[] {
  return service === 'gmail' && choices.includes('gmail-readonly')
    ? [GMAIL_READONLY_SCOPE]
    : GOOGLE_SERVICE_INFO[service].scopes
}

export function hasGmailWriteScope(scopes: readonly string[]): boolean {
  return scopes.some(
    (scope) =>
      scope === 'https://mail.google.com/' ||
      (scope.startsWith(`${SCOPE}gmail.`) &&
        scope !== GMAIL_READONLY_SCOPE &&
        scope !== `${SCOPE}gmail.metadata`)
  )
}

/** The scopes one sign-in asks for: the base set plus every picked choice's. */
export function googleSignInScopes(choices: readonly GoogleServiceChoice[]): string[] {
  return [
    ...GOOGLE_BASE_SCOPES,
    ...googleChoices(choices).flatMap((choice) =>
      GOOGLE_CHOICE_SERVICES[choice].flatMap((service) => googleServiceScopes(service, choices))
    )
  ]
}

/** The choices a grant fully covers. */
export function grantedGoogleChoices(scopes: readonly string[]): GoogleServiceChoice[] {
  const granted = new Set(scopes)
  return GOOGLE_SERVICE_CHOICES.filter((choice) =>
    choice === 'gmail-readonly' &&
    (granted.has(`${SCOPE}gmail.modify`) || granted.has('https://mail.google.com/'))
      ? false
      : GOOGLE_CHOICE_SERVICES[choice].every((service) =>
          googleServiceScopes(service, [choice]).every(
            (scope) =>
              granted.has(scope) || (service === 'gmail' && granted.has('https://mail.google.com/'))
          )
        )
  )
}

/** The services readiness reads for these choices; name lookup (contacts) always. */
export function googleChoiceServices(choices: readonly GoogleServiceChoice[]): GoogleService[] {
  const services = new Set<GoogleService>([
    'contacts',
    ...googleChoices(choices).flatMap((choice) => GOOGLE_CHOICE_SERVICES[choice])
  ])
  return GOOGLE_SERVICES.filter((service) => services.has(service))
}

export function googleAccountServiceChoices(account: {
  services: readonly { service: string }[]
  choices?: readonly GoogleServiceChoice[]
}): GoogleServiceChoice[] {
  const present = new Set(account.services.map((entry) => entry.service))
  const choices: GoogleServiceChoice[] = GOOGLE_DEFAULT_CHOICES.filter((choice) =>
    GOOGLE_CHOICE_SERVICES[choice].some((service) => present.has(service))
  )
  return googleChoices(
    choices.map((choice) =>
      choice === 'gmail' && account.choices?.includes('gmail-readonly') ? 'gmail-readonly' : choice
    )
  )
}

export function googleChoicesInState(
  choices: readonly GoogleServiceChoice[],
  account: {
    services: readonly { service: string; state: string }[]
    choices?: readonly GoogleServiceChoice[]
  },
  state: string
): GoogleServiceChoice[] {
  const accountChoices = googleAccountServiceChoices(account)
  return choices.filter((choice) =>
    GOOGLE_CHOICE_SERVICES[choice].some((service) =>
      account.services.some(
        (entry) =>
          entry.service === service &&
          (entry.state === state ||
            (state === 'needs-permission' &&
              service === 'gmail' &&
              entry.state === 'ready' &&
              !accountChoices.includes(choice)))
      )
    )
  )
}

/** The Console page that turns one API on, in the client's project when Orca knows it. */
export function googleApiEnableUrl(service: GoogleService, projectId?: string): string {
  const url = new URL(
    `https://console.cloud.google.com/apis/library/${GOOGLE_SERVICE_INFO[service].api}`
  )
  if (projectId) {
    url.searchParams.set('project', projectId)
  }
  return url.toString()
}
