export type OrcaCloudSignInProgress = {
  link: string | null
  provider?: 'kt-identity'
  userCode?: string
  expiresAt?: number
}
