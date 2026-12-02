// Snapisode 数据层（红果源）
//
// 播放/详情走 **App 协议**（X-Gorgon 签名，非浏览器模拟）：
//   POST api5-normal-sinfonlineb.fqnovel.com/novel/player/multi_video_detail/v1/  → 全部分集
//   POST api5-normal-sinfonlineb.fqnovel.com/novel/player/video_model/v1/        → 各清晰度直链 + CENC 密钥
// 浏览/搜索走官网的 _ROUTER_DATA（服务端已渲染好的 JSON，无渲染开销）。

import { fetch } from "scripting"
import { base64Bytes, dataOf, hexToBytes } from "./cenc"
import { aes128CbcDecrypt as decryptCbc, aesCbcEncrypt } from "./aes"
import { decryptSpadeUrl, isSpadeUrl } from "./spade"
import { concat, hashBranchOf, hexOf, md5, sha512, strongHeaders } from "./sign-strong"

const API_HOST = "https://api5-normal-sinfonlineb.fqnovel.com"
const WEB_HOST = "https://hongguoduanju.com"
const APP_UA = "com.phoenix.read/73532 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)"
const WEB_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
const BOT_UA = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"

const GORGON_KEY = "44b9b9d9a4aef9fca493aa757ca3c2c4a496938f"
const DEVICE_KEY = "hongguo_device_v1"

const BASE_QUERY: Record<string, string> = {
  aid: "8662", app_name: "novelread", version_code: "73532", version_name: "7.3.5.32",
  manifest_version_code: "73532", update_version_code: "73532", channel: "update_64",
  device_platform: "android", os: "android", ssmix: "a", device_type: "25053RT47C",
  device_brand: "Redmi", language: "zh", os_api: "36", os_version: "16",
  resolution: "1280*2772", dpi: "520", ac: "wifi",
}

export type Drama = {
  id: string
  title: string
  cover: string
  intro: string
  episodeCount: number
  episodeLabel: string
  tags: string[]
  hot: string
  rank: number
  /**
   * 封面是否为「服务端加密」。站源自己标（比猜域名可靠：图床域名会变），
   * 不标就是普通图片，直接交给 `<Image imageUrl>`。
   */
  coverEncrypted?: boolean
  /** 封面需要走本地代理（下载 / 解密 / 补 Referer）。 */
  coverProxy?: boolean
  /** 来自哪个站源（`gq_xxx` 等）；用于追剧更新检查，旧记录可能没有。 */
  sourceId?: string
  /** 以下是**榜单行**自带的、已经格式化好的文案（App 接口没有）：
   *  「评分9.3」「9487万热度」「198.5万收藏」「604.8万点赞」「新剧」…… */
  score?: string
  favorites?: string
  likes?: string
  statusTag?: string
}

export type HomeSection = { key: string; tabType: string; title: string; items: Drama[] }
export type Episode = { index: number; vid: string; duration: number; cover: string; summary: string }
export type DramaDetail = Drama & { episodes: Episode[] }
export type StreamOption = {
  url: string
  quality: number
  /** 真实像素尺寸（红果的 `video_meta` 里带；拿不到时为 0）。
   *  ⚠️ 只看 `definition` 标签会被骗：同一集里 720 档可能标 720 却是 1280×720，
   *  而 1080 档在部分剧里只有 720 的高度 —— 选档与显示都以真实高度为准。 */
  width?: number
  height?: number
  codec: string
  spade: string
  note?: string
  /** 直链防盗链要求的请求头（Pornhub 这类站必须带 referer）→ 交给 `AVPlayer.setSource(url, { headers })`。 */
  headers?: Record<string, string>
}
export type CategoryInfo = { slug: string; name: string; tags: { slug: string; name: string }[] }
export type CategoryTag = { slug: string; name: string }
export type Page<T> = { items: T[]; page: number; totalPages: number }

export const CATEGORIES: CategoryInfo[] = [
  { slug: "real-drama", name: "真人剧", tags: [] },
  { slug: "comic-drama", name: "漫剧", tags: [] },
  { slug: "ai-drama", name: "AI剧", tags: [] },
  { slug: "comic", name: "漫画", tags: [] },
]

export const RANKS: { key: string; name: string }[] = [
  { key: "hot-drama", name: "总榜" },
  { key: "hot-real-drama", name: "真人剧" },
  { key: "hot-comic-drama", name: "漫剧" },
  { key: "hot-ai-drama", name: "AI剧" },
]

// ---------------------------------------------------------------- 工具

/**
 * 设备身份：红果的风控是按 `device_id` + `iid` 记账的。
 * ⚠️ 2026-10-22 实测：密集请求（几十次选片探针）之后**所有接口都开始回空包**，
 * 换一对新身份就能继续用 → 空响应的真因是「这对 id 被盯上了」，不是签名。
 * 参考脚本固定用 `1234567890123456789` / `9876543210987654321`（很多人共用，反而更容易被盯），
 * 所以我们随机生成，并支持轮换。
 */
function deviceIdentity(): { deviceId: string; iid: string } {
  const saved = Storage.get<{ deviceId: string; iid: string }>(DEVICE_KEY)
  if (saved && /^\d{15,19}$/.test(saved.deviceId) && /^\d{15,19}$/.test(saved.iid)) return saved
  return rotateIdentity()
}

/**
 * 请求用身份：**优先用注册过的匿名设备**。
 * ⚠️ 2026-12 实测：随机 `device_id/iid` 现在首两次能过、之后全空响应；
 *    红果已经要求 device_id 必须走过 `registerPlaybackIdentity` 注册。
 */
function requestIdentity(): { deviceId: string; iid: string } {
  return cachedPlaybackIdentity() ?? deviceIdentity()
}

/** 换一对新的 device_id / iid（风控空包后自动调用）。 */
export function rotateIdentity(): { deviceId: string; iid: string } {
  const make = () => String(Math.floor(Math.random() * 8000000000000000000) + 1000000000000000000)
  const created = { deviceId: make(), iid: make() }
  Storage.set(DEVICE_KEY, created)
  return created
}

function rol8(value: number, n: number): number {
  const v = value & 0xff
  return n ? (((v << n) | (v >> (8 - n))) & 0xff) : v
}

function rev8(value: number): number {
  let v = value & 0xff, r = 0
  for (let i = 0; i < 8; i++) { r = (r << 1) | (v & 1); v >>= 1 }
  return r
}

/** 经典 X-Gorgon（轻量版）。签名覆盖实际发送的 query 字节，顺序敏感。 */
function gorgonHeaders(url: string, body: Data | null): Record<string, string> {
  const now = Math.floor(Date.now() / 1000)
  const payload = new Uint8Array(20)
  const q = url.indexOf("?") >= 0 ? url.slice(url.indexOf("?") + 1) : ""
  const qmd5 = new Uint8Array(required(Crypto.md5(required(Data.fromString(q), "query 编码失败")), "摘要失败").toArrayBuffer())
  payload.set(qmd5.subarray(0, 4), 0)
  if (body) payload.set(new Uint8Array(required(Crypto.md5(body), "摘要失败").toArrayBuffer()).subarray(0, 4), 4)
  payload[12] = 0x00; payload[13] = 0x06; payload[14] = 0x0b; payload[15] = 0x1c
  payload[16] = (now >>> 24) & 0xff; payload[17] = (now >>> 16) & 0xff
  payload[18] = (now >>> 8) & 0xff; payload[19] = now & 0xff
  const key = new Uint8Array(20)
  for (let i = 0; i < 20; i++) key[i] = Number.parseInt(GORGON_KEY.substr(i * 2, 2), 16)
  for (let i = 0; i < 20; i++) payload[i] = payload[i] ^ key[i]
  for (let i = 0; i < 20; i++) {
    payload[i] = rev8(rol8(payload[i], 4) ^ payload[(i + 1) % 20]) ^ 0xff ^ 20
  }
  const sig = new Uint8Array(26)
  sig.set([0x84, 0x04, 0x40, 0x1c, 0x00, 0x00])
  sig.set(payload, 6)
  const headers: Record<string, string> = {
    "x-khronos": String(now),
    "x-gorgon": hex(sig),
    "x-ss-req-ticket": String(Date.now()),
  }
  if (body) headers["x-ss-stub"] = required(Crypto.md5(body), "摘要失败").toHexString().toUpperCase()
  return headers
}

function required<T>(value: T | null | undefined, message: string): T {
  if (value === null || value === undefined) throw new Error(message)
  return value
}

function hex(bytes: Uint8Array): string {
  let s = ""
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, "0")
  return s
}

/**
 * 「这个 id 在红果不存在」专用错误。
 *
 * ⚠️ 实测（2026-10-06）：红果对**不存在的 series_id** 统一回 `code≠0` + message **「服务异常」**
 *  （三个乱造的 series_id 全这样；空 id 则回「参数错误」；2019 年的老剧 id 反而正常）。
 *  所以 App 里看到「详情加载失败 · 服务异常」= 这条记录的 id 已经查不到了——
 *  典型来源是**收藏 / 历史 / 下载里存下来的老记录**（剧被下架或换了新 ID）。
 *  这类错是确定性的（重试无用），单独标出来 UI 才能给「可能已下架」这种能懂的提示。
 */
export class MissingError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "MissingError"
  }
}

function looksMissing(message: string): boolean {
  return message.includes("服务异常") || message.includes("不存在") || message.includes("已下架")
}

/** 把接口报文翻译成人话（原始报文保留在后面，方便排查）。 */
function missingMessage(original: string): string {
  return `红果接口返回「${original}」：这个 id 在红果已经查不到了，通常是这部剧已下架、或换了一个新 ID。常见于早先收藏 / 看过的老记录 —— 可以从列表里移除它。`
}

/** 接口重试次数与间隔。
 *  ⚠️ 重试不是为了扛高频：实测正常时连打 40 次 + 10 并发都是 0 失败，
 *  它只是为了扛**瞬时抖动**（断网切换、5xx、空响应）。确定性的错（如「格式异常」）不重试。 */
const APP_ATTEMPTS = 3
const APP_RETRY_DELAYS = [400, 1000]

type ApiAttempt = { ok: true; data: any } | { ok: false; retry: boolean; error: Error }

/**
 * ⚠️⚠️ 本项目最坑的一个 bug（用户实报「第八季点进去服务异常」的真因）：
 *
 * 红果的 series_id / vid 是 **19 位数字**，而 JS 的安全整数上限只有 `2^53-1 ≈ 9.007e15`：
 * 只要它在 JSON 里以**数字**形式出现，`JSON.parse` 就会把它**四舍五入**。
 * 实测：`7691717179049249854` → `7691717179049250000`，而这串圆整后的 id 在红果是「查不到」的
 * → 详情接口回 `code≠0` +「服务异常」。
 *
 * 修法：parse 之前先把**裸的 16~20 位整数**在原始文本上加引号。
 * 16 位以上不可能是别的东西（时间戳 13 位、金额不会这么长），所以这个替换是安全的；
 * 已经在引号里的数字不会被匹配（前面是 `"`，不是 `: , [`）。
 */
export function parseJsonSafe(text: string): any {
  return JSON.parse(text.replace(/([:\[,]\s*)(\d{16,20})(?=\s*[,}\]])/g, "$1\"$2\""))
}

/** 上游偶尔会把数组字段给成对象/字符串/半个对象。
 *  `x ?? []` 只能挡 null/undefined，挡不住类型不符——直接 `.map` / `for...of` 会抛 TypeError
 *  把整个首页或详情页干掉。统一走这里。 */
function asArray(value: unknown): any[] {
  return Array.isArray(value) ? value : []
}

function delay(ms: number): Promise<void> {
  return new Promise<void>(resolve => { setTimeout(() => resolve(), ms) })
}

