/**
 * 黄豆短剧（tideember.cc）—— 从参考实现 `provider_huangdou.go` 反向移植。
 *
 *   key   = HMAC-SHA256(platformKey, hex(requestId 去掉横线))[:16]
 *   body  = iv(16) ‖ AES-128-CBC(gzip(JSON{token:"", deviceId, data}))
 *   sign  = hex(SHA256("Dart|sessionId|requestId|ts|path")) + "-" + ts
 *   POST  {host}/api{path}
 *   响应：明文 JSON；否则 AES-CBC 解密（同 key/iv），必要时再 gunzip。
 */
import { fetch } from "scripting"
import { gzipStore } from "./client"
import { aesCbcEncrypt, aesCbcDecrypt } from "./aes"
import { bytesToHex, dataOf, hexToBytes } from "./cenc"
import { gunzipBytes } from "./inflate"
import { withDeadline } from "./net"

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"
export const HUANGDOU_HOST = "https://xqjurgek.top"
const PLATFORM_KEY = "7961beb44246e3012ce228d6b5ced05a"
const VERSION = "2.0.0"
const DEVICE_TYPE = "web"
const ID_KEY = "hongguo_huangdou_identity_v1"

type Identity = { deviceId: string; sessionId: string }

/**
 * ⚠️ 身份格式是硬约束（参考实现 `newHuangdouAPIClient`）：
 *    deviceId = sessionId = **32 个十六进制字符**（16 字节随机数，无横线）。
 *    以前用两个带横线的 UUID → 服务端一律回 `errorCode 2001 请求数据错误`。
 */
function identity(): Identity {
  const saved = Storage.get<Identity>(ID_KEY)
  if (saved?.deviceId && /^[0-9a-f]{32}$/.test(saved.deviceId) && saved.sessionId === saved.deviceId) return saved
  const id = randomHex(16)
  const created = { deviceId: id, sessionId: id }
  Storage.set(ID_KEY, created)
  return created
}

/** 32 位十六进制（16 字节随机数）。 */
function randomHex(bytes: number): string {
  const chars = "0123456789abcdef"
  let out = ""
  for (let at = 0; at < bytes * 2; at++) out += chars[Math.floor(Math.random() * 16)]
  return out
}

/** `uuidLike()`：32 位 hex → 8-4-4-4-12（**不加版本位**，保持与参考实现一致的格式）。 */
function uuidLike(): string {
  const raw = randomHex(16)
  return `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20)}`
}

/** 响应在 AES 之后可能套了一层 gzip（Go 用 gzip.NewReader）；自带 inflate 解压。 */
function gunzip(bytes: Uint8Array): Uint8Array {
  return gunzipBytes(bytes)
}

function bytesToText(bytes: Uint8Array): string {
  // ⚠️ 先用 Latin-1 逐个字节转字符：这样 JSON 结构（引号/括号/ASCII）一定解析得对；
  //    中文会在显示前用 `utf8Fix()` 还原（见下）。
  let latin = ""
  for (let at = 0; at < bytes.length; at++) latin += String.fromCharCode(bytes[at])
  return latin
}

/** 把「按 Latin-1 读进来的 UTF-8 字符串」还原成正确中文。 */
export function utf8Fix(value: string): string {
  if (!value) return value
  const bytes = new Uint8Array(value.length)
  for (let at = 0; at < value.length; at++) bytes[at] = value.charCodeAt(at) & 0xff
  let out = ""
  for (let at = 0; at < bytes.length;) {
    const first = bytes[at++]
    if (first < 0x80) { out += String.fromCharCode(first); continue }
    let extra = 0, code = 0
    if ((first & 0xe0) === 0xc0) { extra = 1; code = first & 0x1f }
    else if ((first & 0xf0) === 0xe0) { extra = 2; code = first & 0x0f }
    else if ((first & 0xf8) === 0xf0) { extra = 3; code = first & 0x07 }
    else { out += "?"; continue }
    for (let k = 0; k < extra && at < bytes.length; k++) code = (code << 6) | (bytes[at++] & 0x3f)
    out += String.fromCodePoint(code)
  }
  return out
}

