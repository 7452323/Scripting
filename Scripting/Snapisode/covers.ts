/**
 * 封面地址的统一出口 + **加密封面的解密**。
 *
 * 背景：野果（`pic.sugfew.cn`）和黄果（`pic.drleao.cn`）的图床把图片整份加密了
 * （`Content-Type: binary/octet-stream`，文件里连 `IEND`/`JFIF` 都没有）。
 * 密钥就明写在站点自己的 `crypto-image-protocol.js` 里：
 *
 *   window.CryptoImageProtocol = { decryptKey: "f5d965df75336270",
 *                                  decryptIV:  "97b60394abc2fbe1" }   // AES-128-CBC
 *
 * ⚠️ 走过的弯路：一开始把解密放在本地 HTTP 服务里，靠 `<Image imageUrl="http://127.0.0.1:…">` 显示。
 *    结果在 App 里**不显示**（warmUp 抛错被 catch 吞掉 → 地址是空串；就算起来了也不确定
 *    `<Image>` 认不认回环 http）。现在改成**解密后落成文件，用 `Image filePath`** ——
 *    本地文件读取没有网络/ATS/时序问题，第二次直接命中磁盘。
 */
import { aesCbcDecrypt } from "./aes"
import { cacheDir } from "./cache"
import { dataOf } from "./cenc"
import { fetch } from "scripting"

/** 站点 `crypto-image-protocol.js` 里的那一对（ASCII，各 16 字节）。 */
const IMAGE_KEY = "f5d965df75336270"
const IMAGE_IV = "97b60394abc2fbe1"

/** 需要解密的图床。 */
/**
 * 需要解密的图床。
 * ⚠️ 域名会变（2026-10-30 实测：野果从 `pic.sugfew.cn` 换成了 `pic.nihmcl.cn`）——
 * 所以判断不能只靠这张表：站源在映射时用 `Drama.coverEncrypted` 显式标记，
 * 这张表只是兵底（旧记录 / 站源忘了标记时）。
 */
const ENCRYPTED_IMAGE_HOSTS = ["pic.drleao.cn", "pic.sugfew.cn", "pic.nihmcl.cn"]

const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"

/** 部分图床有防盗链，本地代理下载时补上 Referer。 */
function refererFor(host: string): string {
  if (host === "doubanio.com" || host.endsWith(".doubanio.com")) return "https://movie.douban.com/"
  if (host.endsWith("douban.com")) return "https://movie.douban.com/"
  return ""
}

function ascii(text: string): Uint8Array {
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff
  return out
}

const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
function fromBase64(text: string): Uint8Array {
  const clean = text.replace(/[^A-Za-z0-9+/]/g, "")
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4))
  let buffer = 0
  let bits = 0
  let at = 0
  for (let i = 0; i < clean.length; i++) {
    const value = B64_CHARS.indexOf(clean[i])
    if (value < 0) continue
    buffer = (buffer << 6) | value
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[at++] = (buffer >> bits) & 0xff
    }
  }
  return out.subarray(0, at)
}

function hostOf(url: string): string {
  try { return new URL(url, "https://placeholder.invalid/").hostname.toLowerCase() } catch { return "" }
}