/**
 * 请求超时兜底。
 *
 * ⚠️ 红果在网络卡住 / 直链过期时是**挂住连接**而不是报错（实测），
 * 没有超时的 `fetch` 会让详情页永远转圈、让自动修复一直卡住。
 * 用 `Promise.race` 而不是 AbortController（iOS 侧的 fetch 不一定认 signal）。
 */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}超时（${Math.round(ms / 1000)} 秒无响应）`)), ms)
    promise.then(
      value => { clearTimeout(timer); resolve(value) },
      reason => { clearTimeout(timer); reject(reason) },
    )
  })
}

const API_TIMEOUT = 12000
const WEB_TIMEOUT = 15000

let CRC_TABLE: Uint32Array | null = null

/** gzip（存储块，不压缩）+ CRC32 —— 参考脚本（scripts/红果）就是这么发请求体的。 */
export function gzipStore(data: Uint8Array): Uint8Array {
  if (!CRC_TABLE) {
    const table = new Uint32Array(256)
    for (let i = 0; i < 256; i++) {
      let c = i
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      table[i] = c >>> 0
    }
    CRC_TABLE = table
  }
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8)
  crc = (crc ^ 0xffffffff) >>> 0
  const BLOCK = 65535
  const blocks = Math.max(1, Math.ceil(data.length / BLOCK))
  const out = new Uint8Array(10 + 5 * blocks + data.length + 8)
  out.set([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03], 0)
  let at = 10
  for (let offset = 0; offset < data.length || offset === 0; offset += BLOCK) {
    const size = Math.min(BLOCK, data.length - offset)
    const last = offset + size >= data.length
    out[at] = last ? 0x01 : 0x00
    out[at + 1] = size & 0xff
    out[at + 2] = (size >>> 8) & 0xff
    out[at + 3] = ~size & 0xff
    out[at + 4] = (~size >>> 8) & 0xff
    out.set(data.subarray(offset, offset + size), at + 5)
    at += 5 + size
    if (last) break
  }
  const view = new DataView(out.buffer, at, 8)
  view.setUint32(0, crc, true)
  view.setUint32(4, data.length >>> 0, true)
  return out.subarray(0, at + 8)
}

export type AppPostOptions = { gzip?: boolean; host?: string; noRotate?: boolean }

/** 单次请求（不重试）。把「能不能重试」也一并判定好，重试循环里不用再判断。 */
async function apiAttempt(url: string, body: Data, gzip = false): Promise<ApiAttempt> {
  try {
    const response = await withTimeout(fetch(url, {
      method: "POST",
      headers: {
        "user-agent": APP_UA,
        accept: "application/json",
        "content-type": "application/json; charset=utf-8",
        ...(gzip ? { "content-encoding": "gzip" } : {}),
        "x-xs-from-web": "0",
        "sdk-version": "2",
        ...gorgonHeaders(url, body),
      },
      body,
    }), API_TIMEOUT, "红果接口")
    if (!response.ok) {
      return { ok: false, retry: response.status >= 500 || response.status === 429, error: new Error(`红果接口返回 ${response.status}`) }
    }
    const text = await response.text()
    if (!text) return { ok: false, retry: true, error: new Error("红果接口返回空响应（可能被风控）") }
    let json: any
    try { json = parseJsonSafe(text) } catch { return { ok: false, retry: false, error: new Error("红果接口返回格式异常") } }
    if (String(json?.code ?? "0") === "0") return { ok: true, data: json.data }
    const message = String(json?.message ?? `红果接口错误码 ${json?.code}`)
    // 「服务异常」确定性是「id 不存在」，但万一撞上服务端抖动也给一次机会；风控/频繁这类更是该重试
    return { ok: false, retry: looksMissing(message) || message.includes("风控") || message.includes("频繁"), error: new Error(message) }
  } catch (reason) {
    // 网络层异常（断网 / 超时）→ 值得重试
    return { ok: false, retry: true, error: reason instanceof Error ? reason : new Error(String(reason)) }
  }
}

export async function appPost(path: string, payload: unknown, options?: AppPostOptions): Promise<any> {
  const raw = required(Data.fromString(JSON.stringify(payload)), "请求体编码失败")
  const body = options?.gzip ? required(Data.fromArrayBuffer(gzipStore(new Uint8Array(raw.toArrayBuffer())).buffer as ArrayBuffer), "请求体压缩失败") : raw
  let lastError: Error = new Error("红果接口请求失败")
  let attempts = 0
  for (let attempt = 0; attempt < APP_ATTEMPTS; attempt++) {
    attempts = attempt + 1
    const identity = requestIdentity()
    const params: Record<string, string> = {
      ...BASE_QUERY, device_id: identity.deviceId, iid: identity.iid, _rticket: String(Date.now()),
    }
    const query = Object.keys(params).sort().map(k => `${k}=${encodeURIComponent(params[k])}`).join("&")
    const result = await apiAttempt(`${options?.host ?? API_HOST}${path}?${query}`, body, options?.gzip)
    if (result.ok) return result.data
    lastError = result.error
    if (!result.retry) break
    if (attempt < APP_ATTEMPTS - 1) await delay(APP_RETRY_DELAYS[attempt] ?? 800)
  }
  // ⚠️ 空响应 = 这对 device_id/iid 被风控盯上了（实测：换身份立刻恢复）。
  //    自动换一对新身份，再给一次机会（只换一次，避免无限轮换把风控惹炸）。
  if (!options?.noRotate && lastError.message.includes("空响应")) {
    const identity = rotateIdentity()
    const params: Record<string, string> = {
      ...BASE_QUERY, device_id: identity.deviceId, iid: identity.iid, _rticket: String(Date.now()),
    }
    const query = Object.keys(params).sort().map(k => `${k}=${encodeURIComponent(params[k])}`).join("&")
    const retry = await apiAttempt(`${options?.host ?? API_HOST}${path}?${query}`, body, options?.gzip)
    if (retry.ok) return retry.data
    lastError = retry.error
  }
  // 查不到的 id → 专用错误（UI 据此给「已下架」的提示与移除入口）
  if (looksMissing(lastError.message)) throw new MissingError(missingMessage(lastError.message))
  if (attempts > 1) throw new Error(`${lastError.message}（已重试 ${attempts - 1} 次）`)
  throw lastError
}

// ---------------------------------------------------------------- 详情 / 播放

/**
 * 详情 / 官网补充的**内存缓存**（5 分钟）。
 *
 * 为什么需要：从首页/资料库来回进出同一部剧时，原来每次都要重新等 0.5~1.5 秒的网络往返，
 * 这是「点进去卡一下」的主要来源。缓存只放**成功**结果（错误不缓存），
 * 下拉刷新 / 手动重试传 `{ fresh: true }` 绕过。
 */
const DETAIL_TTL = 5 * 60 * 1000
const DETAIL_CACHE_MAX = 24
const detailCache = new Map<string, { at: number; data: DramaDetail }>()
const webExtrasCache = new Map<string, { at: number; data: WebExtras | null }>()
const episodeExtrasCache = new Map<string, { at: number; data: EpisodeExtras | null }>()

function cacheGet<T>(map: Map<string, { at: number; data: T }>, key: string, fresh?: boolean): T | undefined {
  const hit = map.get(key)
  if (!hit || fresh || Date.now() - hit.at > DETAIL_TTL) return undefined
  return hit.data
}

function cacheSet<T>(map: Map<string, { at: number; data: T }>, key: string, data: T): void {
  map.set(key, { at: Date.now(), data })
  if (map.size <= DETAIL_CACHE_MAX) return
  let oldestKey = ""
  let oldestAt = Number.POSITIVE_INFINITY
  for (const [k, v] of map) if (v.at < oldestAt) { oldestAt = v.at; oldestKey = k }
  if (oldestKey) map.delete(oldestKey)
}

/** 清掉缓存（不传 id 就全清）。改用「删除失效记录」那种真去网的路径时要先清。 */
export function clearDetailCache(seriesId?: string): void {
  if (seriesId) { detailCache.delete(seriesId); webExtrasCache.delete(seriesId); return }
  detailCache.clear(); webExtrasCache.clear()
}

/** 哪些错值得「换条路再试」：空响应/超时/断网/5xx/429/风控。
 *  「已下架 / 格式异常」这类确定性的错不该重试（浪费一次请求还拖慢报错）。 */
export function isTransient(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /空响应|超时|网络|风控|频繁|429|50[0-9]|请求失败/.test(message)
}

/**
 * 官网详情兜底（App 接口被风控/挂住时用）。
 * `detail_page.seriesDetail` 实测带 `vid_list`（90 条）、标题、封面、简介、标签、集数，
 * 虽然没有每集时长/封面，但足够正常打开、选集、播放。
 */
/** 红果的 vid 有两种形态：老的纯数字，2026-12 起官网 SSR 给的是 `v1_xxx` 这种带前缀的串。 */
const VID_PATTERN = /^(?:\d{6,}|v1_[A-Za-z0-9_-]{8,})$/
export async function webDetail(seriesId: string): Promise<DramaDetail> {
  const html = await webGet(`/detail?series_id=${encodeURIComponent(seriesId)}`)
  const page = loaderPage(loaderOf(html), ["detail_page"])
  const series = page?.seriesDetail
  if (!series) throw new Error("官网也没有这部剧的详情")
  const vids: string[] = asArray(series.vid_list).map((item: any) => String(item)).filter((vid: string) => VID_PATTERN.test(vid))
  if (!vids.length) throw new Error("官网详情里没有可用的分集")
  const episodes: Episode[] = vids.map((vid, at) => ({ index: at + 1, vid, duration: 0, cover: "", summary: "" }))
  const base = toDrama(series) ?? {
    id: seriesId,
    title: String(series.series_name ?? ""),
    cover: String(series.series_cover ?? ""),
    intro: String(series.series_intro ?? ""),
    episodeCount: vids.length,
    episodeLabel: "",
    tags: [] as string[],
    hot: "",
    rank: 0,
  }
  const result: DramaDetail = {
    ...base,
    id: seriesId,
    episodeCount: Math.max(vids.length, Number(series.episode_cnt ?? 0) || 0),
    episodeLabel: String(series.episode_right_text ?? `共 ${vids.length} 集`),
    tags: asArray(series.tags).map((tag: any) => String(tag?.name ?? tag ?? "")).filter(Boolean).slice(0, 6),
    episodes,
  }
  verifiedSeries.add(seriesId)
  return result
}

/** 详情接口候选（按现役优先排序）。player/v1 是 2026-12 实测可用的现役路径。 */
const DETAIL_API_PATHS = [
  "/novel/player/multi_video_detail/player/v1",
  "/novel/player/multi_video_detail/v1/",
]

export async function detail(seriesId: string, options?: { fresh?: boolean }): Promise<DramaDetail> {
  const cached = cacheGet(detailCache, seriesId, options?.fresh)
  if (cached) return cached
  // ⚠️ 2026-12：以前这里会先 `warmPlaybackIdentity()` 预热播放身份，实测它和详情请求并发会被风控，
  //    导致详情直接空响应。改成“详情拿成功后再预热”，失败时不再拖累打开详情。
  // ⚠️ 2026-12：红果老详情接口 `/novel/player/multi_video_detail/v1/` 已改成空响应（风控升级），
  //    现役是 `/novel/player/multi_video_detail/player/v1`，且 **biz_param 必需**
  //    （只传 series_id 也回空响应，实测）。保留老路径做兜底。
  let data: any = null
  for (const path of DETAIL_API_PATHS) {
    try {
      data = await appPost(path, {
        series_id: seriesId,
        biz_param: { need_all_video_definition: true, video_platform: 3 },
      })
      break
    } catch (error) {
      if (error instanceof MissingError || !isTransient(error)) throw error
    }
  }
  if (!data) {
    // ⚠️ 全部路径空响应 = lite 签名不够了。丢掉旧身份重注册，改用强签名再请求一次。
    try {
      await refreshPlaybackIdentity()
      const text = await strongPostText(DETAIL_API_PATHS[0], JSON.stringify({
        series_id: seriesId,
        dr_scene: "player",
        biz_param: {
          detail_page_version: 0,
          need_all_video_definition: false,
          need_mp4_align: false,
          source: 7,
          use_os_player: false,
          use_server_dns: false,
        },
      }), "红果详情接口")
      const parsed = parseJsonSafe(text)
      if (Number(parsed?.code ?? parsed?.Code ?? 0) === 0) data = parsed.data
    } catch { /* 还是不行就回退官网 */ }
  }
  if (!data) {
    // ⚠️ 官网详情 2026-12 起不再 SSR `vid_list`（`_ROUTER_DATA.detail_page` 只剩 recommendations），
    //    所以这里只是最后的兜底，通常拿不到分集。
    const fallback = await webDetail(seriesId)
    cacheSet(detailCache, seriesId, fallback)
    return fallback
  }
  const entry = data?.[seriesId] ?? Object.values(data ?? {})[0]
  let info = (entry as any)?.video_data
  if (typeof info === "string") {
    try { info = parseJsonSafe(info) } catch { throw new Error("红果返回的分集数据格式异常") }
  }
  if (!info) throw new Error("红果没有返回该短剧详情")
  const list: any[] = asArray(info.video_list)
  // 既然已经成功拿到了详情，就把它记成「已验证」，季链那里不必再花一次请求去验
  verifiedSeries.add(String(info.series_id ?? seriesId))
  const episodes: Episode[] = list
    .map((item, i) => ({
      index: Number(item.vid_index ?? i + 1) || i + 1,
      vid: String(item.vid ?? ""),
      duration: Number(item.duration ?? 0) || 0,
      cover: String(item.episode_cover ?? item.cover ?? ""),
      summary: String(item.title ?? ""),
    }))
    .filter(item => item.vid)
    .sort((a, b) => a.index - b.index)
  const result: DramaDetail = {
    id: String(info.series_id ?? seriesId),
    title: String(info.series_title ?? ""),
    cover: String(info.series_cover ?? ""),
    intro: String(info.series_intro ?? ""),
    episodeCount: Number(info.episode_cnt ?? episodes.length) || episodes.length,
    episodeLabel: String(info.episode_right_text ?? (episodes.length ? `全${episodes.length}集` : "")),
    tags: asArray(info.secondary_infos).map((s: any) => String(s?.content ?? "")).filter((s: string) => s && s.length <= 6),
    hot: info.series_play_cnt ? `${Math.round(info.series_play_cnt / 10000)}万播放` : "",
    rank: 0,
    episodes,
  }
  cacheSet(detailCache, seriesId, result)
  // 详情已经拿到了，再在后台把播放身份注册好（点播放时少一次往返）
  warmPlaybackIdentity()
  // 预热第一集的播放地址（5 分钟内有效）：点播放时少一次签名往返，起播快一拍
  const warmVid = result.episodes[0]?.vid
  if (warmVid) void streams(warmVid).catch(() => { /* 预热失败不响，真正播放时会重试 */ })
  return result
}

/** 把 12345 这种计数变成「1.2 万」（红果接口给的就是字符串数字）。 */
export function formatCount(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value).trim()
  const n = Number(raw)
  if (!raw || !Number.isFinite(n)) return raw
  if (n >= 100000000) return `${(n / 100000000).toFixed(1)} 亿`
  if (n >= 10000) return `${(n / 10000).toFixed(1)} 万`
  return String(Math.round(n))
}

function textOf(value: unknown): string {
  if (value === null || value === undefined) return ""
  if (typeof value === "string") return value.trim()
  if (typeof value === "number") return String(value)
  return ""
}

export type CelebrityInfo = { name: string; role: string; avatar: string }
export type ReviewInfo = { user: string; avatar: string; time: string; content: string; likes: string }

function mapReviews(value: unknown): ReviewInfo[] {
  const list = Array.isArray(value) ? value : []
  return list
    .map((item: any) => ({
      user: textOf(item?.user_name) || "红果用户",
      avatar: textOf(item?.user_avatar),
      time: textOf(item?.create_time),
      content: textOf(item?.content),
      likes: textOf(item?.digg_count),
    }))
    .filter((item: ReviewInfo) => item.content)
}

/** 详情页的**额外展示信息**：评分、收藏 / 点赞数、榜单位置、热度、演员、热门评论。 */
export type WebExtras = {
  rating?: string
  ratingCount?: string
  favourites?: string
  likes?: string
  rankLabel?: string
  hotText?: string
  celebrities: CelebrityInfo[]
  reviews: ReviewInfo[]
  reviewTotal?: string
}

/**
 * 详情页的补充信息 —— ⚠️ 这些**不在 App 接口里**。
 *
 * `multi_video_detail` 只给剧集 / 播放数据，而红果**官网**的 `/detail?series_id=` 页面的
 * `_ROUTER_DATA.loaderData.detail_page` 里带着：
 * - `seriesDetail.celebrities`（演员）+ `tags` / `episode_right_text` 等
 * - `seriesSocialInfo`（评分 / 收藏 / 点赞 / 榜单标签 / 热度 / `reviews` 热门评论）
 *
 * 所以这一块是**纯展示**的额外请求：失败就静默忽略，绝不影响播放。
 */
export async function webExtras(seriesId: string, options?: { fresh?: boolean }): Promise<WebExtras | null> {
  const cached = cacheGet(webExtrasCache, seriesId, options?.fresh)
  if (cached !== undefined) return cached
  const entry = loaderPage(loaderOf(await webGet(`/detail?series_id=${encodeURIComponent(seriesId)}`)), ["detail_page"])
  const series = entry?.seriesDetail
  const social = entry?.seriesSocialInfo
  if (!series && !social) { cacheSet(webExtrasCache, seriesId, null); return null }

  const celebrities: CelebrityInfo[] = (Array.isArray(series?.celebrities) ? series.celebrities : [])
    .map((item: any) => ({ name: textOf(item?.nickname), role: textOf(item?.sub_title), avatar: textOf(item?.avatar) }))
    .filter((item: CelebrityInfo) => item.name || item.avatar)

  const reviews: ReviewInfo[] = mapReviews(social?.reviews?.reviews)

  const rating = Number(social?.rating)
  const hot = social?.hot_score_data
  const extras: WebExtras = {
    rating: Number.isFinite(rating) && rating > 0 ? rating.toFixed(1) : undefined,
    ratingCount: textOf(social?.rating_count) || undefined,
    favourites: textOf(social?.series_favorite_count) || undefined,
    likes: textOf(social?.series_like_count) || undefined,
    rankLabel: textOf(social?.rank_label) || undefined,
    hotText: textOf(hot?.text) || undefined,
    celebrities,
    reviews,
    reviewTotal: textOf(social?.reviews?.total_count) || undefined,
  }
  const useful = extras.rating || extras.favourites || extras.likes || extras.rankLabel || extras.hotText || celebrities.length || reviews.length
  const result = useful ? extras : null
  cacheSet(webExtrasCache, seriesId, result)
  return result
}

/** 单集评论（**每集不一样**，各自有总数）。 */
export type EpisodeExtras = { reviews: ReviewInfo[]; total?: string }

/**
 * 某一集的评论：官网**播放页** `/player/{series_id}/{vid}` 的 SSR 里有 `episodeSocialInfo`。
 *
 * ⚠️ 实测（2026-10-06）：
 * - 详情页 `seriesSocialInfo.reviews` = **整剧精选**，固定 9 条（total 如 1074）
 * - 播放页 `episodeSocialInfo.reviews` = **本集精选**，固定 15 条，total 是本集真实总数
 *   （同一部剧第 1 集 23789 条 / 第 2 集 4521 条，名单完全不同）
 * - 两处都**不能翻页**（review_page / page / offset / index 等参数都试过，SSR 无反应）；
 *   上千条的完整列表只在 App 里。所以这里就是网页能看到的最多。
 *
 * 同样是纯展示：失败静默忽略。
 */
export async function episodeExtras(seriesId: string, vid: string, options?: { fresh?: boolean }): Promise<EpisodeExtras | null> {
  // 本集评论也缓存：同一集反复进出、或切集后切回来时不用重新拉 SSR 页（每页解析要逐字符扫整页）
  const key = `${seriesId}:${vid}`
  const cached = cacheGet(episodeExtrasCache, key, options?.fresh)
  if (cached !== undefined) return cached
  const page = loaderPage(
    loaderOf(await webGet(`/player/${encodeURIComponent(seriesId)}/${encodeURIComponent(vid)}`)),
    ["player_(series_id)/(vid)/page", "player_"],
  )
  const social = page?.episodeSocialInfo
  const reviews = mapReviews(social?.reviews?.reviews)
  const total = textOf(social?.reviews?.total_count) || undefined
  const result = reviews.length || total ? { reviews, total } : null
  cacheSet(episodeExtrasCache, key, result)
  return result
}

export async function streams(vid: string): Promise<StreamOption[]> {
  // 播放地址缓存：同一集在几分钟内会被「预取 + 真正切过去」连着问两次，
  // 缓存后第二次不再打签名接口（省一个往返，也是切集卡顿的来源之一）。
  const hit = streamCache.get(vid)
  if (hit && Date.now() - hit.at < STREAM_TTL_MS) return hit.options
  const pending = streamPending.get(vid)
  if (pending) return await pending
  const task = fetchStreams(vid)
  streamPending.set(vid, task)
  try {
    const options = await task
    streamCache.set(vid, { at: Date.now(), options })
    if (streamCache.size > STREAM_CACHE_MAX) {
      const oldest = streamCache.keys().next().value
      if (oldest !== undefined) streamCache.delete(oldest)
    }
    return options
  } finally {
    streamPending.delete(vid)
  }
}

/** 播放地址缓存（只是接口结果，不占多少内存）。 */
const STREAM_TTL_MS = 5 * 60 * 1000
const STREAM_CACHE_MAX = 40
const streamCache = new Map<string, { at: number; options: StreamOption[] }>()
const streamPending = new Map<string, Promise<StreamOption[]>>()

const VIDEO_UA = "com.phoenix.read/73532 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)"
const VIDEO_API_PATH = "/novel/player/video_model/v1/"
const VIDEO_VERSION_NAME = "7.3.9.32"

/** 播放接口的固定公参。⚠️ 必须跟当前详情接口同一个版本（73532）：
 *  用旧版 71332 时服务端会回 `Code 110001 / 未知异常`。 */
const VIDEO_PARAMS: Record<string, string> = {
  ac: "wifi", channel: "update_64", aid: "8662", app_name: "novelread",
  version_code: "73932", version_name: "7.3.9.32", device_platform: "android",
  os: "android", ssmix: "a", device_type: "25053RT47C", device_brand: "Redmi",
  language: "zh", os_api: "36", os_version: "16", manifest_version_code: "73932",
  resolution: "1280*2772", dpi: "520", update_version_code: "73932",
  host_abi: "arm64-v8a", dragon_device_type: "phone", pv_player: "73932",
  compliance_status: "0", need_personal_recommend: "1", player_so_load: "1",
  is_android_pad_screen: "0",
}

/** 签名对 query 字节级敏感：与官方实现（Python urllib）一样额外转义 `!'()`。 */
function signEncode(values: Record<string, string>): string {
  const encode = (item: string) => encodeURIComponent(item).replace(/[!'()]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
  return Object.keys(values).map(key => `${encode(key)}=${encode(values[key])}`).join("&")
}

function qualityNumber(text: string): number {
  const match = text.match(/(2160|1440|1080|720|576|540|480|360)/)
  if (match) return Number(match[1])
  const table: Record<string, number> = { "1920": 1080, "1280": 720, "1024": 576, "854": 480, "640": 360 }
  if (table[text]) return table[text]
  return /^\d{3,4}$/.test(text) ? Number(text) : 0
}

function fallbackUrlOf(value: unknown): string {
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (trimmed.startsWith("http")) return trimmed
    try {
      const parsed = parseJsonSafe(trimmed)
      return String(parsed?.fallback_api ?? parsed?.data?.fallback_api ?? "")
    } catch { return "" }
  }
  if (Array.isArray(value)) return String(value[0] ?? "")
  if (value && typeof value === "object") return String((value as any).fallback_api ?? "")
  return ""
}

// ---------------------------------------------------------------- 播放身份（匿名设备注册）
//
// 2026-11 起红果把播放接口单独改了规则（实测 + 参考实现 kuoluoss/zhenguojian 0.7.18 的矩阵）：
//   · 合成 device_id/iid + 全套签名 → HTTP 200 + **0 字节**（软拦截）；
//   · 注册身份但不签名 → 同样 0 字节；
//   · 只有「device_register 注册出来的 device_id/install_id + 强签名」才回片源。
// 注册体是 ttEncrypt：magic(6) + random(32) + AES-128-CBC( sha512(gzip) ‖ gzip )，
// key/iv = sha512( sha512(random) ‖ SALT ) 的前 16 / 后 16 字节。

const PLAYBACK_DEVICE_KEY = "hongguo_playback_device_v1"
const REGISTER_URL = "https://log5-applog-lf.fqnovel.com/service/2/device_register/?tt_data=a&cronet_version=8d40f833_2026-03-03&ttnet_version=4.2.243.31-douyin&use_store_region_cookie=1"
const REGISTER_UA = "com.phoenix.read/73932 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3)"
/** 播放请求用的 UA：和注册体里的版本对齐（实测这一组合能过）。 */
const PLAYBACK_UA = REGISTER_UA
/** ttEncrypt 固定盐（与客户端 SDK 一致，64 字节）。 */
const KDF_SALT = hexToBytes(
  "4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524" +
  "f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58",
)
const TENC_MAGIC = hexToBytes("746305100000")

type PlaybackIdentity = { deviceId: string; iid: string }

let playbackIdentityPending: Promise<PlaybackIdentity> | null = null

function randomBytes(size: number): Uint8Array {
  const out = new Uint8Array(size)
  try {
    const subtle = (globalThis as any).crypto
    if (subtle?.getRandomValues) { subtle.getRandomValues(out); return out }
  } catch { /* 没有 crypto 就退回 Math.random（注册体不需要密码学强度） */ }
  for (let at = 0; at < size; at++) out[at] = Math.floor(Math.random() * 256)
  return out
}

function randomHex(size: number): string { return hexOf(randomBytes(size)) }

function randomUuid(): string {
  const bytes = randomBytes(16)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const part = (from: number, to: number) => hexOf(bytes.subarray(from, to))
  return `${part(0, 4)}-${part(4, 6)}-${part(6, 8)}-${part(8, 10)}-${part(10, 16)}`
}

/** 设备注册的 ttEncrypt 请求体。 */
function registerBody(now: number): Uint8Array {
  const header: Record<string, unknown> = {
    display_name: "红果免费短剧", update_version_code: 73932, manifest_version_code: 73932,
    app_version_minor: "7.3.9.32", aid: 8662, channel: "update_64", package: "com.phoenix.read",
    app_version: "7.3.9.32", version_code: 73932, sdk_version: "3.7.0-rc.34-fanqie-xiaoshuo",
    sdk_target_version: 29, git_hash: "3a88f4e", os: "Android", os_version: "16", os_api: 36,
    device_model: "25053RT47C", device_brand: "Redmi", device_manufacturer: "Redmi",
    cpu_abi: "arm64-v8a", release_build: "b5e187f", density_dpi: 520, display_density: "mdpi",
    resolution: "1280x2772", language: "zh", timezone: 8, access: "wifi", not_request_sender: 0,
    carrier: "CHINA MOBILE", mcc_mnc: "46000", rom: "eng.root.20231116.160340",
    rom_version: "W528JS release-keys", cdid: randomUuid(),
    sig_hash: "56a962410c494bbaf0b58dba20cae56f", openudid: randomHex(8),
    clientudid: randomUuid(), ipv6_list: [], region: "CN", tz_name: "Asia/Shanghai",
    tz_offset: 28800, sim_region: "cn", sim_serial_number: [], oaid_may_support: false,
    req_id: randomUuid(), device_platform: "android",
    custom: { account_region_src: "fallback", account_region: "cn", host_bit: 64, dragon_device_type: "phone" },
    pre_installed_channel: "", apk_first_install_time: now, is_system_app: 0,
    sdk_flavor: "china", guest_mode: 0,
  }
  const plain = Data.fromString(JSON.stringify({ magic_tag: "ss_app_log", header, _gen_time: now }))
  if (!plain) throw new Error("设备注册请求体编码失败")
  const compressed = gzipStore(new Uint8Array(plain.toArrayBuffer()))
  const random = randomBytes(32)
  const derived = sha512(concat([sha512(random), KDF_SALT]))
  const cipher = aesCbcEncrypt(derived.subarray(0, 16), derived.subarray(16, 32), concat([sha512(compressed), compressed]))
  return concat([TENC_MAGIC, random, cipher])
}

async function registerPlaybackIdentity(): Promise<PlaybackIdentity> {
  const now = Date.now()
  const body = registerBody(now)
  const response = await withTimeout(fetch(REGISTER_URL, {
    method: "POST",
    headers: {
      "user-agent": REGISTER_UA,
      accept: "application/json",
      "content-type": "application/octet-stream;tt-data=a",
      "log-encode-type": "gzip",
      "x-ss-dp": "8662",
      "x-ss-req-ticket": String(now),
      "x-vc-bdturing-sdk-version": "4.0.3.cn",
      lc: "101",
      "sdk-version": "2",
      "passport-sdk-version": "5051452",
      "x-neptune": "-8|50:51:59:30:40:47:49:39",
      "x-ss-stub": hexOf(md5(body)).toUpperCase(),
    },
    body: dataOf(body),
  }), 15000, "红果设备注册")
  if (!response.ok) throw new Error(`红果设备注册返回 ${response.status}`)
  const json = parseJsonSafe(await response.text())
  const pick = (name: string): string => {
    for (const key of [name + "_str", name]) {
      const value = json?.[key]
      if (typeof value === "string" && /^\d{6,20}$/.test(value)) return value
      if (typeof value === "number" && Number.isFinite(value)) return String(value)
    }
    return ""
  }
  const deviceId = pick("device_id")
  const iid = pick("install_id")
  if (!deviceId || !iid) throw new Error("红果设备注册没有返回有效设备号")
  return { deviceId, iid }
}

/** 已经注册过的播放身份（Storage 里的那份）。 */
export function cachedPlaybackIdentity(): PlaybackIdentity | null {
  const saved = Storage.get<PlaybackIdentity>(PLAYBACK_DEVICE_KEY)
  if (saved?.deviceId && saved?.iid && /^\d{6,20}$/.test(saved.deviceId) && /^\d{6,20}$/.test(saved.iid)) return saved
  return null
}

/** 取（必要时先注册）匿名播放身份。并发调用只会注册一次。 */
async function ensurePlaybackIdentity(): Promise<PlaybackIdentity> {
  const saved = cachedPlaybackIdentity()
  if (saved) return saved
  if (playbackIdentityPending) return await playbackIdentityPending
  const task = registerPlaybackIdentity().then(identity => {
    Storage.set(PLAYBACK_DEVICE_KEY, identity)
    return identity
  })
  playbackIdentityPending = task
  try { return await task } finally { playbackIdentityPending = null }
}

/** 身份被判了（空响应）→ 丢掉重注册。 */
function resetPlaybackIdentity(): void {
  Storage.remove(PLAYBACK_DEVICE_KEY)
  playbackIdentityPending = null
}

/** 丢掉旧身份并**重新注册**一份（注册完才可用，不能直接随机换）。 */
export async function refreshPlaybackIdentity(): Promise<void> {
  resetPlaybackIdentity()
  await ensurePlaybackIdentity()
}

/** 后台预热：详情页一打开就先注册好，真正点播放时不用再等那 ~2 秒。 */
export function warmPlaybackIdentity(): void {
  if (playbackIdentityPending || cachedPlaybackIdentity()) return
  void ensurePlaybackIdentity().catch(() => { /* 失败留到播放时再试 */ })
}

/**
 * 通用强签名 POST。
 * ⚠️ 2026-12：详情接口也开始只认 `x-gorgon`(强) + `x-helios` + `x-medusa`，
 *    lite 签名会直接回空响应。这里把播放接口那一套签名抽出来复用。
 */
async function strongPostText(path: string, bodyText: string, label = "红果接口"): Promise<string> {
  let identity: PlaybackIdentity
  try { identity = await ensurePlaybackIdentity() } catch { identity = deviceIdentity() }
  const bodyData = required(Data.fromString(bodyText), "请求体编码失败")
  const body = new Uint8Array(bodyData.toArrayBuffer())
  const khronos = Math.floor(Date.now() / 1000)
  const base = Date.now()
  let url = ""
  let ticket = base
  for (let offset = 0; offset < 128; offset++) {
    ticket = base + offset
    const query = signEncode({ iid: identity.iid, device_id: identity.deviceId, ...VIDEO_PARAMS, ts: String(khronos), _rticket: String(ticket) })
    url = `${API_HOST}${path}?${query}`
    if (hashBranchOf(query, body, khronos) === 0) break
  }
  const headers: Record<string, string> = {
    "user-agent": PLAYBACK_UA,
    accept: "application/json; charset=utf-8,application/x-protobuf",
    "content-type": "application/json; charset=UTF-8",
    "x-ss-req-ticket": String(ticket),
    "sdk-version": "2",
    "x-xs-from-web": "0",
    "x-tt-dt": "",
    "x-tt-store-region": "cn",
    "x-tt-store-region-src": "did",
    ...strongHeaders(url, body, khronos, ticket, { deviceId: identity.deviceId, versionName: VIDEO_VERSION_NAME }),
  }
  const response = await withTimeout(fetch(url, { method: "POST", headers, body: bodyData }), API_TIMEOUT, label)
  if (!response.ok) throw new Error(`${label}返回 ${response.status}`)
  const text = await response.text()
  if (!text) throw new Error(`${label}返回空响应（签名未通过）`)
  return text
}

/** 播放接口（**强签名**）：`multi_video_model` → `fallback_api` → 清晰度列表。
 *
 * 这是拿到 720p/1080p 的唯一正路。旧接口 `video_model/v1` 只要 lite Gorgon 就回 200 空包，
 * 必须带齐 `x-gorgon`(强版) + `x-helios` + `x-medusa`；并且 `hashF13` 算出 branch 1 时
 * 服务端不认，所以先把 `_rticket` 微调到一个非 1 的 branch。
 */
async function strongVideoModel(vid: string): Promise<{ entries: [string, any][]; keySeed: string }> {
  let stage = "构造请求"
  const mark = (next: string) => { stage = next }
  try {
    return await strongVideoModelRaw(vid, mark)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // 空响应 = 这个身份被软拦截了（2026-11 起播放接口只认注册设备）→ 重注册一次再来
    if (message.includes("空响应")) {
      resetPlaybackIdentity()
      try {
        return await strongVideoModelRaw(vid, mark)
      } catch (retry) {
        const reason = retry instanceof Error ? retry.message : String(retry)
        throw new Error(`${stage}：${reason}`)
      }
    }
    throw new Error(`${stage}：${message}`)
  }
}

async function strongVideoModelRaw(vid: string, mark: (stage: string) => void): Promise<{ entries: [string, any][]; keySeed: string }> {
  // 播放接口只认注册过的匿名设备；注册失败时退回合成身份（旧规则的日子还能碰一碰运气）
  let identity: PlaybackIdentity
  try { identity = await ensurePlaybackIdentity() } catch { identity = deviceIdentity() }
  const bodyText = JSON.stringify({
    video_id: vid,
    biz_param: {
      video_id_type: 0,
      need_all_video_definition: true,
      video_platform: 3,
    },
  })
  const bodyData = required(Data.fromString(bodyText), "请求体编码失败")
  const body = new Uint8Array(bodyData.toArrayBuffer())

  /** 发一次带强签名的请求（每次重试都重新取 khronos/_rticket 并重签）。 */
  const requestOnce = async (): Promise<string> => {
    const khronos = Math.floor(Date.now() / 1000)
    const base = Date.now()
    let url = ""
    let ticket = base
    // ⚠️ 只接受 branch 0：官方实现也是这么抖 `_rticket` 的（branch 1 服务端不认）
    for (let offset = 0; offset < 128; offset++) {
      ticket = base + offset
      const query = signEncode({ iid: identity.iid, device_id: identity.deviceId, ...VIDEO_PARAMS, ts: String(khronos), _rticket: String(ticket) })
      url = `${API_HOST}${VIDEO_API_PATH}?${query}`
      if (hashBranchOf(query, body, khronos) === 0) break
    }
    const headers: Record<string, string> = {
      "user-agent": PLAYBACK_UA,
      accept: "application/json; charset=utf-8,application/x-protobuf",
      "content-type": "application/json; charset=UTF-8",
      "x-ss-req-ticket": String(ticket),
      "sdk-version": "2",
      "x-xs-from-web": "0",
      "x-tt-dt": "",
      "x-tt-store-region": "cn",
      "x-tt-store-region-src": "did",
      ...strongHeaders(url, body, khronos, ticket, { deviceId: identity.deviceId, versionName: VIDEO_VERSION_NAME }),
    }
    const response = await withTimeout(fetch(url, { method: "POST", headers, body: bodyData }), API_TIMEOUT, "红果播放接口")
    if (!response.ok) throw new Error(`红果播放接口返回 ${response.status}`)
    const value = await response.text()
    if (!value) throw new Error("红果播放接口返回空响应（签名未通过）")
    return value
  }

  mark("读取播放接口")
  // ⚠️ 本机网络（代理）读**大响应体**时偶发 `TLS 错误导致安全连接失败`（同一请求重试即成功）→ 必须重试
  let text = ""
  let lastError: Error = new Error("红果播放接口请求失败")
  for (let attempt = 0; attempt < 3; attempt++) {
    try { text = await requestOnce(); break } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
      if (attempt < 2) await delay(250 * (attempt + 1))
    }
  }
  if (!text) throw lastError
  const json = parseJsonSafe(text)
  const code = Number(json?.Code ?? json?.code ?? 0)
  if (code !== 0) throw new Error(String(json?.Message ?? json?.message ?? `播放接口错误码 ${code}`))
  const map = json?.data ?? {}
  const entry = map[vid] ?? Object.values(map).find(item => item && typeof item === "object")
  if (!entry) throw new Error("播放接口没有返回这部剧")
  let model = (entry as any).video_model
  if (typeof model === "string") model = parseJsonSafe(model)
  // ✅ 正路：`video_model.video_list` 里直接就是 360p/480p/540p/720p/1080p 五档，
  //    main_url 是明文 CDN 地址（不是 spade 密文），spade_a 是 CENC 内容密钥。
  const direct = model?.video_list
  const directEntries: [string, any][] = Array.isArray(direct)
    ? direct.map((item: any, index: number) => [String(index), item] as [string, any])
    : Object.entries(direct ?? {})
  if (directEntries.length) return { entries: directEntries, keySeed: "" }
  // 兜底：fallback_api（本机代理会断 `vas-lf-x.snssdk.com` 的 TLS，大概率拿不到）
  const fallback = fallbackUrlOf(model?.fallback_api)
  if (!fallback) throw new Error("播放接口没有返回地址列表")
  mark(`拉取清晰度列表（${fallback.slice(0, 60)}）`)
  let listText = ""
  let listError: Error = new Error("清晰度列表请求失败")
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await withTimeout(fetch(fallback, { headers: { "user-agent": VIDEO_UA } }), WEB_TIMEOUT, "清晰度列表")
      if (!response.ok) throw new Error(`清晰度列表返回 ${response.status}`)
      const value = await response.text()
      if (!value) throw new Error("清晰度列表为空")
      listText = value
      break
    } catch (error) {
      listError = error instanceof Error ? error : new Error(String(error))
      if (attempt < 2) await delay(250 * (attempt + 1))
    }
  }
  if (!listText) throw listError
  const outer = parseJsonSafe(listText)
  const info = outer?.video_info?.data ?? {}
  const list = info.video_list ?? {}
  const entries: [string, any][] = Array.isArray(list) ? list.map((item, index) => [String(index), item]) : Object.entries(list)
  return { entries, keySeed: String(info.key_seed ?? "") }
}

