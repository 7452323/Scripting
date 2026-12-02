/**
 * Pornhub 短片源（cn.pornhub.com）—— 全部数据来自站点自己的公开通道，零登录、零签名。
 *
 * ① 列表：`GET /webmasters/search?…`
 *    - 这是站点给「站长」用的公开 JSON 接口，**不需要 key**；
 *    - `search` / `page` / `ordering`（newest|mostviewed）/ `period`（weekly|monthly|alltime）/ `tags[]` 都生效；
 *    - 一页 30 条，`page` 能一直翻（实测 p50 / p51 / p200 完全不重复）。
 *    - 实测 `ordering=toprated`、`category=`、`duration=` **被忽略**（返回和默认一样），所以不用它们。
 *
 * ② 详情：`GET /view_video.php?viewkey=<vkey>`
 *    - 页面里 `var flashvars_<id> = {…}` 有标题 / 时长 / 封面 / 清晰度清单 / 下一部；
 *    - 页面正文里还有观看数、点赞数、上传者、分类、发布时间（都是明文 HTML，正则取）。
 *
 * ③ 取流：flashvars 里 `format=mp4` 的 `get_media` 接口 → 返回 240/480/720/1080 的 **mp4 直链**
 *    - ⚠️ 这个接口**必须带同一页返回的 Set-Cookie**（少任何一个 cookie 都只回 `[]`）；
 *    - 直链带 IP 白名单 + `validto`（约 2 小时），所以按 15 分钟缓存，过期自动重取；
 *    - 直链有防盗链：播放时必须带 `referer` / `user-agent`
 *      → 交给 `AVPlayer.setSource(url, { headers })`（Scripting 支持自定义请求头）。
 *
 * 目录页 `/shorties`（竖屏短片）是纯前端渲染，HTML 里只有几条，翻页要跑它的 JS，所以不接。
 */

import { fetch } from "scripting"
import type { Drama, DramaDetail, Episode, SearchResult, StreamOption } from "./client"
import { countryInfo, countryTag } from "./country"
import { dbg } from "./debug"

const BASE = "https://cn.pornhub.com"
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
const ACCEPT_LANGUAGE = "zh-CN,zh;q=0.9"

/** 播放直链的防盗链请求头（AVPlayer 那边原样带上）。 */
const MEDIA_HEADERS: Record<string, string> = {
  "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  referer: `${BASE}/`,
}

/** 列表缓存：翻回上一页不用再打一次接口。 */
const LIST_TTL = 3 * 60 * 1000
/** 详情页缓存（1.5MB 的 HTML，别重下）。 */
const PAGE_TTL = 10 * 60 * 1000
/** 播放直链缓存（直链 2 小时过期，留足余量）。 */
const MEDIA_TTL = 15 * 60 * 1000

type PageCache = { at: number; vkey: string; html: string; cookie: string; flashvars: any }
const pageCache = new Map<string, PageCache>()
const listCache = new Map<string, { at: number; items: Drama[] }>()
const mediaCache = new Map<string, { at: number; options: StreamOption[] }>()

// ---------------------------------------------------------------- 工具

function decode(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCharCode(Number(dec)))
    .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
    .trim()
}

/**
 * `set-cookie` 在 Scripting 的 fetch 里是**一条**合并字符串（多条用逗号连起来），
 * 而 `expires=Fri, 30 Oct 2026 …` 里也有逗号 —— 所以只能按「逗号 + name=」切。
 */
export function cookieFromSetCookie(raw: string): string {
  if (!raw) return ""
  const parts = raw.split(/,\s*(?=[A-Za-z_][A-Za-z0-9_.\-]*=)/)
  const pairs: string[] = []
  for (const part of parts) {
    const first = part.split(";")[0].trim()
    if (first.includes("=")) pairs.push(first)
  }
  return pairs.join("; ")
}

