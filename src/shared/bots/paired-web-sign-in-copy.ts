/** A paired web window names its server and how to sign that server in. */
export function pairedWebServerSignInLine(host: string): string {
  return `On ${host}, run \`orca auth login\`.`
}

/** The connectors notice when that server is signed out. */
export function pairedWebSignedOutNotice(host: string): string {
  return `${host} is signed out of Orca. ${pairedWebServerSignInLine(host)}`
}