/** 数据层用：只做规范化（协议相对、`&amp;`、转义斜杠），不动地址本身。 */
export function displayableCover(raw: unknown): string {
  let text = String(raw ?? "").trim().replace(/\\\//g, "/").replace(/&amp;/g, "&")
  if (!text) return ""
  if (text.startsWith("//")) text = "https:" + text
  return text
}

export function isEncryptedCover(url: string): boolean {
  const host = hostOf(url)
  if (!host) return false
  return ENCRYPTED_IMAGE_HOSTS.some(item => host === item || host.endsWith("." + item))
}

// ---------------------------------------------------------------- 本地文件缓存

function imageDir(): string {
  return `${cacheDir()}/img`
}

function ensureImageDir(): void {
  const dir = imageDir()
  try { if (!FileManager.existsSync(dir)) FileManager.createDirectorySync(dir, true) } catch { /* ignore */ }
}

function digestOf(url: string): string {
  const data = Data.fromString(url)
  if (!data) return "anon"
  const md5 = Crypto.md5(data)
  return md5 ? md5.toHexString() : "anon"
}

function fileFor(url: string): string {
  return `${imageDir()}/${digestOf(url)}`
}

/** 同步：这张封面**已经解好落盘了**就返回本地路径，否则空串。 */
export function cachedCoverFile(raw: string, encrypted = false, proxy = false): string {
  const url = displayableCover(raw)
  if (!url || !(encrypted || proxy || isEncryptedCover(url))) return ""
  const path = fileFor(url)
  try { return FileManager.existsSync(path) ? path : "" } catch { return "" }
}

// ---------------------------------------------------------------- 解密

/** 已经明文（部分 CDN 只对个别文件加密）就直接用。 */
export function sniffImageType(bytes: Uint8Array): string {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg"
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png"
  if (bytes.length > 12 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return "image/gif"
  if (bytes.length > 12 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp"
  return ""
}

/** 取回的文件 → 可直接显示的明文字节 + MIME。 */
/**
 * 取回的文件 → 可直接显示的明文字节 + MIME。
 * 顺序与小果的 streamProxy 对齐：明文 → XOR-18 的 data:image base64 文本 → AES-128-CBC → XOR 固定串。
 */
export function decodeImageBytes(input: Uint8Array): { bytes: Uint8Array; type: string } {
  const direct = sniffImageType(input)
  if (direct) return { bytes: input, type: direct }

  // 1) 整份 XOR 18，解出来是 `data:image/...;base64,xxx` 文本（beabox / heitao 这类 .txt 封面）
  if (input.length >= 16) {
    const magic = ascii("data:")
    let matches = true
    for (let i = 0; i < magic.length; i++) {
      if ((input[i] ^ 18) !== magic[i]) { matches = false; break }
    }
    if (matches) {
      const copy = new Uint8Array(input)
      const limit = Math.min(4096, copy.length)
      for (let i = 0; i < limit; i++) copy[i] ^= 18
      let text = ""
      for (let i = 0; i < copy.length; i++) text += String.fromCharCode(copy[i])
      const comma = text.indexOf(",")
      if (comma > 0) {
        const header = text.slice(0, comma).toLowerCase()
        if (header.startsWith("data:image/") && header.endsWith(";base64")) {
          const bytes = fromBase64(text.slice(comma + 1))
          const type = sniffImageType(bytes)
          if (type) return { bytes, type }
        }
      }
    }
  }

  // 2) AES-128-CBC（允许 `Salted__` 16 字节头）
  let encrypted = input
  if (encrypted.length > 16 && encrypted[0] === 0x53 && encrypted[1] === 0x61 && encrypted[2] === 0x6c && encrypted[3] === 0x74) {
    encrypted = encrypted.subarray(16)
  }
  if (encrypted.length && encrypted.length % 16 === 0) {
    try {
      const plain = aesCbcDecrypt(ascii(IMAGE_KEY), ascii(IMAGE_IV), encrypted)
      const padding = plain[plain.length - 1]
      const end = padding >= 1 && padding <= 16 && padding <= plain.length ? plain.length - padding : plain.length
      const bytes = plain.subarray(0, end)
      const type = sniffImageType(bytes)
      if (type) return { bytes, type }
    } catch { /* 试下一种 */ }
  }

  // 3) XOR 固定串（前 100 字节）
  if (input.length >= 12) {
    const key = ascii("2019ysapp7527")
    const copy = new Uint8Array(input)
    const limit = Math.min(100, copy.length)
    for (let i = 0; i < limit; i++) copy[i] ^= key[i % key.length]
    const type = sniffImageType(copy)
    if (type) return { bytes: copy, type }
  }

  throw new Error("封面解密后不是图片")
}

/** 同一张图并发请求只解一次。 */
const pending = new Map<string, Promise<string>>()

/**
 * 解密队列（**串行**）。
 *
 * ⚠️ `aesCbcDecrypt` 是同步 CPU：260 KB ≈ 0.35 s、837 KB ≈ 1.4 s。
 * 一屏 20 张如果同时开解，主线程会连着卡十几秒。所以这里排队、一次一张，
 * 并且每张之间 `await` 一下让出事件循环，界面才有机会重绘。
 */
let queue: Promise<void> = Promise.resolve()

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task)
  queue = run.then(() => { /* 链上下一个 */ }, () => { /* 失败也继续 */ })
  return run
}

function yieldToUI(): Promise<void> {
  return new Promise<void>(resolve => { setTimeout(() => resolve(), 0) })
}

/**
 * 把一张加密封面解好并落盘，返回文件路径（失败返回空串）。
 * 普通 http 封面直接返回空串（不需要本地文件）。
 */
export function ensureCoverFile(raw: string, encrypted = false, proxy = false): Promise<string> {
  const url = displayableCover(raw)
  if (!url || !(encrypted || proxy || isEncryptedCover(url))) return Promise.resolve("")
  const hit = cachedCoverFile(url, encrypted, proxy)
  if (hit) return Promise.resolve(hit)
  const running = pending.get(url)
  if (running) return running
  const task = enqueue(async () => {
    try {
      const headers: Record<string, string> = { "user-agent": UA }
      const referer = refererFor(hostOf(url))
      if (referer) headers.referer = referer
      const response = await fetch(url, { headers })
      if (!response.ok) return ""
      const raw = new Uint8Array(await response.arrayBuffer())
      // 真正的 CPU 在这里：解密前先让出一次，让上一张的渲染先画出去
      await yieldToUI()
      const decoded = decodeImageBytes(raw)
      ensureImageDir()
      const path = fileFor(url)
      FileManager.writeAsDataSync(path, dataOf(decoded.bytes))
      return FileManager.existsSync(path) ? path : ""
    } catch {
      return ""
    } finally {
      pending.delete(url)
    }
  })
  pending.set(url, task)
  return task
}