/** 秒 → `11:26` */
function durationText(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const pad = (value: number) => String(value).padStart(2, "0")
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(total % 60)}` : `${minutes}:${pad(total % 60)}`
}

/** `11:26` → 秒（列表接口给的就是这种文本） */
function durationSeconds(text: string): number {
  const digits = String(text ?? "").split(":").map(part => Number(part))
  if (digits.some(value => !Number.isFinite(value))) return 0
  if (digits.length === 3) return digits[0] * 3600 + digits[1] * 60 + digits[2]
  if (digits.length === 2) return digits[0] * 60 + digits[1]
  return digits[0] || 0
}

/** 观看数：`162K` → `16.2万`（列表接口给的是数字，自己格式化） */
function compactViews(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return ""
  if (value >= 100000000) return `${(value / 100000000).toFixed(1)}亿`
  if (value >= 10000) return `${(value / 10000).toFixed(1)}万`
  return String(Math.round(value))
}

/** 从页面里抠 flashvars 对象（含字符串感知的括号配平）。 */
function extractFlashvars(html: string): any {
  const at = html.indexOf("var flashvars_")
  if (at < 0) return null
  const start = html.indexOf("{", at)
  if (start < 0) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < html.length; i++) {
    const c = html[i]
    if (inString) {
      if (escaped) escaped = false
      else if (c === "\\") escaped = true
      else if (c === '"') inString = false
      continue
    }
    if (c === '"') { inString = true; continue }
    if (c === "{") depth++
    else if (c === "}") { depth--; if (depth === 0) return JSON.parse(html.slice(start, i + 1)) }
  }
  return null
}

function firstMatch(html: string, patterns: RegExp[]): string {
  for (const pattern of patterns) {
    const match = pattern.exec(html)
    if (match?.[1]) return decode(match[1])
  }
  return ""
}

/**
 * 页面里的 JSON-LD `VideoObject`。
 *
 * ⚠️ 这是**唯一靠得住的观看数/点赞数来源**：页面里有 **78 个** `class="views"`，
 * 绝大多数属于下方的「相关视频」；旧实现取第一个匹配 → 拿到的其实是别人视频的观看数
 * （实测页面上是 275K/268K/124K，而本片的真实值是 `userInteractionCount` 里的 14564）。
 * JSON-LD 另外还带 name / author / uploadDate / duration，一并当主来源。
 */
function extractVideoLd(html: string): any | null {
  const pattern = /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(html)) !== null) {
    const text = match[1].trim()
    if (!text) continue
    try {
      const value = JSON.parse(text)
      if (value && value["@type"] === "VideoObject") return value
    } catch { /* 不是合法 JSON，试下一个 */ }
  }
  return null
}

/** `PT00H11M26S` → 686 */
function isoDurationSeconds(value: unknown): number {
  const match = /P(?:(\d+)D)?T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?/.exec(String(value ?? ""))
  if (!match) return 0
  return Number(match[1] ?? 0) * 86400 + Number(match[2] ?? 0) * 3600 + Number(match[3] ?? 0) * 60 + Math.floor(Number(match[4] ?? 0))
}

/** JSON-LD 里的 `userInteractionCount`（WatchAction = 观看，另一个 = 点赞）。 */
function interactionCount(ld: any, kind: string): number {
  const rows: any[] = Array.isArray(ld?.interactionStatistic) ? ld.interactionStatistic : ld?.interactionStatistic ? [ld.interactionStatistic] : []
  for (const row of rows) {
    if (String(row?.interactionType ?? "").includes(kind)) return Number(row?.userInteractionCount ?? 0) || 0
  }
  return 0
}

/** `2026-08-19T13:26:46+00:00` → `2026-08-19` */
function isoDate(value: unknown): string {
  const time = Date.parse(String(value ?? ""))
  if (!Number.isFinite(time)) return ""
  const date = new Date(time)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

// ---------------------------------------------------------------- 网络层（2026-10-31 重构）
//
// 实测：`cn.pornhub.com` / `www.pornhub.com` 的 webmasters 响应会被 CDN **随机中途掐断**
// （~50% 失败，IncompleteRead / RemoteDisconnected），换编码/换主机都无法避免；
// 而 Scripting 的 `fetch` 遇到断流**不报错、只挂着** —— 这就是「一直在搜索」的根源。
//
// 所以：**同一请求并发 3 份 + 5 秒硬超时 + 跨主机重试**，谁先完整回来用谁。

const HOSTS = ["https://cn.pornhub.com", "https://www.pornhub.com", "https://pornhub.com"]

type FetchedHeaders = { get(name: string): string | null }
type Fetched = { ok: boolean; status: number; text: string; headers: FetchedHeaders }

/** 给任意 Promise 加硬超时（不依赖 AbortController）。 */
function withDeadline<T>(task: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(new Error(`${label}超时（${Math.round(ms / 1000)} 秒无响应）`))
    }, ms)
    task.then(
      value => { if (!settled) { settled = true; clearTimeout(timer); resolve(value) } },
      error => { if (!settled) { settled = true; clearTimeout(timer); reject(error) } },
    )
  })
}

/** 谁先成功用谁（全部失败才 reject）。 */
function firstSuccess<T>(tasks: Promise<T>[]): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let pending = tasks.length
    let settled = false
    const fail = (error: unknown) => {
      if (settled) return
      pending -= 1
      if (pending <= 0) { settled = true; reject(error) }
    }
    for (const task of tasks) task.then(value => { if (!settled) { settled = true; resolve(value) } }, fail)
  })
}

/** 并发抢答 GET：`copies` 份同时发，返回第一份完整响应。 */
async function raceText(url: string, headers: Record<string, string> = {}, ms = 5000, copies = 3): Promise<Fetched> {
  const attempt = async (): Promise<Fetched> => {
    const response = await withDeadline(
      fetch(url, { headers: { "user-agent": UA, "accept-language": ACCEPT_LANGUAGE, ...headers } }),
      ms,
      "Pornhub 请求",
    )
    const text = await withDeadline(response.text(), ms, "Pornhub 读取")
    if (!response.ok) throw new Error(`Pornhub 返回 ${response.status}`)
    if (!text) throw new Error("Pornhub 返回空响应")
    return { ok: response.ok, status: response.status, text, headers: response.headers }
  }
  const tasks: Promise<Fetched>[] = []
  for (let index = 0; index < copies; index++) tasks.push(attempt())
  return await firstSuccess(tasks)
}

/** 按路径取：**串行**换主机重试（主机循环 + 每次 4 秒），不做并发。
 *  并发在 App 的 fetch 上反而可能把连接池抢占干净，串行更好观祭。 */
async function getPath(path: string, headers: Record<string, string> = {}, ms = 4000, attempts = 4): Promise<Fetched> {
  let lastError: unknown = null
  for (let index = 0; index < attempts; index++) {
    const host = HOSTS[index % HOSTS.length]
    dbg("ph", `try #${index + 1} ${host}${path.slice(0, 48)}`)
    try {
      return await raceText(host + path, headers, ms, 1)
    } catch (error) {
      dbg("ph", `fail #${index + 1} ${error instanceof Error ? error.message : String(error)}`)
      lastError = error
      await new Promise<void>(resolve => { setTimeout(() => resolve(), 120) })
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Pornhub 请求失败")
}

