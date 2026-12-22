import { agyProfileRoutingEnabled } from './agy-shell-function'

const desktopAgyKey =
  /^(?:ORCA_AGY_.*|AGY_TOKEN|AGY_CLI_TOKEN_SEEDED|AGY_ADC_AUTH|AGY_ACCOUNT|AGY_LLM_GATEWAY_.*|AGY_CLI_FORCE_FILE_TOKEN_STORAGE|AGY_UNIFIED_LOGIN|GEMINI_(?:HOME|DIR|API_KEY)|ANTIGRAVITY_(?:GEMINI_DIR|APP_DATA_DIR|CONFIG_REL_DIR)|JETSKI_(?:APP_DATA_DIR|OAUTH_TOKEN)|GOOGLE_(?:API_KEY|OAUTH_ACCESS_TOKEN|APPLICATION_CREDENTIALS))$/i

export function stripAgyHostEnvironment(env: NodeJS.ProcessEnv, guest?: NodeJS.ProcessEnv) {
  if (!agyProfileRoutingEnabled()) {
    return []
  }
  for (const key of Object.keys(env)) {
    if (desktopAgyKey.test(key)) {
      delete env[key]
    } else if (key.toUpperCase() === 'WSLENV' && env[key]) {
      env[key] = env[key]
        .split(':')
        .filter((entry) => !desktopAgyKey.test(entry.split('/')[0]))
        .join(':')
    }
  }
  const restored: string[] = []
  for (const [key, value] of Object.entries(guest ?? {})) {
    if (value !== undefined && desktopAgyKey.test(key) && !/^ORCA_AGY_/i.test(key)) {
      env[key] = value
      restored.push(key)
    }
  }
  return restored
}