// ---------------------------------------------------------------- 弹幕（红果原生）
//
// 2026-11-08 逆向 + 实测：弹幕数据就在评论接口里（按视频时间窗取），
// 之前一直回 `103001 参数错误 / cannot found handler key:0:0:8662:SmartHot`，
// 真因是**少了 `comment-source` / `server-channel` 两个路由头**（服务端按场景选处理器），
// body 还必须用 `business_param.book_id = series_id` + `comment_type: 20` + `group_type: 30`。
// 参考：huangxd-/danmu_api `sources/hongguo.js`（COMMENT_SOURCE=601 / SERVER_CHANNEL=1000 / 30s 一窗）、
// Xanerix/guoapp `ui_playback_danmaku.go`。

export type RawDanmaku = { id: string; time: number; text: string; digs: number }

const DANMAKU_SOURCE = "601"
const DANMAKU_CHANNEL = "1000"
const DANMAKU_WINDOW_MS = 30_000
const DANMAKU_TTL = 10 * 60 * 1000

const danmakuCache = new Map<string, { at: number; list: RawDanmaku[] }>()

/** 带强签名的 JSON POST（弹幕接口用；与播放接口同一套身份与签名）。 */
async function signedPost(path: string, payload: unknown, extraHeaders: Record<string, string> = {}): Promise<any> {
  let identity: PlaybackIdentity
  try { identity = await ensurePlaybackIdentity() } catch { identity = deviceIdentity() }
  const bodyData = Data.fromString(JSON.stringify(payload))
  if (!bodyData) throw new Error("请求体编码失败")
  const body = new Uint8Array(bodyData.toArrayBuffer())
  const khronos = Math.floor(Date.now() / 1000)
  const base = Date.now()
  let url = ""
  let ticket = base
  for (let offset = 0; offset < 128; offset++) {
    ticket = base + offset
    const query = signEncode({ iid: identity.iid, device_id: identity.deviceId, ...VIDEO_PARAMS, ts: String(khronos), _rticket: String(ticket) })
    url = `${API_HOST}${path}?${query}`
    if (hashBranchOf(query, body, khronos) === 0) break
  }
  const headers: Record<string, string> = {
    "user-agent": PLAYBACK_UA,
    accept: "application/json; charset=utf-8,application/x-protobuf",
    "content-type": "application/json; charset=UTF-8",
    "x-ss-req-ticket": String(ticket),
    "sdk-version": "2",
    "x-xs-from-web": "0",
    ...extraHeaders,
    ...strongHeaders(url, body, khronos, ticket, { deviceId: identity.deviceId, versionName: VIDEO_VERSION_NAME }),
  }
  const response = await withTimeout(fetch(url, { method: "POST", headers, body: bodyData }), 12000, "红果弹幕接口")
  if (!response.ok) throw new Error(`红果弹幕接口返回 ${response.status}`)
  const text = await response.text()
  if (!text) throw new Error("红果弹幕接口返回空响应")
  return parseJsonSafe(text)
}

