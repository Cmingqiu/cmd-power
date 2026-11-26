import { safeStorage } from 'electron'
import type { SecretCipher } from './store/hosts'

/**
 * 生产用的凭据加密：走操作系统密钥库（Windows 为 DPAPI）。
 * 系统不可用时拒绝保存，绝不降级为明文。
 */
export function createSafeStorageCipher(): SecretCipher {
  return {
    encrypt: (plain) => {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error('系统密钥库不可用，拒绝保存凭据')
      }
      return safeStorage.encryptString(plain).toString('base64')
    },
    decrypt: (cipherText) => {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error('系统密钥库不可用，无法读取凭据')
      }
      return safeStorage.decryptString(Buffer.from(cipherText, 'base64'))
    },
  }
}
