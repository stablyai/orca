/**
 * Kairo has no authorized upstream app-owned feedback, promotional content, or
 * plugin reporting service. Keep these paths fail-closed; never derive
 * availability from settings, saved credentials, or environment.
 */
export const APPLICATION_FEEDBACK_CONFIGURED = false
export const APPLICATION_PROMOTIONAL_CONTENT_CONFIGURED = false
export const APPLICATION_STAR_CAMPAIGN_CONFIGURED = false
export const AGENT_CLI_REMOTE_REQUIREMENTS_CONFIGURED = false
export const PLUGIN_INSTALL_STATS_CONFIGURED = false
export const PLUGIN_INSTALL_REPORTING_CONFIGURED = false
