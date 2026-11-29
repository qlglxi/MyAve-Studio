/**
 * 加密端口 · Electron safeStorage 适配（P2-T10/T11 的底座）
 *
 * 分层要求：`src/main/data/secrets.ts` 是**纯数据层**，不许 import electron ——
 * 所以它只认一个 `EncryptionPort` 接口，真正的加解密由本文件提供（本文件是壳层件，
 * 全项目里**只有它** import electron 的 safeStorage）。
 *
 * 平台事实（免得以后误判）：
 *   - Windows 上 safeStorage 底层是 **DPAPI**，密文绑定"当前 Windows 用户 + 本机"；
 *     换用户 / 换机器 / 重装系统都解不开 —— 这是有意为之，密钥不跟着移动盘跑。
 *   - 它与 `db/secrets.py` 的 DPAPI 信封**格式不兼容**（那份额外熵是我们自己加的），
 *     所以 secrets.ts 把 Python 那份文件判为 LEGACY_FORMAT 并拒绝覆盖。
 *   - safeStorage 必须在 app ready 之后才可用；启动早期调用会返回 false。
 */
import { safeStorage } from 'electron'
import type { EncryptionPort } from '@main/data/secrets'

/** 用 Electron 自带的 safeStorage 实现数据层要的加密端口 */
export function createSafeStoragePort(): EncryptionPort {
  return {
    isEncryptionAvailable(): boolean {
      try {
        return safeStorage.isEncryptionAvailable()
      } catch {
        // 不是 Windows / 后端没起来 → 当作不可用；调用方会给明确提示，不静默降级成明文
        return false
      }
    },
    encryptString(plaintext: string): Buffer {
      return safeStorage.encryptString(plaintext)
    },
    decryptString(ciphertext: Buffer): string {
      return safeStorage.decryptString(ciphertext)
    }
  }
}

/**
 * 现成的单例端口（网关与设置页直接用这个）。
 * 三个方法都是**调用时**才去问 safeStorage 的，所以模块被提前 import 也不会出错；
 * safeStorage 要等 app ready 才可用这件事，由调用方先查 isEncryptionAvailable() 兜住。
 */
export const electronEncryption: EncryptionPort = createSafeStoragePort()
