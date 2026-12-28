import type { EmulatorAddedFile } from '../../emulator/emulator-added-file'
import type { EmulatorCaptureChunk, EmulatorCaptureHandle } from '../../emulator/emulator-capture'
import type {
  EmulatorActiveSession,
  EmulatorAvailability,
  EmulatorDevice,
  EmulatorSessionInfo
} from '../../emulator/emulator-device-contracts'
import type { EmulatorSelectionRequired } from '../../emulator/emulator-opening-preferences'
import type { EmulatorTabRow } from '../../emulator/emulator-tab-contracts'

export type EmulatorRpcResults = {
  'emulator.addFile': EmulatorAddedFile
  'emulator.attach': {
    attached: boolean
    info?: EmulatorSessionInfo
    selectionRequired?: EmulatorSelectionRequired
  }
  /** Hosts before v1.4.106 know no Android. */
  'emulator.availability': EmulatorAvailability | Omit<EmulatorAvailability, 'android'>
  'emulator.closeTab': { closedTabs: string[] }
  'emulator.keyboard': { hardwareKeyboard: boolean | null }
  /** Hosts before v1.4.254 pass on serve-sim's own list. */
  'emulator.list': { sessions: EmulatorActiveSession[] } | { running: boolean }
  'emulator.listDevices': EmulatorDevice[]
  'emulator.listTabs': { tabs: EmulatorTabRow[] }
  'emulator.readCapture': EmulatorCaptureChunk
  'emulator.repairInput': { reconnect: boolean }
  'emulator.screenshot': EmulatorCaptureHandle
  'emulator.shutdown': { ok: true; deviceUdid?: string; closedTabs?: string[] }
  'emulator.syncKeyboardLayout': { physicalKeys: boolean }
}
