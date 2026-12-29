import type {
  OrcaAccountServerStatus,
  OrcaAccountSignInStatus
} from '../../orca-account-server-sign-in'

export type OrcaAccountRpcResults = {
  'orcaAccount.selectOrg': OrcaAccountServerStatus
  'orcaAccount.signIn.cancel': OrcaAccountSignInStatus
  'orcaAccount.signIn.start': OrcaAccountSignInStatus
  'orcaAccount.signIn.wait': OrcaAccountSignInStatus
  'orcaAccount.signOut': OrcaAccountServerStatus
  'orcaAccount.status': OrcaAccountServerStatus
}