function parseDanmakuPage(json: any): { list: RawDanmaku[]; nextStart: number; hasMore: boolean } {
  const data = json?.data ?? {}
  const rows: any[] = Array.isArray(data.data_list) ? data.data_list : []
  const list: RawDanmaku[] = []
  for (const item of rows) {
    const comment = item?.comment ?? {}
    const text = textOf(comment?.common?.content?.text)
    const offsetMs = Number(comment?.expand?.offset_time)
    if (!text || !Number.isFinite(offsetMs)) continue
    list.push({
      id: textOf(comment.comment_id) || `${Math.round(offsetMs)}:${text.slice(0, 12)}`,
      time: Math.max(0, Math.round(offsetMs)) / 1000,
      text,
      digs: Number(comment?.stat?.digg_count) || 0,
    })
  }
  const extra = data.extra ?? {}
  const nextRaw = Number(extra.next_query_danmaku_list_time)
  const info = data.common_list_info ?? {}
  return {
    list,
    nextStart: Number.isFinite(nextRaw) && nextRaw > 0 ? nextRaw : 0,
    hasMore: Boolean(info.has_more),
  }
}

/**
 * 拉一整集的弹幕（按 30 秒窗口顺序取，见头注释）。
 * 失败时返回空数组（字幕/弹幕失败不能影响播放）。
 */
