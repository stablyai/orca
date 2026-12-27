/** Shared notebook IPC channel lists owned by the desktop backend. */

export const NOTEBOOK_IPC_CHANNELS = [
  'notebook:listPythonEnvironments',
  'notebook:describePython',
  'notebook:startKernel',
  'notebook:installIpykernel',
  'notebook:createVenv',
  'notebook:execute',
  'notebook:interrupt',
  'notebook:shutdownKernel'
] as const

/** Sender-targeted notebook push channels emitted by backend-owned kernels. */
export const BACKEND_NOTEBOOK_HOST_SEND_CHANNELS = ['notebook:kernelFrame'] as const
