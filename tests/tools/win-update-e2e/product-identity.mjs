import { readFileSync } from 'node:fs'

const identity = JSON.parse(
  readFileSync(
    new URL('../../../src/shared/app-lifecycle/identity/product-identity.json', import.meta.url),
    'utf8'
  )
)

export const PRODUCT_NAME = identity.productName
export const EXE_NAME = `${PRODUCT_NAME}.exe`
export const UNINSTALLER_NAME = `Uninstall ${PRODUCT_NAME}.exe`
