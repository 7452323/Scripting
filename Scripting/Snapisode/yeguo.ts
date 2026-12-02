/**
 * 野果短剧（`peyiammo.cc` / `fzchosdi.cc` 这族站点）。
 *
 * 站点是个 Nuxt SPA，接口全加密，协议来自参考实现 `zhoufuweigg/guoapp`
 * 的 `provider_yeguo*.go`，逐条对过：
 *
 *   1. 中转页 `ygdj7.com` 里一段 `Base64.decode("…")` 藏着**入口页 HTML**，
 *      里面用 `words = "abandon,ability,…"` + `".peyiammo.cc"` 拼出真实站点域名；
 *   2. 真实站点首页引一个 `/_nuxt/*.js` 入口，入口再 import 一个只有 300 多字节的小模块，
 *      里面写着 `version:"v0" mode:"CBC" padding:"Pkcs7" key/iv/sign_key`；
 *   3. 接口：`POST https://analyze.buxefaex.cc/api/…`（表单编码）+
 *      公共参数 `bundleId/version/oauth_type/language/via/oauth_id/trace_id/token`；
 *      响应 `{sign, data:"<base64>"}`，`data` 用上面的 key/iv 做 **AES-CBC + PKCS7** 解密。
 *
 * 所有请求都要带 `Origin`/`Referer` 指向真实站点，否则会被当成盗链。
 */
import { fetch } from "scripting"
import { aesCbcDecrypt } from "./aes"
import { displayableCover } from "./covers"
import { withDeadline } from "./net"
import type { Drama, DramaDetail, Episode, StreamOption } from "./client"

const TRANSIT_URL = "https://ygdj7.com"
/** 接口网关：站点 JS 里写的就是 `https://www.yeguodj.com/api.php`，路由再拼在后面。 */
const DEFAULT_API_BASE = "https://www.yeguodj.com/api.php"
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
const ACCESS_KEY = "yeguo_access_v1"
const ACCESS_TTL = 6 * 60 * 60 * 1000

type Access = {
  site: string
  base: string
  key: number[]
  iv: number[]
  signKey: number[]
  identifier: string
  at: number
}

// ---------------------------------------------------------------- 基础工具

function utf8Bytes(text: string): Uint8Array {
  const data = Data.fromString(text)
  if (!data) throw new Error("文本编码失败")
  return new Uint8Array(data.toArrayBuffer())
}

function bytesOf(encoded: string): Uint8Array {
  const data = Data.fromBase64String(encoded.trim())
  if (!data) throw new Error("base64 解码失败")
  return new Uint8Array(data.toArrayBuffer())
}

function textOf(bytes: Uint8Array): string {
  let out = ""
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i])
  return out
}

function hexOf(bytes: Uint8Array): string {
  let out = ""
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0")
  return out
}

/** 接口明文是 UTF-8：`String.fromCharCode` 只能处理 ASCII，中文会变成 `æ¯å`。 */
function decodeUtf8(bytes: Uint8Array): string {
  let out = ""
  let at = 0
  while (at < bytes.length) {
    const byte = bytes[at++]
    if (byte < 0x80) { out += String.fromCharCode(byte); continue }
    if (byte >= 0xc0 && byte < 0xe0) {
      out += String.fromCharCode(((byte & 0x1f) << 6) | (bytes[at++] & 0x3f))
      continue
    }
    if (byte >= 0xe0 && byte < 0xf0) {
      out += String.fromCharCode(((byte & 0x0f) << 12) | ((bytes[at++] & 0x3f) << 6) | (bytes[at++] & 0x3f))
      continue
    }
    if (byte >= 0xf0) {
      const code = ((byte & 0x07) << 18) | ((bytes[at++] & 0x3f) << 12) | ((bytes[at++] & 0x3f) << 6) | (bytes[at++] & 0x3f)
      out += String.fromCodePoint(code)
      continue
    }
    out += "\ufffd"
  }
  return out
}

/** 大整数 id 不能交给 JSON.parse（19 位会四舍五入），先加引号。 */
function parseJSON(text: string): any {
  const trimmed = text.trim()
  if (!trimmed) throw new Error("野果接口返回空响应")
  return JSON.parse(trimmed.replace(/([:\[,]\s*)(\d{16,20})(?=\s*[,}\]])/g, "$1\"$2\""))
}

function pickText(value: unknown): string {
  if (typeof value === "string") return value
  if (typeof value === "number") return String(value)
  return ""
}

