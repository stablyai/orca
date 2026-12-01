import type { CopilotAccountStatus, ProviderRateLimits } from './rate-limit-types'

/** The settings row and the status bar chip use this sentence for the same unconfirmed state. */
export const COPILOT_UNCONFIRMED_TEXT = 'Copilot account and remaining AI credits are unconfirmed.'

const COPILOT_UNCONFIRMED_I18N_KEY = 'auto.components.settings.CopilotAccountsSection.unconfirmed'

export function copilotUnconfirmedLabel(
  translate: (key: string, fallback: string) => string
): string {
  return translate(COPILOT_UNCONFIRMED_I18N_KEY, COPILOT_UNCONFIRMED_TEXT)
}

/** Not signed out. The CLI login was not read, because config.json can hold a token. */
export function copilotUnconfirmedAccount(): CopilotAccountStatus {
  return {
    signedIn: false,
    login: null,
    planType: null,
    error: null,
    configRead: 'unconfirmed'
  }
}

/** A visible reading with no allowance and no login. Previous credits are not attached. */
export function copilotUnconfirmedUsage(updatedAt: number): ProviderRateLimits {
  return {
    provider: 'copilot',
    session: null,
    weekly: null,
    updatedAt,
    error: null,
    status: 'ok',
    usageMetadata: {
      source: 'cli',
      attemptedSources: ['cli'],
      copilotUnconfirmed: true
    }
  }
}