function utf8Bytes(value: string): Uint8Array {
  const data = Data.fromString(value)
  if (!data) throw new Error("UTF-8 编码失败")
  return new Uint8Array(data.toArrayBuffer())
}

/** 一次加密调用，返回接口 JSON 原文。 */
async function huangdouCallOnce(path: string, data: Record<string, unknown>): Promise<any> {
  let lastError: unknown = new Error("黄豆请求失败")
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await huangdouOnce(path, data)
    } catch (error) {
      lastError = error
      // 偶发返回乱码包 → 换一对身份/rid 重试（不复用同一把密钥）
      Storage.remove(ID_KEY)
      await new Promise<void>(resolve => { setTimeout(() => resolve(), 200) })
    }
  }
  throw lastError
}

async function huangdouOnce(path: string, data: Record<string, unknown>): Promise<any> {
  const who = identity()
  const rid = uuidLike()
  const mac = Crypto.hmacSHA256(dataOf(hexToBytes(rid.replace(/-/g, ""))), Data.fromString(PLATFORM_KEY)!)
  if (!mac) throw new Error("黄豆密钥派生失败")
  const key = new Uint8Array(mac.toArrayBuffer()) // ⚠️ 完整 32 字节：服务端用的是 AES-256
  const iv = new Uint8Array(16)
  for (let at = 0; at < 16; at++) iv[at] = Math.floor(Math.random() * 256)
  const plain = utf8Bytes(JSON.stringify({ token: "", deviceId: who.deviceId, data }))
  const cipher = aesCbcEncrypt(key, iv, gzipStore(plain))
  const body = new Uint8Array(iv.length + cipher.length)
  body.set(iv, 0)
  body.set(cipher, iv.length)

  const timestamp = String(Math.floor(Date.now() / 1000))
  const signRaw = `Dart|${who.sessionId}|${rid}|${timestamp}|${path}`
  const digest = Crypto.sha256(Data.fromString(signRaw)!)
  if (!digest) throw new Error("黄豆签名失败")
  const sign = bytesToHex(new Uint8Array(digest.toArrayBuffer())) + "-" + timestamp

  const response = await withDeadline(fetch(`${HUANGDOU_HOST}/api${path}`, {
    method: "POST",
    headers: {
      "user-agent": UA,
      accept: "*/*",
      origin: HUANGDOU_HOST,
      referer: `${HUANGDOU_HOST}/home`,
      "content-type": "application/octet-stream",
      version: VERSION,
      deviceType: DEVICE_TYPE,
      requestId: rid,
      sessionId: who.sessionId,
      time: timestamp,
      sign,
    },
    body: dataOf(body),
  }), 12000, "黄豆接口")
  if (!response.ok) throw new Error(`黄豆接口返回 ${response.status}`)
  const raw = new Uint8Array((await withDeadline(response.data(), 12000, "黄豆接口读取")).toArrayBuffer())
  try { return JSON.parse(bytesToText(raw)) } catch { /* 继续解密 */ }
  if (raw.length < 32) throw new Error("黄豆响应过短")
  let payload = aesCbcDecrypt(key, raw.slice(0, 16), raw.slice(16))
  if (payload[0] === 0x1f && payload[1] === 0x8b) payload = gunzip(payload)
  return JSON.parse(bytesToText(payload))
}

/**
 * 对外入口：黄豆的加解密是「每个请求一把密钥」，偶尔会碰到一次响应串味
 * （实测搜索时出现整包解出来是乱码 → `JSON Parse error: Unrecognized token`）。
 * 这种情况重发一次就好，所以这里包一层重试；确定性的错误（404 / 参数）不重试。
 */
export async function huangdouCall(path: string, data: Record<string, unknown>): Promise<any> {
  let lastError: Error = new Error("黄豆接口请求失败")
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await huangdouCallOnce(path, data)
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
      const retriable = /解析|解码|JSON|过短|解除|响应/.test(lastError.message)
      if (!retriable) throw lastError
      await new Promise<void>(resolve => { setTimeout(() => resolve(), 300) })
    }
  }
  throw lastError
}