/** 绝对地址（CDN / get_media）专用：只抢答，不换主机。 */
async function fetchText(url: string, headers: Record<string, string> = {}, timeoutMs = 8000): Promise<Fetched> {
  return await raceText(url, headers, timeoutMs, 2)
}

// ---------------------------------------------------------------- 列表

function rowToDrama(row: any): Drama | null {
  const id = String(row?.video_id ?? "").trim()
  if (!id) return null
  const cover = String(row?.default_thumb ?? row?.thumb ?? (Array.isArray(row?.thumbs) ? row.thumbs[0]?.src : "") ?? "")
  const tags: string[] = []
  const push = (value: unknown) => {
    const text = String(value ?? "").trim()
    if (text && !tags.includes(text)) tags.push(text)
  }
  if (Array.isArray(row?.categories)) for (const item of row.categories) push(item?.category)
  if (Array.isArray(row?.tags)) for (const item of row.tags) push(item?.tag_name ?? item)
  const seconds = durationSeconds(String(row?.duration ?? ""))
  const views = compactViews(Number(row?.views ?? 0))
  const rating = Number(row?.rating ?? 0)
  return {
    id,
    title: decode(String(row?.title ?? "")) || "未命名",
    cover,
    intro: tags.slice(0, 4).join(" · "),
    episodeCount: 1,
    episodeLabel: String(row?.duration ?? "") || durationText(seconds),
    tags: tags.slice(0, 4),
    hot: views ? `${views} 次观看` : "",
    rank: 0,
    score: rating > 0 ? `${rating.toFixed(0)}%` : undefined,
  }
}

