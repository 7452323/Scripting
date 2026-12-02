/**
 * spade：红果把播放地址和内容密钥各套了一层自定义编码。
 *
 *  - **地址**（`video_list[].main_url`）：base64 → `[0]=0xa8` 头 + AES-128-CBC 密文，
 *    密钥由接口返回的 `key_seed` 经**两轮 SHA-512** 派生，解出来才是真正的 MP4 URL。
 *  - **内容密钥**（`spade_a`）：自定义 base64 + 逐字节混淆 → 16 字节 CENC 密钥，
 *    文件本体是 CENC-AES-CTR 加密的，必须靠它解密（见 `cenc.ts` / `media-server.ts`）。
 *
 * 为什么单独一个文件：以前 `fetchStreams` 只认「以 http 开头的地址」，
 * 于是播放接口真返回了地址也会被当成「没有可播放的地址」—— 这就是长期 360p 的直接原因。
 */
import { base64Bytes, contentKey } from "./cenc"
import { aesCbcDecrypt } from "./aes"
import { sha512 } from "./sign-strong"

const SPADE_CONSTANTS = "4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58"

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let size = 0
  for (const part of parts) size += part.length
  const out = new Uint8Array(size)
  let at = 0
  for (const part of parts) { out.set(part, at); at += part.length }
  return out
}

function hexBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length >>> 1)
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(text.substr(i * 2, 2), 16)
  return out
}

function textOf(bytes: Uint8Array): string {
  let out = ""
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i])
  return out
}

/** 这条 `main_url` 到底是不是 spade 密文（明文地址就直接用）。 */
export function isSpadeUrl(value: string): boolean {
  const text = value.trim()
  if (!text || text.startsWith("http")) return false
  try {
    const raw = base64Bytes(text)
    return raw.length >= 5 && raw[0] === 0xa8 && raw[2] === 0x01 && raw[3] === 0x00
  } catch {
    return false
  }
}

/** spade 密文地址 + `key_seed` → 明文播放地址。失败返回空串（调用方会退回未解密的地址）。 */
export function decryptSpadeUrl(value: string, keySeed: string): string {
  const encoded = value.trim()
  if (!encoded) return ""
  let seed: Uint8Array
  try { seed = keySeed ? base64Bytes(keySeed) : new Uint8Array(0) } catch { seed = new Uint8Array(0) }
  if (!seed.length) return ""
  const raw = base64Bytes(encoded)
  if (raw.length < 5) return ""
  if (raw[0] !== 0xa8 || raw[2] !== 0x01 || raw[3] !== 0x00) return ""
  const cipherLength = Math.floor((raw.length - 4) / 16) * 16
  if (!cipherLength) return ""
  const first = sha512(seed)
  const second = sha512(concatBytes([first, hexBytes(SPADE_CONSTANTS)]))
  const key = second.subarray(0, 16)
  const iv = second.subarray(16, 32)
  const plain = aesCbcDecrypt(key, iv, raw.subarray(4, 4 + cipherLength))
  if (!plain.length) return ""
  let end = plain.length
  const padding = plain[end - 1]
  if (padding >= 1 && padding <= 16 && padding <= end) end -= padding
  while (end > 0 && plain[end - 1] === 0) end--
  // URL 是纯 ASCII，逐字节转字符即可（不要用 UTF-8 解码，否则 `%`/`?` 之外的字节可能被改写）
  return textOf(plain.subarray(0, end))
}

export { contentKey }