function formEncode(values: Record<string, string>): string {
  const one = (item: string) => encodeURIComponent(item)
    .replace(/[!'()*]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, "+")
  return Object.keys(values).map(key => `${one(key)}=${one(values[key])}`).join("&")
}

function randomIdentifier(): string {
  let out = ""
  for (let i = 0; i < 16; i++) out += Math.floor(Math.random() * 256).toString(16).padStart(2, "0")
  return out
}

function bytesFromField(value: string): Uint8Array {
  if (!value.includes("_")) return utf8Bytes(value)
  const parts = value.split("_")
  const out = new Uint8Array(parts.length)
  for (let i = 0; i < parts.length; i++) {
    const number = Number.parseInt(parts[i], 10)
    if (!Number.isFinite(number) || number < 0 || number > 255) throw new Error("野果密钥格式异常")
    out[i] = number
  }
  return out
}

async function getText(url: string, referer?: string): Promise<string> {
  const response = await withDeadline(fetch(url, {
    headers: {
      "user-agent": UA,
      accept: "text/html,application/xhtml+xml,application/json,*/*",
      ...(referer ? { referer } : {}),
    },
  }), 12000, "野果页面")
  if (!response.ok) throw new Error(`野果页面返回 ${response.status}`)
  return await withDeadline(response.text(), 12000, "野果页面读取")
}

// ---------------------------------------------------------------- 发现（站点 + 密钥）

let cachedAccess: Access | null = null

function rememberAccess(access: Access): Access {
  cachedAccess = access
  try { Storage.set(ACCESS_KEY, access) } catch { /* 存储失败不影响本次使用 */ }
  return access
}

function readStoredAccess(): Access | null {
  if (cachedAccess && Date.now() - cachedAccess.at < ACCESS_TTL) return cachedAccess
  try {
    const saved = Storage.get<Access>(ACCESS_KEY)
    if (saved && Array.isArray(saved.key) && saved.site && Date.now() - saved.at < ACCESS_TTL) {
      cachedAccess = saved
      return saved
    }
  } catch { /* 忽略 */ }
  return null
}

/** 从中转页里解出**入口页 HTML**，再取出 words 与后缀，拼出候选域名。 */
function candidateSites(transit: string): string[] {
  const blobs = transit.match(/Base64\.decode\(\s*["']([A-Za-z0-9+/=]{128,})["']\s*\)/g) ?? []
  let text = ""
  for (const blob of blobs.slice(0, 4)) {
    const match = blob.match(/["']([A-Za-z0-9+/=]{128,})["']/)
    if (!match) continue
    try { text += decodeUtf8(bytesOf(match[1])) } catch { /* 跳过 */ }
  }
  if (!text) text = transit
  const wordsMatch = text.match(/words\s*=\s*["']([^"']+)["']\s*\.split\(\s*["'],["']\s*\)/)
  const suffixMatches = text.match(/\+\s*["']\.([a-z0-9-]+(?:\.[a-z0-9-]+)+)["']/gi) ?? []
  const suffixes = suffixMatches.map(item => {
    const hit = item.match(/\.([a-z0-9-]+(?:\.[a-z0-9-]+)+)/i)
    return hit ? hit[1].toLowerCase() : ""
  }).filter(Boolean)
  if (!wordsMatch || !suffixes.length) throw new Error("野果入口页结构已变化")
  const words = wordsMatch[1].split(",").map(item => item.trim()).filter(item => /^[a-z0-9][a-z0-9-]{0,62}$/.test(item))
  const sites: string[] = []
  for (const suffix of suffixes.slice(0, 3)) {
    for (const word of words.slice(0, 6)) sites.push(`https://${word}.${suffix}`)
  }
  return sites
}

type PublicConfig = { key: Uint8Array; iv: Uint8Array; signKey: Uint8Array }

function parsePublicConfig(script: string): PublicConfig | null {
  const fields: Record<string, string> = {}
  const re = /\b(version|mode|padding|key|iv|sign_key)\s*:\s*(?:[a-zA-Z_$][a-zA-Z0-9_$]*\(\s*)?["'`]([^"'`\\\r\n]{1,512})["'`]/g
  let match: RegExpExecArray | null
  while ((match = re.exec(script)) !== null) fields[match[1]] = match[2]
  if (fields.version !== "v0" || fields.mode !== "CBC" || fields.padding !== "Pkcs7") return null
  try {
    const key = bytesFromField(fields.key ?? "")
    const iv = bytesFromField(fields.iv ?? "")
    const signKey = bytesFromField(fields.sign_key ?? "")
    if (![16, 24, 32].includes(key.length) || iv.length !== 16 || !signKey.length || signKey.length > 128) return null
    return { key, iv, signKey }
  } catch { return null }
}

/** 从站点首页找到入口模块，再顺 import 找到带密钥的小模块。 */
async function discoverFromSite(site: string): Promise<Access> {
  const html = await getText(site + "/")
  const moduleMatch = html.match(/<script[^>]*type="module"[^>]*src="([^"]+)"/i)
  if (!moduleMatch) throw new Error("野果站点没有模块入口")
  const entry = new URL(moduleMatch[1], site + "/").toString()
  const entryBody = await getText(entry, site + "/")
  const importRe = /import\s*\{([^{};]+)\}\s*from\s*["'`]([^"'`]+)["'`]/g
  const targets: string[] = []
  let hit: RegExpExecArray | null
  while ((hit = importRe.exec(entryBody)) !== null) {
    if (hit[1].length > 2400) continue
    try { targets.push(new URL(hit[2], entry).toString()) } catch { /* 跳过 */ }
    if (targets.length >= 20) break
  }
  // 入口本身也可能是那个小模块
  targets.unshift(entry)
  let apiBase = ""
  for (const target of targets) {
    let body = ""
    try { body = target === entry ? entryBody : await getText(target, site + "/") } catch { continue }
    if (!apiBase) {
      const gateway = body.match(/https:\/\/[a-z0-9.-]+\/api\.php/i)
      if (gateway) apiBase = gateway[0]
    }
    const config = parsePublicConfig(body)
    if (!config) continue
    return {
      site,
      base: apiBase || DEFAULT_API_BASE,
      key: Array.from(config.key),
      iv: Array.from(config.iv),
      signKey: Array.from(config.signKey),
      identifier: randomIdentifier(),
      at: Date.now(),
    }
  }
  throw new Error("野果接口配置已变化，暂时无法解码")
}

async function access(): Promise<Access> {
  const stored = readStoredAccess()
  if (stored) return stored
  const transit = await getText(TRANSIT_URL + "/")
  const sites = candidateSites(transit)
  let lastError: Error = new Error("野果线路暂不可用")
  for (const site of sites) {
    try {
      const html = await getText(site + "/")
      if (!html.includes("/_nuxt/")) continue
      return rememberAccess(await discoverFromSite(site))
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
    }
  }
  throw lastError
}

// ---------------------------------------------------------------- 接口调用

function decryptPayload(access: Access, envelope: any): any {
  const encoded = envelope?.data
  if (typeof encoded !== "string") return envelope
  const cipher = bytesOf(encoded.replace(/ /g, "+"))
  if (!cipher.length || cipher.length % 16 !== 0) throw new Error("野果响应密文长度异常")
  const plain = aesCbcDecrypt(new Uint8Array(access.key), new Uint8Array(access.iv), cipher)
  const padding = plain[plain.length - 1]
  const end = padding >= 1 && padding <= 16 && padding <= plain.length ? plain.length - padding : plain.length
  return parseJSON(decodeUtf8(plain.subarray(0, end)))
}

async function call(route: string, params: Record<string, string>): Promise<any> {
  let accessInfo = await access()
  const bases = [accessInfo.base, DEFAULT_API_BASE, accessInfo.site]
  let lastError: Error = new Error("野果接口请求失败")
  for (let attempt = 0; attempt < 2; attempt++) {
    const values: Record<string, string> = {
      bundleId: "com.pwa.mater",
      version: "1.3.2",
      oauth_type: "web",
      language: "zh",
      via: "pwa",
      oauth_id: accessInfo.identifier,
      trace_id: accessInfo.identifier,
      token: "",
      ...params,
    }
    const isGet = route === "/api/home/contentOptions"
    for (const base of bases) {
      const url = isGet ? `${base}${route}?${formEncode(values)}` : `${base}${route}`
      try {
        const response = await withDeadline(fetch(url, {
          method: isGet ? "GET" : "POST",
          headers: {
            "user-agent": UA,
            accept: "application/json, text/plain, */*",
            origin: accessInfo.site,
            referer: accessInfo.site + "/",
            ...(isGet ? {} : { "content-type": "application/x-www-form-urlencoded" }),
          },
          ...(isGet ? {} : { body: Data.fromString(formEncode(values))! }),
        }), 12000, "野果接口")
        if (!response.ok) throw new Error(`野果接口返回 ${response.status}`)
        const text = await withDeadline(response.text(), 12000, "野果接口读取")
        const envelope = parseJSON(text)
        const payload = decryptPayload(accessInfo, envelope)
        if (pickText(payload?.status) === "1") {
          if (payload.data && typeof payload.data === "object") return payload.data
          throw new Error("野果返回的数据格式无效")
        }
        const message = pickText(payload?.msg)
        throw new Error(message ? `野果：${message}` : "野果请求未完成")
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error))
        // 解码失败 = 密钥过期（站点换了），清掉缓存重新发现一次
        if (lastError.message.includes("解码") || lastError.message.includes("密文")) {
          cachedAccess = null
          try { Storage.remove(ACCESS_KEY) } catch { /* 忽略 */ }
          if (attempt === 0) accessInfo = await access()
        }
      }
    }
  }
  throw lastError
}

// ---------------------------------------------------------------- 数据映射

function toDrama(row: any, rank: number): Drama | null {
  const id = pickText(row?.video_id ?? row?.id)
  const title = pickText(row?.title)
  if (!/^\d+$/.test(id) || !title) return null
  const cover = pickText(row?.cover)
  const intro = pickText(row?.description)
  let episodeCount = 0
  for (const key of ["episode_count", "episodes", "total_serial"]) {
    const value = Number(row?.[key])
    if (Number.isFinite(value) && value > 0 && value < 100000) episodeCount = Math.max(episodeCount, Math.floor(value))
  }
  const tags: string[] = []
  if (Array.isArray(row?.tags)) {
    for (const tag of row.tags) if (typeof tag === "string" && tag.trim() && tags.length < 32) tags.push(tag.trim())
  }
  return {
    id,
    title,
    cover: displayableCover(cover.startsWith("http") ? cover : cover ? new URL(cover, "https://x/").toString() : ""),
    coverEncrypted: true,
    intro,
    episodeCount,
    episodeLabel: episodeCount ? `全${episodeCount}集` : "",
    tags,
    hot: pickText(row?.play_count_text ?? row?.play_count),
    rank,
    statusTag: pickText(row?.serialize_status) === "2" ? "完结" : pickText(row?.serialize_status) === "1" ? "连载" : undefined,
  }
}

const PAGE_SIZE = 20

/** 列表在不同接口/版本里会窝在不同层（`list` / `video.list` / `data.list`），统一抽出来。 */
function rowsOf(data: any): any[] {
  if (!data || typeof data !== "object") return []
  if (Array.isArray(data.list)) return data.list
  for (const key of ["video", "videos", "items", "data", "result", "results", "search"]) {
    const value = data[key]
    if (Array.isArray(value)) return value
    if (value && typeof value === "object" && Array.isArray((value as any).list)) return (value as any).list
  }
  return []
}

export async function browse(page: number): Promise<Drama[]> {
  const data = await call("/api/theater/exploreList", { page: String(page), limit: String(PAGE_SIZE) })
  const rows = rowsOf(data)
  const out: Drama[] = []
  for (const row of rows) {
    const drama = toDrama(row, out.length)
    if (drama) out.push(drama)
  }
  return out
}

export async function search(keyword: string): Promise<Drama[]> {
  const text = keyword.trim()
  if (!text) return []
  const data = await call("/api/search/result", { keyword: text, tab: "video", page: "1", limit: String(PAGE_SIZE) })
  const rows = rowsOf(data)
  const out: Drama[] = []
  for (const row of rows) {
    const drama = toDrama(row, out.length)
    if (drama) out.push(drama)
  }
  return out
}

export async function detail(id: string): Promise<DramaDetail> {
  const data = await call("/api/playlet/detail", { video_id: id, id, episode_id: "0", related_limit: "0" })
  const drama = toDrama({ ...data, video_id: pickText(data?.video_id ?? data?.id ?? id) }, 0)
  if (!drama) throw new Error("野果剧集资料不完整")
  const rows: any[] = Array.isArray(data?.episodes) ? data.episodes : []
  const episodes: Episode[] = []
  for (const row of rows) {
    if (pickText(row?.is_adv) === "1") continue
    const episodeId = pickText(row?.id)
    const number = Number(row?.sort)
    if (!/^\d+$/.test(episodeId) || !Number.isFinite(number) || number < 1) continue
    episodes.push({
      index: Math.floor(number),
      vid: `${id}:${episodeId}`,
      duration: 0,
      cover: "",
      summary: pickText(row?.title),
    })
  }
  episodes.sort((left, right) => left.index - right.index)
  if (!episodes.length) throw new Error("野果没有返回分集")
  return { ...drama, episodes }
}

/** `vid` 形如 `{playletId}:{episodeId}`。 */
export async function streams(vid: string): Promise<StreamOption[]> {
  const [playletId, episodeId] = vid.split(":")
  if (!/^\d+$/.test(playletId ?? "") || !/^\d+$/.test(episodeId ?? "")) throw new Error("野果分集参数无效")
  const data = await call("/api/playlet/play", { playlet_id: playletId, video_id: playletId, episode_id: episodeId })
  const digits = String(pickText(data?.resolution)).toLowerCase().split("x")
  const quality = digits.length === 2 ? Math.min(Number(digits[0]) || 0, Number(digits[1]) || 0) : 0
  const out: StreamOption[] = []
  for (const key of ["video_url", "video_url_h265"]) {
    const raw = pickText(data?.[key]).trim()
    if (!raw.startsWith("http")) continue
    if (out.some(item => item.url === raw)) continue
    out.push({ url: raw, quality, codec: key === "video_url_h265" ? "h265" : "h264", spade: "" })
  }
  if (!out.length) throw new Error("野果没有返回可播放的地址")
  return out
}
