import type {
  ModalConnectResult,
  ModalConnectionStatus,
  ModalContainerListResult
} from '../../modal/modal-connection'

export type ModalRpcResults = {
  'modal.connect': ModalConnectResult
  'modal.disconnect': { ok: true }
  'modal.status': ModalConnectionStatus
  'modal.containers.list': ModalContainerListResult
}
