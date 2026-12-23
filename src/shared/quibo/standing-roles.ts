export const STANDING_ROLES = ['lead', 'architect', 'security'] as const
export type QuiboStandingRole = (typeof STANDING_ROLES)[number]
