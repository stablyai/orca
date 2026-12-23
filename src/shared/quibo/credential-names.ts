/** Kept the same as `src/packages/quibo-engine/src/broker/credential-names.ts`. */
const CREDENTIAL_NAME = /(?:_TOKEN|_KEY|_SECRET)$|PASSWORD/i

export const isCredentialName = (name: string): boolean => CREDENTIAL_NAME.test(name)
