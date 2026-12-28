import type { GoogleClientView } from '../google/google-client-config'
import type { GoogleSignInStatus, GoogleStatusView } from '../google/google-connect-types'

export type GoogleRpcResults = {
  'google.client.export': { file: string }
  'google.client.import': { client: GoogleClientView }
  'google.finishSignIn': GoogleSignInStatus
  'google.signIn.start': GoogleSignInStatus
  'google.signIn.wait': GoogleSignInStatus
  'google.status': GoogleStatusView
}
