import type { ConnectorCloudStatus } from './connector-cloud-status'

/** A sign-in Orca Cloud refuses is still signed in on the server, where only --switch starts again. */
export function serverSignInCommand(status: ConnectorCloudStatus | null | undefined): string {
  return status === 'needs-sign-in' ? 'orca auth login --switch' : 'orca auth login'
}

/** A paired web window names its server and how to sign that server in. */
export function pairedWebServerSignInLine(host: string, command: string): string {
  return `On ${host}, run \`${command}\`.`
}

/** The connectors notice when that server is signed out. */
export function pairedWebSignedOutNotice(host: string): string {
  return `${host} is signed out of Orca. ${pairedWebServerSignInLine(host, serverSignInCommand('signed-out'))}`
}