type ListQuery = { search?: string; page?: number; ordering?: string; period?: string; tags?: string[] }

async function list(query: ListQuery): Promise<Drama[]> {
  const params: string[] = []
  const page = Math.max(1, Math.floor(query.page ?? 1))
  params.push(`page=${page}`)
  if (query.search) params.push(`search=${encodeURIComponent(query.search)}`)
  if (query.ordering) params.push(`ordering=${query.ordering}`)
  if (query.period) params.push(`period=${query.period}`)
  // 国家筛选：每次调用现读（用户随时可能在顶栏改），多个 tags[] 之间是 **AND**
  const tags = [...(query.tags ?? [])]
  const country = countryTag()
  if (country && !tags.includes(country)) tags.push(country)
  for (const tag of tags) {
    if (tag) params.push(`tags%5B%5D=${encodeURIComponent(tag)}`)
  }
  const path = `/webmasters/search?${params.join("&")}`

  const cached = listCache.get(path)
  if (cached && Date.now() - cached.at < LIST_TTL) return cached.items

  let lastError: unknown = null
  // 断流是**网络层**的（换主机/换编码都无效），所以靠「并发抢答 3 份 + 两个主机」：
  // 3 份里 1 份完整就能用（成功率 ≈87%），外层再补一轮。
  for (let round = 0; round < 2; round++) {
    try {
      const result = await getPath(path, { accept: "application/json" }, 5000, 3)
      const parsed = JSON.parse(result.text)
      const rows: any[] = Array.isArray(parsed?.videos) ? parsed.videos : []
      const items = rows.map(rowToDrama).filter((item): item is Drama => item !== null)
      listCache.set(path, { at: Date.now(), items })
      return items
    } catch (error) {
      lastError = error
      if (round === 0) await new Promise<void>(resolve => { setTimeout(() => resolve(), 150) })
    }
  }
  // 全失败：如果之前搜过同一个词（哪怕缓存过期），宁可拿旧结果也不给空页
  const stale = listCache.get(path)
  if (stale && stale.items.length) return stale.items
  throw lastError instanceof Error ? lastError : new Error("Pornhub 列表加载失败")
}
// ---------------------------------------------------------------- 详情页

async function loadPage(vkey: string, fresh = false): Promise<PageCache> {
  const cached = pageCache.get(vkey)
  if (!fresh && cached && Date.now() - cached.at < PAGE_TTL) return cached
  const path = `/view_video.php?viewkey=${encodeURIComponent(vkey)}`
  const result = await getPath(path, {}, 15000, 2)
  if (!result.ok) throw new Error(`Pornhub 详情返回 ${result.status}`)
  const flashvars = extractFlashvars(result.text)
  if (!flashvars) throw new Error("这个视频页里没有播放数据（可能已下架、或需要登录）")
  if (String(flashvars.video_unavailable ?? "") === "true") throw new Error("这个视频在当前地区不可用")
  const entry: PageCache = {
    at: Date.now(),
    vkey,
    html: result.text,
    cookie: cookieFromSetCookie(String(result.headers.get("set-cookie") ?? "")),
    flashvars,
  }
  pageCache.set(vkey, entry)
  return entry
}