export async function episodeDanmaku(options: { vid: string; seriesId: string; duration: number }): Promise<RawDanmaku[]> {
  const { vid, seriesId } = options
  const duration = Math.max(1, Number(options.duration) || 0)
  const hit = danmakuCache.get(vid)
  if (hit && Date.now() - hit.at < DANMAKU_TTL) return hit.list

  const durationMs = Math.round(duration * 1000)
  const maxWindows = Math.min(20, Math.ceil(durationMs / DANMAKU_WINDOW_MS) + 4)
  const picked = new Map<string, RawDanmaku>()
  let start = 0
  const seen = new Set<string>()

  for (let round = 0; round < maxWindows; round++) {
    if (seen.has(String(start))) break
    seen.add(String(start))
    const page = await signedPost(`/novel/commentapi/comment/list/${encodeURIComponent(vid)}/v1/`, {
      comment_source: Number(DANMAKU_SOURCE),
      server_channel: Number(DANMAKU_CHANNEL),
      group_id: vid,
      group_type: 30,
      comment_type: 20,
      sort: 1,
      business_param: {
        book_id: seriesId,
        start_offset_time: Math.max(0, Math.trunc(start)),
        playlet_item_duration: durationMs,
        need_danmaku_guide_type: [1, 3, 4, 2],
      },
      count: 90,
      cursor: "",
      aid: 8662,
      compliance_status: 0,
    }, { "comment-source": DANMAKU_SOURCE, "server-channel": DANMAKU_CHANNEL })

    const parsed = parseDanmakuPage(page)
    for (const item of parsed.list) {
      if (item.time > duration + 3) continue
      if (!picked.has(item.id)) picked.set(item.id, item)
    }
    const next = parsed.nextStart > start ? parsed.nextStart : start + DANMAKU_WINDOW_MS
    if (next >= durationMs) break
    start = next
  }

  const list = [...picked.values()].sort((a, b) => a.time - b.time)
  danmakuCache.set(vid, { at: Date.now(), list })
  return list
}

async function strongStreams(vid: string): Promise<StreamOption[]> {
  const { entries, keySeed } = await strongVideoModel(vid)
  const out: StreamOption[] = []
  for (const [key, value] of entries) {
    const row: any = value && typeof value === "object" ? value : {}
    const meta: any = row.video_meta ?? row
    const label = String(meta.definition ?? row.quality_desc ?? meta.vheight ?? meta.height ?? row.quality ?? key)
    // 真实像素：`video_meta` 的 vwidth/vheight（或顶层同名）优先；比 definition 标签可靠
    const [pixelWidth, pixelHeight] = [[row.vwidth, row.vheight], [row.width, row.height], [meta.vwidth, meta.vheight], [meta.width, meta.height]]
      .map(pair => pair.map(Number))
      .find(pair => pair.every(value => Number.isFinite(value) && value > 0)) ?? [0, 0]
    let mediaURL = String(row.main_url ?? "").trim()
    if (mediaURL && !mediaURL.startsWith("http")) {
      const decoded = isSpadeUrl(mediaURL) ? decryptSpadeUrl(mediaURL, keySeed) : ""
      mediaURL = decoded || mediaAddressOf(row)
    }
    if (!mediaURL.startsWith("http")) mediaURL = mediaAddressOf(row)
    if (!mediaURL) continue
    out.push({
      url: mediaURL,
      quality: pixelWidth && pixelHeight ? Math.min(pixelWidth, pixelHeight) : qualityNumber(label),
      width: pixelWidth || undefined,
      height: pixelHeight || undefined,
      codec: String(meta.codec_type ?? ""),
      spade: String(row.spade_a ?? row.encrypt_info?.spade_a ?? ""),
    })
  }
  if (!out.length) throw new Error("红果没有返回可播放的地址")
  return out.sort((a, b) => a.quality - b.quality)
}

async function fetchStreams(vid: string): Promise<StreamOption[]> {
  try {
    return await strongStreams(vid)
  } catch (error) {
    // ⚠️ 2026-12：强签名通道被风控（空响应）时，官网公开直链对新版 `v1_` vid 仍然有效
    //    （实测 `https://hongguoduanju.com/video/public/<vid>/360p.mp4` → 200/206）。
    //    能播就行，比“点开一片黑”强。
    try {
      return await webStreams(vid)
    } catch {
      throw error
    }
  }
}

