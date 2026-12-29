import type {
  AutomaticWorkResumeResult,
  AutomaticWorkStatus
} from '../../terminal/pty/admission/spawn-admission-contract'

export type AutomaticWorkRpcResults = {
  'runtime.automaticWork.resume': {
    automaticWork: AutomaticWorkResumeResult | null
    terminalHostPredatesResume?: true
  }
  'runtime.automaticWork.status': { automaticWork: AutomaticWorkStatus | null }
}