/** flashvars 里 `format=mp4` 的那个 `get_media` 入口。 */
function getMediaUrl(flashvars: any): string {
  const list: any[] = Array.isArray(flashvars?.mediaDefinitions) ? flashvars.mediaDefinitions : []
  const entry = list.find(item => String(item?.format ?? "").toLowerCase() === "mp4")
  return String(entry?.videoUrl ?? "")
}

/** 调 `get_media`：必须带页面下发的 cookie，否则只回 `[]`。 */
async function requestMedia(page: PageCache): Promise<any[]> {
  const url = getMediaUrl(page.flashvars)
  if (!url) return []
  const result = await fetchText(url, { referer: `${BASE}/`, cookie: page.cookie })
  if (!result.ok) return []
  try {
    const rows = JSON.parse(result.text)
    return Array.isArray(rows) ? rows : []
  } catch {
    return []
  }
}

function cleanDescription(raw: string): string {
  let text = decode(String(raw ?? "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim()
  text = text.replace(/^上\s*Pornhub\.com\s*观看[^：:]*[：:]/, "")
  const cut = text.indexOf("我们是全球最牛的")
  if (cut > 0) text = text.slice(0, cut)
  return text.replace(/[。，,\s]+$/, "").trim()
}

// ---------------------------------------------------------------- 对外能力

/** 一次 Range 探测：HLS 主清单必须回 200/206 且以 `#EXTM3U` 开头。 */
async function probeHls(url: string, headers: Record<string, string>): Promise<boolean> {
  try {
    const response = await withDeadline(fetch(url, { headers: { ...headers, range: "bytes=0-2047" } }), 8000, "HLS 探测")
    if (!response.ok) return false
    const text = (await withDeadline(response.text(), 8000, "HLS 探测读取")).slice(0, 16)
    return text.startsWith("#EXTM3U")
  } catch {
    return false
  }
}

/** 防盗链头：referer 要指到**那个视频页**（部分 CDN 看 referer 路径，只用站点根会偶发 474）。 */
function mediaHeaders(page: PageCache): Record<string, string> {
  return { ...MEDIA_HEADERS, referer: `${BASE}/view_video.php?viewkey=${encodeURIComponent(page.vkey)}` }
}

/** 相对路径拼接（不依赖 URL 对象）。 */
function resolvePlaylistUrl(base: string, ref: string): string {
  if (/^https?:\/\//i.test(ref)) return ref
  const queryAt = base.indexOf("?")
  const path = queryAt >= 0 ? base.slice(0, queryAt) : base
  return path.slice(0, path.lastIndexOf("/") + 1) + ref
}

/**
 * 主清单里的变体：`#EXT-X-STREAM-INF:…RESOLUTION=1920x1080` + 下一行的 URI。
 *
 * 为什么要读它：`mediaDefinitions` 里 HLS 那条的 `height` 有时只是**入口档**，
 * 真正的 1080 变体在它自己的主清单里（实测另有视频的主清单带 2–3 个 RESOLUTION）。
 * 不读就会“明明有 1080，脚本只看得见 720”。
 */
export function parseMasterVariants(playlist: string, baseUrl: string): { url: string; quality: number }[] {
  const lines = playlist.split(/\r?\n/)
  const out: { url: string; quality: number }[] = []
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim()
    if (!line.startsWith("#EXT-X-STREAM-INF")) continue
    const resolution = /RESOLUTION=(\d+)x(\d+)/i.exec(line)
    let next = ""
    for (let at = index + 1; at < lines.length; at++) {
      const candidate = lines[at].trim()
      if (!candidate || candidate.startsWith("#")) continue
      next = candidate
      break
    }
    if (!next) continue
    const quality = resolution ? Math.min(Number(resolution[1]), Number(resolution[2])) : 0
    out.push({ url: resolvePlaylistUrl(baseUrl, next), quality })
  }
  return out
}

/** 拉一次主清单：有变体就返回全部变体，没变体（直接是分片清单）就退化成它自己。 */
async function hlsOptions(entryUrl: string, fallbackQuality: number, headers: Record<string, string>): Promise<StreamOption[]> {
  try {
    const response = await withDeadline(fetch(entryUrl, { headers }), 8000, "HLS 主清单")
    if (!response.ok) return []
    const text = await withDeadline(response.text(), 8000, "HLS 主清单读取")
    if (!text.startsWith("#EXTM3U")) return []
    const variants = parseMasterVariants(text, entryUrl)
    const rows = variants.length ? variants : [{ url: entryUrl, quality: fallbackQuality }]
    return rows.map(item => ({
      url: item.url,
      quality: item.quality || fallbackQuality,
      codec: "h264",
      spade: "",
      note: `${item.quality || fallbackQuality}p · HLS`,
      headers,
    })) as StreamOption[]
  } catch {
    return []
  }
}

/** 直链活性探测。mp4 直链把**请求方出口 IP** 写进 URL（`ip=`/`ipa=1`），跨出口就 474。 */
async function probeMedia(url: string, headers: Record<string, string>): Promise<boolean> {
  try {
    const response = await withDeadline(fetch(url, { headers: { ...headers, range: "bytes=0-1" } }), 8000, "直链探活")
    return response.ok
  } catch {
    return false
  }
}

function dedupeOptions(options: StreamOption[]): StreamOption[] {
  const seen = new Set<string>()
  const out: StreamOption[] = []
  for (const option of options) {
    if (!option.url || seen.has(option.url)) continue
    seen.add(option.url)
    out.push(option)
  }
  return out
}

/**
 * 可播列表：**优先 HLS**。
 *
 * ⚠️ 实测结论（2026-10-30 本机）：`get_media` 给的 mp4 直链把**请求方出口 IP** 写进 URL，
 * 而 `*.phncdn.com` 走的又是另一条出口 → 一拉就是 474（防盗链页）。
 * HLS 的 `h=` token 不校验 IP：主清单 / 子清单 / 分片全路 200，实测能正常起播。
 * 所以：HLS 优先 → 解析主清单拿真实变体（可能包含比入口更高的档）→ 都不行才退 mp4，
 * 而且 mp4 要**先探活**，不把注定 474 的地址交给播放器。
 */
async function buildOptions(page: PageCache): Promise<StreamOption[]> {
  const headers = mediaHeaders(page)
  const definitions: any[] = Array.isArray(page.flashvars?.mediaDefinitions) ? page.flashvars.mediaDefinitions : []

  const hlsEntries: { url: string; quality: number }[] = []
  for (const entry of definitions) {
    if (String(entry?.format ?? "").toLowerCase() !== "hls") continue
    const url = String(entry?.videoUrl ?? "")
    if (!/^https?:\/\//.test(url)) continue
    hlsEntries.push({ url, quality: Number(entry?.height) || Number(entry?.quality) || 0 })
  }
  hlsEntries.sort((a, b) => b.quality - a.quality)

  // 每一档都拉一次主清单（并发、清单只有几百字节）：合并变体后就能同时拿到
  // 低档（240/480，省流量）+ 主清单里独有的更高档（如 1080）
  const settled = await Promise.all(hlsEntries.map(entry => hlsOptions(entry.url, entry.quality, headers)))
  const all: StreamOption[] = []
  for (const options of settled) for (const option of options) all.push(option)
  const merged = dedupeOptions(all).sort((a, b) => a.quality - b.quality)
  if (merged.length) return merged
  // 主清单全拉不动但 Range 探得通 → 仍然交给播放器（它自己会处理）
  for (const entry of hlsEntries) {
    if (await probeHls(entry.url, headers)) {
      return [{ url: entry.url, quality: entry.quality, codec: "h264", spade: "", note: "HLS", headers }]
    }
  }

  const rows = await requestMedia(page)
  const candidates = dedupeOptions(rows.map(row => {
    const url = String(row?.videoUrl ?? "")
    const quality = Number(row?.quality) || Number(row?.height) || 0
    return { url, quality, codec: "h264", spade: "", note: quality ? `${quality}p` : "原画", headers } as StreamOption
  }).filter(item => /^https?:\/\//.test(item.url)))

  const alive: StreamOption[] = []
  for (const option of candidates) if (await probeMedia(option.url, headers)) alive.push(option)
  if (alive.length) return alive.sort((a, b) => a.quality - b.quality)
  if (candidates.length) throw new Error("Pornhub 只给了带 IP 锁定的 mp4 直链，本机出口对不上（474）；换一集或稍后再试。")
  throw new Error("Pornhub 没有返回可播放地址")
}

export const pornhub = {
  search: (keyword: string): Promise<Drama[]> => list({ search: keyword.trim(), page: 1 }),

  /** 搜索分页：`webmasters/search` 实测 `search` + `page` 可一直翻（page 1/2/3/20/60 不重复，30 条/页）。
   *  ⚠️ 它**没有** `totalCount`，所以只能按「这一页是不是满页」判还有没有下一页。 */
  searchPage: async (keyword: string, page: number): Promise<SearchResult> => {
    const wanted = Math.max(1, Math.floor(page || 1))
    dbg("ph", `searchPage word=${keyword} page=${wanted}`)
    const items = await list({ search: keyword.trim(), page: wanted })
    const hasMore = items.length >= 25 && wanted < 200
    return { items, page: wanted, totalPages: hasMore ? wanted + 1 : wanted, hasMore, total: 0 }
  },

  browse: (page: number): Promise<Drama[]> => list({ page }),

  /** 首页分区：每个分区都是一次列表请求（JSON，30 条/页，1 秒内）。
   *  选了国家之后，所有分区都会自动带上该国家的标签（见 `list()`）。 */
  sections: async (): Promise<{ title: string; items: Drama[] }[]> => {
    const country = countryTag()
    const badge = country ? `${countryInfo().name} · ` : ""
    const plans: { title: string; query: ListQuery }[] = [
      { title: `${badge}最新发布`, query: { page: 1 } },
      { title: `${badge}最多观看`, query: { page: 1, ordering: "mostviewed", period: "alltime" } },
      { title: `${badge}本周热门`, query: { page: 1, ordering: "mostviewed", period: "weekly" } },
      { title: `${badge}本月热门`, query: { page: 1, ordering: "mostviewed", period: "monthly" } },
    ]
    // 没选国家时才铺「具体地区/题材」分区；选了国家再叠地区标签会变成 AND → 全空
    if (!country) {
      plans.push(
        { title: "日本", query: { page: 1, tags: ["japanese"] } },
        { title: "中文", query: { page: 1, tags: ["中文"] } },
        { title: "Cosplay", query: { page: 1, tags: ["cosplay"] } },
      )
    }
    const settled = await Promise.allSettled(plans.map(plan => list(plan.query)))
    const sections: { title: string; items: Drama[] }[] = []
    settled.forEach((result, index) => {
      // 少于 6 条的分区不铺（小国家 + 周/月窗口会只剩几条，铺出来像坏了一样）
      if (result.status !== "fulfilled" || result.value.length < 6) return
      sections.push({ title: plans[index].title, items: result.value })
    })
    if (!sections.length) throw new Error("Pornhub 首页分区加载失败")
    return sections
  },

  detail: async (id: string): Promise<DramaDetail> => {
    const vkey = String(id ?? "").trim()
    if (!vkey) throw new Error("视频 id 无效")
    const page = await loadPage(vkey)
    const fv = page.flashvars ?? {}
    const html: string = page.html

    const ld = extractVideoLd(html)
    const seconds = Number(fv.video_duration ?? 0) || isoDurationSeconds(ld?.duration) || 0
    const title = decode(String(ld?.name ?? fv.video_title ?? "")) || "未命名"
    const cover = String(fv.image_url ?? "") || String(ld?.thumbnailUrl ?? "") || firstMatch(html, [/property="og:image"\s+content="([^"]+)"/])
    // 观看 / 点赞：JSON-LD 的精确值优先（页面里 78 个 `class="views"` 绝大多数是相关视频的）
    const viewCount = interactionCount(ld, "WatchAction")
    const likeCount = interactionCount(ld, "LikeAction")
    const views = viewCount ? compactViews(viewCount) : firstMatch(html, [
      /class="views"><var>([^<]+)<\/var>/,
      /class="views"><span class="count">([^<]+)<\/span>/,
    ])
    const votes = likeCount ? String(likeCount) : firstMatch(html, [/class="votesUp"[^>]*data-rating="(\d+)"/, /class="votesUp"[^>]*>(\d+)</])
    const published = isoDate(ld?.uploadDate) || firstMatch(html, [/class="videoInfo">([^<]+)</])
    const uploader = String(ld?.author ?? "").trim() || firstMatch(html, [
      /class="userInfo"[\s\S]{0,900}?<a[^>]+href="\/(?:users|channels|model|pornstar)\/[^"]*"[^>]*>([^<]{1,60})<\/a>/,
      /class="usernameWrap[^"]*"[\s\S]{0,400}?<a[^>]+href="\/[^"]+"[^>]*>([^<]{1,60})<\/a>/,
    ])
    const description0 = cleanDescription(firstMatch(html, [/property="og:description"\s+content="([^"]+)"/]))
    // og:description 开头一定是标题，去掉避免和封面下方的标题重复
    const description = description0.startsWith(title)
      ? description0.slice(title.length).replace(/^[\s。，,.：:\-]+/, "").trim()
      : description0

    const tags: string[] = []
    const categoryPattern = /<a[^>]+href="\/video\?c=\d+"[^>]*>([^<]{1,40})<\/a>/g
    let match: RegExpExecArray | null
    while ((match = categoryPattern.exec(html)) !== null && tags.length < 8) {
      const name = decode(match[1])
      if (name && !tags.includes(name)) tags.push(name)
    }

    const stats: string[] = []
    if (uploader) stats.push(`上传者 ${uploader}`)
    if (seconds) stats.push(durationText(seconds))
    if (views) stats.push(`${views} 次观看`)
    if (votes) stats.push(`${votes} 个赞`)
    if (published) stats.push(published)
    const intro = [description, stats.join(" · ")].filter(Boolean).join("\n\n")

    const episodes: Episode[] = [{
      index: 1,
      vid: vkey,
      duration: seconds,
      cover,
      summary: seconds ? `正片 · ${durationText(seconds)}` : "正片",
    }]

    return {
      id: vkey,
      title,
      cover,
      intro,
      episodeCount: 1,
      episodeLabel: seconds ? durationText(seconds) : String(fv.video_duration ?? ""),
      tags,
      hot: views ? `${views} 次观看` : "",
      rank: 0,
      episodes,
    }
  },

  streams: async (vid: string): Promise<StreamOption[]> => {
    const vkey = String(vid ?? "").trim()
    if (!vkey) throw new Error("视频 id 无效")
    const cached = mediaCache.get(vkey)
    if (cached && Date.now() - cached.at < MEDIA_TTL) return cached.options

    let lastError: unknown = null
    // 两次机会：token 过期 / 地区風控时重下一遍页面
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const page = await loadPage(vkey, attempt > 0)
        const options = await buildOptions(page)
        if (options.length) {
          mediaCache.set(vkey, { at: Date.now(), options })
          return options
        }
        lastError = new Error("Pornhub 没有返回可播放地址")
      } catch (error) {
        lastError = error
      }
    }
    throw lastError instanceof Error ? lastError : new Error("Pornhub 取流失败")
  },
}