/**
 * 从一档视频里取一个可用地址。
 * 参考实现（zhoufuweigg/guoapp）里做了两件我们以前没做的事，都是真实存在的健壮性缺口：
 *  1. 个别 CDN 会把整条地址 **base64** 过一道 → 只认 http 开头就会「一集都拿不到」；
 *  2. 真正的备用地址在 `backup_url` / `backup_url_1` / `url_list` 里，主地址被墙/过期时可以顶上。
 */
function mediaAddressOf(row: any): string {
  if (!row || typeof row !== "object") return ""
  const candidates: string[] = []
  for (const key of ["main_url", "backup_url", "backup_url_1", "backup_url_2"]) {
    const value = row[key]
    if (typeof value === "string") candidates.push(value)
  }
  const list = row.url_list
  if (Array.isArray(list)) for (const item of list) if (typeof item === "string") candidates.push(item)
  for (const raw of candidates) {
    const text = raw.trim()
    if (text.startsWith("http")) return text
    if (text.length <= 16 || text.length > 4096) continue
    try {
      const bytes = base64Bytes(text)
      let decoded = ""
      for (let at = 0; at < bytes.length; at++) decoded += String.fromCharCode(bytes[at])
      const url = decoded.trim()
      if (url.startsWith("http")) return url
    } catch { /* 不是 base64，试下一个 */ }
  }
  return ""
}

/**
 * 官网公开直链（播放接口被风控时的兜底）。
 *
 * 实测（2026-10-22）：官网 `/player/{series_id}/{vid}` 的 SSR 里直接带着
 * `https://hongguoduanju.com/video/public/{vid}/{quality}p.mp4`，**零签名、非 CENC 加密**，
 * 可以直接交给 AVPlayer，不必过本地解密代理。
 * ⚠️ 不是每一集都有多档：实测该集只有 360p（其余档 404），所以这里是「能播就行」的最后一道保险。
 */
export async function webStreams(vid: string): Promise<StreamOption[]> {
  const qualities = [1080, 720, 540, 480, 360]
  for (const quality of qualities) {
    const url = `https://hongguoduanju.com/video/public/${encodeURIComponent(vid)}/${quality}p.mp4`
    try {
      const response = await withTimeout(fetch(url, { headers: { "user-agent": WEB_UA, range: "bytes=0-1" } }), 8000, "官网直链")
      if (response.status === 206 || response.status === 200) {
        return [{ url, quality, codec: "h264", spade: "" }]
      }
    } catch { /* 试下一档 */ }
  }
  throw new Error("官网也没有这集的可播地址")
}

/**
 * 备用播放接口（参考实现 zhoufuweigg/guoapp 用的就是它）。
 *
 * 为什么需要：红果 App 的 `/novel/player/video_model/v1/` 现在**稳定返回空包**（实测连打 3 次都是），
 * 说明 lite 签名已经不够 — 它要 x-helios + x-medusa，而这两个算法参考实现也没实现，
 * 他们选择了这个第三方解析接口（返回 `v2.<hex>.<base64>`，自定义异或 + AES-CBC）。
 *
 * ⚠️ 它只作为**兜底**：失败/超时就继续退回官网公开直链（360p），不让播放挂掉。
 */
export async function backupStreams(seriesId: string, vid: string): Promise<StreamOption[]> {
  const reference = JSON.stringify({ content_type: 1004, series_id: seriesId, vid, video_platform: 3 })
  const data = Data.fromString(reference)
  if (!data) throw new Error("备用播放接口参数编码失败")
  const url = `https://djapi.999888456.xyz/api/hongguo/play?id=${encodeURIComponent(data.toBase64String())}`
  const response = await withTimeout(fetch(url, {
    headers: { "user-agent": WEB_UA, referer: "https://hongguoduanju.com/", accept: "application/json,text/plain,*/*" },
  }), 10000, "备用播放接口")
  if (!response.ok) throw new Error(`备用播放接口返回 ${response.status}`)
  const payload = decodeBackupPayload(await response.text())
  const rows: any[] = asArray(payload?.key_urls)
  const out: StreamOption[] = []
  for (const row of rows) {
    const mediaURL = String(row?.src ?? "").trim()
    if (!mediaURL.startsWith("http")) continue
    const digits = String(row?.name ?? "").replace(/[^0-9]/g, "")
    out.push({ url: mediaURL, quality: digits ? Number(digits) : 0, codec: "", spade: String(row?.spade_a ?? "") })
  }
  if (!out.length) throw new Error("备用播放接口没有返回可用地址")
  return out.sort((a, b) => a.quality - b.quality)
}

/** `v2.<hex>.<base64>` → 明文 JSON。算法与参考实现逐行对应（异或掩码 + 自定义移位 + AES-CBC）。 */
export function decodeBackupPayload(text: string): any {
  const trimmed = text.trim()
  if (!trimmed.startsWith("v2.")) return parseJsonSafe(trimmed)
  const parts = trimmed.split(".")
  if (parts.length < 3) throw new Error("备用播放接口响应格式异常")
  const encoded = Array.from(hexToBytes(parts[1].slice(4)))
  if (encoded.length < 32) throw new Error("备用播放接口响应密钥无效")
  const MASK = [104, 64, 70, 166, 190, 168, 143, 130, 225, 254, 251, 217, 196, 34, 45, 60, 29, 20, 103, 105]
  const material = new Uint8Array(encoded.length)
  for (let index = 0; index < encoded.length; index++) {
    const previous = index > 0 ? encoded[index - 1] : 109
    const slot = index % MASK.length
    const salt = MASK[slot] ^ ((90 + 13 * slot) & 0xff) ^ 85
    const shifted = (encoded[index] + 215 - 11 * index) & 0xff
    material[index] = (previous ^ salt ^ rol8(shifted, 3)) & 0xff
  }
  const cipher = base64Bytes(parts[2])
  const plain = decryptCbc(material.subarray(0, 16), material.subarray(16, 32), cipher)
  if (!plain.length) throw new Error("备用播放接口响应解密失败")
  const padding = plain[plain.length - 1]
  const end = padding >= 1 && padding <= 16 && plain.length >= padding ? plain.length - padding : plain.length
  let json = ""
  for (let at = 0; at < end; at++) json += String.fromCharCode(plain[at])
  return parseJsonSafe(json)
}

/** 选择就近清晰的档位。
 *  规则（对齐「手动选档不自动降级」的直觉）：
 *   1. 有 `>= 目标` 的档 ⇒ 取其中**最小**的那档（既不降级，也不白拉更大的体积）；
 *   2. 一档都不够 ⇒ 取**最高**的一档（而不是「就近似」—— 那会在 360/720 之间选 360）。
 *  注：codec_type 的 bytevc1 / bytevc2 实测 stsd 都是 hvc1（HEVC），iOS 均可硬解，
 *  所以不做编码过滤，只按体积与清晰度权衡。 */
export function pickStream(options: StreamOption[], preferred = 720): StreamOption {
  if (!options.length) throw new Error("没有可用的清晰度")
  const sorted = [...options].sort((a, b) => a.quality - b.quality)
  if (preferred <= 0) return sorted[sorted.length - 1]
  return sorted.find(option => option.quality >= preferred) ?? sorted[sorted.length - 1]
}

// ---------------------------------------------------------------- 网页浏览（SSR JSON）

function extractJson(html: string, marker: string): any {
  const at = html.indexOf(marker)
  if (at < 0) return null
  const start = html.indexOf("{", at)
  if (start < 0) return null
  let depth = 0, inString = false, escaped = false
  for (let i = start; i < html.length; i++) {
    const c = html[i]
    if (inString) {
      if (escaped) escaped = false
      else if (c === "\\") escaped = true
      else if (c === '"') inString = false
      continue
    }
    if (c === '"') inString = true
    else if (c === "{") depth++
    else if (c === "}") {
      depth--
      if (depth === 0) {
        try { return parseJsonSafe(html.slice(start, i + 1)) } catch { return null }
      }
    }
  }
  return null
}

function loaderOf(html: string): Record<string, any> {
  const data = extractJson(html, "_ROUTER_DATA")
  return (data?.loaderData ?? {}) as Record<string, any>
}

function loaderPage(loader: Record<string, any>, prefixes: string[]): any {
  for (const name of prefixes) {
    const value = loader[name]
    if (value && typeof value === "object" && Object.keys(value).length) return value
  }
  for (const key of Object.keys(loader)) {
    for (const name of prefixes) {
      const stem = name.replace(/\$$/, "")
      const value = loader[key]
      if (stem && key.startsWith(stem) && value && typeof value === "object" && Object.keys(value).length) return value
    }
  }
  return {}
}

async function webGet(path: string, userAgent = WEB_UA): Promise<string> {
  const response = await withTimeout(fetch(WEB_HOST + path, {
    headers: { "user-agent": userAgent, accept: "text/html,application/json;q=0.9,*/*;q=0.8", "accept-language": "zh-CN,zh;q=0.9" },
  }), WEB_TIMEOUT, "红果官网")
  if (!response.ok) throw new Error(`官网返回 ${response.status}`)
  return await response.text()
}

function htmlDecode(value: string): string {
  return value.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
}

function toDrama(raw: any, category = ""): Drama | null {
  if (!raw || typeof raw !== "object") return null
  const data = raw.video_data && typeof raw.video_data === "object" ? raw.video_data : raw
  const id = String(data.series_id_str ?? data.series_id ?? raw.series_id_str ?? raw.series_id ?? data.id ?? raw.id ?? "")
  if (!/^\d{6,}$/.test(id)) return null
  // 榜单接口没有 episode_cnt，但它给了完整的 episodeVids / vid_list，长度就是集数
  const vidList: any[] = Array.isArray(data.vid_list) ? data.vid_list
    : Array.isArray(data.episodeVids) ? data.episodeVids
    : Array.isArray(raw.episodeVids) ? raw.episodeVids
    : Array.isArray(raw.vid_list) ? raw.vid_list
    : []
  const count = Number(data.episode_cnt ?? raw.episode_cnt ?? data.series_episode_info?.episode_cnt ?? 0) || vidList.length
  const label = count ? `共 ${count} 集` : String(data.episode_right_text ?? raw.episode_right_text ?? "")
  const tags = asArray(data.category_list ?? data.tags ?? raw.tags).map((t: any) => String(t?.name ?? t ?? "")).filter(Boolean)
  // 榜榜单行带的是「评分9.3 / 9487万热度 / 198.5万收藏 / 604.8万点赞」这种**已格式化好的文案**，
  // 以前全被丢掉 → 榜单上只剩一个「No.1」。这里原样保留，UI 直接用。
  const text = (value: unknown) => String(value ?? "").trim()
  const score = text(raw.scoreText ?? data.scoreText ?? data.series_score).replace(/^评分\s*/, "").replace(/\s*分$/, "") || undefined
  const heat = text(raw.heatText ?? data.heatText ?? data.hot_score_data?.text ?? raw.hot_score_data?.text) || undefined
  const favorites = text(raw.favoriteText ?? data.favoriteText ?? data.favorite_text) || undefined
  const likes = text(raw.likeText ?? data.likeText ?? data.like_text) || undefined
  const statusTag = text(Array.isArray(raw.statusTags) ? raw.statusTags[0] : raw.statusTags) || undefined
  return {
    id,
    title: String(data.series_title ?? data.series_name ?? data.title ?? raw.series_name ?? raw.title ?? id),
    cover: String(data.series_cover ?? data.cover ?? raw.series_cover ?? ""),
    intro: String(data.series_intro ?? data.video_desc ?? raw.series_intro ?? ""),
    episodeCount: count,
    episodeLabel: label,
    tags: tags.slice(0, 6),
    hot: heat ?? "",
    rank: Number(raw.rank ?? 0) || 0,
    score,
    favorites,
    likes,
    statusTag,
  }
}

export async function home(): Promise<HomeSection[]> {
  return (await homeFeed()).sections
}

export type Banner = { id: string; title: string; cover: string; tags: string[]; intro: string }
export type HomeFeed = { sections: HomeSection[]; banners: Banner[] }

function sectionsOf(page: any): HomeSection[] {
  const sections: HomeSection[] = []
  for (const section of asArray(page.homeSections)) {
    const items = asArray(section?.video_list).map((v: any) => toDrama(v)).filter(Boolean) as Drama[]
    if (items.length) sections.push({
      key: String(section.tab_type ?? sections.length),
      tabType: String(section.tab_type ?? ""),
      title: String(section.tab_name ?? "推荐"),
      items,
    })
  }
  return sections
}

/**
 * 首页顶部轮播数据。
 * 实测（2026-10）`page.mBannerList` 5 条（移动端）/ `bannerList` 4 条（PC 版）。
 * ⚠️ 每张 `background_cover` 是 **竖版 1170×2160** 海报（比例 1:1.846）——官方 H5 的
 *    容器高度就是图片自然高度（1rem=10vw，18.46154rem），即**不裁切**地铺满整宽，
 *    同时底部叠渐变 + 另一张「剧名图」`title_link`(960×540)。这里只取海报当底图，剧名用文字画。
 */
function bannersOf(page: any): Banner[] {
  const mobile: any[] = Array.isArray(page?.mBannerList) ? page.mBannerList : []
  const desktop: any[] = Array.isArray(page?.bannerList) ? page.bannerList : []
  const rows = mobile.length ? mobile : desktop
  const out: Banner[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    const id = String(row?.series_id ?? "").trim()
    const cover = String(row?.background_cover ?? row?.background_cover_pc ?? row?.series_cover ?? "").trim()
    if (!/^\d{6,}$/.test(id) || !cover.startsWith("http") || seen.has(id)) continue
    seen.add(id)
    out.push({
      id,
      title: String(row?.series_name ?? "").trim(),
      cover,
      tags: (Array.isArray(row?.tags) ? row.tags : []).map((t: any) => String(t?.name ?? t ?? "")).filter(Boolean).slice(0, 3),
      intro: String(row?.series_intro ?? "").trim(),
    })
  }
  return out
}

/** 首页一次取全：板块流 + 顶部轮播（同一份 SSR JSON，只发一次请求）。 */
export async function homeFeed(): Promise<HomeFeed> {
  const page = loaderOf(await webGet("/")).page ?? {}
  const sections = sectionsOf(page)
  if (!sections.length) throw new Error("官网没有返回首页内容")
  return { sections, banners: bannersOf(page) }
}

export async function category(slug: string, tag: string, page = 1): Promise<Page<Drama> & { tags: { slug: string; name: string }[] }> {
  const path = `/category/${slug}${tag ? "/" + tag : ""}?page=${Math.max(1, page)}`
  const data = loaderPage(loaderOf(await webGet(path)), ["category_$", "category_page", "category_"])
  const items = asArray(data.recommendList).map((v: any) => toDrama(v)).filter(Boolean) as Drama[]
  const rows: any[] = asArray(data.selectorList)
  const tags: { slug: string; name: string }[] = []
  for (const row of rows) for (const item of asArray(row?.items)) {
    tags.push({ slug: String(item.selector_item_id ?? ""), name: String(item.show_name ?? "") })
  }
  return { items, page: Number(data.pagination?.pageNum ?? page) || page, totalPages: Number(data.pagination?.totalPages ?? 1) || 1, tags }
}

export async function rank(key: string, page = 1): Promise<Page<Drama>> {
  const html = await webGet(`/rank/${key}?page=${Math.max(1, page)}`, BOT_UA)
  let rows: any[] = []
  let totalPages = 1
  const direct = loaderPage(loaderOf(html), [`rank_${key}/page`, `rank_${key}`, "rank_"])
  const content = direct.content && Object.keys(direct.content).length ? direct.content : direct
  if (asArray(content.rankList).length) {
    rows = asArray(content.rankList)
    totalPages = Number(content.pagination?.totalPages ?? 1) || 1
  } else {
    // 部分页面把榜单数据放在 runWindowFn 的 data-fn-args 里
    const match = html.match(/data-fn-args=(['"])([\s\S]*?)\1/)
    if (match) {
      try {
        const args = parseJsonSafe(htmlDecode(match[2]))
        const payload = Array.isArray(args) ? args[args.length - 1] : null
        rows = asArray(payload?.rankList)
        totalPages = Number(payload?.pagination?.totalPages ?? 1) || 1
      } catch { /* 忽略 */ }
    }
  }
  const items = rows.map((row: any) =>
    toDrama({ ...row, series_id: row.seriesId ?? row.id, series_title: row.title, series_cover: row.cover, series_intro: row.description })
  ).filter(Boolean) as Drama[]
  if (!items.length) throw new Error("榜单暂时没有数据")
  return { items, page, totalPages }
}

/** 四个频道各自的「题材」标签（红果站内真实分类）。取一次缓存 10 分钟。 */
let tagCache: { at: number; groups: CategoryInfo[] } | null = null
export async function allCategoryTags(force = false): Promise<CategoryInfo[]> {
  if (!force && tagCache && Date.now() - tagCache.at < 600000) return tagCache.groups
  const groups = await Promise.all(CATEGORIES.map(async item => {
    try {
      const page = await category(item.slug, "", 1)
      return { slug: item.slug, name: item.name, tags: page.tags }
    } catch {
      return { slug: item.slug, name: item.name, tags: [] }
    }
  }))
  tagCache = { at: Date.now(), groups }
  return groups
}

export type SearchResult = { items: Drama[]; page: number; totalPages: number; hasMore: boolean; total: number }

export type PagingState = { returned: number; cursor: number; totalPages: number; total: number; loaded: number; serverSaysMore?: boolean }

/**
 * 翻页决策（**只看硬事实**）：
 *  - `returned > 0`：服务端说还有 / 页数余额 / 条数没拉齐，任一为真就继续；
 *  - `returned === 0`：只有「总数已拉齐 / 页码已超过 totalPages」才算真到底；
 *    否则标 suspicious（服务端返空但自称还有）→ 上层当临时故障重试，**不显示「已经到底了」**。
 *  - `cursor >= 40`：硬上限，防服务端一直说「还有」时无限请求。
 *
 * `serverSaysMore` 是必要的：有些站源（Pornhub）根本没有 `totalCount`，
 * 只能按「这一页是不是满页」自己给 `hasMore`；不看它就会把满页当最后一页。
 */
export function pagingDecision(state: PagingState): { more: boolean; suspicious: boolean } {
  const { returned, cursor, totalPages, total, loaded, serverSaysMore } = state
  if (cursor >= 40) return { more: false, suspicious: false }
  const claimsMore = serverSaysMore === true || (total > 0 && loaded < total) || cursor < totalPages
  if (returned > 0) return { more: claimsMore, suspicious: false }
  const suspicious = claimsMore && cursor <= Math.max(totalPages, 1)
  return { more: suspicious, suspicious }
}

/**
 * 还能不能翻下一页。
 *
 * ⚠️ 三个判据取**并**，而且以「还剩多少」为准：
 *   · `hasMore` —— 服务端自己的信号，实测会提前变 false；
 *   · `page < totalPages` —— 页码维度；
 *   · `loaded < total` —— **条数维度，最靠谱**：只要总数还没拉完就继续。
 * 只有「这一页拿回 0 条」才是硬终止（由调用方判断）。
 */
export function searchHasMore(itemCount: number, serverSaysMore: boolean, page: number, totalPages: number, total = 0, loaded = 0): boolean {
  if (itemCount <= 0) return false
  if (serverSaysMore) return true
  if (page < totalPages) return true
  return total > 0 && loaded < total
}

/**
 * 站内搜索（**可分页**）。
 *
 * ⚠️ 2026-10-30：官网 `/search/{kw}` 已改成**客户端渲染**的 SPA（页面里只剩
 *   `_MODERNJS_ROUTE_MANIFEST`，没有 `_ROUTER_DATA`），旧解析恒返 0 条 ——
 *   而季链发现 `discoverSeasons()` 就建在搜索上，所以**详情页的「季」也跟着整排消失**。
 *   改用它给 H5 搜索页自己用的 JSON 接口：
 *     GET /api/search/result/?query=<kw>&page=<n>
 *
 * 分页语义（实测 2026-10-30）——只认 `page`：
 *   · `page=1..11` 逐页不重复，`page=12` 返空；
 *   · `offset` / `count` / `pageNum` / `page_num` 全部**被忽略**（恒回第 1 页）；
 *   · 一页固定 **10 条**，响应带 `totalCount` / `totalPages` / `hasMore`。
 *   返回 `searchList[].video_data`，字段与 `toDrama()` 完全同构。
 */
export async function searchPage(keyword: string, page = 1): Promise<SearchResult> {
  const word = keyword.trim()
  if (!word) return { items: [], page: 1, totalPages: 1, hasMore: false, total: 0 }
  const wanted = Math.max(1, Math.floor(page))
  let lastError: unknown = null
  // 两次机会：翻页途中偶发 429/超时很常见（一次失败就当「到底了」是错的）
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const text = await webGet(`/api/search/result/?query=${encodeURIComponent(word)}&page=${wanted}`)
      const data = parseJsonSafe(text)
      const rows: any[] = asArray(data?.searchList)
      const items: Drama[] = []
      const seen = new Set<string>()
      for (const row of rows) {
        const drama = toDrama(row, "短剧")
        if (drama && !seen.has(drama.id)) { seen.add(drama.id); items.push(drama) }
      }
      const total = Number(data?.totalCount ?? 0) || 0
      const totalPages = Math.max(1, Number(data?.totalPages ?? 1) || 1)
      const serverPage = Number(data?.pageNum ?? wanted) || wanted
      // ⚠️ 两个判据取并：服务端的 `hasMore` 偶尔会提前变 false，
      //   而 `pageNum < totalPages` 是硬事实 —— 任一为真就继续翻。
      const hasMore = searchHasMore(items.length, data?.hasMore === true, serverPage, totalPages, total, serverPage * 10)
      return { items, page: Math.max(serverPage, wanted), totalPages, hasMore, total }
    } catch (error) {
      lastError = error
      if (attempt === 0) await delay(250)
    }
  }
  throw lastError instanceof Error ? lastError : new Error("搜索失败")
}

/** 只要第一页（季链发现 / 失效修复 / 外部站源用）。 */
export async function search(keyword: string): Promise<Drama[]> {
  return (await searchPage(keyword, 1)).items
}

// ---------------------------------------------------------------- 季（跨季连播）
//
// 红果的详情接口里**没有任何「季关联」字段**（seriesDetail 只有基础字段），
// 所以季与季只能靠**标题**关联：
//   1. 剥掉「第X季/第X部」得到剧名基名与季号；
//   2. 用基名搜一次，把基名相同的兄弟季全收进来（站内搜索硬上限 10 条）；
//   3. 遇到没被搜到的季（如万妖图录传 13 季只会回 10 条），
//      再用「{基名}第N季」定向搜——实测目标季必定是第 1 条。

const CN_DIGIT: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
const CN_TEXT = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九"]

function cnToNumber(text: string): number {
  if (!text) return 0
  if (/^\d+$/.test(text)) return Number(text)
  if (text === "十") return 10
  const at = text.indexOf("十")
  if (at < 0) return CN_DIGIT[text] ?? 0
  const head = at === 0 ? 1 : (CN_DIGIT[text[0]] ?? 0)
  const tail = at === text.length - 1 ? 0 : (CN_DIGIT[text[at + 1]] ?? 0)
  return head * 10 + tail
}

export function numberToCn(value: number): string {
  if (value < 10) return CN_TEXT[value]
  if (value === 10) return "十"
  if (value < 20) return "十" + CN_TEXT[value - 10]
  const tens = Math.floor(value / 10), ones = value % 10
  return CN_TEXT[tens] + "十" + (ones ? CN_TEXT[ones] : "")
}

/** 去掉空白与中英标点，用于跨季名对齐（红果的标题并不统一，带不带冒号都有）。 */
export function normalizeTitle(title: string): string {
  return title.replace(/[\s：:！!？?，,。.、·・\-—_…~「」『』《》〈〉（）()\[\]【】'"“”‘’]/g, "").toLowerCase()
}

export type SeasonInfo = { base: string; season: number; hasMarker: boolean }

/** 从标题里抽出「剧名基名 + 季号」。 */
export function parseSeason(title: string): SeasonInfo {
  const text = title.trim()
  const marker = /第\s*(十[一二三四五六七八九]?|[一二三四五六七八九]|\d{1,3})\s*(季|部|辑)/g
  let match: RegExpExecArray | null = null
  let last: RegExpExecArray | null = null
  while ((match = marker.exec(text)) !== null) last = match
  if (last) {
    const season = cnToNumber(last[1])
    if (season >= 1 && season <= 99) {
      const base = text.slice(0, last.index) + text.slice(last.index + last[0].length)
      // 「持械入宋：第一季」剥完会留下尾冒号，去掉尾部分隔符再当基名用
      return { base: base.replace(/[\s：:·・\-—_]+$/, "").trim(), season, hasMarker: true }
    }
  }
  // 没有「第X季」的写法：结尾 1~2 位数字（例：美颜系统开挂，大佬全跪下2）
  const tail = /^(.*[^\d])(\d{1,2})$/.exec(text)
  if (tail && normalizeTitle(tail[1]).length >= 4) {
    const season = Number(tail[2])
    if (season >= 2 && season <= 30) return { base: tail[1].trim(), season, hasMarker: false }
  }
  return { base: text, season: 1, hasMarker: false }
}

export type SeasonRecord = { id: string; title: string; season: number; episodes?: number }

const seasonCache = new Map<string, Map<number, SeasonRecord>>()
/** 上一次跑季发现的时间：缓存里有缺号时允许重跑，但 1 分钟内不重复跑 */
const seasonCheckedAt = new Map<string, number>()

/** 1..最大季 里有没有缺号（有缺号说明上次没找全，值得重跑） */
function seasonChainHasGaps(chain: Map<number, SeasonRecord>): boolean {
  if (!chain.size) return true
  const max = Math.max(...chain.keys())
  for (let season = 1; season <= max; season++) if (!chain.has(season)) return true
  return false
}

/** 季链持久化：上次算过的季不用每次重搜（首次发现很慢，后续秒开） */
const SEASON_KEY = "hongguo_season_chain_v1"
let seasonLoaded = false

function loadSeasonChain(): void {
  if (seasonLoaded) return
  seasonLoaded = true
  try {
    const saved = Storage.get<Record<string, SeasonRecord[]>>(SEASON_KEY)
    for (const key of Object.keys(saved ?? {})) {
      const chain = new Map<number, SeasonRecord>()
      for (const record of (saved as any)[key] as SeasonRecord[]) {
        if (record?.id) chain.set(record.season, record)
      }
      if (chain.size) seasonCache.set(key, chain)
    }
  } catch { /* ignore */ }
}

function saveSeasonChain(): void {
  try {
    const out: Record<string, SeasonRecord[]> = {}
    for (const [key, chain] of seasonCache) out[key] = [...chain.values()]
    Storage.set(SEASON_KEY, out)
  } catch { /* ignore */ }
}

function remember(baseKey: string, record: SeasonRecord): void {
  let chain = seasonCache.get(baseKey)
  if (!chain) { chain = new Map<number, SeasonRecord>(); seasonCache.set(baseKey, chain) }
  if (!chain.has(record.season)) { chain.set(record.season, record); saveSeasonChain() }
}

export function cachedSeasons(title: string): SeasonRecord[] {
  loadSeasonChain()
  const info = parseSeason(title)
  const chain = seasonCache.get(normalizeTitle(info.base))
  if (!chain) return []
  return [...chain.values()].sort((a, b) => a.season - b.season)
}

/**
 * 本次会话里已确认「能打开」/「打不开」的 series_id。
 *
 * ⚠️ 存在的意义：季链是拿「基名 + 季号」去站内搜索**猜**出来的，
 *  猜到的条目可能是已下架 / 已改 ID 的（详情接口对这类 id 一律回「服务异常」）。
 *  直接把猜到的条目列进「季」那排，用户就会看见一个永远打不开的季。
 *  所以：**先验证、再收录**——「没有的就不加进去」。
 */
const verifiedSeries = new Set<string>()
const deadSeries = new Set<string>()

/** 一个 series_id 的三种状态：
 *  - `"alive"`　能打开且至少有 1 集
 *  - `"missing"` **确认**不存在（上游回「服务异常」）—— 只有这种才允许判死
 *  - `"unknown"` 断网 / 超时 / 上游抖动 —— 什么都不做，下次再试
 *
 *  ⚠️ 一定要区分后两者：以前把它们压成一个 `boolean`，于是「飞行模式下点一次
 *  「检查失效记录」」会把收藏和历史当成「确实已下架」逐条删掉（不可逆的数据丢失）。 */
export type SeriesState = "alive" | "missing" | "unknown"

/** 这个 series_id 真的能打开吗（能打开且至少有 1 集才算数）。
 *  ⚠️ 只有「这个 id 不存在」（MissingError）才算 missing；断网这类瞬时失败一律 unknown，
 *  既不写黑名单、也不让调用方删数据。 */
export async function seriesExists(id: string): Promise<SeriesState> {
  // ⚠️ dead 必须在 verified 之前判：`detail` 拿到详情时就会写 verifiedSeries，
  // 而「详情成功但一集都没有」又会写 deadSeries——同一个 id 可能两个集合都在，
  // 先看 verified 就会出现「第一次判死、第二次判活」的翻转。
  if (deadSeries.has(id)) return "missing"
  if (verifiedSeries.has(id)) return "alive"
  try {
    // ⚠️ 必须绕过缓存：这个函数就是用来判断「红果上还有没有这部剧」的，
    //    吃了详情缓存就会永远判「还在」，一键清理会彻底失效。
    const data = await detail(id, { fresh: true })
    if (!data.episodes.length) { deadSeries.add(id); return "missing" }
    verifiedSeries.add(id)
    return "alive"
  } catch (reason) {
    if (reason instanceof MissingError) { deadSeries.add(id); return "missing" }
    return "unknown"
  }
}

/** 并发（小池）验证一批候选，保持原顺序。selfId 直接放行（调用方已经加载过它了）。 */
async function verifiedOnly<T extends { id: string }>(records: T[], selfId: string, pool = 4): Promise<T[]> {
  const out: T[] = []
  for (let i = 0; i < records.length; i += pool) {
    const slice = records.slice(i, i + pool)
    const keep = await Promise.all(slice.map(async record => (record.id === selfId || (await seriesExists(record.id)) === "alive") ? record : null))
    for (const record of keep) if (record) out.push(record)
  }
  return out
}

/**
 * 记录里的 id 失效时的**自动修复**：拿剧名回站内再找一次。
 *
 * 现实来由：老版本把 19 位 id 当 JS 数字解析过（见 `parseJsonSafe`），
 * 存进收藏 / 历史的 id 是被四舍五入过的，这串在红果查不到 → 点开就「服务异常」。
 * 同名剧还在，重新搜一次就能把记录接回去（比让用户手动删掉好得多）。
 */
export async function repairDrama(record: { id: string; title: string }): Promise<Drama | null> {
  const wanted = parseSeason(record.title)
  const wantedBase = normalizeTitle(wanted.base)
  try {
    const list = await search(record.title)
    for (const item of list) {
      if (item.id === record.id) continue
      const parsed = parseSeason(item.title)
      if (normalizeTitle(parsed.base) !== wantedBase || parsed.season !== wanted.season) continue
      if ((await seriesExists(item.id)) !== "alive") continue
      return item
    }
  } catch { /* 修不好就走原来的失效流程 */ }
  return null
}

/** 用基名搜一次，把同基名的兄弟季全部收进缓存。 */
export async function discoverSeasons(title: string, selfId: string): Promise<SeasonRecord[]> {
  loadSeasonChain()
  const info = parseSeason(title)
  const baseKey = normalizeTitle(info.base)
  const chain = seasonCache.get(baseKey)
  if (chain && chain.size > 1) {
    const checkedRecently = Date.now() - (seasonCheckedAt.get(baseKey) ?? 0) < 60_000
    // 齐全（1..N 无缺号）直接返回；有缺号则重跑一次（但 1 分钟内不重复）
    if (!seasonChainHasGaps(chain) || checkedRecently) return [...chain.values()].sort((a, b) => a.season - b.season)
  }
  seasonCheckedAt.set(baseKey, Date.now())
  remember(baseKey, { id: selfId, title, season: info.season })

  const found: SeasonRecord[] = []
  const seen = new Set<string>([selfId])
  const collect = (dramas: Drama[]) => {
    for (const drama of dramas) {
      const parsed = parseSeason(drama.title)
      if (normalizeTitle(parsed.base) !== baseKey) continue
      if (seen.has(drama.id)) continue
      seen.add(drama.id)
      found.push({ id: drama.id, title: drama.title, season: parsed.season, episodes: drama.episodeCount })
    }
  }

  try {
    // ① 基名搜索最多 4 页：同一部剧的季通常散在 1~3 页
    //    （实测《万妖图录传》14 季：第 1 页 1/12/13/14、第 2 页 2/6/7/8/9/10/11、第 3 页 3/4/5）
    for (let page = 1; page <= 4; page++) {
      const result = await searchPage(info.base, page).catch(() => null)
      if (!result || !result.items.length) break
      collect(result.items)
      if (!result.hasMore && !(result.total > page * result.items.length)) break
    }

    // ② 还没出现的号（不连续季）→ 直接搜「基名第N季」拿一条。
    //    ⚠️ 这里**不再逐个 seriesExists 校验**：一季一次详情 ≈ 5s，14 季能把详情页拖到 150s；
    //    搜索结果本身就来自同一个接口，点进去打不开时详情页会报错并保留当前季。
    const known = new Set<number>([info.season, ...found.map(item => item.season)])
    const maxSeason = Math.max(1, ...known)
    const missing: number[] = []
    for (let season = 2; season <= Math.min(maxSeason + 2, 30) && missing.length < 3; season++) {
      if (!known.has(season)) missing.push(season)
    }
    const probes = missing.map(async season => {
      const list = await search(`${info.base}第${numberToCn(season)}季`).catch(() => [] as Drama[])
      for (const drama of list) {
        const parsed = parseSeason(drama.title)
        if (normalizeTitle(parsed.base) !== baseKey || parsed.season !== season) continue
        return { id: drama.id, title: drama.title, season, episodes: drama.episodeCount } as SeasonRecord
      }
      return null as SeasonRecord | null
    })
    for (const hit of await Promise.all(probes)) {
      if (hit && !seen.has(hit.id)) { seen.add(hit.id); found.push(hit) }
    }

    for (const record of found) remember(baseKey, record)
  } catch { /* 季链发现失败不该影响播放 */ }
  return cachedSeasons(title)
}

/** 找第 season 季；缓存里没有就用「{基名}第N季」定向搜一次。 */
export async function findSeason(title: string, selfId: string, season: number): Promise<SeasonRecord | null> {
  const info = parseSeason(title)
  const baseKey = normalizeTitle(info.base)
  const cached = seasonCache.get(baseKey)?.get(season)
  if (cached && (await seriesExists(cached.id)) === "alive") return cached
  if (season === info.season) {
    const record = { id: selfId, title, season }
    remember(baseKey, record)
    return record
  }
  try {
    const list = await search(`${info.base}第${numberToCn(season)}季`)
    for (const drama of list) {
      const parsed = parseSeason(drama.title)
      if (normalizeTitle(parsed.base) !== baseKey) continue
      if (parsed.season !== season) continue
      // ⚠️ 搜到的条目也要验证：搜索结果里可能有已下架的
      if ((await seriesExists(drama.id)) !== "alive") continue
      const record = { id: drama.id, title: drama.title, season }
      remember(baseKey, record)
      return record
    }
  } catch { /* ignore */ }
  return null
}
