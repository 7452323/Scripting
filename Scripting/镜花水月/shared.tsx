import {
  Navigation, Script, TabView, Tab,
  VStack, HStack, Text, Button, TextField, Toggle,
  Spacer, ScrollView, Image, LazyVGrid, ProgressView,
  useState, useEffect, useMemo, useCallback, useRef, fetch, VideoPlayer,
  NavigationStack, List, Section, GeometryReader, WebView, Menu,
  ZStack, VideoPlaybackView, Rectangle, LazyVStack, Circle,
} from "scripting"
import { abogusFromQuery } from "./abogus"
import { EMOJI_MAP } from "./emoji"

// (download 函数运行时不存在，已改用 fetch + Data + FileManager)
// Data.fromArrayBuffer 由运行时 Data 类提供，无需 custom declare

const KEY_SEC_UID = "douyin_sec_uid"
const KEY_SAVED_USERS = "douyin_saved_users"
const KEY_COOKIE = "douyin_cookie"
const KEY_UIFID = "douyin_uifid"
const KEY_DEVICE_ID = "douyin_device_id"
const KEY_INSTALL_ID = "douyin_install_id"
const KEY_DEVICE_EXTRA = "douyin_device_extra"
const KEY_SEEN_VERSION = "seen_version"
const SCRIPT_VERSION = "3.13.11"

// 运行时全局对象
declare const screen: { width: number; height: number; scale: number } | undefined

interface VideoInfo {
  aweme_id: string; desc: string; create_time: number; cover: string
  play_url: string; duration: number; digg_count: number
  comment_count: number; author_nickname: string; author_avatar: string; unique_id: string; author_ip_location: string
  images: ImageInfo[]
  /** 1 = 作者置顶（服务端不一定给；给了就必须排在最前） */
  is_top?: number
}
interface ImageInfo {
  url: string        // 静态图片 URL
  videoUrl?: string  // 动图视频 URL（API 中部分图片带此字段）
}
interface SavedUser { id: string; nickname: string; avatar: string; savedAt: number; shortId?: string; totalFavorited?: number; followingCount?: number; followerCount?: number; signature?: string; ipLocation?: string; gender?: number; awemeCount?: number }

const MOBILE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
const ANDROID_UA = "Mozilla/5.0 (Android; Mobile; rv:54.0) Gecko/54.0 Firefox/54.0"
// 网页端签名（x-secsdk-web-signature）配合使用的桌面 UA
const DESKTOP_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15"
// secsdk VM 字符串表常量（project douyin_web id 34），与账号无关
const SECSDK_SALT = "A96D855A08C0A9707F8BEF0D9A527E4E"
// ⚠️ 每页只能 20 条（2026-11-03 真机实测）：
//   count=20 → 单页 ~1.68MB，3.6–4.2s 稳定返回；
//   count=25 / count=30 → 服务端把连接“吊住”，read 超时实测 22s / 65s / 100s+ 都出现过。
//   一页卡住就会把 Python 串行队列堵死 → 表现为「加载半天不出作品」「只加载到几十条」。
const POST_PAGE_SIZE = 20

// ─── 移动端免签通道（2026-10-12 真机实测结论） ───
// 与 web 通道不同：只要 iid 用真的 install_id，
//   /aweme/v1/feed/ 与 /aweme/v1/aweme/detail/ 完全免签名 / 免 Cookie / 免 uifid 就能拿到数据；
//   /aweme/v1/aweme/post/ 也能出数据，但很快会被服务端按 IP 限流（之后同 IP 一律返空）→ 只当加速通道。
// ⚠️ 千万不要带 x-gorgon / x-argus 等签名头：实测带上反而会返空。
const APP_UA = "Aweme/404017 CFNetwork/3896.100.1.2.1 Darwin/27.0.0"
const MOBILE_HOSTS = ["api5-normal-c-lq.amemv.com", "api.amemv.com"]
const MOBILE_VERSION_CODE = "40.4.0"
const MOBILE_UPDATE_VERSION_CODE = "40409917"
/** 随机数字串（首位非 0）——设备号不写死：首次运行生成并持久化，每台设备各不相同 */
function randomDigits(n: number): string {
  let s = String(1 + Math.floor(Math.random() * 9))
  for (let i = 1; i < n; i++) s += String(Math.floor(Math.random() * 10))
  return s
}
function randomHex(n: number): string {
  const c = "0123456789abcdef"
  let s = ""
  for (let i = 0; i < n; i++) s += c[Math.floor(Math.random() * 16)]
  return s
}
function randomUuid(): string {
  return randomHex(8) + "-" + randomHex(4) + "-4" + randomHex(3) + "-a" + randomHex(3) + "-" + randomHex(12)
}

type DeviceIds = { deviceId: string; iid: string; openudid: string; cdid: string; clientudid: string }
let deviceIdsCache: DeviceIds | null = null

/** 设备参数：优先 Storage，缺就随机生成并回写（不硬编码，避免全员共用同一设备号被关联） */
function deviceIds(): DeviceIds {
  if (deviceIdsCache) return deviceIdsCache
  let deviceId = ""
  let iid = ""
  let extra: any = null
  try {
    deviceId = (Storage.get<string>(KEY_DEVICE_ID) || "").trim()
    iid = (Storage.get<string>(KEY_INSTALL_ID) || "").trim()
    extra = JSON.parse(Storage.get<string>(KEY_DEVICE_EXTRA) || "null")
  } catch { }
  if (!deviceId) deviceId = randomDigits(19)
  if (!iid) iid = randomDigits(16)
  if (!extra || !extra.openudid || !extra.cdid || !extra.clientudid) {
    extra = { openudid: randomHex(32), cdid: randomUuid(), clientudid: randomHex(32) }
  }
  try {
    Storage.set(KEY_DEVICE_ID, deviceId)
    Storage.set(KEY_INSTALL_ID, iid)
    Storage.set(KEY_DEVICE_EXTRA, JSON.stringify(extra))
  } catch { }
  deviceIdsCache = { deviceId, iid, openudid: extra.openudid, cdid: extra.cdid, clientudid: extra.clientudid }
  return deviceIdsCache
}

// ─── 工具函数 ───
function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)) }
function pickFirstUrl(urls?: string[]): string { if (!urls || urls.length === 0) return ""; const h = urls.find((u) => u.startsWith("https://")); return h || urls[0] || "" }

/** 检测是否是 GIF 动图 URL（通过路径扩展名） */
function isGifUrl(url: string): boolean {
  if (!url) return false
  try {
    const u = new URL(url)
    const path = u.pathname.toLowerCase()
    return path.endsWith(".gif")
  } catch {
    const path = url.split("?")[0].split("#")[0].toLowerCase()
    return path.endsWith(".gif")
  }
}


/**
 * 检测 Data 是否为 GIF 动图（通过 magic bytes）。
 * GIF89a / GIF87a 开头即为 GIF。
 */
function isGifData(data: Data): boolean {
  try {
    const bytes = data.toUint8Array()
    if (!bytes || bytes.length < 6) return false
    // GIF89a = 0x47 0x49 0x46 0x38 0x39 0x61
    // GIF87a = 0x47 0x49 0x46 0x38 0x37 0x61
    return bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 &&
           bytes[3] === 0x38 && (bytes[4] === 0x39 || bytes[4] === 0x37) && bytes[5] === 0x61
  } catch { return false }
}

/** 取 url_list 中最高画质的 URL（通常最后一个是最高画质 CDN） */
function pickBestUrl(urls?: string[]): string {
  if (!urls || urls.length === 0) return ""
  const https = urls.filter((u) => u.startsWith("https://"))
  return https.length > 0 ? https[https.length - 1] : (urls[0] || "")
}
function formatDuration(ms: number): string { const s = Math.floor(ms / 1000); const m = Math.floor(s / 60); return `${m}:${String(s % 60).padStart(2, "0")}` }
function formatCount(n: number): string { if (n >= 10000) return (n / 10000).toFixed(1) + "w"; if (n >= 1000) return (n / 1000).toFixed(1) + "k"; return String(n) }
function getGridCardWidth(): number {
  const screenWidth = (typeof screen !== 'undefined' && typeof screen?.width === 'number') ? screen.width : 390
  // List/Section 会吃掉一部分可用宽度；这里用保守值，避免 hit area 压到相邻 cell。
  const horizontalPadding = 64
  const columnSpacing = 14 * 2
  return Math.floor((screenWidth - horizontalPadding - columnSpacing) / 3)
}

async function writeDataFile(path: string, data: Data): Promise<void> {
  if (await FileManager.exists(path)) {
    await FileManager.remove(path)
  }
  try {
    // @ts-ignore
    await FileManager.writeAsData(path, data)
  } catch (writeErr: any) {
    throw new Error(`写入文件失败: ${writeErr?.message || String(writeErr)}`)
  }
}

async function createLivePhotoPairFromVideoPath(videoPath: string, baseName: string) {
  const basePath = FileManager.documentsDirectory + baseName
  const imagePath = `${basePath}.jpg`
  const liveVideoPath = `${basePath}.mov`
  if (await FileManager.exists(imagePath)) await FileManager.remove(imagePath)
  if (await FileManager.exists(liveVideoPath)) await FileManager.remove(liveVideoPath)
  return await LivePhoto.createFromVideo({
    videoPath,
    imageOutputPath: imagePath,
    videoOutputPath: liveVideoPath,
    stillTime: 0,
    maxDuration: 10,
    imageFormat: "jpeg",
    quality: 0.9,
    includeAudio: false,
  })
}

/** 从 aweme_id 构造抖音分享链接 */
function getShareUrl(video: VideoInfo): string {
  return `https://www.douyin.com/video/${video.aweme_id}`
}

/**
 * 安全解析 JSON（容错多种格式）
 */
function safeJSONParse(text: string | null | undefined): unknown | null {
  if (!text) return null
  const candidates = [
    text,
    text.trim(),
    text.replace(/\u2028|\u2029/g, ""),
    text.replace(/\\u002F/g, "/"),
  ]
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate)
      if (typeof parsed === "string") {
        try { return JSON.parse(parsed) } catch { return parsed }
      }
      return parsed
    } catch {}
  }
  return null
}

/**
 * 抖音的 aweme_id 是 19 位数字，**超过 JS 安全整数**。若上游把它当裸数字回，
 * `JSON.parse` 会四舍五入（典型特征：id 尾部一串 0）→ 拿去请求详情/下载就是
 * 「查不到 / 服务异常」，看着像风控其实是精度问题。
 * 解析前先给 16~20 位的裸整数加引号（不要给 regex 加边界，会漏匹配）。
 */
function parseJsonKeepBigInts(raw: string): any {
  const patched = raw.replace(/([:\[,]\s*)(\d{16,20})(?=\s*[,}\]])/g, '$1"$2"')
  return JSON.parse(patched)
}

/**
 * 容噪 JSON 解析：Python 运行时会把 stderr 噪音（sandbox_extension_consume failed 之类）
 * 混进 stdout，位置可能在 JSON 前也可能在后。
 * 做法：从第一个 { 开始，从尾部往前逐个右花括号试，直到解析成功。
 */
function parseLooseJSON(raw: string): any {
  const first = safeJSONParse(raw)
  if (first) return first
  const start = raw.indexOf("{")
  if (start < 0) return null
  let end = raw.length
  for (let i = 0; i < 6; i++) {
    const sub = raw.slice(start, end)
    try {
      const v = JSON.parse(sub)
      if (v && typeof v === "object") return v
    } catch { }
    const at = raw.lastIndexOf("}", end - 1)
    if (at <= start) break
    end = at + 1
  }
  return null
}

/** 优先选 CDN 直链（douyinvod / tos），避开需要重定向的 play 接口 */function pickBestPlayUrl(urlList: string[]): string {
  if (!urlList || urlList.length === 0) return ""
  const direct = urlList.find((u) => u.includes("douyinvod.com") || u.includes("/video/tos/"))
  return direct || urlList[urlList.length - 1] || urlList[0] || ""
}

/**
 * 画质上限（按视频短边 = min(宽,高)，竖屏横屏通用）。
 * 校准值 = 1440（2K）：抖音暂不追 4K/8K（那是服务端硬门禁，见 README 1.0.12 记录）。
 * 写 0 = 不限（若只有比上限更高的档，会自动回退到取最高）。
 */
const MAX_VIDEO_SHORT_SIDE = 1440

/**
 * 画质下限（按短边）。0 = 不设下限。
 * 用户 2026-10-12 定调：不拦截 —— 作品本身只有 720p 就下 720p（这种情况少，因为现在最低都是 1080）。
 * 改成 1080 即启用「低于 1080 就不下、并告知原因」的拦截模式。
 */
const MIN_VIDEO_SHORT_SIDE = 0

type VideoAddrCand = { urlList: string[]; q: number; gear: string; std: boolean }

/** 短边 = 长宽里小的那个；“1080p / 1440p”指的就是它，竖屏横屏都成立 */
function addrShortSide(addr: any): number {
  const w = addr?.width || 0
  const h = addr?.height || 0
  return w > 0 && h > 0 ? Math.min(w, h) : 0
}

/** 收集 video 对象里所有可用的播放地址档位（含 bit_rate[]）
 *  std=true = 标准编码档（play_addr 系列）：iOS 一定能解码/存相册。
 *  ⚠️ bit_rate[] 里可能是抖音自研编码（fourcc=bvc2），iOS 既不能播也不能存，只能靠读文件头区分。 */
function collectVideoAddrs(video: any): VideoAddrCand[] {
  const out: VideoAddrCand[] = []
  const push = (addr: any, gear: string, std: boolean) => {
    if (!addr?.url_list?.length) return
    let q = addrShortSide(addr)
    if (!q) {
      // 档位没带尺寸时，用 gear_name（如 1080_1_2 / 1440_1_1）的首段兜底 —— 它就是短边
      const m = gear.match(/(\d{3,4})_/)
      if (m) q = parseInt(m[1], 10)
    }
    out.push({ urlList: addr.url_list, q, gear, std })
  }
  // ⚠️ bit_rate[] 一律不参与选档：里面大量是抖音自研编码（fourcc=bvc2），iOS 既不能解码也不能存相册。
  // 需要它那个分辨率时，走 play 接口的 ratio 参数拿标准编码版本（见 tryRatioPlayUrl）。
  push(video?.play_addr, "play_addr", true)
  push(video?.play_addr_h264, "play_addr_h264", true)
  push(video?.play_addr_265, "play_addr_265", true)
  return out
}

/**
 * 视频的最高分辨率（短边），**包含 bit_rate[] 里那些 iOS 用不了的档**。
 * 用途：当作 play 接口 ratio 的目标值 —— 自研编码档的分辨率本身是真的，
 * 只是要换一个 iOS 能用的编码去拿同分辨率。
 */
function videoMaxShortSide(video: any): number {
  let maxQ = 0
  const consider = (a: any, gear: string) => {
    if (!a?.url_list?.length) return
    let q = addrShortSide(a)
    if (!q) { const m = gear.match(/(\d{3,4})_/); if (m) q = parseInt(m[1], 10) }
    if (q > maxQ) maxQ = q
  }
  consider(video?.play_addr, "play_addr")
  consider(video?.play_addr_h264, "play_addr_h264")
  consider(video?.play_addr_265, "play_addr_265")
  const brs = video?.bit_rate
  if (Array.isArray(brs)) for (const br of brs) consider(br?.play_addr, String(br?.gear_name || ""))
  return maxQ
}

// iOS 系统相册/播放器能处理的视频编码：avc 系=H.264，hvc 与 hev 系=HEVC，dvh 系=杜比
const IOS_OK_VIDEO_CODECS = ["avc1", "avc2", "avc3", "avc4", "hvc1", "hvc2", "hev1", "hev2", "dvh1", "dvhe", "mp4v"]

/** 音轨编码（用来从 stsd 里区分音/视频轨） */
const AUDIO_SAMPLE_FORMATS = ["mp4a", "alac", "ac-3", "ec-3", "opus", "sowt", "lpcm", "twos", "ulaw", "alaw", "samr", "sawb"]

/**
 * 从文件头解析视频轨：编码 fourcc + 真实宽高。
 * 扫描所有 stsd box；visual sample entry 的宽/高在 entry 起始 +32 / +34（大端 2 字节，
 * 已用 1080x1920 的实文件定位验证过）。
 * 读不到返回 { codec: "" }（调用方据此放过，不做无依据的拒绝）。
 */
function sniffVideoTrack(bytes: Uint8Array): { codec: string; w: number; h: number } {
  const EMPTY = { codec: "", w: 0, h: 0 }
  const dec = (i: number) => String.fromCharCode(bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3])
  const u32 = (i: number) => ((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]) >>> 0
  const u16 = (i: number) => (bytes[i] << 8) | bytes[i + 1]
  for (let i = 0; i + 16 <= bytes.length; i++) {
    if (!(bytes[i] === 0x73 && bytes[i + 1] === 0x74 && bytes[i + 2] === 0x73 && bytes[i + 3] === 0x64)) continue // "stsd"
    const count = u32(i + 8)
    let off = i + 12
    for (let k = 0; k < Math.min(count, 4); k++) {
      if (off + 8 > bytes.length) return EMPTY
      const size = u32(off)
      const fmt = dec(off + 4)
      const isAudio = AUDIO_SAMPLE_FORMATS.includes(fmt)
      if (fmt.length === 4 && !isAudio) {
        const w = off + 36 <= bytes.length ? u16(off + 32) : 0
        const h = off + 36 <= bytes.length ? u16(off + 34) : 0
        return { codec: fmt, w, h }
      }
      if (size < 8) return EMPTY
      off += size
    }
  }
  return EMPTY
}

/**
 * 按画质选档：取**短边最大**的一档（同档位时按采集顺序，优先 play_addr）。
 * ⚠️ 两个坑：
 *  ① 不能按字段名硬选 —— 移动端 play_addr_h264 常常是低清兼容档
 *     （实测竖屏作品：play_addr_h264=576x1024，而 1080p 在 bit_rate:1080_1_2=1080x1920）；
 *  ② 不能拿 height 跟固定值比 —— 竖屏视频的 height 是长边（1024/1920/2560），
 *     拿 “height ≤ 1080” 去筛会把 540p（576x1024）当上限。**一律用短边**。
 */
function pickVideoAddrByQuality(video: any): VideoAddrCand | null {
  return pickVideoAddrCandidates(video)[0] || null
}

/** 标准编码档（play_addr 系列）里画质最高的一档：iOS 一定能解码与存相册 */
function pickStandardVideoAddr(video: any): VideoAddrCand | null {
  const all = collectVideoAddrs(video)
  if (!all.length) return null
  const std = all.filter((c) => c.std)
  const pool = std.length > 0 ? std : all
  return pool.slice().sort((a, b) => b.q - a.q)[0]
}

/** 播放/兜底用：标准编码档的最高画质 URL */
function pickStandardVideoUrl(video: any): string {
  const c = pickStandardVideoAddr(video)
  return c ? pickBestPlayUrl(c.urlList) : ""
}

/** 所有档位按画质从高到低（同档位保持采集顺序，即 play_addr 优先） */
function pickVideoAddrCandidates(video: any): VideoAddrCand[] {
  const cands = collectVideoAddrs(video)
  if (!cands.length) return []
  const withQ = cands.filter((c) => c.q > 0)
  const use = withQ.length > 0 ? withQ : cands
  const cap = MAX_VIDEO_SHORT_SIDE
  const pool = cap > 0 ? use.filter((c) => c.q <= cap) : use
  return (pool.length > 0 ? pool : use).sort((a, b) => b.q - a.q)
}

/** 最近一次选档时的跳档说明（哪些档位地址失效），供导出的诊断信息展示 */
let lastPickNotes: string[] = []
/** 非空表示：因「低于画质下限」而主动取消下载（此时不能回退到更低清地址） */
let lastPickBlockedReason = ""
/**
 * 最近一次选中地址的探测结果（速度优化）。
 * 下载时复用：`total` 免掉 HEAD 探大小，`head`（前 128KB）直接当第一块。
 */
let lastProbe: { url: string; total: number; head: Data | null } = { url: "", total: 0, head: null }

/** 作品详情缓存（60 秒）：同一作品反复导出时，免掉一次详情请求往返 */
const DETAIL_TTL_MS = 60000
let detailCache: { id: string; at: number; detail: any } | null = null
function cacheDetail(id: string, detail: any): any {
  detailCache = { id, at: Date.now(), detail }
  return detail
}

/**
 * 探测一个档位地址能不能用，并读出视频轨编码。
 * 取文件头 128KB：① 体积校验（挡住 4xx 与几百字节的错误页）；② 解析 stsd 得到视频编码。
 * ⚠️ 抖音 bit_rate[] 里会出现自研编码（fourcc=bvc2）—— iOS 既不能播放也不能存相册，
 *    而 API 的 is_h265 / format 字段区分不出来，**只能靠读文件头**。
 */
type ProbeResult = { ok: boolean; codec: string; w: number; h: number; total: number; head: Data | null }

/**
 * 探测一个档位地址能不能用，并读出视频轨编码。
 * 取文件头 128KB：① 体积校验（挡住 4xx 与几百字节的错误页）；② 解析 stsd 得到视频编码。
 * ⚠️ 抖音 bit_rate[] 里会出现自研编码（fourcc=bvc2）—— iOS 既不能播放也不能存相册，
 *    而 API 的 is_h265 / format 字段区分不出来，**只能靠读文件头**。
 *
 * ⭐ 速度优化：同时带回 `total`（文件总大小）与 `head`（这 128KB 本身）。
 *    下载时可直接复用：省掉一次 HEAD 探大小、而且这 128KB 就是首块（见 downloadWithProgress）。
 */
async function probePlayableUrl(url: string, headers: Record<string, string>): Promise<ProbeResult> {
  const FAIL: ProbeResult = { ok: false, codec: "", w: 0, h: 0, total: 0, head: null }
  try {
    const resp = await timeoutFetch(fetch(url, { headers: { ...headers, Range: "bytes=0-131071" } }), 9000)
    if (resp.status >= 400) return FAIL
    const cr = resp.headers.get("Content-Range") || resp.headers.get("content-range") || ""
    const cl = resp.headers.get("Content-Length") || resp.headers.get("content-length")
    const m = cr.match(/\/(\d+)\s*$/)
    const total = m ? parseInt(m[1], 10) : cl ? parseInt(cl, 10) : 0
    if (total > 0 && total < 65536) return FAIL                                      // 几百字节的错误页
    const buf = await resp.arrayBuffer()
    const head = Data.fromArrayBuffer(buf)
    const t = sniffVideoTrack(new Uint8Array(buf))
    if (!t.codec) return { ok: true, codec: "", w: t.w, h: t.h, total, head }        // 头里读不到（moov 在文件尾）→ 放过
    return { ok: IOS_OK_VIDEO_CODECS.includes(t.codec), codec: t.codec, w: t.w, h: t.h, total, head }
  } catch {
    return { ok: true, codec: "", w: 0, h: 0, total: 0, head: null }                 // 探测本身失败 → 放过，不做无依据的拒绝
  }
}

/* 播放接口主机（App 自己也是用这个域名做播放跳转的） */
const PLAY_HOSTS = ["api-play.amemv.com", "api5-normal-c-lq.amemv.com"]

/** 同步构造 play 接口的 ratio 地址（播放/回退用，不做探测）。实测该接口最高只给 1080p，超出的会被服务端裁到 1080p。 */
function ratioPlayUrlSync(video: any, targetShort: number): string {
  const uri = video?.play_addr?.uri || ""
  if (!uri || targetShort <= 0) return ""
  return `https://${PLAY_HOSTS[0]}/aweme/v1/play/?video_id=${encodeURIComponent(uri)}&ratio=${targetShort}p&line=0`
}

/**
 * 当最高分辨率那一档是 iOS 不支持的编码（如 bvc2）时，用 play 接口的 ratio 参数
 * 取同一分辨率的**标准编码**版本。
 * 实测：/aweme/v1/play/?video_id=<uri>&ratio=1080p → 302 → H.264 1080x1920（ffprobe 确认），可播可存；
 *       请求的 ratio 超出现有时会被服务端自动向下裁到可用值。
 */
async function tryRatioPlayUrl(video: any, targetShort: number, headers: Record<string, string>): Promise<{ url: string; codec: string; w: number; h: number; total: number; head: Data | null } | null> {
  const uri = video?.play_addr?.uri || video?.play_addr_265?.uri || video?.play_addr_h264?.uri || ""
  if (!uri) return null
  // 服务端会把超出的 ratio 自动裁到可用最大值，所以只需目标值 + 一个保底值（实测 1440p 请求 → 得到该视频最好的 H.264）
  const targets: number[] = []
  for (const t of [targetShort, 1080]) {
    if (t > 0 && !targets.includes(t)) targets.push(t)
  }
  for (const t of targets) {
    for (const host of PLAY_HOSTS) {
      const u = `https://${host}/aweme/v1/play/?video_id=${encodeURIComponent(uri)}&ratio=${t}p&line=0`
      const r = await probePlayableUrl(u, headers)
      if (r.ok && r.codec) return { url: u, codec: r.codec, w: r.w, h: r.h, total: r.total, head: r.head }
    }
  }
  return null
}

/**
 * 从高到低挑第一个「真能下、且 iOS 能存/能播」的档位 URL（下载专用）。
 * 跳过：体积异常/4xx 的失效地址，以及 bvc2 等系统不支持的编码档位。
 * 全部不通过时退回标准编码档（avc1/hvc1）——至少能被相册接受。
 */
async function pickPlayableVideoUrl(video: any): Promise<string> {
  lastPickNotes = []
  lastPickBlockedReason = ""
  const cands = pickVideoAddrCandidates(video)
  if (!cands.length) return ""
  const headers = { "User-Agent": MOBILE_UA, "Referer": "https://www.douyin.com/" }
  const clip = (u: string) => (u.includes("/playwm/") ? u.replace("/playwm/", "/play/") : u)
  let tried = 0
  for (const c of cands) {
    const urls = c.urlList.filter((u) => u.startsWith("http"))
    if (!urls.length) continue
    // 先试 CDN 直链，再试需要重定向的 play 接口
    const ordered = [...urls].sort((a, b) => (pickBestPlayUrl([b]) === b ? 1 : 0) - (pickBestPlayUrl([a]) === a ? 1 : 0))
    for (const raw of ordered) {
      tried++
      const u = clip(raw)
      const r = await probePlayableUrl(u, headers)
      if (r.ok) {
        // 标准档里的可用最高画质；若视频还有更高分辨率（那档是 iOS 用不了的自研编码），
        // 用 play 接口的 ratio 参数取同分辨率的标准编码版本
        const maxQ = videoMaxShortSide(video)
        let url = u
        let chosenQ = Math.min(r.w, r.h) || c.q
        let label = r.w ? `${r.w}×${r.h} ${r.codec}` : `${c.q}p ${r.codec}`
        let chosenTotal = r.total
        let chosenHead = r.head
        if (maxQ > c.q) {
          const rec = await tryRatioPlayUrl(video, maxQ, headers)
          if (rec && Math.min(rec.w, rec.h) > c.q) {
            url = rec.url
            chosenQ = Math.min(rec.w, rec.h)
            label = `${rec.w}×${rec.h} ${rec.codec}`
            chosenTotal = rec.total
            chosenHead = rec.head
          }
        }
        // 画质下限：低于它就没意义（比现有 1080 还差）→ 取消下载并说明原因
        if (MIN_VIDEO_SHORT_SIDE > 0 && chosenQ < MIN_VIDEO_SHORT_SIDE) {
          lastPickBlockedReason = `该作品平台只提供 ${chosenQ}p，低于 ${MIN_VIDEO_SHORT_SIDE}p 下限`
          lastPickNotes.push(`已取消下载：${lastPickBlockedReason}`)
          return ""
        }
        lastPickNotes.push(`画质 ${label}`)
        // 把探测结果交给下载环节复用（省掉 HEAD + 首块两次往返）
        lastProbe = { url, total: chosenTotal, head: chosenHead }
        return url
      }
      if (r.codec) lastPickNotes.push(`跳过不可用档位 ${c.gear}(${c.q}p)`)
    }
  }
  const stdUrl = pickStandardVideoUrl(video)
  if (stdUrl) {
    lastPickNotes.push("所有档位均未通过校验，已退回标准编码档（H.264/HEVC）保底")
    return clip(stdUrl)
  }
  const c0 = pickVideoAddrByQuality(video)
  const fallback = c0 ? pickBestPlayUrl(c0.urlList) : ""
  if (fallback) lastPickNotes.push("所有档位探测均失败，已按最高档保底尝试")
  return clip(fallback)
}

/** 取某个 video 对象的最佳播放地址（列表/播放用）
 *  ⚠️ 播放必须避开 bit_rate[] 里的自研编码（fourcc=bvc2，iOS 无解码器 → 黑屏），
 *    所以这里只用标准编码档；下载另走 pickPlayableVideoUrl（读文件头校验，能安全用高画质档）。 */
function bestPlayUrl(video: any): string {
  const std = pickStandardVideoAddr(video)
  const stdUrl = std ? pickBestPlayUrl(std.urlList) : ""
  // 标准档低于作品最高分辨率（说明最高那档是 iOS 用不了的自研编码）
  // → 观看也改用 play 接口拿同分辨率的正码版本，别在播放上降画质
  const maxQ = videoMaxShortSide(video)
  if (std && maxQ > std.q) {
    const ru = ratioPlayUrlSync(video, maxQ)
    if (ru) return ru
  }
  if (stdUrl) return stdUrl
  return pickBestUrl(video?.play_addr?.url_list) || pickBestUrl(video?.download_addr?.url_list) || ""
}

/**
 * 从 aweme_detail 中提取无水印视频 URL
 * 将 /playwm/ 替换为 /play/ 获取无水印版本
 */
function extractVideoUrlFromAweme(awemeDetail: any): string | null {
  if (!awemeDetail?.video) return null
  const video = awemeDetail.video
  
  // 按短边选**最高画质**档（竖屏/横屏都正确）——不能按字段名硬选，
  // 也不能拿 height 比固定值（竖屏 height 是长边）
  const bestAddr = pickStandardVideoAddr(video)
  const urlList = bestAddr ? bestAddr.urlList : []
  
  if (urlList.length > 0) {
    // 优先 CDN 直链（douyinvod / tos），其次才用需要重定向的 play 接口
    let url = pickBestPlayUrl(urlList)
    // playwm → play 转换获取无水印版本
    if (url.includes("/playwm/")) {
      url = url.replace("/playwm/", "/play/")
    }
    return url
  }
  
  // 尝试 bit_rate
  if (video.bit_rate?.length > 0) {
    for (const br of video.bit_rate) {
      if (br.play_addr?.url_list?.length > 0) {
        let url = pickBestPlayUrl(br.play_addr.url_list)
        if (url.includes("/playwm/")) {
          url = url.replace("/playwm/", "/play/")
        }
        return url
      }
    }
  }
  
  return null
}

/**
 * 从 aweme_detail 中提取图片 URL 列表（图文作品）
 */
function extractImagesFromAweme(awemeDetail: any): string[] {
  if (!awemeDetail?.images || !Array.isArray(awemeDetail.images)) return []
  
  const urls: string[] = []
  for (const img of awemeDetail.images) {
    if (img?.url_list?.length > 0) {
      // 取最高画质（最后一个 HTTPS URL）
      const httpsUrls = img.url_list.filter((u: string) => u.startsWith("https://"))
      urls.push(httpsUrls.length > 0 ? httpsUrls[httpsUrls.length - 1] : img.url_list[0])
    }
  }
  return urls
}

/**
 * 从 _ROUTER_DATA 中提取 aweme_detail
 * 支持多种嵌套结构：
 * - loaderData.*.videoInfoRes.data.aweme_detail
 * - loaderData.*.aweme_detail
 * - 直接 aweme_detail
 */
function extractAwemeFromRouterData(routerData: any): any {
  if (!routerData) return null
  
  // 直接包含 aweme_detail
  if (routerData.aweme_detail) return routerData.aweme_detail
  
  // 从 loaderData 中提取
  const loaderData = routerData.loaderData || {}
  for (const key of Object.keys(loaderData)) {
    const loader = loaderData[key]
    if (!loader || typeof loader !== "object") continue
    
    // videoInfoRes 路径
    if (loader.videoInfoRes?.data?.aweme_detail) {
      return loader.videoInfoRes.data.aweme_detail
    }
    // 直接 aweme_detail
    if (loader.aweme_detail) {
      return loader.aweme_detail
    }
  }
  
  return null
}

/**
 * 通过 WebView 加载抖音分享页面，解析 _ROUTER_DATA 获取无水印资源 URL
 * 替代不稳定的第三方去水印 API
 * 
 * @param video 视频信息（需要 aweme_id）
 * @param isImage 是否提取图片（可选，自动检测）
 * @returns { url: 无水印URL, imageUrls: 图文作品的图片列表 }
 */
/** 用网页端签名请求作品详情，返回 aweme_detail（失败返回 null） */
// ─── 移动端免签通道 helper ───
function mobileCommonParams(): Record<string, string> {
  const d = deviceIds()
  return {
    device_platform: "iphone", aid: "1128", channel: "App Store", app_name: "aweme",
    version_code: MOBILE_VERSION_CODE, version_name: MOBILE_VERSION_CODE,
    device_type: "iPhone17,3", os_version: "27.0.1",
    update_version_code: MOBILE_UPDATE_VERSION_CODE,
    iid: d.iid, device_id: d.deviceId,
  }
}

/** 依次尝试移动端主机；成功则返回响应文本（空响应/HTTP 错误会换下一个主机） */
async function mobileGet(path: string, extra: Record<string, string>, timeoutMs: number = 12000): Promise<string> {
  const params: Record<string, string> = { ...mobileCommonParams(), ...extra }
  const qs = Object.keys(params)
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`)
    .join("&")
  let lastErr = "未知错误"
  for (const host of MOBILE_HOSTS) {
    try {
      const resp = await timeoutFetch(fetch(`https://${host}${path}?${qs}`, {
        headers: { "User-Agent": APP_UA, "Accept": "*/*" },
      }), timeoutMs)
      if (!resp.ok) { lastErr = `HTTP ${resp.status}`; continue }
      const text = await resp.text()
      if (text && text.length > 0) return text
      lastErr = "空响应"
    } catch (e) { lastErr = e instanceof Error ? e.message : String(e) }
  }
  throw new Error(lastErr)
}

/** 最近一次详情请求被服务端过滤的原因（如 core_dep），用于把失败原因讲清楚 */
let lastDetailFilterReason = ""

async function fetchAwemeDetail(awemeId: string): Promise<any | null> {
  lastDetailFilterReason = ""
  // 60 秒内同一作品直接复用（反复导出同一作品时免掉一次往返）
  if (detailCache && detailCache.id === awemeId && Date.now() - detailCache.at < DETAIL_TTL_MS) {
    return detailCache.detail
  }
  // ① 移动端免签接口：不依赖 Cookie / uifid / 签名，最快最稳
  try {
    const text = await mobileGet("/aweme/v1/aweme/detail/", {
      aweme_id: awemeId, _rticket: String(Date.now()),
    })
    const data = JSON.parse(text)
    if (data?.aweme_detail) return cacheDetail(awemeId, data.aweme_detail)
    // 200 但没有 aweme_detail = 被服务端过滤（core_dep：已下架/受限/广告素材），记下原因继续试网页端
    if (data?.filter_detail?.filter_reason) lastDetailFilterReason = String(data.filter_detail.filter_reason)
  } catch {}
  // ② 网页端签名接口（依赖 uifid）
  try {
    const uifid = await ensureUifid()
    if (!uifid) return null
    const cookie = (Storage.get<string>(KEY_COOKIE) || "").trim()
    const rawQuery = `device_platform=webapp&aid=6383&aweme_id=${awemeId}&cookie_enabled=true&platform=PC`
    const signed = websignQuery(rawQuery, uifid)
    const resp = await fetch(`https://www.douyin.com/aweme/v1/web/aweme/detail/?${signed}`, {
      headers: {
        "User-Agent": DESKTOP_UA,
        "Referer": "https://www.douyin.com/",
        "Accept": "application/json, text/plain, */*",
        "uifid": uifid,
        "Cookie": cookie,
      },
    })
    if (!resp.ok) return null
    const text = await resp.text()
    if (!text) return null
    const data = JSON.parse(text)
    if (data?.aweme_detail) return cacheDetail(awemeId, data.aweme_detail)
    if (data?.filter_detail?.filter_reason) lastDetailFilterReason = String(data.filter_detail.filter_reason)
    return null
  } catch { return null }
}

async function extractNoWatermarkUrl(
  video: VideoInfo,
  isImage?: boolean,
  imageIndex: number = 0
): Promise<{ url: string; imageUrls: string[] }> {
  // 每次解析都重置跳档说明，避免上一次导出残留
  lastPickNotes = []
  // ① 优先走签名接口：不依赖 WebView 渲染，直接拿到 CDN 无水印直链
  try {
    const detail = await fetchAwemeDetail(video.aweme_id)
    if (detail) {
      const imageUrls = extractImagesFromAweme(detail)
      const hasImages = !!(detail.images && detail.images.length > 0)
      const hasVideo = !!(detail.video && (detail.video.play_addr || detail.video.play_addr_h264))
      if ((isImage || (hasImages && !hasVideo)) && imageUrls.length > 0) {
        return { url: imageUrls[imageIndex] || imageUrls[0], imageUrls }
      }
      const detailVideoUrl = detail.video ? await pickPlayableVideoUrl(detail.video) : null
      if (detailVideoUrl) return { url: detailVideoUrl, imageUrls }
    }
  } catch {}
  // ② 回退：WebView 页面解析
  const shareUrl = getShareUrl(video)
  const webView = new WebViewController({ ephemeral: true })
  
  try {
    webView.setCustomUserAgent(MOBILE_UA)
    await webView.loadURL(shareUrl)
    await webView.waitForLoad()
    // 等待 JS 渲染和数据加载
    await sleep(3000)
    
    // 提取页面中的 _ROUTER_DATA 和 video 元素
    const extracted = await webView.evaluateJavaScript<{
      routerDataJSON: string | null
      videoSrc: string | null
      pageTitle: string
    }>(`
      (function() {
        let routerDataJSON = null
        try {
          if (typeof window._ROUTER_DATA !== 'undefined') {
            routerDataJSON = JSON.stringify(window._ROUTER_DATA)
          }
        } catch (e) {}
        
        let videoSrc = null
        try {
          var videoEl = document.querySelector('video')
          if (videoEl) {
            videoSrc = videoEl.currentSrc || videoEl.src || null
          }
        } catch (e) {}
        
        return {
          routerDataJSON,
          videoSrc,
          pageTitle: document.title || ''
        }
      })()
    `)
    
    // 解析 _ROUTER_DATA
    if (extracted?.routerDataJSON) {
      const routerData = safeJSONParse(extracted.routerDataJSON)
      const awemeDetail = extractAwemeFromRouterData(routerData)
      
      if (awemeDetail) {
        // 检测是否是图文作品
        const hasImages = awemeDetail.images && awemeDetail.images.length > 0
        const hasVideo = awemeDetail.video && (awemeDetail.video.play_addr || awemeDetail.video.play_addr_h264)
        
        // 提取图片
        const imageUrls = extractImagesFromAweme(awemeDetail)
        
        // 如果是图文作品或明确要求图片，返回图片 URL
        if ((isImage || (hasImages && !hasVideo)) && imageUrls.length > 0) {
          return { url: imageUrls[imageIndex] || imageUrls[0], imageUrls }
        }
        
        // 提取视频 URL
        const videoUrl = extractVideoUrlFromAweme(awemeDetail)
        if (videoUrl) {
          return { url: videoUrl, imageUrls }
        }
      }
    }
    
    // 回退：使用页面 video 元素的 src
    if (extracted?.videoSrc) {
      let url = extracted.videoSrc
      if (url.includes("/playwm/")) {
        url = url.replace("/playwm/", "/play/")
      }
      return { url, imageUrls: [] }
    }
    
    return { url: "", imageUrls: [] }
  } finally {
    webView.dispose()
  }
}

/**
 * 格式化字节数为人类可读格式
 */
function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return (bytes / (1024 * 1024 * 1024)).toFixed(1) + "G"
  if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + "M"
  if (bytes >= 1024) return (bytes / 1024).toFixed(0) + "K"
  return bytes + "B"
}

/**
 * 带实时进度的分块下载函数
 * 使用 Range header 分块下载，每下载一块更新进度
 * 如果服务器不支持 Range，回退到普通下载
 */
async function downloadWithProgress(
  url: string,
  headers: Record<string, string>,
  onProgress: (downloaded: number, total: number) => void,
  prefetched?: { total: number; head: Data | null }
): Promise<Data> {
  const CHUNK_SIZE = 1024 * 1024 * 4 // 4MB 每块（块数少→更快、更不容易撞到单点抖动）
  
  const downloadDirect = async (): Promise<Data> => {
    onProgress(0, 0)
    const resp = await fetch(url, { headers })
    if (!resp.ok) throw new Error(`下载 HTTP ${resp.status}`)
    const arrayBuf = await resp.arrayBuffer()
    const data = Data.fromArrayBuffer(arrayBuf)
    if (!data) throw new Error("下载数据转换失败")
    onProgress(data.size, data.size)
    return data
  }

  // 1. 文件大小：优先复用「探测时已经拿到的总大小」—— 这样连 HEAD 都不用发（省一次往返）
  let totalSize = prefetched && prefetched.total > 0 ? prefetched.total : 0
  if (!totalSize) try {
    const headResp = await fetch(url, { method: "HEAD", headers })
    if (headResp.ok) {
      const contentLengthStr = headResp.headers?.get?.("Content-Length") || headResp.headers?.get?.("content-length")
      totalSize = contentLengthStr ? parseInt(contentLengthStr) : 0
    }
  } catch {}
  
  // 如果无法获取文件大小，回退普通下载
  if (!totalSize) {
    return await downloadDirect()
  }
  
  // 2. 分块下载：每块失败重试 3 次（150MB 有几十块，单次抖动不该让整次导出失败）
  //    块直接 append 进同一个 Data，不再「攒数组 → 再合并」—— 避免大文件双倍内存
  let merged: Data | null = null
  let downloaded = 0
  if (prefetched && prefetched.head && prefetched.head.size > 0) {
    // 探测取的那 128KB 就是文件开头 → 直接当第一块用（再省一次往返）
    merged = prefetched.head
    downloaded = Math.min(prefetched.head.size, totalSize)
    onProgress(downloaded, totalSize)
  }

  while (downloaded < totalSize) {
    const end = Math.min(downloaded + CHUNK_SIZE - 1, totalSize - 1)
    let ok = false
    for (let attempt = 1; attempt <= 3 && !ok; attempt++) {
      try {
        const chunkResp = await fetch(url, { headers: { ...headers, Range: `bytes=${downloaded}-${end}` } })
        if (chunkResp.status !== 206) {
          // 重试仍拿不到 206（服务器不支持 Range）→ 回退整包下载
          if (attempt === 3) return await downloadDirect()
          await sleep(400 * attempt)
          continue
        }
        const chunkArrayBuf = await chunkResp.arrayBuffer()
        const chunkData = Data.fromArrayBuffer(chunkArrayBuf)
        if (!chunkData || chunkData.size === 0) {
          if (attempt === 3) throw new Error("分块下载返回空数据")
          await sleep(400 * attempt)
          continue
        }
        if (!merged) merged = chunkData
        else merged.append(chunkData)
        downloaded += chunkData.size
        ok = true
      } catch (e) {
        if (attempt === 3) throw e
        await sleep(400 * attempt)
      }
    }

    // 更新进度
    onProgress(downloaded, totalSize)

    // 防止 UI 更新过快，小延时
    if (totalSize > 4 * 1024 * 1024) {
      await sleep(10)
    }
  }

  if (!merged) throw new Error("下载数据为空")
  return merged
}

/**
 * 内联下载：解析无水印 → 下载 → 存相册。进度回调 0~1，不弹独立进度页。
 * 返回 { ok, message }；ok 时 message = "下载完成"。
 */
async function downloadToPhotos(
  video: VideoInfo,
  isImage: boolean,
  imageIndex: number,
  onProgress: (ratio: number) => void
): Promise<{ ok: boolean; message: string }> {
  try {
    const imgInfo = video.images[imageIndex]
    const originalUrl = isImage ? (imgInfo?.url || "") : video.play_url
    const imageVideoUrl = isImage ? (imgInfo?.videoUrl || "") : ""

    // 解析无水印（失败就退回原始地址）
    let targetUrl = originalUrl
    try {
      const result = await extractNoWatermarkUrl(video, isImage, imageIndex)
      if (result.url) targetUrl = result.url
    } catch { }

    const isAnimatedImage = isImage && imageVideoUrl.length > 0
    const downloadUrl = isAnimatedImage ? imageVideoUrl : targetUrl
    if (!downloadUrl) return { ok: false, message: "没有可下载地址" }

    onProgress(0.04)
    const data = await downloadWithProgress(downloadUrl, { "User-Agent": MOBILE_UA, "Referer": "https://www.douyin.com/" }, (d, t) => {
      onProgress(t > 0 ? 0.04 + (d / t) * 0.86 : 0.04)
    })
    if (!data || data.size === 0) return { ok: false, message: "下载数据为空" }

    onProgress(0.92)

    const isGif = !isAnimatedImage && isGifUrl(downloadUrl)
    const actuallyGif = isGif || isGifData(data)
    const ext = isAnimatedImage ? "mp4" : (actuallyGif ? "gif" : (isImage ? "jpg" : "mp4"))
    const fileName = `${video.aweme_id}${isAnimatedImage ? "_video" : (actuallyGif ? "_gif" : "")}.${ext}`

    let savedOk = false
    if (isAnimatedImage) {
      const docPath = FileManager.documentsDirectory + fileName
      await writeDataFile(docPath, data)
      try {
        const pair = await createLivePhotoPairFromVideoPath(docPath, `${video.aweme_id}_livephoto_${Date.now()}`)
        await Photos.saveLivePhoto({ imagePath: pair.imagePath, videoPath: pair.videoPath, shouldMoveFile: true })
        savedOk = true
        try { await FileManager.remove(docPath) } catch { }
      } catch {
        savedOk = await Photos.saveVideo(docPath, { fileName, shouldMoveFile: true })
      }
    } else if (actuallyGif) {
      savedOk = await Photos.savePhoto(data, { fileName })
    } else if (isImage) {
      const docPath = FileManager.documentsDirectory + fileName
      await writeDataFile(docPath, data)
      savedOk = await Photos.savePhoto(docPath, { fileName, shouldMoveFile: true })
    } else {
      const docPath = FileManager.documentsDirectory + fileName
      await writeDataFile(docPath, data)
      savedOk = await Photos.saveVideo(docPath, { fileName, shouldMoveFile: true })
    }

    onProgress(1)
    return savedOk ? { ok: true, message: "下载完成" } : { ok: false, message: "保存失败（可能没给相册权限）" }
  } catch (e) {
    return { ok: false, message: "下载失败：" + String((e as any)?.message || e).slice(0, 60) }
  }
}


// ─── 动图/图片单页组件 ──—
// ─── 播放页（v3.6） ───
/**
 * 播放页 = 「一条作品」的舞台（VideoStage）+ 外层信息流壳（VideoPreviewView）。
 *  · 内核：VideoPlaybackController + VideoPlaybackView（自绘控件，不用它自带的控制条）
 *  · 交互：单击暂停 / 长按 2 倍速 / **上下滑切换作品**（走到底自动续拉一页）
 *  · 呈现：fullScreenCover（sheet 的下拉手势会和上下滑打架 —— 用户 2026-11-15 要求 A+B 都做，
 *    所以改成全屏+右上角 ✕ 关闭，下滑不再是「关闭」而是「上一条」）
 */
const PLAYER_RAIL_TRAILING_INSET = 10
const PLAYER_RAIL_BOTTOM_INSET = 96
/** 播放页请求头：抖音 CDN 有 Referer 白名单，缺了直接 403 */
const PLAYER_HEADERS = { "User-Agent": MOBILE_UA, Referer: "https://www.douyin.com/" }

/** 秒 → m:ss */
function fmtClock(sec: number): string {
  if (!isFinite(sec) || sec <= 0) return "0:00"
  const total = Math.floor(sec)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${s < 10 ? "0" : ""}${s}`
}

/** 圆形百分比进度环（点击「保存」后按钮图标变成这个） */
function DownloadProgressRing({ ratio }: { ratio: number }) {
  const pct = Math.round(Math.min(1, Math.max(0, ratio)) * 100)
  return (
    <ZStack frame={{ width: 30, height: 30 }}>
      <Circle
        stroke={{ shapeStyle: "white", strokeStyle: { lineWidth: 2.5, lineCap: "round" } }}
        trim={{ from: 0, to: 1 }}
        frame={{ width: 30, height: 30 }}
        opacity={0.3}
      />
      <Circle
        stroke={{ shapeStyle: "white", strokeStyle: { lineWidth: 2.5, lineCap: "round" } }}
        trim={{ from: 0, to: Math.min(1, Math.max(0, ratio)) }}
        frame={{ width: 30, height: 30 }}
        rotationEffect={-90}
      />
      <Text font={9} foregroundStyle="white" monospacedDigit>{pct}</Text>
    </ZStack>
  )
}

/**
 * 播放页操作栏按钮：裸白字形 + 可选数值，不加底板。
 * （用户 2026-10-12 定调：播放器上的按钮要和系统控件一样是裸字形，别套毛玻璃圆底）
 * `progress` 有值时，图标区换成圆形百分比进度环（下载中）。
 */
function PlayerRailButton({ systemName, label, onTap, busy, active, tint, progress }: {
  systemName: string
  label?: string
  onTap?: () => void
  busy?: boolean
  active?: boolean
  tint?: string
  progress?: number
}) {
  const glyphColor = tint || (active ? "systemYellow" : "white")
  return (
    <Button action={() => { if (onTap) onTap() }}>
      <VStack spacing={2} padding={{ vertical: 5, horizontal: 6 }} contentShape="rect">
        {busy
          ? <ProgressView tint="white" frame={{ width: 26, height: 26 }} />
          : progress !== undefined && progress >= 0
            ? <DownloadProgressRing ratio={progress} />
            : <Image systemName={systemName} font={25} foregroundStyle={glyphColor as any} shadow={{ color: "black", radius: 4 }} />}
        {label ? <Text font={11} foregroundStyle="white" shadow={{ color: "black", radius: 3 }} lineLimit={1}>{label}</Text> : null}
      </VStack>
    </Button>
  )
}

// ─── 本地收藏（点赞做不了，见下方 fetchComments 的注释） ───
// ⚠️ 3.13 起这里存的是**整条作品**（VideoInfo + fav_at），不再是 id 字符串：
// 收藏页要能直接出卡片，只有 id 是渲染不出封面/标题的。
const KEY_FAVORITES = "douyin_favorites"
type FavItem = VideoInfo & { fav_at: number }

/** 存储里可能同时存在两种形态：老版本只存了的 id 字符串，新版本存的整条作品对象 */
function loadRawFavorites(): any[] {
  try {
    const raw = Storage.get<string>(KEY_FAVORITES) || ""
    if (!raw) return []
    const arr = JSON.parse(raw)
    return Array.isArray(arr) ? arr : []
  } catch { return [] }
}
function writeRawFavorites(arr: any[]) { Storage.set(KEY_FAVORITES, JSON.stringify(arr.slice(0, 2000))) }

/** 能渲染成卡片的条目（对象形态）；老版本的纯 id 没法显示封面/标题，不列出来 */
function loadFavorites(): FavItem[] {
  return loadRawFavorites()
    .filter((x: any) => x && typeof x === "object" && x.aweme_id)
    .map((x: any) => ({ ...x, fav_at: Number(x.fav_at) || 0 } as FavItem))
    .sort((a, b) => b.fav_at - a.fav_at)
}

/** 所有已收藏的 id（含老形态）——心形按钮靠它保持亮/hollow */
function favoriteIds(): string[] {
  return loadRawFavorites()
    .map((x: any) => (typeof x === "string" ? x : x?.aweme_id))
    .filter((x: any) => !!x)
    .map((x: any) => String(x))
}
function isFavorited(id: string): boolean {
  return !!id && favoriteIds().indexOf(id) >= 0
}
/** 传入整条作品；返回切换后的状态 */
function toggleFavorite(video: VideoInfo): boolean {
  if (!video?.aweme_id) return false
  const raw = loadRawFavorites()
  const i = raw.findIndex((x: any) => (typeof x === "string" ? x : x?.aweme_id) === video.aweme_id)
  if (i >= 0) { raw.splice(i, 1); writeRawFavorites(raw); return false }
  raw.unshift({ ...video, fav_at: Date.now() })
  writeRawFavorites(raw)
  return true
}
function removeFavorite(id: string) {
  if (!id) return
  const raw = loadRawFavorites()
  const i = raw.findIndex((x: any) => (typeof x === "string" ? x : x?.aweme_id) === id)
  if (i >= 0) { raw.splice(i, 1); writeRawFavorites(raw) }
}
function clearFavorites() { writeRawFavorites([]) }

function ImagePageOverlay({ badgeText, pageWidth, pageHeight, loading }: {
  badgeText: string
  pageWidth: number
  pageHeight: number
  loading: boolean
}) {
  return (
    <VStack frame={{ width: pageWidth, height: pageHeight }} spacing={0}>
      <Spacer />
      {loading ? (
        <VStack frame={{ maxWidth: "infinity" }} spacing={0}>
          <ProgressView tint="white" />
        </VStack>
      ) : null}
      {/* 页码抬到 152pt：下面被播放页的文案占着；导出按钮已挪到右侧操作栏，和视频一致 */}
      <HStack spacing={10} frame={{ maxWidth: "infinity" }} padding={{ leading: 16, trailing: 16, bottom: 152 }}>
        <Text font="caption2" bold foregroundStyle="white" shadow={{ color: "black", radius: 3 }}>{badgeText}</Text>
        <Spacer />
      </HStack>
    </VStack>
  )
}

function AnimatedImagePage({ imgInfo, pageWidth, pageHeight, index, total }: {
  imgInfo: ImageInfo
  pageWidth: number
  pageHeight: number
  index: number
  total: number
}) {
  const [player, setPlayer] = useState<AVPlayer | null>(null)
  const [videoError, setVideoError] = useState(false)
  const isAnimatedVideo = !!imgInfo.videoUrl

  useEffect(() => {
    if (!imgInfo.videoUrl) return
    const p = new AVPlayer()
    p.volume = 0
    p.numberOfLoops = -1
    p.onReadyToPlay = () => {
      setPlayer(p)
      p.play()
    }
    p.onError = () => setVideoError(true)
    const sourceSet = p.setSource(imgInfo.videoUrl, {
      headers: { "User-Agent": MOBILE_UA, Referer: "https://www.douyin.com/" },
    })
    if (!sourceSet) setVideoError(true)
    SharedAudioSession.setCategory('playback', [])
    SharedAudioSession.setActive(true)
    return () => {
      try { p.stop(); p.dispose() } catch { }
    }
  }, [])

  const badgeText = isAnimatedVideo ? "动图" : `${index + 1}/${total}`
  const overlay = <ImagePageOverlay badgeText={badgeText} pageWidth={pageWidth} pageHeight={pageHeight} loading={isAnimatedVideo && !player && !videoError} />

  if (isAnimatedVideo && player && !videoError) {
    return (
      <VStack frame={{ width: pageWidth, height: pageHeight }} background="black" alignment="center" clipped>
        <VideoPlayer player={player} frame={{ width: pageWidth, height: pageHeight }} overlay={overlay} />
      </VStack>
    )
  }

  return (
    <VStack frame={{ width: pageWidth, height: pageHeight }} background="black" alignment="center" clipped>
      <Image
        imageUrl={imgInfo.url}
        resizable
        aspectRatio={{ value: null, contentMode: 'fit' }}
        frame={{ width: pageWidth, height: pageHeight }}
        clipped
        opacity={isAnimatedVideo && !videoError ? 0.45 : 1}
        overlay={{ alignment: "center", content: overlay }}
      />
    </VStack>
  )
}

// ─── 本地视频缓存（自己存文件，AVPlayer/新内核都直接播本地路径） ───
const VIDEO_CACHE_DIR = FileManager.appGroupDocumentsDirectory + "/dy-video-cache"

function cachedVideoPath(v: VideoInfo): string {
  if (!v.aweme_id) return ""
  try {
    const p = `${VIDEO_CACHE_DIR}/${v.aweme_id}.mp4`
    return FileManager.existsSync(p) ? p : ""
  } catch { return "" }
}

function removeCachedVideo(v: VideoInfo): boolean {
  try {
    const p = `${VIDEO_CACHE_DIR}/${v.aweme_id}.mp4`
    if (!FileManager.existsSync(p)) return false
    FileManager.removeSync(p)
    return true
  } catch { return false }
}

/** 缓存目录现状（文件数 + 总字节）：只在需要时调，不要在 render 里扫盘 */
function videoCacheStats(): { files: number; bytes: number } {
  try {
    if (!FileManager.existsSync(VIDEO_CACHE_DIR)) return { files: 0, bytes: 0 }
    const entries = FileManager.readDirectorySync(VIDEO_CACHE_DIR)
    let files = 0
    let bytes = 0
    for (const e of entries) {
      const p = e.indexOf("/") >= 0 ? e : `${VIDEO_CACHE_DIR}/${e}`
      try {
        if (!FileManager.isFileSync(p)) continue
        files++
        bytes += Number(FileManager.statSync(p)?.size) || 0
      } catch { }
    }
    return { files, bytes }
  } catch { return { files: 0, bytes: 0 } }
}

/** 一键清空缓存目录，返回删掉的文件数 */
function clearVideoCache(): number {
  try {
    if (!FileManager.existsSync(VIDEO_CACHE_DIR)) return 0
    const entries = FileManager.readDirectorySync(VIDEO_CACHE_DIR)
    let removed = 0
    for (const e of entries) {
      const p = e.indexOf("/") >= 0 ? e : `${VIDEO_CACHE_DIR}/${e}`
      try { FileManager.removeSync(p); removed++ } catch { }
    }
    return removed
  } catch { return 0 }
}

// ─── 评论面板（页内浮层，不用 sheet：sheet 套 sheet 会打架） ───
function relativeTime(sec: number): string {
  if (!sec) return ""
  const now = Date.now() / 1000
  const d = Math.max(0, now - sec)
  if (d < 60) return "刚刚"
  if (d < 3600) return `${Math.floor(d / 60)} 分钟前`
  if (d < 86400) return `${Math.floor(d / 3600)} 小时前`
  if (d < 86400 * 30) return `${Math.floor(d / 86400)} 天前`
  const date = new Date(sec * 1000)
  return `${date.getMonth() + 1}月${date.getDate()}日`
}

// ─── 富文本：把 [表情] 变成真图片 ───
// Text 组件只接受字符串（内联 Image 会报 Element 类型错），
// 所以先把文本切成「文字段 / 表情段」，再按宽度单位分行，每行用 HStack 混排。

type RichTok = { t: "text"; s: string } | { t: "emoji"; url: string }

/** 把评论文本切成「文字段 / 表情段」；不认识的 [xxx] 保留为普通文字 */
export function splitRich(text: string): RichTok[] {
  const out: RichTok[] = []
  const re = /\[[^\[\]]{1,8}\]/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const url = EMOJI_MAP[m[0]]
    if (!url) continue
    if (m.index > last) out.push({ t: "text", s: text.slice(last, m.index) })
    out.push({ t: "emoji", url })
    last = m.index + m[0].length
  }
  if (last < text.length) out.push({ t: "text", s: text.slice(last) })
  return out.length ? out : [{ t: "text", s: text }]
}

const isAscii = (ch: string) => ch.charCodeAt(0) < 0x100

/** 按宽度单位切行：汉字 1、ASCII 0.55、表情 1.25 */
export function layoutRich(toks: RichTok[], maxUnits: number): RichTok[][] {
  const lines: RichTok[][] = []
  let cur: RichTok[] = []
  let used = 0
  const flush = () => { if (cur.length) { lines.push(cur); cur = []; used = 0 } }
  for (const tok of toks) {
    if (tok.t === "emoji") {
      if (used + 1.25 > maxUnits) flush()
      cur.push(tok)
      used += 1.25
      continue
    }
    let buf = ""
    for (const ch of tok.s) {
      const u = isAscii(ch) ? 0.55 : 1
      if (used + u > maxUnits && (buf || cur.length)) {
        if (buf) { cur.push({ t: "text", s: buf }); buf = "" }
        flush()
      }
      buf += ch
      used += u
    }
    if (buf) cur.push({ t: "text", s: buf })
  }
  flush()
  return lines.length ? lines : [[{ t: "text", s: "" }]]
}

/** 网络图统一走「fetch 字节 → UIImage」：Image imageUrl 实测不出图（截图空白），只能自己解 */
/** 缓存上限：只缓存小图（表情/缩略图）；评论原图 6MB+ 不缓存，避免堆内存 */
const IMG_CACHE_MAX = 64
const IMG_CACHE_MAX_WIDTH = 600
const IMG_RETRY_MS = 60_000
const imageCache = new Map<string, any>()
const imageWaiters = new Map<string, ((v: any) => void)[]>()
const imageFailedAt = new Map<string, number>()

export function loadRemoteImage(url: string): Promise<any> {
  const hit = imageCache.get(url)
  if (hit) return Promise.resolve(hit)
  const failedAt = imageFailedAt.get(url) || 0
  if (failedAt && Date.now() - failedAt < IMG_RETRY_MS) return Promise.resolve(null)
  return new Promise((resolve) => {
    const list = imageWaiters.get(url)
    if (list) { list.push(resolve); return }
    imageWaiters.set(url, [resolve])
    void (async () => {
      let img: any = null
      try {
        const res = await timeoutFetch(fetch(url, {
          headers: { "User-Agent": DESKTOP_UA, "Referer": "https://www.douyin.com/" },
        }), 20000)
        if (res.ok) {
          const data: any = await res.data()
          img = UIImage.fromData(data)
        }
      } catch { }
      if (img) {
        imageFailedAt.delete(url)
        if ((img.width || 0) <= IMG_CACHE_MAX_WIDTH) {
          imageCache.set(url, img)
          while (imageCache.size > IMG_CACHE_MAX) {
            const oldest = imageCache.keys().next().value
            if (oldest === undefined) break
            imageCache.delete(oldest)
          }
        }
      } else {
        imageFailedAt.set(url, Date.now())
      }
      const ws = imageWaiters.get(url) || []
      imageWaiters.delete(url)
      for (const w of ws) w(img)
    })()
  })
}

/** 带占位与缓存的网络图 */
export function RemoteImage({ url, width, height, radius = 0 }: { url: string; width: number; height: number; radius?: number }) {
  const [img, setImg] = useState<any>(() => imageCache.get(url) || null)
  useEffect(() => {
    if (img || !url) return
    let alive = true
    void loadRemoteImage(url).then((v) => { if (alive && v) setImg(v) })
    return () => { alive = false }
  }, [url])
  if (!img) {
    return <VStack frame={{ width, height }} background="white" opacity={0.12}
      clipShape={{ type: "rect", cornerRadius: radius }}><Spacer /></VStack>
  }
  return <Image image={img} resizable scaleToFill frame={{ width, height }}
    clipShape={{ type: "rect", cornerRadius: radius }} />
}

/** 评论正文：文字 + 真表情混排 */
function RichText({ text, size = 14, opacity = 1, maxUnits = 21 }: { text: string; size?: number; opacity?: number; maxUnits?: number }) {
  const toks = splitRich(text)
  const hasEmoji = toks.some((t) => t.t === "emoji")
  if (!hasEmoji) {
    return <Text font={size} foregroundStyle="white" opacity={opacity} lineSpacing={2}>{text}</Text>
  }
  const lines = layoutRich(toks, maxUnits)
  return (
    <VStack spacing={1} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
      {lines.map((line, i) => (
        <HStack key={i} spacing={1} alignment="center">
          {line.map((tok, j) => tok.t === "emoji"
            ? <RemoteImage key={j} url={tok.url} width={size + 3} height={size + 3} />
            : <Text key={j} font={size} foregroundStyle="white" opacity={opacity}>{tok.s}</Text>)}
        </HStack>
      ))}
    </VStack>
  )
}

/** 评论里的图片缩略（点击预览原图） */
function CommentImages({ urls, onPreview }: { urls: CommentImage[]; onPreview: (u: string) => void }) {
  if (!urls.length) return null
  return (
    <HStack spacing={6} padding={{ top: 4 }}>
      {urls.slice(0, 3).map((it) => (
        <Button key={it.thumb} action={() => onPreview(it.full)} padding={0}>
          <RemoteImage url={it.thumb} width={62} height={62} radius={8} />
        </Button>
      ))}
    </HStack>
  )
}

type ReplyState = { items: CommentInfo[]; loading: boolean; failed: boolean; hasMore: boolean; cursor: number }

function CommentRow({ c, replies, expanded, onToggle, onLoadMore, onPreview }: {
  c: CommentInfo
  replies?: ReplyState
  expanded: boolean
  onToggle: () => void
  onLoadMore: () => void
  onPreview: (u: string) => void
}) {
  return (
    <HStack spacing={10} frame={{ maxWidth: "infinity" }} padding={{ vertical: 8 }}>
      {c.avatar ? (
        <Image imageUrl={c.avatar} resizable scaleToFill frame={{ width: 32, height: 32 }}
          clipShape={{ type: "rect", cornerRadius: 16 }} />
      ) : (
        <VStack frame={{ width: 32, height: 32 }} background="white" opacity={0.16}
          clipShape={{ type: "rect", cornerRadius: 16 }}>
          <Spacer />
        </VStack>
      )}
      <VStack spacing={3} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
        <Text font={12} foregroundStyle="white" opacity={0.6} lineLimit={1}>{c.nickname || "抖音用户"}</Text>
        <RichText text={c.text} size={14} />
        <CommentImages urls={c.images} onPreview={onPreview} />
        <HStack spacing={10}>
          <Text font={11} foregroundStyle="white" opacity={0.45}>{relativeTime(c.create_time)}</Text>
          {c.ip_label ? <Text font={11} foregroundStyle="white" opacity={0.45}>{c.ip_label}</Text> : null}
          <Spacer />
          {c.digg_count > 0 ? <Text font={11} foregroundStyle="white" opacity={0.45}>{formatCount(c.digg_count)} 赞</Text> : null}
        </HStack>
        {/* 楼中楼：有回复才出按钮；展开后回复缩进显示在这条评论下方 */}
        {c.reply_count > 0 ? (
          <Button action={onToggle} padding={{ top: 2 }}>
            <Text font={11} foregroundStyle="white" opacity={0.55} contentShape="rect">
              {expanded ? "收起回复" : `展开 ${formatCount(c.reply_count)} 条回复`}
            </Text>
          </Button>
        ) : null}
        {expanded ? (
          <VStack spacing={8} padding={{ top: 6, leading: 10 }} frame={{ maxWidth: "infinity", alignment: "leading" }}>
            {replies?.loading ? <ProgressView tint="white" /> : null}
            {(replies?.items || []).map((r) => (
              <VStack key={r.cid} spacing={2} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
                <Text font={11} foregroundStyle="white" opacity={0.5} lineLimit={1}>{r.nickname || "抖音用户"}</Text>
                <RichText text={r.text} size={13} opacity={0.92} maxUnits={19} />
                <CommentImages urls={r.images} onPreview={onPreview} />
                <HStack spacing={8}>
                  <Text font={10} foregroundStyle="white" opacity={0.4}>{relativeTime(r.create_time)}</Text>
                  {r.ip_label ? <Text font={10} foregroundStyle="white" opacity={0.4}>{r.ip_label}</Text> : null}
                  {r.digg_count > 0 ? <Text font={10} foregroundStyle="white" opacity={0.4}>{formatCount(r.digg_count)} 赞</Text> : null}
                </HStack>
              </VStack>
            ))}
            {replies?.failed && !replies?.loading ? (
              <Text font={11} foregroundStyle="white" opacity={0.4}>暂无回复</Text>
            ) : null}
            {replies?.hasMore && !replies?.loading ? (
              <Button title="加载更多回复" action={onLoadMore} />
            ) : null}
          </VStack>
        ) : null}
      </VStack>
    </HStack>
  )
}

function CommentsPanel({ video, height, onClose }: { video: VideoInfo; height: number; onClose: () => void }) {
  const [items, setItems] = useState<CommentInfo[]>([])
  const [busy, setBusy] = useState(true)
  const [err, setErr] = useState("")
  const [hasMore, setHasMore] = useState(false)
  // full=true 表示已经切到「登录态签名通道」（能拿到全部评论 + 可翻页），不再提示“仅前 N 条”
  const [full, setFull] = useState(false)
  // 楼中楼：按父评论 cid 存「回复列表状态」与「是否展开」
  const [replies, setReplies] = useState<Record<string, ReplyState>>({})
  const [openReplies, setOpenReplies] = useState<Record<string, boolean>>({})
  // 图片预览（空 = 不显示浮层）与保存状态
  const [preview, setPreview] = useState("")
  const [previewImg, setPreviewImg] = useState<any>(null)
  const [saving, setSaving] = useState(false)
  const [saveMsg, setSaveMsg] = useState("")

  useEffect(() => {
    if (!preview) { setPreviewImg(null); return }
    let alive = true
    void loadRemoteImage(preview).then((v) => { if (alive) setPreviewImg(v) })
    return () => { alive = false }
  }, [preview])
  const loadingRef = useRef(false)
  // 异步回调里不能靠 state 拿最新值（闭包会停在旧值）→ 镜像一份
  const itemsRef = useRef<CommentInfo[]>([])
  const cursorRef = useRef(0)

  const load = async (reset: boolean) => {
    if (loadingRef.current) return
    loadingRef.current = true
    if (reset) { setBusy(true); setErr("") }
    try {
      // 翻页：只有登录态签名通道真的支持（免签 v2 的 cursor 是无效的）
      if (!reset) {
        const s = await fetchCommentsFull(video.aweme_id, cursorRef.current)
        if (s) {
          const base = itemsRef.current
          const seen = new Set(base.map((c) => c.cid))
          const fresh = s.comments.filter((c) => !seen.has(c.cid))
          const next = base.concat(fresh)
          itemsRef.current = next
          cursorRef.current = s.cursor
          setItems(next)
          setFull(true)
          setHasMore(s.hasMore && fresh.length > 0)
          setBusy(false)
          loadingRef.current = false
          return
        }
      }
      const r = await fetchComments(video.aweme_id, reset ? 0 : cursorRef.current, COMMENT_PAGE_SIZE)
      const base = reset ? [] : itemsRef.current
      const seen = new Set(base.map((c) => c.cid))
      const fresh = r.comments.filter((c) => !seen.has(c.cid))
      const next = base.concat(fresh)
      itemsRef.current = next
      cursorRef.current = r.cursor
      setItems(next)
      // ⚠️ 服务端不认翻页时会回同一批 → fresh=0 就判到底，
      //    否则「加载更多」点了没反应、看着就像评论没加载完。
      setHasMore(r.hasMore && fresh.length > 0)
      setErr("")
    } catch (e) {
      if (reset) setErr("评论加载失败（" + String((e as any)?.message || e).slice(0, 40) + "）")
      else setHasMore(false)
    }
    setBusy(false)
    loadingRef.current = false
  }

  useEffect(() => { void load(true) }, [])

  /** 拉一页回复（cursor=0 为首次）*/
  async function loadReplyPage(cid: string, cursor: number) {
    setReplies((r) => ({
      ...r,
      [cid]: {
        items: r[cid]?.items || [],
        hasMore: r[cid]?.hasMore || false,
        cursor: r[cid]?.cursor || 0,
        failed: false,
        loading: true,
      },
    }))
    const res = await fetchReplies(video.aweme_id, cid, cursor)
    setReplies((r) => {
      const cur = r[cid] || { items: [], loading: false, failed: false, hasMore: false, cursor: 0 }
      if (!res) {
        // 服务端没给（0 字节/403）→ 明确标记失败，界面会写「服务端未提供回复内容」
        return { ...r, [cid]: { ...cur, loading: false, failed: cur.items.length === 0 } }
      }
      const seen = new Set(cur.items.map((x) => x.cid))
      const merged = cur.items.concat(res.comments.filter((x) => !seen.has(x.cid)))
      return { ...r, [cid]: { items: merged, loading: false, failed: merged.length === 0, hasMore: res.hasMore, cursor: res.cursor } }
    })
  }

  async function onToggleReplies(cid: string) {
    const isOpen = !!openReplies[cid]
    setOpenReplies((o) => ({ ...o, [cid]: !isOpen }))
    if (isOpen) return
    // 已经加载过（成功）就不再重复请求；失败过的允许重点重试
    const st = replies[cid]
    if (st && (st.items.length > 0 || st.loading)) return
    await loadReplyPage(cid, 0)
  }

  // 首屏先秒出免签的 10 条；若作品评论数更多，再后台试一次「登录态签名通道」把完整列表换上来。
  // 失败就保持 10 条（fetchCommentsViaWeb 是纯 fetch，不会阻塞面板）。
  useEffect(() => {
    let alive = true
    void (async () => {
      // ⚠️ 不要用 comment_count 当门槛：列表接口经常给 0（拿不到总数），
      //    那样就永远不会去拉完整评论。有 Cookie 就试，没 Cookie 直接跳过。
      const hasCookie = !!(Storage.get<string>(KEY_COOKIE) || "").trim()
      if (!hasCookie) return
      const r = await fetchCommentsFull(video.aweme_id, 0)
      if (!alive || !r) return
      if (r.comments.length <= itemsRef.current.length) return
      itemsRef.current = r.comments
      cursorRef.current = r.cursor
      setItems(r.comments)
      setHasMore(r.hasMore)
      setFull(true)
    })()
    return () => { alive = false }
  }, [])

  /** 下载并保存当前预览图（评论区图片本来就是无水印原图） */
  async function savePreview() {
    if (!preview || saving) return
    setSaving(true)
    setSaveMsg("")
    try {
      const res = await timeoutFetch(fetch(preview, {
        headers: { "User-Agent": DESKTOP_UA, "Referer": "https://www.douyin.com/" },
      }), 20000)
      if (!res.ok) throw new Error("HTTP " + res.status)
      const data: any = await timeoutFetch(res.data(), 20000)
      const img: any = UIImage.fromData(data)
      let out: any = data
      if (img) {
        try { const p = img.toPNGData ? img.toPNGData() : null; if (p) out = p } catch { }
        if (out === data) { try { const j = img.toJPEGData ? img.toJPEGData(0.95) : null; if (j) out = j } catch { } }
      }
      await Photos.savePhoto(out)
      setSaveMsg("已保存到相册")
    } catch (e: any) {
      setSaveMsg("保存失败：" + String(e?.message || e).slice(0, 32))
    }
    setSaving(false)
  }

  return (
    <ZStack frame={{ maxWidth: "infinity", height }} clipShape={{ type: "rect", cornerRadius: 18 }}>
    <VStack frame={{ maxWidth: "infinity", maxHeight: "infinity" }} background="black" spacing={0}>
      <HStack frame={{ maxWidth: "infinity" }} padding={{ horizontal: 14, vertical: 12 }}>
        <Text font="headline" bold foregroundStyle="white">
          {video.comment_count > 0 ? `${formatCount(video.comment_count)} 条评论` : "评论"}
        </Text>
        <Spacer />
        <Button action={onClose}>
          <Image systemName="xmark.circle.fill" font={22} foregroundStyle="white" opacity={0.55} padding={4} contentShape="rect" />
        </Button>
      </HStack>
      <ScrollView frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
        <LazyVStack frame={{ maxWidth: "infinity" }} padding={{ horizontal: 14, bottom: 30 }} alignment="leading">
          {err ? <Text font={13} foregroundStyle="white" opacity={0.6} padding={{ vertical: 20 }}>{err}</Text> : null}
          {items.map((c) => (
            <CommentRow
              key={c.cid}
              c={c}
              replies={replies[c.cid]}
              expanded={!!openReplies[c.cid]}
              onToggle={() => { void onToggleReplies(c.cid) }}
              onLoadMore={() => { void loadReplyPage(c.cid, replies[c.cid]?.cursor || 0) }}
              onPreview={setPreview}
            />
          ))}
          {busy ? <ProgressView tint="white" padding={{ vertical: 16 }} /> : null}
          {!busy && hasMore && items.length > 0 ? (
            <Button title="加载更多" action={() => { void load(false) }} padding={{ vertical: 12 }} />
          ) : null}
          {!busy && !hasMore && items.length === 0 && !err ? (
            <Text font={13} foregroundStyle="white" opacity={0.5} padding={{ vertical: 24 }}>还没有评论</Text>
          ) : null}
          {/* 只有「只能用免签 10 条」时才提示；能拿到完整评论就不啰嗦 */}
          {!full && !busy && items.length > 0 && video.comment_count > items.length ? (
            <Text font={11} foregroundStyle="white" opacity={0.4} padding={{ vertical: 16 }} frame={{ maxWidth: "infinity", alignment: "leading" }}>
              仅显示前 {items.length} 条热门评论{video.comment_count > 0 ? `（共 ${formatCount(video.comment_count)} 条）` : ""}·登录后可加载全部
            </Text>
          ) : null}
        </LazyVStack>
      </ScrollView>
    </VStack>
      {preview ? (
        <VStack frame={{ maxWidth: "infinity", maxHeight: "infinity" }} background="black" spacing={0}>
          <HStack frame={{ maxWidth: "infinity" }} padding={{ horizontal: 14, vertical: 10 }}>
            <Text font="headline" bold foregroundStyle="white">图片</Text>
            <Spacer />
            <Button title={saving ? "保存中…" : "保存"} action={() => { void savePreview() }} disabled={saving} />
            <Button action={() => { setPreview(""); setSaveMsg("") }}>
              <Image systemName="xmark.circle.fill" font={20} foregroundStyle="white" opacity={0.7}
                padding={{ leading: 10 }} contentShape="rect" />
            </Button>
          </HStack>
          {saveMsg ? <Text font={12} foregroundStyle="white" opacity={0.7} padding={{ bottom: 6 }}>{saveMsg}</Text> : null}
          <ScrollView frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
            {previewImg
              ? <Image image={previewImg} resizable scaleToFit frame={{ maxWidth: "infinity" }} />
              : <ProgressView tint="white" padding={{ vertical: 40 }} />}
          </ScrollView>
        </VStack>
      ) : null}
    </ZStack>
  )
}

// ─── 单条作品的舞台 ───
function VideoStage({ video, onClose, onSwipeUp, onSwipeDown }: {
  video: VideoInfo
  onClose: () => void
  onSwipeUp: () => void
  onSwipeDown: () => void
}) {
  const isImagePost = video.images.length > 0

  const ctlRef = useRef<VideoPlaybackController | null>(null)
  const [mounted, setMounted] = useState(false)
  const [state, setState] = useState<VideoPlaybackState>("loading")
  const [pos, setPos] = useState(0)
  const [dur, setDur] = useState(video.duration || 0)
  const [errMsg, setErrMsg] = useState("")
  const [boost, setBoost] = useState(false)
  const [cached, setCached] = useState(() => !!cachedVideoPath(video))
  const [cacheBusy, setCacheBusy] = useState(false)
  const [faved, setFaved] = useState(() => isFavorited(video.aweme_id))
  const [hint, setHint] = useState("")
  const [showComments, setShowComments] = useState(false)
  // 图文作品当前看到的第几页（右侧「保存」按钮保存当前页）
  const [imagePage, setImagePage] = useState(0)
  // 内联下载进度（点击「保存」后按钮变圆形百分比）
  const [dlBusy, setDlBusy] = useState(false)
  const [dlRatio, setDlRatio] = useState(0)
  const [pipPossible, setPipPossible] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const hintTimer = useRef<any>(null)
  const boostRef = useRef(false)
  // 播放错误自动恢复：记录断点 + 已重试次数（新内核 native 后端读网络流中途断流会报 EIO，要自己重连）
  const lastPosRef = useRef(0)
  const retryRef = useRef(0)

  const showHint = (text: string) => {
    setHint(text)
    try { if (hintTimer.current) clearTimeout(hintTimer.current) } catch { }
    hintTimer.current = setTimeout(() => setHint(""), 1900)
  }
  useEffect(() => () => { try { if (hintTimer.current) clearTimeout(hintTimer.current) } catch { } }, [])

  // ── 播放内核 ──
  useEffect(() => {
    if (isImagePost) return
    if (!video.play_url) { setState("failed"); setErrMsg("没有播放地址（作品可能已删除，或地址取不到）"); return }

    let disposed = false
    const c = new VideoPlaybackController()
    ctlRef.current = c
    const offs: Array<() => void> = []
    let lastNowPlaying = 0
    // 每次重新加载（attempt 变化）都重置断点与重试计数
    retryRef.current = 0
    lastPosRef.current = 0
    setMounted(false)
    setState("loading")
    setErrMsg("")
    setPos(0)

    const keep = (off?: () => void) => { if (typeof off === "function") offs.push(off) }
    const pushNowPlaying = (elapsed: number, duration: number) => {
      try {
        MediaPlayer.nowPlayingInfo = {
          title: (video.desc || "抖音作品").slice(0, 60),
          artist: video.author_nickname || "镜花水月",
          playbackDuration: duration || 0,
          elapsedPlaybackTime: Math.max(0, Math.floor(elapsed)),
          playbackRate: 1,
        }
      } catch { }
    }

    keep(c.on("state", (s) => { if (!disposed) setState(s.state) }))
    keep(c.on("ready", (s) => {
      if (disposed) return
      // 源准备成功 = 首次成功或错误恢复成功 → 重试计数清零
      retryRef.current = 0
      setState(s.state)
      if (s.duration) setDur(s.duration)
      // 画面层现在才挂：必须在源准备好之后
      setMounted(true)
      pushNowPlaying(0, s.duration || 0)
      try {
        MediaPlayer.setAvailableCommands(["play", "pause"])
        MediaPlayer.commandHandler = (cmd: string) => {
          if (disposed) return
          try {
            if (cmd === "play") { void c.play() } else if (cmd === "pause") { c.pause() }
          } catch { }
        }
      } catch { }
      void (async () => { try { await c.play() } catch { } })()
    }))
    keep(c.on("progress", (s) => {
      if (disposed) return
      lastPosRef.current = s.position
      setPos(s.position)
      if (s.duration) setDur(s.duration)
      if (Date.now() - lastNowPlaying > 1000) {
        lastNowPlaying = Date.now()
        pushNowPlaying(s.position, s.duration || 0)
      }
    }))
    // 循环播放（新内核没有 numberOfLoops）
    keep(c.on("ended", () => {
      if (disposed) return
      void (async () => { try { await c.seek(0); await c.play() } catch { } })()
    }))
    // 播放出错：网络/IO 类错误自动从断点重连（最多 3 次），致命错误（403/404/无音轨）才判死
    keep(c.on("error", (e) => {
      if (disposed) return
      const msg = String((e as any)?.message || "")
      if (isRecoverablePlaybackError(msg) && retryRef.current < 3) {
        retryRef.current++
        const resumeAt = lastPosRef.current || 0
        void (async () => {
          try {
            setState("loading")
            try { await c.stop() } catch { }
            const local = cachedVideoPath(video)
            await c.open(local || video.play_url, local ? { backend: "native" } : { backend: "native", headers: PLAYER_HEADERS })
            if (disposed) return
            if (resumeAt > 0.3) { try { await c.seek(resumeAt) } catch { } }
            try { await c.play() } catch { }
          } catch (e2) {
            if (disposed) return
            setState("failed")
            setErrMsg(friendlyPlaybackError((e2 as any)?.message || msg))
          }
        })()
        return
      }
      setState("failed")
      setErrMsg(friendlyPlaybackError(msg))
    }))

    const openOnce = async (src: string, isLocal: boolean) => {
      await c.open(src, isLocal ? { backend: "native" } : { backend: "native", headers: PLAYER_HEADERS })
    }

    void (async () => {
      try { SharedAudioSession.setCategory('playback', []) } catch { }
      try { await SharedAudioSession.setActive(true) } catch { }
      const local = cachedVideoPath(video)
      try {
        await openOnce(local || video.play_url, !!local)
        return
      } catch (e) {
        if (disposed) return
        if (local) { setState("failed"); setErrMsg("本地缓存文件无法播放，删掉缓存后重试"); return }
        // 直链过期（约 2–4 小时）→ 用 detail 接口重取一次
        setState("loading")
        const fresh = await refreshPlayUrl(video)
        if (disposed) return
        if (!fresh) { setState("failed"); setErrMsg(friendlyPlaybackError((e as any)?.message)); return }
        try {
          await openOnce(fresh, false)
        } catch (e2) {
          if (disposed) return
          setState("failed")
          setErrMsg(friendlyPlaybackError((e2 as any)?.message || String(e2)))
        }
      }
    })()

    // 收起（最小化）先暂停；画中画正在播时不能暂停——会把小窗一起停掉
    let unregister: (() => void) | undefined
    try {
      const reg = (Script as any).onMinimize
      if (typeof reg === "function") unregister = reg(() => {
        try {
          if (c.getPictureInPictureState().active) return
        } catch { }
        try { c.pause() } catch { }
      })
    } catch { }

    return () => {
      disposed = true
      for (const off of offs) { try { off() } catch { } }
      try { if (unregister) unregister() } catch { }
      try { MediaPlayer.commandHandler = null } catch { }
      try { MediaPlayer.nowPlayingInfo = null } catch { }
      ctlRef.current = null
      void (async () => { try { c.pause(); await c.dispose() } catch { } })()
    }
  }, [attempt])

  // 画中画是否可用：必须在画面层挂载之后再问（否则永远 false）
  useEffect(() => {
    if (isImagePost || !mounted) return
    const c = ctlRef.current
    if (!c) return
    const t = setTimeout(() => {
      try { setPipPossible(!!c.getPictureInPictureState().possible) } catch { }
    }, 700)
    return () => { try { clearTimeout(t as any) } catch { } }
  }, [mounted])

  // 进度轮询：控制器只保证「周期性」progress，为了让进度线跟得上手，再补一个 300ms 轮询
  useEffect(() => {
    if (isImagePost) return
    let lastDur = 0
    const t = setInterval(() => {
      const c = ctlRef.current
      if (!c) return
      try { lastPosRef.current = c.position; setPos(c.position) } catch { }
      try {
        const d = c.duration
        if (d && Math.abs(d - lastDur) > 0.2) { lastDur = d; setDur(d) }
      } catch { }
    }, 300)
    return () => { try { clearInterval(t as any) } catch { } }
  }, [])

  // ── 操作 ──
  const togglePlay = () => {
    const c = ctlRef.current
    if (!c) return
    try {
      if (state === "playing" || state === "buffering" || state === "seeking") c.pause()
      else void c.play()
    } catch { }
  }
  const startBoost = () => {
    const c = ctlRef.current
    if (!c) return
    boostRef.current = true
    try { c.playbackRate = 2; setBoost(true) } catch { boostRef.current = false }
  }
  const endBoost = () => {
    if (!boostRef.current) return
    boostRef.current = false
    setBoost(false)
    const c = ctlRef.current
    if (!c) return
    try { c.playbackRate = 1 } catch { }
  }
  const seekToFraction = (fraction: number) => {
    const c = ctlRef.current
    if (!c || !dur) return
    const target = Math.min(Math.max(fraction, 0), 0.995) * dur
    void c.seek(target).catch(() => { })
  }
  const togglePip = async () => {
    const c = ctlRef.current
    if (!c) return
    try {
      const st = c.getPictureInPictureState()
      if (st.active) { c.stopPictureInPicture(); return }
      await c.startPictureInPicture()
    } catch { showHint("画中画启动失败（可先播一下再点）") }
  }
  const toggleCache = async () => {
    if (cacheBusy) return
    if (cached) {
      const ok = removeCachedVideo(video)
      setCached(!ok)
      showHint(ok ? "已删除本地缓存" : "删除失败")
      return
    }
    if (!video.play_url) { showHint("没有播放地址，无法缓存"); return }
    setCacheBusy(true)
    setHint("缓存 0%")
    try {
      const data = await downloadWithProgress(video.play_url, PLAYER_HEADERS, (d, t) => {
        setHint(t > 0 ? `缓存 ${Math.floor((d / t) * 100)}%` : "缓存中…")
      })
      try { FileManager.createDirectorySync(VIDEO_CACHE_DIR, true) } catch { }
      FileManager.writeAsDataSync(`${VIDEO_CACHE_DIR}/${video.aweme_id}.mp4`, data)
      setCached(true)
      showHint("已缓存到本地，下次直接播")
    } catch {
      showHint("缓存失败")
    }
    setCacheBusy(false)
  }
  const onFavorite = () => {
    const now = toggleFavorite(video)
    setFaved(now)
    showHint(now ? "已收藏" : "已取消收藏")
  }
  // 内联下载：按钮变圆形百分比，完成后提示「下载完成」
  const startDownload = async () => {
    if (dlBusy) return
    setDlBusy(true)
    setDlRatio(0)
    try {
      const r = await downloadToPhotos(video, isImagePost, isImagePost ? imagePage : 0, (ratio) => setDlRatio(ratio))
      if (r.ok) showHint("下载完成")
      else showHint(r.message || "下载失败")
    } finally {
      setDlBusy(false)
      setDlRatio(0)
    }
  }

  const busy = !isImagePost && (state === "loading" || state === "buffering" || state === "seeking")
  const paused = !isImagePost && (state === "paused" || state === "ended")
  const failed = !isImagePost && state === "failed"
  const progress = dur > 0 ? Math.min(1, Math.max(0, pos / dur)) : 0

  return (
    <GeometryReader>{({ size: { width, height } }) => {
      const barW = Math.max(80, width - 172)
      return (
        <ZStack frame={{ width, height }} background="black">

          {/* ① 画面：视频 / 图文分页 / 封面占位 */}
          <VStack frame={{ width, height }} alignment="center">
            {isImagePost ? (
              <ScrollView
                axes="horizontal"
                scrollTargetBehavior="paging"
                frame={{ width, height }}
                scrollPosition={{ value: null, onChanged: (v) => {
                  const off = typeof v === "number" ? v : 0
                  const page = Math.round(off / Math.max(1, width))
                  if (page >= 0 && page < video.images.length) setImagePage(page)
                } }}
              >
                <HStack spacing={0} frame={{ height }}>
                  {video.images.map((imgInfo, i) => (
                    <AnimatedImagePage
                      key={i}
                      imgInfo={imgInfo}
                      pageWidth={width}
                      pageHeight={height}
                      index={i}
                      total={video.images.length}
                    />
                  ))}
                </HStack>
              </ScrollView>
            ) : mounted && ctlRef.current ? (
              <VideoPlaybackView
                controller={ctlRef.current}
                videoGravity="resizeAspect"
                frame={{ width, height }}
              />
            ) : (
              <VStack frame={{ width, height }} alignment="center">
                {video.cover ? (
                  <Image imageUrl={video.cover} resizable aspectRatio={{ value: null, contentMode: "fit" }}
                    frame={{ width, height }} opacity={0.45} allowsHitTesting={false} />
                ) : null}
              </VStack>
            )}
          </VStack>

          {/* ② 手势层：单击暂停 / 长按 2× / 上下滑切换作品 */}
          {isImagePost ? null : (
            <VStack
              frame={{ width, height }}
              background="black"
              opacity={0.001}
              contentShape="rect"
              allowsHitTesting={!showComments}
              onTapGesture={() => togglePlay()}
              onLongPressGesture={{
                minDuration: 420,
                perform: () => startBoost(),
                onPressingChanged: (pressing: boolean) => { if (!pressing) endBoost() },
              }}
              onDragGesture={{
                minDistance: 14,
                onEnded: (g: any) => {
                  const dx = Number(g?.translation?.width || 0)
                  const dy = Number(g?.translation?.height || 0)
                  if (Math.abs(dy) < 56 || Math.abs(dy) < Math.abs(dx)) return
                  if (dy < 0) onSwipeUp()
                  else onSwipeDown()
                },
              }}
            />
          )}

          {/* ③ 顶部渐变 */}
          <VStack frame={{ width, height }}>
            <Rectangle
              fill={{ colors: ["black", "clear"], startPoint: "top", endPoint: "bottom" }}
              frame={{ maxWidth: "infinity", height: 170 }}
              opacity={0.62}
              allowsHitTesting={false}
            />
            <Spacer />
          </VStack>

          {/* ④ 顶部：作者 + 画中画 + 关闭 */}
          <VStack frame={{ width, height }}>
            <VStack frame={{ maxWidth: "infinity" }} padding={{ top: 10, leading: 14, trailing: 4 }}>
              <HStack spacing={8} frame={{ maxWidth: "infinity" }}>
                {video.author_avatar ? (
                  <Image imageUrl={video.author_avatar} resizable scaleToFill frame={{ width: 32, height: 32 }}
                    clipShape={{ type: "rect", cornerRadius: 16 }} />
                ) : (
                  <VStack frame={{ width: 32, height: 32 }} alignment="center" background="white" opacity={0.18}
                    clipShape={{ type: "rect", cornerRadius: 16 }}>
                    <Image systemName="person.fill" font="caption" foregroundStyle="white" />
                  </VStack>
                )}
                <VStack spacing={1} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
                  <Text font="subheadline" bold foregroundStyle="white" lineLimit={1}
                    shadow={{ color: "black", radius: 3 }}>{video.author_nickname || "抖音作品"}</Text>
                  {video.author_ip_location ? (
                    <Text font={11} foregroundStyle="white" opacity={0.75} lineLimit={1}
                      shadow={{ color: "black", radius: 3 }}>{video.author_ip_location}</Text>
                  ) : null}
                </VStack>
                {pipPossible ? <PlayerRailButton systemName="pip" onTap={() => { void togglePip() }} /> : null}
                <PlayerRailButton systemName="xmark" onTap={onClose} />
              </HStack>
            </VStack>
            <Spacer />
          </VStack>

          {/* ⑤ 右侧操作栏 */}
          <VStack frame={{ width, height }}>
            <Spacer />
            <HStack frame={{ maxWidth: "infinity" }}
              padding={{ trailing: PLAYER_RAIL_TRAILING_INSET, bottom: PLAYER_RAIL_BOTTOM_INSET }}>
              <Spacer />
              <VStack spacing={8}>
                <PlayerRailButton
                  systemName={faved ? "heart.fill" : "heart"}
                  label={faved ? "已收藏" : formatCount(video.digg_count)}
                  tint={faved ? "systemRed" : undefined}
                  onTap={onFavorite}
                />
                <PlayerRailButton
                  systemName="bubble.right.fill"
                  label={video.comment_count > 0 ? formatCount(video.comment_count) : "评论"}
                  onTap={() => setShowComments(true)}
                />
                <PlayerRailButton systemName="link" label="链接" onTap={() => { copyShareUrl(video); showHint("链接已复制") }} />
                <PlayerRailButton
                  systemName="arrow.down.to.line"
                  label="保存"
                  progress={dlBusy ? dlRatio : undefined}
                  onTap={() => { void startDownload() }}
                />
                {isImagePost ? null : (
                  <PlayerRailButton
                    systemName={cached ? "internaldrive.fill" : "internaldrive"}
                    label={cached ? "已缓存" : "缓存"}
                    busy={cacheBusy}
                    active={cached}
                    onTap={() => { void toggleCache() }}
                  />
                )}
              </VStack>
            </HStack>
          </VStack>

          {/* ⑥ 底部渐变 */}
          <VStack frame={{ width, height }}>
            <Spacer />
            <Rectangle
              fill={{ colors: ["clear", "black"], startPoint: "top", endPoint: "bottom" }}
              frame={{ maxWidth: "infinity", height: 240 }}
              opacity={0.8}
              allowsHitTesting={false}
            />
          </VStack>

          {/* ⑦ 底部：文案 + 进度线 */}
          <VStack frame={{ width, height }}>
            <Spacer />
            <VStack frame={{ maxWidth: "infinity" }} alignment="leading" spacing={8}
              padding={{ leading: 14, trailing: 74, bottom: 16 }}>
              {video.desc ? (
                <Text font="footnote" foregroundStyle="white" lineLimit={3} lineSpacing={2} allowsHitTesting={false}
                  shadow={{ color: "black", radius: 3 }}>{video.desc}</Text>
              ) : null}
              {isImagePost ? (
                <Text font={11} foregroundStyle="white" opacity={0.72} allowsHitTesting={false}>图文 · {video.images.length} 张，左右滑动查看</Text>
              ) : (
                <HStack spacing={8}>
                  <Text font={11} foregroundStyle="white" opacity={0.85} monospacedDigit>{fmtClock(pos)}</Text>
                  <VStack
                    frame={{ width: barW, height: 18 }}
                    contentShape="rect"
                    onTapGesture={{ coordinateSpace: "local", perform: (loc: any) => seekToFraction(loc.x / Math.max(1, barW)) }}
                  >
                    <VStack
                      frame={{ width: barW, height: 3 }}
                      alignment="leading"
                      background="white"
                      opacity={0.32}
                      clipShape={{ type: "rect", cornerRadius: 1.5 }}
                      overlay={{
                        alignment: "leading",
                        content: (
                          <VStack frame={{ width: Math.max(3, barW * progress), height: 3 }}
                            background="white" clipShape={{ type: "rect", cornerRadius: 1.5 }} />
                        ),
                      }}
                    />
                  </VStack>
                  <Text font={11} foregroundStyle="white" opacity={0.85} monospacedDigit>{fmtClock(dur)}</Text>
                </HStack>
              )}
            </VStack>
          </VStack>

          {/* ⑧ 中央：缓冲 / 暂停 / 错误 */}
          <VStack frame={{ width, height }} spacing={10} allowsHitTesting={false}>
            {busy ? (
              <HStack spacing={6} padding={{ vertical: 6, horizontal: 10 }} background="black" opacity={0.45}
                clipShape={{ type: "rect", cornerRadius: 8 }}>
                <ProgressView tint="white" />
                <Text font="caption" foregroundStyle="white">缓冲中</Text>
              </HStack>
            ) : null}
            {paused && !busy ? (
              <Image systemName="play.fill" font={46} foregroundStyle="white" opacity={0.85}
                shadow={{ color: "black", radius: 6 }} />
            ) : null}
            {failed ? (
              <VStack spacing={6} padding={{ horizontal: 18, vertical: 14 }} background="black" opacity={0.75}
                clipShape={{ type: "rect", cornerRadius: 14 }}>
                <Image systemName="exclamationmark.triangle.fill" font="title2" foregroundStyle="orange" />
                <Text font="footnote" foregroundStyle="white" lineLimit={4} multilineTextAlignment="center"
                  frame={{ maxWidth: 240 }}>{errMsg || "播放失败"}</Text>
              </VStack>
            ) : null}
            {boost ? (
              <Text font={12} bold foregroundStyle="white" padding={{ horizontal: 10, vertical: 4 }}
                background="black" opacity={0.55} clipShape={{ type: "rect", cornerRadius: 8 }}>2× 倍速播放中</Text>
            ) : null}
          </VStack>

          {/* ⑨ 失败重试（单独一层，要能点） */}
          {failed ? (
            <VStack frame={{ width, height }} spacing={0}>
              <Spacer />
              <Button title="重新加载" action={() => setAttempt(attempt + 1)} />
              <VStack frame={{ height: 170 }} />
            </VStack>
          ) : null}

          {/* ⑩ 轻提示 */}
          {hint ? (
            <VStack frame={{ width, height, alignment: "bottom" }} spacing={0} allowsHitTesting={false}>
              <HStack spacing={0} padding={{ horizontal: 12, vertical: 7 }} background="black" opacity={0.6}
                clipShape={{ type: "rect", cornerRadius: 10 }}>
                <Text font="caption" foregroundStyle="white" lineLimit={2} multilineTextAlignment="center">{hint}</Text>
              </HStack>
              <VStack frame={{ height: 120 }} />
            </VStack>
          ) : null}

          {/* ⑪ 评论面板（页内浮层） */}
          {showComments ? (
            <VStack frame={{ width, height, alignment: "bottom" }} spacing={0}>
              <VStack frame={{ maxWidth: "infinity", height: 10 }} background="black" opacity={0.001}
                onTapGesture={() => setShowComments(false)} />
              <CommentsPanel video={video} height={Math.min(560, height * 0.62)} onClose={() => setShowComments(false)} />
            </VStack>
          ) : null}
        </ZStack>
      )
    }}</GeometryReader>
  )
}

/** 滑到底时补一页：复用作品页的缓存游标（不动列表 UI 状态，只把新条目并进缓存） */
async function feedLoadMore(): Promise<VideoInfo[]> {
  const secUid = loadSecUid()
  if (!secUid || !worksCache.hasMore) return []
  const cursor = worksCache.resumeCursor || worksCache.cursor || 0
  try {
    const r = await fetchUserPosts(secUid, cursor, {})
    const known = new Set(worksCache.videos.map((v) => v.aweme_id))
    const added = r.videos.filter((v) => v.aweme_id && !known.has(v.aweme_id))
    if (added.length > 0) worksCache.videos = worksCache.videos.concat(added)
    worksCache.cursor = r.maxCursor || worksCache.cursor
    worksCache.resumeCursor = r.maxCursor || worksCache.resumeCursor
    worksCache.hasMore = r.hasMore
    saveLastList()
    return added
  } catch { return [] }
}

/** 播放错误转成能看懂的短句（新内核的错误信息是英文的） */
function friendlyPlaybackError(message?: string): string {
  const m = String(message || "")
  if (!m) return "播放失败"
  if (/403|forbidden/i.test(m)) return "直链已过期（403），重试可自动换新地址"
  if (/404|not found/i.test(m)) return "地址已失效（404），作品可能被删除"
  if (/input\/output|i\/o error|eio/i.test(m)) return "网络中断，多次重连失败（点下方「重新加载」重试）"
  if (/timeout|timed out/i.test(m)) return "网络超时，请检查网络后重试"
  if (/audio track|no selected audio/i.test(m)) return "该视频没有可用音轨"
  if (/foreground|background audio/i.test(m)) return "需要在前台播放（或开启后台音频）"
  return m.slice(0, 80)
}

/**
 * 播放错误是否「可恢复」：网络/IO 类（EIO、超时、连接重置）自动重连；
 * 只有明确的致命错误（403/404/无音轨/格式不支持/受保护）才直接判死。
 * 抖音 CDN 直链带时效签名，播放中途连接被切断时 AVFoundation 会报
 * `Input/output error`（EIO）——这是可恢复的，重新 open 建立新连接即可。
 */
function isRecoverablePlaybackError(message?: string): boolean {
  const m = String(message || "").toLowerCase()
  if (!m) return true
  if (/403|404|forbidden|not found|no selected audio|audio track|format|unsupported|protected|decoder|license/i.test(m)) return false
  return true
}

/** 直链过期后用 detail 接口换一条新地址（取不到就返回空串） */
async function refreshPlayUrl(video: VideoInfo): Promise<string> {
  if (!video.aweme_id) return ""
  try {
    const detail = await fetchAwemeDetail(video.aweme_id)
    if (!detail) return ""
    const info = awemeToVideoInfo(detail)
    return info.play_url || ""
  } catch { return "" }
}

/**
 * 播放页入口。
 * `feed` 有值时是「信息流」模式（上下滑切换），没值时只播这一条。
 */
export function VideoPreviewView({ video, feed }: {
  video: VideoInfo
  feed?: { videos: VideoInfo[]; index: number }
}) {
  // 预览（preview_ui）里不在导航栈中，useDismiss 会抛 → 兜一个空实现
  let dismiss = () => { }
  try { dismiss = Navigation.useDismiss() } catch { }

  const [list, setList] = useState<VideoInfo[]>(() =>
    feed && feed.videos.length > 0 ? feed.videos.slice() : [video])
  const [idx, setIdx] = useState<number>(() =>
    feed && feed.videos.length > 0 ? Math.max(0, Math.min(feed.index, feed.videos.length - 1)) : 0)
  const [pullBusy, setPullBusy] = useState(false)
  const [notice, setNotice] = useState("")
  const noticeTimer = useRef<any>(null)

  const showNotice = (t: string) => {
    setNotice(t)
    try { if (noticeTimer.current) clearTimeout(noticeTimer.current) } catch { }
    noticeTimer.current = setTimeout(() => setNotice(""), 1600)
  }
  useEffect(() => () => { try { if (noticeTimer.current) clearTimeout(noticeTimer.current) } catch { } }, [])

  const current = list[idx] || video

  const goPrev = () => {
    if (idx > 0) setIdx(idx - 1)
    else showNotice("已经是第一个作品")
  }
  const goNext = async () => {
    if (idx + 1 < list.length) { setIdx(idx + 1); return }
    if (pullBusy) return
    setPullBusy(true)
    showNotice("正在加载更多…")
    try {
      const added = await feedLoadMore()
      if (added.length > 0) { setList(list.concat(added)); setIdx(idx + 1) }
      else showNotice("已经是最后一个作品")
    } finally {
      setPullBusy(false)
    }
  }

  return (
    <ZStack frame={{ maxWidth: "infinity", maxHeight: "infinity" }} background="black">
      <VideoStage
        key={current.aweme_id + ":" + idx}
        video={current}
        onClose={dismiss}
        onSwipeUp={() => { void goNext() }}
        onSwipeDown={goPrev}
      />

      {/* 位置指示（只在信息流里出现） */}
      {list.length > 1 ? (
        <VStack frame={{ maxWidth: "infinity", maxHeight: "infinity" }} spacing={0} allowsHitTesting={false}>
          <VStack frame={{ height: 52 }} />
          <Text font={11} foregroundStyle="white" opacity={0.5} shadow={{ color: "black", radius: 2 }}>{idx + 1} / {list.length}</Text>
          <Spacer />
        </VStack>
      ) : null}

      {/* 轻提示（加载更多 / 到第一个） */}
      {notice ? (
        <VStack frame={{ maxWidth: "infinity", maxHeight: "infinity" }} spacing={0} allowsHitTesting={false}>
          <Spacer />
          <HStack spacing={0} padding={{ horizontal: 12, vertical: 6 }} background="black" opacity={0.7}
            clipShape={{ type: "rect", cornerRadius: 10 }}>
            <Text font="caption" foregroundStyle="white">{notice}</Text>
          </HStack>
          <VStack frame={{ height: 210 }} />
        </VStack>
      ) : null}
    </ZStack>
  )
}


// ─── 打开视频（防双击） ───
let _openingVideo = false
/** 时间窗节流：Navigation.present 可能立即 resolve，锁一放开就连点第二下 → 再叠一层 700ms 窗口 */
let _lastOpenVideoAt = 0
// ─── 播放地址探活（CDN 直链带 dy_q/l 时间戳，约 2–4 小时过期后 403） ───
const CDN_HEADERS = { "User-Agent": MOBILE_UA, Referer: "https://www.douyin.com/" }
/** 探活结果缓存（url → 探测时间），只缓存“可用”，避免每次打开都多一个网络往返 */
const playUrlAliveCache = new Map<string, number>()

/**
 * 直链是否还能用：发 1 字节 Range 请求。
 * 实测（douyin-sign docs/06-limits）：CDN 有 Referer 白名单，非抖音 referer 直接 403；
 * 所以这里必须带 `Referer: https://www.douyin.com/`（不带也行，带别的站会挂）。
 */
async function isPlayUrlAlive(url: string): Promise<boolean> {
  if (!url) return false
  // 探活过就缓存 10 分钟：同一地址反复点开/切换不用每次都等一个来回
  const hit = playUrlAliveCache.get(url)
  if (hit && Date.now() - hit < 10 * 60 * 1000) return true
  try {
    const res = await timeoutFetch(fetch(url, { method: "GET", headers: { ...CDN_HEADERS, Range: "bytes=0-0" } }), 6000)
    if (res.ok || res.status === 206) {
      if (playUrlAliveCache.size > 60) playUrlAliveCache.clear()
      playUrlAliveCache.set(url, Date.now())
      return true
    }
    return false
  } catch { return false }
}

async function openVideo(video: VideoInfo, _idx?: number, feedVideos?: VideoInfo[]) {
  if (_openingVideo) return
  if (Date.now() - _lastOpenVideoAt < 700) return
  _openingVideo = true
  _lastOpenVideoAt = Date.now()
  try {
    // 分享页通道拿到的条目没有播放地址（图文也没图集 URL）→ 用移动端 detail 接口补一次；
    // 有地址但已过期（历史记录里的旧条目）→ 也要重取，否则点开直接黑屏 / 403
    let v = video
    const probe = v.play_url || v.images.find((i) => i.url)?.url || ""
    // 已缓存就不再探活/重取：本地文件不受直链过期影响
    const stale = probe && !cachedVideoPath(v) ? !(await isPlayUrlAlive(probe)) : false
    const needDetail = !v.play_url || (v.images.length > 0 && !v.images[0]?.url)
    if (v.aweme_id && (needDetail || stale)) {
      try {
        const detail = await fetchAwemeDetail(v.aweme_id)
        if (detail) {
          const f = awemeToVideoInfo(detail)
          if (f.play_url || f.images.some((i) => i.url)) {
            v = {
              ...v,
              play_url: f.play_url || v.play_url,
              images: f.images.length > 0 ? f.images : v.images,
              cover: v.cover || f.cover, desc: v.desc || f.desc,
              duration: v.duration || f.duration, digg_count: v.digg_count || f.digg_count,
              author_nickname: v.author_nickname || f.author_nickname,
              author_avatar: v.author_avatar || f.author_avatar,
            }
          }
        }
      } catch { /* 补不到就照原样打开，至少封面/标题能看 */ }
    }
    // 不再记观看历史（3.13：历史页已换成收藏页）
    // 信息流模式：把当前列表一起带进去，播放页里上下滑就能切相邻作品
    const list = feedVideos && feedVideos.length > 0 ? feedVideos : [v]
    const start = typeof _idx === "number" && _idx >= 0 && _idx < list.length ? _idx : 0
    // 用 fullScreen 而不是 sheet：下拉手势要留给「上一条」，不能同时当关闭用
    await Navigation.present({
      element: <VideoPreviewView video={list[start] || v} feed={{ videos: list, index: start }} />,
      modalPresentationStyle: "fullScreen",
    })
  } finally {
    _openingVideo = false
  }
}

// ─── Storage ───
function loadSecUid(): string { return Storage.get<string>(KEY_SEC_UID) || "" }
function saveSecUid(uid: string) { Storage.set(KEY_SEC_UID, uid) }

function loadSavedUsers(): SavedUser[] {
  try { const raw = Storage.get<string>(KEY_SAVED_USERS); if (!raw) return []; return Array.isArray(JSON.parse(raw)) ? JSON.parse(raw) : [] }
  catch { return [] }
}
function loadCurrentSavedUser(): SavedUser | null {
  const uid = loadSecUid()
  if (!uid) return null
  return loadSavedUsers().find((u) => u.id === uid) || null
}
function saveUser(user: SavedUser) {
  const users = loadSavedUsers()
  const idx = users.findIndex((u) => u.id === user.id)
  const prev = idx >= 0 ? users[idx] : null
  // ⚠️ 空值不覆盖旧值：分享页通道的条目没有 author，写回空昵称会让用户变「未命名」、头像也丢
  const merged: SavedUser = {
    ...user,
    nickname: user.nickname || prev?.nickname || "",
    avatar: user.avatar || prev?.avatar || "",
    shortId: user.shortId || prev?.shortId || "",
    ipLocation: user.ipLocation || prev?.ipLocation || "",
  }
  if (idx >= 0) users.splice(idx, 1)
  users.unshift(merged)
  Storage.set(KEY_SAVED_USERS, JSON.stringify(users))
  scheduleCloudSync()
}

// ─── 抖音号解析 ───
function extractUrl(text: string): string {
  const m = text.match(/https?:\/\/[^\s]+/)
  return m ? m[0].replace(/[),.;!?，。；！？）】]+$/, "") : text.trim()
}

// ─── iesdouyin API + Cookie 直调 ───
// 有 Cookie 时带上，可能 API 需要认证才能正确返回 JSON
async function resolveViaIesdouyin(uniqueId: string): Promise<{ secUid: string; nickname: string; avatar: string; shortId: string; totalFavorited: number; followingCount: number; followerCount: number; signature: string; ipLocation: string; gender: number } | null> {
  try {
    const cookie = (Storage.get<string>(KEY_COOKIE) || "").trim()
    const headers: Record<string, string> = { "User-Agent": ANDROID_UA, Referer: "https://www.iesdouyin.com/" }
    if (cookie) headers["Cookie"] = cookie
    const url = `https://www.iesdouyin.com/web/api/v2/user/info/?unique_id=${encodeURIComponent(uniqueId)}`
    const resp = await timeoutFetch(fetch(url, { method: "GET", headers }), 5000)
    if (!resp.ok) return null
    const text = await resp.text()
    let data: any
    try { data = JSON.parse(text) } catch { return null }
    const info = data?.user_info
    if (!info || !info.sec_uid) return null
    return {
      secUid: info.sec_uid,
      nickname: info.nickname || "",
      avatar: pickFirstUrl(info.avatar_thumb?.url_list) || pickFirstUrl(info.avatar_larger?.url_list) || "",
      shortId: info.unique_id || "",
      totalFavorited: parseInt(info.total_favorited) || 0,
      followingCount: info.following_count || 0,
      followerCount: info.follower_count || 0,
      signature: info.signature || info.desc || "",
      ipLocation: info.ip_location || info.ip_loc || info.region || "",
      gender: info.gender ?? 0,
    }
  } catch {
    return null
  }
}

async function resolveViaWebView(url: string): Promise<string> {
  const webView = new WebViewController({ ephemeral: true })
  try {
    webView.setCustomUserAgent(MOBILE_UA)
    // 包超时：分享链重定向到验证码页/死链时 waitForLoad 会一直挂着
    await timeoutFetch(webView.loadURL(url), 12000)
    await timeoutFetch(webView.waitForLoad(), 12000)
    // 等待页面重定向和 JS 渲染完成
    let prevUrl = url
    for (let i = 0; i < 6; i++) {
      await sleep(1500)
      const currentUrl = await webView.evaluateJavaScript<string>("location.href")
      if (currentUrl && currentUrl !== prevUrl) {
        prevUrl = currentUrl
        // URL 变了（重定向了），额外等一会儿让新页面渲染
        await sleep(2000)
        break
      }
    }
    const extracted = await webView.evaluateJavaScript<string>(`
      (function(){
        var h=location.href;
        // 1. 优先从 URL 提取：/user/xxx 或 /share/user/xxx
        var m=h.match(/\/user\/([A-Za-z0-9_\-\.@]+)/);
        if(m&&m[1].length>15)return m[1];
        m=h.match(/sec_user_id=([^&#]+)/);
        if(m)return decodeURIComponent(m[1]);
        // 2. 从 _ROUTER_DATA 提取
        try{var v=Object.values(window._ROUTER_DATA?.loaderData||{});for(var i=0;i<v.length;i++){if(v[i]?.userPage?.sec_uid)return v[i].userPage.sec_uid;if(v[i]?.sec_uid)return v[i].sec_uid}}catch(e){}
        // 3. 从 __INITIAL_STATE__ 提取
        try{var s=window.__INITIAL_STATE__;if(s?.user?.sec_uid)return s.user.sec_uid}catch(e){}
        // 4. 从 __NEXT_DATA__ 提取
        try{var nd=JSON.parse(document.getElementById('__NEXT_DATA__')?.textContent||'{}');if(nd?.props?.pageProps?.user?.sec_uid)return nd.props.pageProps.user.sec_uid;if(nd?.props?.pageProps?.sec_uid)return nd.props.pageProps.sec_uid}catch(e){}
        // 5. 从所有 script 标签搜索 sec_uid
        try{var sc=document.scripts;for(var j=0;j<sc.length;j++){m=(sc[j].textContent||'').match(/"sec_uid"\s*:\s*"([A-Za-z0-9_\-\.@]+)"/);if(m&&m[1].length>15)return m[1]}}catch(e){}
        // 6. 从 SSR state 提取
        try{var ssr=window.__SSR_RENDER_DATA__||window.__STORE__||window.__PREFETCH_DATA__;if(ssr&&typeof ssr==='object'){var json=JSON.stringify(ssr);m=json.match(/"sec_uid"\s*:\s*"([A-Za-z0-9_\-\.@]+)"/);if(m&&m[1].length>15)return m[1]}}catch(e){}
        return''})()
    `)
    return typeof extracted === "string" ? extracted : ""
  } finally { webView.dispose() }
}

async function resolveSecUid(input: string): Promise<{ secUid: string; nickname?: string; avatar?: string; shortId?: string; totalFavorited?: number; followingCount?: number; followerCount?: number; signature?: string; ipLocation?: string; gender?: number; error?: string }> {
  let val = extractUrl(input)
  if (!val) return { secUid: "", error: "输入为空" }
  if (/v\.douyin\.com/.test(val)) {
    try {
      const uid = await resolveViaWebView(val)
      if (uid) return { secUid: uid }
      return { secUid: "", error: "无法解析该短链接" }
    }
    catch (e) { return { secUid: "", error: `解析失败: ${(e as Error).message}` } }
  }
  const mShare = val.match(/douyin\.com\/share\/user\/([A-Za-z0-9_\-\.]+)/)
  if (mShare) {
    const shareName = mShare[1]
    // 先用 Cookie 解析，不行再用 WebView
    try {
      const info = await resolveViaIesdouyin(shareName)
      if (info) return { secUid: info.secUid, nickname: info.nickname, avatar: info.avatar, shortId: shareName, totalFavorited: info.totalFavorited, followingCount: info.followingCount, followerCount: info.followerCount, signature: info.signature, ipLocation: info.ipLocation, gender: info.gender }
    } catch {}
    try {
      const uid = await resolveViaSharePage(shareName)
      if (uid) return { secUid: uid }
    } catch {}
    try {
      const uid = await resolveViaWebView(val)
      if (uid) return { secUid: uid }
    } catch {}
    return { secUid: "", error: "无法解析该分享链接" }
  }
  const m1 = val.match(/sec_user_id=([^&#]+)/)
  if (m1) return { secUid: decodeURIComponent(m1[1]) }
  const m2 = val.match(/douyin\.com\/user\/([A-Za-z0-9_\-\.]+)/)
  if (m2) return { secUid: m2[1] }
  if (val.length > 20 && /^[A-Za-z0-9_\-\.]{20,}$/.test(val)) return { secUid: val }
  if (/^[A-Za-z0-9_.]{3,30}$/.test(val) && !/^https?:\/\//.test(val)) {
    try {
      // 1. 原始 iesdouyin API + Cookie（最快，返回完整资料）
      const info = await resolveViaIesdouyin(val)
      if (info) return { secUid: info.secUid, nickname: info.nickname, avatar: info.avatar, shortId: val, totalFavorited: info.totalFavorited, followingCount: info.followingCount, followerCount: info.followerCount, signature: info.signature, ipLocation: info.ipLocation, gender: info.gender }
      // 2. SSR 分享页面 + Cookie
      const uid2 = await resolveViaSharePage(val)
      if (uid2) return { secUid: uid2, shortId: val }
      // 3. 最终兜底：WebView
      const uid3 = await resolveViaWebView(`https://www.douyin.com/share/user/${encodeURIComponent(val)}`)
      if (uid3) return { secUid: uid3, shortId: val }
      return { secUid: "", error: "无法解析该抖音号" }
    }
    catch (e) { return { secUid: "", error: `解析失败: ${(e as Error).message}` } }
  }
  if (/^https?:\/\//.test(val)) {
    try { const uid = await resolveViaWebView(val); if (uid) return { secUid: uid }; return { secUid: "", error: "无法从该链接解析" } }
    catch (e) { return { secUid: "", error: `解析失败: ${(e as Error).message}` } }
  }
  return { secUid: val }
}

// ─── 通过 Cookie 请求 SSR 分享页面解析抖音号 ───
// 原理：douyin.com/share/user/{抖音号} 是服务端渲染页面，HTML 中包含用户数据的 JSON
// 比 WebView 快（单次 HTTP 请求），比搜索 API 可靠
async function resolveViaSharePage(keyword: string): Promise<string> {
  const cookie = (Storage.get<string>(KEY_COOKIE) || "").trim()
  if (!cookie) return ""
  try {
    const url = `https://www.douyin.com/share/user/${encodeURIComponent(keyword)}`
    const resp = await timeoutFetch(fetch(url, {
      method: "GET",
      headers: {
        "User-Agent": MOBILE_UA,
        "Cookie": cookie,
        "Referer": "https://www.douyin.com/",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
      }
    }), 5000)
    if (!resp.ok) return ""
    const html = await resp.text()

    // 1. 尝试从 __INITIAL_STATE__ 提取
    const m1 = html.match(/<script[^>]*>window\.__INITIAL_STATE__\s*=\s*({.*?});?\s*<\/script>/)
    if (m1) {
      try {
        const state = JSON.parse(m1[1])
        // 不同页面结构：{ user: { sec_uid } } 或 { userPage: { sec_uid } }
        if (state?.user?.sec_uid) return state.user.sec_uid
        if (state?.userPage?.sec_uid) return state.userPage.sec_uid
      } catch {}
    }

    // 2. 直接用正则搜索所有 script 中的 "sec_uid":"xxxx"
    const m2 = html.match(/"sec_uid"\s*:\s*"([A-Za-z0-9_\-\.@]{10,})"/)
    if (m2) return m2[1]

    // 3. 从任意 script 内容里提取
    const scriptRe = /<script[^>]*>([^<]{0,50000}?"sec_uid"[^<]*?)<\/script>/g
    let sm
    while ((sm = scriptRe.exec(html)) !== null) {
      const m = sm[1].match(/"sec_uid"\s*:\s*"([A-Za-z0-9_\-\.@]{10,})"/)
      if (m) return m[1]
    }
  } catch {}
  return ""
}

// ─── API ───
function awemeToVideoInfo(item: any): VideoInfo {
  return {
    aweme_id: String(item.aweme_id ?? ""), desc: item.desc || "", create_time: item.create_time || 0,
    cover: pickBestUrl(item.video?.origin_cover?.url_list) || pickBestUrl(item.video?.cover?.url_list),
    play_url: bestPlayUrl(item.video),
    duration: item.video?.duration || 0, digg_count: item.statistics?.digg_count || 0,
    comment_count: item.statistics?.comment_count || 0,
    author_nickname: item.author?.nickname || "",
    author_avatar: pickBestUrl(item.author?.avatar_larger?.url_list) || pickBestUrl(item.author?.avatar_medium?.url_list) || pickBestUrl(item.author?.avatar_thumb?.url_list),
    unique_id: item.author?.unique_id || "",
    author_ip_location: item.author?.ip_location || item.author?.ip_loc || item.author?.region || "",
    is_top: Number(item.is_top) || 0,
    images: (item.images || []).map((img: any) => ({
      url: pickBestUrl(img.url_list),
      videoUrl: pickBestUrl(img.video?.play_addr?.url_list) || undefined,
    })).filter((img: ImageInfo) => img.url),
  }
}

/**
 * 列表顺序**以服务端为准**。
 * 为什么不能自己按时间重排：作者的置顶作品往往是老作品，抖音把置顶放在列表最前，
 * 而接口**不返回 is_top**（实测 8 条全是 0）—— 客户端一重排就把置顶的两条打到列表最底，
 * 看起来就像“置顶的作品没了”。
 *
 * 唯一兵底：整页**严格递增**（服务端反向，历史上 max_cursor=0 会出现）才整体反转。
 */
function fixOrder(list: VideoInfo[]): VideoInfo[] {
  if (list.length < 2) return list
  // 只有「每一项都比前一项新」才算客户端需要反转；降序（正常）或含置顶的混合顺序一律原样保留
  let strictlyAscending = true
  for (let i = 1; i < list.length; i++) {
    if (!((list[i].create_time || 0) > (list[i - 1].create_time || 0))) { strictlyAscending = false; break }
  }
  return strictlyAscending ? list.slice().reverse() : list
}

function parseAwemeResponse(rawJson: string): { videos: VideoInfo[]; maxCursor: number; hasMore: boolean } {
  let data: any
  try { data = parseJsonKeepBigInts(rawJson) } catch { throw new Error("JSON 解析失败") }
  if (data.status_code !== 0) throw new Error(`API 错误: ${data.status_msg || data.status_code}`)
  let awemeList: any[] = Array.isArray(data.aweme_list) ? data.aweme_list : []
  if (awemeList.length === 0) {
    function findAwemeList(obj: any): any[] | null {
      if (!obj || typeof obj !== 'object') return null
      if (Array.isArray(obj.aweme_list)) return obj.aweme_list
      for (const k of Object.keys(obj)) { const v = obj[k]; if (v && typeof v === 'object') { if (Array.isArray(v.aweme_list)) return v.aweme_list; const r = findAwemeList(v); if (r) return r } }
      return null
    }
    const found = findAwemeList(data)
    if (found) awemeList = found
  }
  const videos: VideoInfo[] = awemeList
    .filter((item: any) => {
      // aweme_type 101 = 直播间卡片（无 video / 无图，详情必被服务端 core_dep 过滤）
      // 点了既放不了也下不了，直接从列表剔除，避免用户点到必然失败的作品
      if (Number(item.aweme_type) === 101) return false
      const v = item.video || {}
      const hasVideo = !!(v.play_addr?.url_list?.length || v.play_addr_h264?.url_list?.length)
      const hasImages = !!(item.images && item.images.length > 0)
      return hasVideo || hasImages
    })
    .map(awemeToVideoInfo)
  return { videos: fixOrder(videos), maxCursor: data.max_cursor || 0, hasMore: data.has_more === 1 }
}

async function fetchViaCookie(secUid: string, cursor: number = 0): Promise<string> {
  const cookie = (Storage.get<string>(KEY_COOKIE) || "").trim()
  if (!cookie || cookie.length < 50) throw new Error("未配置 Cookie 或长度不足")
  const apiUrl = `https://www.douyin.com/aweme/v1/web/aweme/post/?device_platform=web&aid=6383&sec_user_id=${encodeURIComponent(secUid)}&count=${POST_PAGE_SIZE}&max_cursor=${cursor}&cookie_enabled=true&platform=web&downlink=10`
  const resp = await fetch(apiUrl, {
    headers: { "User-Agent": MOBILE_UA, "Referer": `https://www.douyin.com/user/${encodeURIComponent(secUid)}`, "Cookie": cookie, "Accept": "application/json" },
  })
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
  return await resp.text()
}

// ─── 网页端签名（x-secsdk-web-signature / ArgusSecurityPlugin） ───
// 抖音对 /aweme/v1/web/aweme/post/ 等接口校验签名：
//   缺 uifid → 403 Blocked by ArgusSecurityPlugin Uifid Not Found
//   有 uifid 无签名 → 403 Signature Not Found
// 算法：md5(`${uifid}_${timestamp}_${SALT}_${canonicalQuery}`)，纯本地计算。
// 三条硬性规则：uifid 只在 query 中缺失时才追加；timestamp 追加在 uifid 之后；
// 被哈希的 query 必须与线上发送的字节完全一致（故这里直接返回编码后的串）。
function pyQuote(s: string): string {
  // 等价于 Python urllib.parse.quote(s, safe="*-._")
  return encodeURIComponent(s).replace(/[!'()]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())
}
function safeDecode(s: string): string {
  try { return decodeURIComponent(s) } catch { return s }
}
function extractUifid(cookie: string): string {
  const m = cookie.match(/(?:^|;\s*)UIFID=([0-9a-fA-F]{16,})/)
  return m ? m[1] : ""
}
function websignQuery(rawQuery: string, uifid: string): string {
  const stamp = String(Math.floor(Date.now() / 1000))
  const pairs: Array<[string, string]> = []
  for (const part of rawQuery.split("&")) {
    if (!part) continue
    const i = part.indexOf("=")
    pairs.push([safeDecode(i >= 0 ? part.slice(0, i) : part), safeDecode(i >= 0 ? part.slice(i + 1) : "")])
  }
  if (!pairs.some((p) => p[0] === "uifid")) pairs.push(["uifid", uifid])
  pairs.push(["timestamp", stamp])
  const hashed = pairs.map((p) => pyQuote(p[0]) + "=" + pyQuote(p[1])).join("&")
  const payload = Data.fromString(`${uifid}_${stamp}_${SECSDK_SALT}_${hashed}`)
  const digest = payload ? Crypto.md5(payload) : null
  const sig = (digest ? digest.toHexString() : "").toLowerCase()
  return `${hashed}&x-secsdk-web-signature=${sig}`
}

// uifid 缓存：它是服务端签发的访客身份串（320 位 hex），需一次真实网页会话才能取得，
// 且有效期较长 —— 取到就持久化，避免每次翻页/解析都开 WebView
// （不可见 WebView 还会被风控打到验证码页，导致取不到）。
let _uifidMemory = ""

/** 保存 uifid：内存 + Storage，并回写 Cookie 让两者自洽 */
function saveUifid(uifid: string) {
  if (!uifid) return
  _uifidMemory = uifid
  Storage.set(KEY_UIFID, uifid)
  const cookie = (Storage.get<string>(KEY_COOKIE) || "").trim()
  if (cookie && !extractUifid(cookie)) {
    Storage.set(KEY_COOKIE, cookie + (cookie.endsWith(";") ? "" : "; ") + "UIFID=" + uifid)
  }
}

/** 丢弃缓存的 uifid（过期或 403 时调用） */
function clearUifid() {
  _uifidMemory = ""
  Storage.remove(KEY_UIFID)
}

/**
 * 取 uifid：内存 → 独立缓存 → 已存 Cookie → WebView 补取。
 * force=true 时跳过全部缓存（用于 403 后换新）。
 */
async function ensureUifid(force: boolean = false): Promise<string> {
  if (!force) {
    if (_uifidMemory) return _uifidMemory
    const cached = String(Storage.get<string>(KEY_UIFID) || "").trim()
    if (cached) { _uifidMemory = cached; return cached }
    const fromCookie = extractUifid(Storage.get<string>(KEY_COOKIE) || "")
    if (fromCookie) { _uifidMemory = fromCookie; Storage.set(KEY_UIFID, fromCookie); return fromCookie }
  }
  const webView = new WebViewController({ ephemeral: false })
  try {
    // 包超时：风控/验证码页会让 waitForLoad 永不 resolve，卡死整条加载链
    await timeoutFetch(webView.loadURL("https://www.douyin.com/"), 10000)
    await timeoutFetch(webView.waitForLoad(), 10000)
    const cookies = await timeoutFetch(webView.getAllCookies(), 5000)
    const hit = cookies.find((c) => c.name === "UIFID")
    const value = hit ? String(hit.value) : ""
    if (value) saveUifid(value)
    return value
  } catch { return "" }
  finally { try { webView.dispose() } catch {} }
}

let websignDeadUntil = 0
function markWebsignDead() { websignDeadUntil = Date.now() + 10 * 60 * 1000 }
function websignUsable() { return Date.now() >= websignDeadUntil }

async function fetchViaWebsign(secUid: string, cursor: number = 0, allowRetry: boolean = true): Promise<string> {
  if (!websignUsable()) throw new Error("websign 通道已被标记不可用（稍后自动恢复）")
  const cookie = (Storage.get<string>(KEY_COOKIE) || "").trim()
  const uifid = await ensureUifid()
  if (!uifid) throw new Error("缺少 uifid，请在设置页重新粘贴含 UIFID 的 Cookie")
  const sv = (cookie.match(/(?:^|;\s*)s_v_web_id=([^;]*)/) || ["", ""])[1]

  const params: Record<string, string> = {
    device_platform: "webapp", aid: "6383", channel: "channel_pc_web",
    sec_user_id: secUid, max_cursor: String(cursor), count: String(POST_PAGE_SIZE),
    pc_client_type: "1", version_code: "170400", version_name: "17.4.0",
    cookie_enabled: "true", screen_width: "1536", screen_height: "864",
    browser_language: "zh-CN", browser_platform: "MacIntel", browser_name: "Safari",
    browser_version: "605.1.15", browser_online: "true", engine_name: "WebKit",
    engine_version: "605.1.15", os_name: "Mac OS", os_version: "10.15.7",
    cpu_core_num: "8", device_memory: "8", platform: "PC", downlink: "10",
  }
  const pairs: Array<[string, string]> = Object.keys(params).map((k) => [k, params[k]])
  // ⚠ a_bogus 签的是「实际发出去的 query 串」：用同一套编码先拼好再签，别用另一套编码重拼
  const signedPart = pairs.map(([k, v]) => `${pyQuote(k)}=${pyQuote(v)}`).join("&")
  pairs.push(["a_bogus", abogusFromQuery(signedPart, { ua: DESKTOP_UA })])
  if (sv) pairs.push(["verifyFp", sv], ["fp", sv])
  const stamp = String(Math.floor(Date.now() / 1000))
  pairs.push(["uifid", uifid], ["timestamp", stamp])
  const query = pairs.map(([k, v]) => `${pyQuote(k)}=${pyQuote(v)}`).join("&")
  const payload = Data.fromString(`${uifid}_${stamp}_${SECSDK_SALT}_${query}`)
  const digest = payload ? Crypto.md5(payload) : null
  const sig = (digest ? digest.toHexString() : "").toLowerCase()

  const resp = await timeoutFetch(fetch(`https://www.douyin.com/aweme/v1/web/aweme/post/?${query}&x-secsdk-web-signature=${sig}`, {
    headers: {
      "User-Agent": DESKTOP_UA,
      "Referer": `https://www.douyin.com/user/${secUid}`,
      "Accept": "application/json, text/plain, */*",
      "Cookie": cookie,
      "uifid": uifid,
      "x-secsdk-web-signature": sig,
      "x-secsdk-web-expire": stamp,
    },
  }), 7000)
  // uifid 可能过期：清缓存重新取一次再试
  if (resp.status === 403 && allowRetry) {
    clearUifid()
    const fresh = await ensureUifid(true)
    if (fresh && fresh !== uifid) return await fetchViaWebsign(secUid, cursor, false)
  }
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
  const text = await timeoutFetch(resp.text(), 7000)
  // 空体 / blocked = 抖音风控拦下（不是网络问题）→ 标记一段时间内不再尝试，避免每次白等
  const t = text.trim()
  if (!t || t === "blocked" || t.length < 20) {
    markWebsignDead()
    throw new Error(`websign 被拦（${t ? t.slice(0, 20) : "空响应"}）`)
  }
  return text
}

/**
 * 作品列表（免签名通道，2026-10-14 新增）——WebView 渲染移动分享页，从页面运行时里挖出作品对象。
 *
 * 为什么必须这么拓（真机实测）：
 *   · 移动端 /aweme/v1/aweme/post/ 现在一律返空列表（IP 级风控，换身份/换主机/换 UA 都一样）
 *   · 网页端 /aweme/v1/web/aweme/post/ 的 Argus 签名算法已变：uifid 仍有效，
 *     但我们本地算的签名会 403 / 被服务端拖住（旧版能过，两天后就失效了）
 *   · 而 m.douyin.com/share/user/<sec_uid> 这页自己能签名、能把作品渲染出来
 *     → 我们只从渲染结果里取 aweme_id / 标题 / 封面 / 时长 / 点赞 / 图片数
 *   · 播放地址不在分享页数据里 → 播放/下载时由移动端 detail 接口补（该通道免签且已验证可用）
 */
const SHARE_USER_EXTRACT_JS = `return (()=>{
  const out = new Map(); const seen = new WeakSet();
  const norm = (o) => {
    const id = String(o.aweme_id ?? '');
    if (!/^\\d{15,}$/.test(id)) return null;
    const v = o.video || {};
    const cl = (v.cover && v.cover.url_list) || (v.origin_cover && v.origin_cover.url_list) || [];
    return { id, desc: String(o.desc ?? '').slice(0, 120), cover: String(cl[0] ?? ''),
      dur: Number(v.duration ?? 0) || 0,
      digg: Number((o.statistics && o.statistics.digg_count) ?? 0) || 0,
      imgs: Array.isArray(o.images) ? o.images.length : 0 };
  };
  const walk = (o, d) => {
    if (d > 7 || !o || typeof o !== 'object') return;
    if (seen.has(o)) return; seen.add(o);
    if (o.aweme_id) { const n = norm(o); if (n && !out.has(n.id)) out.set(n.id, n); }
    let ks = []; try { ks = Object.keys(o) } catch (e) { return }
    for (const k of ks) { let v = null; try { v = o[k] } catch (e) { continue } if (v && typeof v === 'object') walk(v, d + 1) }
  };
  document.querySelectorAll('div,span,li,img,a').forEach((el, i) => {
    if (i > 400) return;
    let ks = []; try { ks = Object.keys(el) } catch (e) { return }
    for (const k of ks) if (k.startsWith('__react') || k.startsWith('__vue')) { walk(el[k], 0); break }
  });
  return JSON.stringify({ items: [...out.values()] });
})()`

async function fetchUserPostsViaSharePage(secUid: string): Promise<{ videos: VideoInfo[]; maxCursor: number; hasMore: boolean }> {
  // 取数开始 = 这个 WebView 正忙：先把「45 秒后释放」的定时器撤掉，
  // 否则上一轮延后的 dispose 可能正好在本次 evaluateJavaScript 途中把页面干掉。
  if (_shareWvTimer) { clearTimeout(_shareWvTimer); _shareWvTimer = null }
  const wv = getShareWebView()
  try {
    await timeoutFetch(wv.loadURL(`https://m.douyin.com/share/user/${encodeURIComponent(secUid)}`), 20000)
    await timeoutFetch(wv.waitForLoad(), 20000)
    // 轮询等待：作品网格是页面 JS 异步渲染的，等它出现再取（首抽 1.8s，之后每 1.1s，最多 ~10s）
    let items: any[] = []
    for (let i = 0; i < 12; i++) {
      await new Promise<void>((r) => setTimeout(r, i === 0 ? 900 : 700))
      try {
        const raw = await timeoutFetch(wv.evaluateJavaScript(SHARE_USER_EXTRACT_JS), 12000)
        const parsed = safeJSONParse(String(raw || "")) as any
        items = Array.isArray(parsed?.items) ? parsed.items : []
      } catch { items = [] }
      if (items.length > 0) break
    }
    // 只有在「条目偏少」时才下滑尝试：分享页实测就一页（15 条），下滑白花 2-3 秒
    if (items.length > 0 && items.length < 10) {
      const seen = new Set(items.map((it) => String(it?.id || "")))
      for (let round = 0; round < 2; round++) {
        try {
          await wv.evaluateJavaScript("return (()=>{const e=document.scrollingElement||document.documentElement;const els=[e,document.body];document.querySelectorAll('div,main,section').forEach((x)=>{if(x.scrollHeight>x.clientHeight+200)els.push(x)});els.forEach((x)=>{if(!x)return;try{x.scrollTop=x.scrollHeight}catch(err){}});return 'ok'})()")
        } catch {}
        await new Promise<void>((r) => setTimeout(r, 1600))
        try {
          const raw2 = await timeoutFetch(wv.evaluateJavaScript(SHARE_USER_EXTRACT_JS), 12000)
          const p2 = safeJSONParse(String(raw2 || "")) as any
          const more: any[] = Array.isArray(p2?.items) ? p2.items : []
          let added = 0
          for (const it of more) {
            const id = String(it?.id || "")
            if (id && !seen.has(id)) { seen.add(id); items.push(it); added++ }
          }
          if (added === 0) break
        } catch { break }
      }
    }
    const videos: VideoInfo[] = items.map((it) => ({
      aweme_id: String(it?.id || ""), desc: String(it?.desc || ""), create_time: 0,
      cover: String(it?.cover || ""), play_url: "",
      duration: Number(it?.dur) || 0, digg_count: Number(it?.digg) || 0, comment_count: 0,
      author_nickname: "", author_avatar: "", unique_id: "", author_ip_location: "",
      images: new Array(Number(it?.imgs) || 0).fill(0).map(() => ({ url: "" } as ImageInfo)),
    })).filter((v) => !!v.aweme_id)
    return { videos, maxCursor: 0, hasMore: false }
  } finally {
    // 标记来源：分享页只能拿到首页，底部文案要说实话
    lastListSource = "share"
    // ⚠️ 不 dispose：这个 WebView 要跨页复用（每次新建 ≈ 白等 2-3 秒，也是之前「不流畅」的主因）；
    //    但也不能永久占内存 → 闲置 45 秒自动释放
    scheduleShareWvRelease()
  }
}

/** 跨页复用的分享页 WebView（长期存活；只在需要时创建） */
let _shareWV: WebViewController | null = null
let _shareWvTimer: ReturnType<typeof setTimeout> | null = null
function getShareWebView(): WebViewController {
  if (!_shareWV) _shareWV = new WebViewController({ ephemeral: false })
  return _shareWV
}
/** 释放（切用户/闲置时调用，避免留一个常驻 WebView 占内存） */
function disposeShareWebView() {
  try { _shareWV?.dispose() } catch {}
  _shareWV = null
  if (_shareWvTimer) { clearTimeout(_shareWvTimer); _shareWvTimer = null }
}
/** 用完之后把释放推到 45 秒后（期间翻页仍复用同一个 WebView） */
function scheduleShareWvRelease() {
  if (_shareWvTimer) clearTimeout(_shareWvTimer)
  _shareWvTimer = setTimeout(() => disposeShareWebView(), 45000)
}

/** pysign 目录：存放用户自己的 Python 签名包（7452323/douyin-sign 的 sign/ 子集） */
const PYSIGN_DIRS = [
  "/var/mobile/Library/Mobile Documents/iCloud~com~thomfang~Scripting/Documents/scripts/镜花水月/pysign",
]
function resolvePysignDir(): string {
  for (const d of PYSIGN_DIRS) {
    try { if (FileManager.existsSync(d + "/sign/__init__.py")) return d } catch {}
  }
  return PYSIGN_DIRS[0]
}

/** 最近一次列表的来源（signer = 带登录态的完整分页；share = 分享页只剩首页） */
let lastListSource: "signer" | "share" | "" = ""

/** 签名器失败后的冷却（避免未登录/出错时每次加载都白等 1 秒） */
let signerDeadUntil = 0
/** 超时导致的短暂冷却：Python.run 是串行队列且不能取消，连续重试会越积越多 */
let signerSlowUntil = 0
function markSignerDead() { signerDeadUntil = Date.now() + 5 * 60 * 1000 }function markSignerSlow() { signerSlowUntil = Date.now() + 90 * 1000 }

/**
 * Python 运行时热身（每个进程一次）。
 * ⚠️ 实测（2026-11-03）：**每个新进程的第一次Python.run 常常丢 stdout** ——
 *   回来的是运行时自己的一行日志「Transpile JSContext released」（28B，无 JSON），
 *   白白浪费一次 7s 的接口请求，表现就是「刚打开要等好久才出作品」。
 *   先发一个 82ms 的空跑把这一下消耗掉。
 */
let pythonWarmed = false
async function ensurePythonWarm() {
  if (pythonWarmed) return
  pythonWarmed = true
  try { await timeoutFetch(Python.run("import sys; sys.stdout.write('warm')"), 10000) } catch { }
}
function signerUsable() {
  const now = Date.now()
  if (now < signerDeadUntil || now < signerSlowUntil) return false
  return !!(Storage.get<string>(KEY_COOKIE) || "").trim()
}

/**
 * ⭐ 主通道（2026-10-14 实测打通）：在 App 内用**用户自己的 Python 签名包**签移动端请求。
 * 为什么必须这样：作品接口对「非 App 登录会话」一律返空 —— 匿名、带网页 Cookie、全签名都不行；
 * 只有把**登录 Cookie + X-Gorgon/X-Argus/X-Ladon/X-Khronos/X-SS-STUB** 一起发出去才会给数据。
 * 实测：30 条 / 2.3MB / has_more=1 / max_cursor 可翻页 / 自带 play_addr。
 *
 * 实现：Scripting 的 `Python.run` 直接跑 `pysign/sign` 包（cookie 只以字符串形式进内存，不落盘）。
 *
 * 2026-11-01 A/B 实测（同账号、同 query、真登录 Cookie），四组返回**完全一致**：
 *   23.3 形态 + seed 设备 → sc=0，8 条，has_more=0
 *   38.7 形态 + seed 设备 → sc=0，8 条（相同 id）
 *   23.3 形态 + 真 Device  → sc=0，8 条
 *   38.7 形态 + 真 Device  → sc=0，8 条
 * ⇒ 服务端既不校验「头形态与版本一致」，也不校验 Argus 里的 device_id 与 query 是否一致。
 *   所以维持 `sign_all()`（23.3 形态）即可；免得为了切 38.7 去同步 medusa387 那一堆模块。
 */
async function fetchUserPostsViaSigner(secUid: string, cursor: number = 0, batchPages: number = 1, count: number = POST_PAGE_SIZE): Promise<{ videos: VideoInfo[]; maxCursor: number; hasMore: boolean; totalCount: number; ok: boolean }> {
  const cookie = (Storage.get<string>(KEY_COOKIE) || "").trim()
  if (!cookie) throw new Error("没有 Cookie")
  const dir = resolvePysignDir()
  // ⚠️ 首页**必须传 0**（2026-10-17 实测推翻 1.0.30 的结论）：
  //    只有 max_cursor=0 才会把「作者置顶」的作品一起返回（is_top=1）。
  //    实测账号 81170919561：cursor=0 的前两条就是置顶的 2025-01 / 2026-05 老作品；
  //    传 Date.now() 时它俩完全不在结果里（时间窗口直接跳过了）。
  //    置顶在前、其余时间降序；若服务端反过来给（历史上出现过），fixOrder() 会整体纠正。
  const effCursor = cursor > 0 ? String(cursor) : "0"
  const L: string[] = []
  L.push("import sys, json, ssl, time, urllib.request")
  L.push("sys.path.insert(0, " + JSON.stringify(dir) + ")")
  L.push("from sign import sign_all")
  L.push("from sign.device import Device")
  // 固定设备画像：make_seed_device() 的 device_type / os_version / app_version / openudid 等
  // 每次调用都是 random.choice → 同一个 Cookie 下每页签名都像“换了台手机”，容易被风控盯上。
  const dev = deviceIds()
  L.push("dev = Device(" + JSON.stringify(dev.deviceId) + ", " + JSON.stringify(dev.iid) + ",")
  L.push("  device_type='iPhone17,3', os=14, os_version='27.0.1', app_version='40.4.0', channel='App Store',")
  L.push("  openudid=" + JSON.stringify(dev.openudid) + ", cdid=" + JSON.stringify(dev.cdid) + ",")
  L.push("  clientudid=" + JSON.stringify(dev.clientudid) + ")")
  L.push("cookie = " + JSON.stringify(cookie))
  L.push("base = {'device_platform':'iphone','aid':'1128','channel':'App%20Store','app_name':'aweme',")
  L.push(" 'version_code':'40.4.0','version_name':'40.4.0','device_type':'iPhone17,3','os_version':'27.0.1',")
  L.push(" 'iid':" + JSON.stringify(dev.iid) + ",'device_id':" + JSON.stringify(dev.deviceId) + "}")
  // call() 的 hard budget：urllib 的 timeout 只管「单次读」，服务端慢慢吐数据时
  // 单次读不会超时、总时长却能拖到 100s+（2026-11-03 实测）→ 必须自己卡墙钟。
  // 分块读 + 每块检查剩余时间：超了立刻抛，最多比 budget 多一个读超时（6s）。
  L.push("def call(path, extra, budget=20):")
  L.push("    p = dict(base); p.update(extra)")
  L.push("    qs = '&'.join('%s=%s' % (k, v) for k, v in p.items())")
  L.push("    url = 'https://api5-normal-c-lq.amemv.com' + path + '?' + qs")
  L.push("    t0 = time.time()")
  L.push("    h = sign_all(method='GET', url=url, body=b'', cookies=cookie, device=dev)")
  L.push("    req = urllib.request.Request(url)")
  L.push("    for k, v in h.items():")
  L.push("        try: req.add_header(k, v)")
  L.push("        except Exception: pass")
  L.push("    try: req.add_header('Cookie', cookie)")
  L.push("    except Exception: pass")
  L.push("    req.add_header('User-Agent', 'Aweme/404017 CFNetwork/3896.100.1.2.1 Darwin/27.0.0')")
  L.push("    r = urllib.request.urlopen(req, timeout=6, context=ssl._create_unverified_context())")
  L.push("    buf = []")
  L.push("    while True:")
  L.push("        if time.time() - t0 > budget:")
  L.push("            raise RuntimeError('页面响应太慢（%ss 没收完）' % budget)")
  L.push("        b = r.read(65536)")
  L.push("        if not b: break")
  L.push("        buf.append(b)")
  L.push("    return b''.join(buf).decode('utf-8', 'ignore')")
  L.push("out = {}")
  L.push("pages = []")
  L.push("cur = " + JSON.stringify(effCursor))
  // 一次 Python 进程里连拉 batchPages 页：Python 冷启动 ~3.5s，
  // 逐页调的话 300 条要 11 次启动（≈ 40s）→ 批量后只需 4 次（≈ 15s）。
  L.push("for _i in range(" + String(Math.max(1, batchPages)) + "):")
  L.push("    try:")
  L.push("        _t = call('/aweme/v1/aweme/post/', {'sec_user_id': " + JSON.stringify(secUid) + ", 'max_cursor': str(cur), 'count': '" + String(count) + "', 'publish_video_strategy_type': '2', 'source': '0'}, 20)")
  L.push("        _j = json.loads(_t)")
  L.push("        pages.append(_j)")
  L.push("        cur = str(_j.get('max_cursor') or 0)")
  L.push("        if not _j.get('aweme_list') or _j.get('has_more') != 1:")
  L.push("            break")
  L.push("    except Exception as e:")
  L.push("        out['err'] = str(e)[:200]")
  L.push("        break")
  L.push("out['pages'] = pages")
  // ⚠️ 不再在同一进程里调 /aweme/v1/user/ 拿 aweme_count：
  //    那个接口经常吊死（实测 8s 读超时、tmo=2 时直接把首页拖慢 2s），
  //    作品总数改用免签的 iesdouyin user/info（TS fetch，~2s，不占 Python 队列）。
  L.push("sys.stdout.write(json.dumps(out))")
  const src = L.join("\n")
  await ensurePythonWarm()
  // Python 输出偶尔整块丢失（典型：每个 App 进程的第一次调用）→ 传输级失败重试一次；
  // 业务层面的失败（parsed 里带 err）不重试，交给上层退避。
  let parsed: any = null
  let raw = ""
  for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
    const res: any = await timeoutFetch(Python.run(src), 45000)
    raw = String(res?.output || "")
    if (raw) {
      parsed = parseLooseJSON(raw)
      const bi = raw.indexOf("@@B@@"), ei = raw.lastIndexOf("@@E@@")
      if (!parsed && bi >= 0 && ei > bi) parsed = parseLooseJSON(raw.slice(bi + 5, ei))
    }
    if (!parsed && attempt === 0) await sleep(250)
  }
  if (!parsed) throw new Error(`签名器返回无法解析（${raw.length}B：${JSON.stringify(raw.slice(0, 60))}）`)
  const pagesArr: any[] = Array.isArray(parsed.pages) ? parsed.pages : []
  // 有部分页成功时不能因为后面某一页报错就把已拉到的全丢
  if (parsed?.err && pagesArr.length === 0) throw new Error("签名请求失败：" + String(parsed.err))
  const source: any[] = pagesArr.length > 0
    ? pagesArr
    : [typeof parsed.post === "string" ? safeJSONParse(parsed.post) : parsed.post]
  const list: any[] = []
  const seenIds = new Set<string>()
  for (const pg of source) {
    const arr: any[] = Array.isArray(pg?.aweme_list) ? pg.aweme_list : []
    for (const it of arr) {
      const id = String(it?.aweme_id || "")
      if (id) {
        if (seenIds.has(id)) continue
        seenIds.add(id)
      }
      list.push(it)
    }
  }
  const lastPg: any = source[source.length - 1] || {}
  const videos: VideoInfo[] = list
    .filter((it: any) => Number(it?.aweme_type) !== 101)
    .map(awemeToVideoInfo)
    .filter((v: VideoInfo) => !!v.aweme_id && (!!v.play_url || v.images.length > 0))
  // 顺序以服务端为准（置顶在最前）；只在整页反向时才反转，别再按时间重排
  const ordered = fixOrder(videos)
  // aweme_count：账号主页上「作品 N」的那个 N（含仅自己可见的作品）。
  // post 接口拿不到它（author 字段没有计数），改由 fetchUserProfile（iesdouyin 免签，~2s）在后台补。
  const totalCount = 0
  lastListSource = "signer"
  // ok=true 表示「请求本身成功」：即使 aweme_list 为空（已翻到尾部），也不该再回退到分享页
  return { videos: ordered, maxCursor: Number(lastPg?.max_cursor) || 0, hasMore: Number(lastPg?.has_more) === 1, totalCount, ok: true }
}


// ─── 互动：评论（本机 2026-11-15 实测通的免签通道） ───
/** 每页条数（网页接口实测单页就是 20 条） */
const COMMENT_PAGE_SIZE = 20

/**
 * 评论列表（免签备用通道）：`www.iesdouyin.com/web/api/v2/comment/list/`。
 * 实测：200 / 53KB / 有 cid、text、user.nickname、digg_count、createTime、reply_comment_total、ip_label。
 *
 * ⚠️ 2026-11-29 三个作品实测（count=20 / 50、cursor=cid、offset、page 全试过）：
 *  · **永远只返 10 条**（固定上限，与 count 无关）；
 *  · 响应里**没有 has_more / total / cursor**，只有 `extra{logid,now}`；
 *  · 任何翻页参数都回**同一批 cid**（overlap=10）⇒ 这个通道拿不到完整评论；
 *  · 楼中楼 `/comment/list/reply/` 回 `Url doesn't match`（已下线）；
 *  · `douyin.com/aweme/v1/web/comment/list/` 带 a_bogus 匿名访问：200 + **0 字节空包**（需登录态）。
 * 所以面板只展示这 10 条，并明说“接口只提供前 N 条”，另给「在抖音查看全部」。
 *
 * ⚠️ 顺带记两个**此路不通**的通道（真机实测，别再浪费时间）：
 *  · App 端 `api5.../aweme/v1/comment/list/` 与 `/aweme/v1/commit/item/digg/`：200 + **0 字节空包**
 *    （换成 POST / 换 host / 补全参数全一样）。
 *  · 网页端 `/aweme/v1/web/commit/item/digg/`（带 a_bogus + x-secsdk 签名）：
 *    `{"status_code":8,"status_msg":"用户未登录"}` —— 存的 Cookie 只有匿名读权限，
 *    所以**点赞做不了**，播放页的心形按钮改成「本地收藏」，并在注释里写明原因。
 */
interface CommentInfo {
  cid: string
  text: string
  nickname: string
  avatar: string
  digg_count: number
  create_time: number
  reply_count: number
  ip_label: string
  /** 评论里的图片（缩略图用于列表，原图用于预览/下载，均无水印） */
  images: CommentImage[]
}

type CommentImage = { thumb: string; full: string }

/** 取评论图片：全图优先 origin_url（原图无水印），缩略优先 thumb/medium/crop */
export function commentImages(c: any): CommentImage[] {
  const list = Array.isArray(c?.image_list) ? c.image_list : []
  const pick = (o: any) => {
    if (!o) return ""
    if (Array.isArray(o)) return pickFirstUrl(o) || ""
    return pickFirstUrl(o?.url_list) || ""
  }
  const out: CommentImage[] = []
  for (const it of list) {
    const full = pick(it?.origin_url) || pick(it?.download_url) || pick(it?.url_list)
    const thumb = pick(it?.thumb_url) || pick(it?.medium_url) || pick(it?.crop_url) || full
    if (full || thumb) out.push({ thumb: thumb || full, full: full || thumb })
  }
  return out
}

async function fetchComments(awemeId: string, cursor = 0, count = 20): Promise<{
  comments: CommentInfo[]
  hasMore: boolean
  cursor: number
}> {
  const url = `https://www.iesdouyin.com/web/api/v2/comment/list/?aweme_id=${encodeURIComponent(awemeId)}&cursor=${cursor}&count=${count}`
  const res = await timeoutFetch(fetch(url, {
    headers: { "User-Agent": MOBILE_UA, Referer: "https://www.iesdouyin.com/" },
  }), 12000)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const j: any = await timeoutFetch(res.json(), 12000)
  const arr: any[] = Array.isArray(j?.comments) ? j.comments : []
  const comments: CommentInfo[] = arr.map((c: any) => ({
    cid: String(c?.cid || ""),
    text: String(c?.text || ""),
    nickname: String(c?.user?.nickname || ""),
    avatar: pickFirstUrl(c?.user?.avatar_thumb?.url_list) || "",
    digg_count: Number(c?.digg_count) || 0,
    create_time: Number(c?.createTime ?? c?.create_time) || 0,
    reply_count: Number(c?.reply_comment_total) || 0,
    ip_label: String(c?.ip_label || ""),
    images: commentImages(c),
  }))
  return {
    comments,
    hasMore: comments.length >= count,
    cursor: cursor + comments.length,
  }
}

/** Web 端签名 query（评论/回复共用）：拼参数 → 签 a_bogus → 返回可直接拼 URL 的串 */
function webSignedQuery(extra: Record<string, string>): string {
  const msToken = (() => {
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-="
    let s = ""
    for (let i = 0; i < 44; i++) s += chars[Math.floor(Math.random() * chars.length)]
    return s
  })()
  const params: Record<string, string> = {
    device_platform: "webapp", aid: "6383", channel: "channel_pc_web",
    pc_client_type: "1", version_code: "170400", version_name: "17.4.0",
    cookie_enabled: "true", screen_width: "1536", screen_height: "864",
    browser_language: "zh-CN", browser_platform: "MacIntel", browser_name: "Safari",
    browser_version: "605.1.15", browser_online: "true", engine_name: "WebKit",
    engine_version: "605.1.15", os_name: "Mac OS", os_version: "10.15.7",
    cpu_core_num: "8", device_memory: "8", platform: "PC", downlink: "10",
    msToken,
    ...extra,
  }
  // a_bogus 签的必须是「实际发出去的 query 串」
  const signed = Object.keys(params).map((k) => `${pyQuote(k)}=${pyQuote(params[k])}`).join("&")
  return signed + "&a_bogus=" + pyQuote(abogusFromQuery(signed, { ua: DESKTOP_UA }))
}

/** 带登录 Cookie 的 Web JSON 请求；非 200 / 空包 / 非 JSON 一律 null */
async function webGetJson(path: string, extra: Record<string, string>, refererId: string): Promise<any | null> {
  const cookie = (Storage.get<string>(KEY_COOKIE) || "").trim()
  if (!cookie) return null
  try {
    const res = await timeoutFetch(fetch(`https://www.douyin.com${path}?${webSignedQuery(extra)}`, {
      headers: {
        "User-Agent": DESKTOP_UA,
        "Referer": `https://www.douyin.com/video/${refererId}`,
        "Accept": "application/json, text/plain, */*",
        "Cookie": cookie,
      },
    }), 12000)
    if (!res.ok) return null
    const text = await timeoutFetch(res.text(), 12000)
    if (!text) return null
    return safeJSONParse(text)
  } catch { return null }
}

function mapWebComments(arr: any[]): CommentInfo[] {
  return arr.map((c: any) => ({
    cid: String(c?.cid || ""),
    text: String(c?.text || ""),
    nickname: String(c?.user?.nickname || ""),
    avatar: pickFirstUrl(c?.user?.avatar_thumb?.url_list) || "",
    digg_count: Number(c?.digg_count) || 0,
    create_time: Number(c?.create_time ?? c?.createTime) || 0,
    reply_count: Number(c?.reply_comment_total) || 0,
    ip_label: String(c?.ip_label || ""),
    images: commentImages(c),
  })).filter((c: CommentInfo) => !!c.cid)
}

/**
 * 完整评论（网页通道）：`douyin.com/aweme/v1/web/comment/list/` + **登录 Cookie + a_bogus**。
 * 2026-11-29 实测：这个接口不带 a_bogus 一律 0 字节；免签 v2 带登录 Cookie 也只给 10 条。
 * 失败（空包/网络）返回 null，由调用方退回免签通道。
 */
async function fetchCommentsViaWeb(awemeId: string, cursor = 0): Promise<{ comments: CommentInfo[]; hasMore: boolean; cursor: number } | null> {
  const j = await webGetJson("/aweme/v1/web/comment/list/", {
    aweme_id: awemeId, cursor: String(cursor), count: String(COMMENT_PAGE_SIZE), item_type: "0",
  }, awemeId)
  if (!j) return null
  const comments = mapWebComments(Array.isArray(j.comments) ? j.comments : [])
  if (comments.length === 0) return null
  return {
    comments,
    hasMore: Number(j.has_more) === 1,
    cursor: Number(j.cursor) || cursor + comments.length,
  }
}

/**
 * 楼中楼（回复）—— 2026-11-29 打通：走 **App 端免签**通道。
 *
 * 直据（真机实测）：
 *   host  = api5-normal-c-lq.amemv.com（api3 同效）
 *   path  = /aweme/v1/comment/list/reply/
 *   UA    = Aweme/404017 CFNetwork/…
 *   参数  = device_platform=iphone / aid=1128 / app_name=aweme / version_code=40.4.0 /
 *           device_type=iPhone17,3 / os_version=27.0.1 / iid / device_id +
 *           item_id / comment_id / cursor / count / item_type
 *   **不需要 X-Gorgon 等任何签名**（只带登录 Cookie）
 * 实测：`reply_comment_total` 为 4/2/1 的评论分别返回 4/2/1 条，`has_more`/`cursor` 正常。
 *
 * 为何不用 web 端 `/aweme/v1/web/comment/list/reply/`：那个在本机会话下恒为 200 + 0 字节
 * （页面自己在 WKWebView 里发也一样；已穷尽 API 签名/票据/指纹自洽/参数/多作品验证）。
 * 同理 App 端的主评论接口返回空 → 主评论继续走 web，只有回复走 App。
 */
const REPLY_UA = "Aweme/404017 CFNetwork/3896.100.1.2.1 Darwin/27.0.0"

/**
 * ⚠️ App 端 reply 会校验设备号与登录会话是否配套：
 *   iid/device_id 随机或为空 → **96 字节空包 + status_code=-99999**（看着就像「没有回复」）
 * 实测同一 cookie 下：
 *   `7683339722235938341` / `1923489864614387` → 200 / 31KB / 9 条 / sc=0
 *   随机 16/19 位 → 96B / sc=-99999；两个都空 → 同样 -99999
 * 这两个值就是本脚本作品列表（`pysign` 里 `Device(...)`）在用的同一台设备，所以自洽。
 * 允许 Storage 覆盖（换 cookie 时可自行配对）。
 */
const KEY_APP_IID = "douyin_app_iid"
const KEY_APP_DEVICE_ID = "douyin_app_device_id"
const DEFAULT_APP_IID = "7683339722235938341"
const DEFAULT_APP_DEVICE_ID = "1923489864614387"

function replyQueryBase(): string {
  const iid = ((Storage.get<string>(KEY_APP_IID) || "").trim()) || DEFAULT_APP_IID
  const deviceId = ((Storage.get<string>(KEY_APP_DEVICE_ID) || "").trim()) || DEFAULT_APP_DEVICE_ID
  return "device_platform=iphone&aid=1128&app_name=aweme&version_code=40.4.0&version_name=40.4.0" +
    "&device_type=iPhone17%2C3&os_version=27.0.1&channel=App%20Store" +
    "&iid=" + encodeURIComponent(iid) + "&device_id=" + encodeURIComponent(deviceId)
}

async function fetchReplies(awemeId: string, commentId: string, cursor = 0): Promise<{ comments: CommentInfo[]; hasMore: boolean; cursor: number } | null> {
  const cookie = (Storage.get<string>(KEY_COOKIE) || "").trim()
  if (!cookie) return null
  const qs =
    replyQueryBase() +
    "&item_id=" + encodeURIComponent(awemeId) +
    "&comment_id=" + encodeURIComponent(commentId) +
    "&cursor=" + cursor + "&count=" + COMMENT_PAGE_SIZE + "&item_type=0"
  try {
    const res = await timeoutFetch(fetch(`https://api5-normal-c-lq.amemv.com/aweme/v1/comment/list/reply/?${qs}`, {
      headers: { "User-Agent": REPLY_UA, Accept: "application/json", Cookie: cookie },
    }), 12000)
    if (!res.ok) return null
    const text = await timeoutFetch(res.text(), 12000)
    if (!text) return null
    const j: any = safeJSONParse(text)
    if (Number(j?.status_code) !== 0) return null
    const comments = mapWebComments(Array.isArray(j?.comments) ? j.comments : [])
    return {
      comments,
      hasMore: Number(j.has_more) === 1 && comments.length > 0,
      cursor: Number(j.cursor) || cursor + comments.length,
    }
  } catch {
    return null
  }
}

/** 评论完整通道：网页接口（登录 Cookie + a_bogus）。失败返回 null，调用方保持 10 条。 */
async function fetchCommentsFull(awemeId: string, cursor = 0): Promise<{ comments: CommentInfo[]; hasMore: boolean; cursor: number } | null> {
  return await fetchCommentsViaWeb(awemeId, cursor)
}

/** 最近一次签名通道拿到的「作品总数」（aweme_count，含仅自己可见的作品） */
let lastAwemeCount = 0

/** 单次取一页（内部用） */
async function fetchUserPostsOnce(secUid: string, cursor: number = 0, opts: { noCooldown?: boolean; signerOnly?: boolean; batch?: number; count?: number } = {}): Promise<{ videos: VideoInfo[]; maxCursor: number; hasMore: boolean }> {
  let lastError: unknown = null
  // ① 主通道：登录态 + 你自己的 Python 签名包（完整分页、最快最全）
  if (signerUsable()) {
    try {
      const parsed = await fetchUserPostsViaSigner(secUid, cursor, opts.batch ?? 1, opts.count ?? POST_PAGE_SIZE)
      if (parsed.totalCount > 0) lastAwemeCount = parsed.totalCount
      if (parsed.videos.length > 0) return parsed
      // 签名请求成功但列表为空 = 已经翻到底（不是通道失败）→ 直接当成功返回，
      // 否则会去开分享页、把 cursor 重置、底部文案从「已加载全部」变成受限提示
      if (parsed.ok) return parsed
    } catch (e) {
      lastError = e
      // 超时：Python 串行队列排不过来（实测积压时一个 print 要等 37s）。
      // 这时必须「短暂」停止尝试，否则用户每点一次刷新就往队列里再塞一个 30s 任务，越积越多。
      // 后台续拉（noCooldown）更不能影响前台。
      const msg = String((e as any)?.message || e)
      if (!opts.noCooldown) {
        if (msg.indexOf("timeout") >= 0) markSignerSlow()
        else markSignerDead()
      }
    }
  }
  // ⚠️ 翻页（cursor>0 / 后台续拉）只允许签名通道：
  // 分享页只支持首页，拿它去“补页”只会返回重复内容，还会把 has_more 误设成 false
  // → 底部就会谎报「已显示 30 / 共 155，差的 125 条是私密作品」。
  if (opts.signerOnly) {
    // silent：分页失败属于内部状态（后台会自动重试），不能弹到用户头顶
    const err: any = lastError instanceof Error ? lastError : new Error("分页失败")
    err.silent = true
    throw err
  }
  // ② 移动端免签通道（现在基本返空，留着以防平台又放开）
  try {
    const raw = await mobileGet("/aweme/v1/aweme/post/", {
      sec_user_id: secUid, max_cursor: String(cursor), count: String(POST_PAGE_SIZE),
      publish_video_strategy_type: "2", source: "0", _rticket: String(Date.now()),
    })
    const parsed = parseAwemeResponse(raw)
    if (parsed.videos.length > 0) return parsed
  } catch (e) { lastError = e }
  // ③ 回退：WebView 渲染移动分享页（免签名 / 免 uifid，但只有首页）
  try {
    const parsed = await fetchUserPostsViaSharePage(secUid)
    if (parsed.videos.length > 0) return parsed
  } catch (e) { lastError = e }
  // ④ 回退：网页端签名（Argus 算法已变，现在基本被拦；内部带超时）
  try {
    return parseAwemeResponse(await fetchViaWebsign(secUid, cursor))
  } catch (e) { lastError = e }
  // ⑤ 最后回退：Cookie 裸直连
  try {
    return parseAwemeResponse(await fetchViaCookie(secUid, cursor))
  } catch (e) { lastError = e }
  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

/**
 * 对外入口。
 * ⚠ 首屏**只拉一页**：以前小号（<20 条且 has_more）会同步再拉 2 页，
 *   那是 2–3 次 Python 调用 ≈ 3–5s 的白等（用户 2026-11-01 反馈「切用户后第一次加载太久」）。
 *   剩下的页交给 `pullRestInBackground` 在后台增量补，界面先上屏。
 */
export async function fetchUserPosts(secUid: string, cursor: number = 0, opts: { signerOnly?: boolean; batch?: number; count?: number } = {}): Promise<{ videos: VideoInfo[]; maxCursor: number; hasMore: boolean; totalCount: number }> {
  // 首屏重置总数：切用户后若新用户的签名通道失败，不能把上一个账号的 aweme_count 当成它的
  if (cursor === 0) lastAwemeCount = 0
  const first = await fetchUserPostsOnce(secUid, cursor, opts)
  return { ...first, totalCount: lastAwemeCount }
}

// ─── 获取用户完整资料 ───
function timeoutFetch<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error("timeout")), ms)),
  ])
}

/** 移动端免签通道取作者信息（用于补 shortId / 获赞 / IP 地区，无需 Cookie） */
async function fetchAuthorViaMobile(secUid: string): Promise<any | null> {
  try {
    const raw = await mobileGet("/aweme/v1/aweme/post/", {
      sec_user_id: secUid, max_cursor: "0", count: "6",
      publish_video_strategy_type: "2", source: "0", _rticket: String(Date.now()),
    }, 10000)
    const data = JSON.parse(raw)
    return data?.aweme_list?.[0]?.author || null
  } catch { return null }
}

async function fetchUserProfile(secUid: string): Promise<Partial<SavedUser> | null> {
  let result: Partial<SavedUser> = {}
  let shortId = ""

  // 1. 用 sec_uid 调 iesdouyin（基础数据）—— 先不带 Cookie（实测免签可用），失败再带 Cookie
  try {
    const url = `https://www.iesdouyin.com/web/api/v2/user/info/?sec_uid=${encodeURIComponent(secUid)}`
    const cookie = (Storage.get<string>(KEY_COOKIE) || "").trim()
    const attempts: Record<string, string>[] = [
      { "User-Agent": ANDROID_UA, Referer: "https://www.iesdouyin.com/" },
    ]
    if (cookie) attempts.push({ "User-Agent": ANDROID_UA, Referer: "https://www.iesdouyin.com/", Cookie: cookie })
    for (const headers of attempts) {
      try {
        const resp = await timeoutFetch(fetch(url, { method: "GET", headers }), 10000)
        if (!resp.ok) continue
        const data = await resp.json()
        const info = data?.user_info
        if (info && info.sec_uid) {
          result = {
            nickname: info.nickname || "",
            avatar: pickFirstUrl(info.avatar_thumb?.url_list) || pickFirstUrl(info.avatar_larger?.url_list) || "",
            shortId: info.unique_id || "",
            totalFavorited: parseInt(info.total_favorited) || 0,
            followingCount: info.following_count || 0,
            followerCount: info.follower_count || 0,
            signature: info.signature || info.desc || "",
            ipLocation: info.ip_location || info.ip_loc || info.region || "",
            gender: info.gender ?? 0,
            // 作品总数（含仅自己可见的）—— 列表接口给不了，只能从资料接口拿
            awemeCount: Number(info.aweme_count) || 0,
          }
          break
        }
      } catch {}
    }
  } catch {}
  // 2. 从已保存数据拿 shortId
  if (!shortId) {
    const existing = loadSavedUsers().find((u) => u.id === secUid)
    if (existing?.shortId) shortId = existing.shortId
  }

  // 3. 从作品作者信息提取 unique_id —— 优先移动端免签通道
  if (!shortId) {
    const author = await fetchAuthorViaMobile(secUid)
    if (author?.unique_id) shortId = author.unique_id
  }
  if (!shortId) {
    try {
      const rawJson = await timeoutFetch(fetchViaCookie(secUid, 0), 15000)
      const data = JSON.parse(rawJson)
      const author = data?.aweme_list?.[0]?.author
      if (author?.unique_id) shortId = author.unique_id
    } catch {}
  }


  // 4. 尝试抖音官方用户资料 API（需要 Cookie）— 补充任何缺失字段
  if (!result.totalFavorited || !result.signature || !result.ipLocation || !result.gender) {
    try {
      const cookie = Storage.get<string>(KEY_COOKIE) || ""
      if (cookie && cookie.length >= 50) {
        const url = `https://www.douyin.com/aweme/v1/web/user/profile/other/?sec_user_id=${encodeURIComponent(secUid)}&device_platform=web&aid=6383&cookie_enabled=true&platform=web`
        const resp = await timeoutFetch(fetch(url, {
          method: "GET",
          headers: { "User-Agent": ANDROID_UA, "Cookie": cookie, "Referer": "https://www.douyin.com/" }
        }), 15000)
        if (resp.ok) {
          const data = await resp.json()
          const user = data?.user
          if (user) {
            const avatar = pickFirstUrl(user.avatar_thumb?.url_list) || pickFirstUrl(user.avatar_larger?.url_list) || ""
            result = {
              nickname: user.nickname || result.nickname || "",
              avatar: avatar || result.avatar || "",
              shortId: user.unique_id || result.shortId || "",
              totalFavorited: parseInt(user.total_favorited) || result.totalFavorited || 0,
              followingCount: user.following_count || result.followingCount || 0,
              followerCount: user.follower_count || result.followerCount || 0,
              signature: user.signature || user.desc || result.signature || "",
              ipLocation: user.ip_location || user.ip_loc || user.region || result.ipLocation || "",
              gender: user.gender ?? result.gender ?? 0,
            }
            // 不要 return — 后面还有从 author 数据补 IP 的步骤
          }
        }
      }
    } catch {}
  }

  // 5.5 如果 IP 地区仍为空，尝试从保存的用户数据中提取（不额外请求 API）
  if (!result.ipLocation) {
    // 从已保存的用户列表里找同一个人
    const existing = loadSavedUsers().find((u) => u.id === secUid)
    if (existing?.ipLocation) result.ipLocation = existing.ipLocation
  }

  // 6. 最终回退：直接从 author 数据（优先移动端免签通道）
  if (!result.totalFavorited) {
    const mAuthor = await fetchAuthorViaMobile(secUid)
    if (mAuthor) {
      result = {
        nickname: mAuthor.nickname || result.nickname || "",
        avatar: pickFirstUrl(mAuthor.avatar_thumb?.url_list) || pickFirstUrl(mAuthor.avatar_larger?.url_list) || result.avatar || "",
        shortId: mAuthor.unique_id || result.shortId || "",
        totalFavorited: parseInt(mAuthor.total_favorited) || result.totalFavorited || 0,
        followingCount: mAuthor.following_count || result.followingCount || 0,
        followerCount: mAuthor.follower_count || result.followerCount || 0,
        signature: mAuthor.signature || result.signature || "",
        ipLocation: mAuthor.ip_location || mAuthor.ip_loc || mAuthor.region || result.ipLocation || "",
        gender: mAuthor.gender ?? result.gender ?? 0,
      }
    }
  }
  if (!result.totalFavorited) {
    try {
      const rawJson = await timeoutFetch(fetchViaCookie(secUid, 0), 15000)
      const data = JSON.parse(rawJson)
      const author = data?.aweme_list?.[0]?.author
      if (author) {
        result = {
          nickname: author.nickname || result.nickname || "",
          avatar: pickFirstUrl(author.avatar_thumb?.url_list) || pickFirstUrl(author.avatar_larger?.url_list) || result.avatar || "",
          shortId: author.unique_id || result.shortId || "",
          totalFavorited: parseInt(author.total_favorited) || result.totalFavorited || 0,
          followingCount: author.following_count || result.followingCount || 0,
          followerCount: author.follower_count || result.followerCount || 0,
          signature: author.signature || result.signature || "",
          ipLocation: author.ip_location || author.ip_loc || author.region || result.ipLocation || "",
          gender: author.gender ?? result.gender ?? 0,
        }
      }
    } catch {}
  }

  return Object.keys(result).length > 0 ? result : null
}


// ─── 抖音登录（内嵌浏览器登录 → 自动提取 Cookie） ───
// 为什么需要：作品列表缺的那些是「未公开作品」，服务端只认真实登录会话；
// 而旧的 Cookie 校验接口（im/user/info）长期假阳性，用户看不到「登录已失效」。
// 这里顺手用 profile/self 复核一次，避免存进去又是一个假登录态。
function DouyinLoginView({ onDone }: { onDone: (cookie: string) => void }) {
  const dismiss = Navigation.useDismiss()
  const controller = useMemo(() => new WebViewController({ ephemeral: false }), [])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState("扫码或手机号登录，完成后点右上角「保存」")

  useEffect(() => {
    try {
      controller.setCustomUserAgent(MOBILE_UA)
      controller.loadURL("https://www.douyin.com/")
    } catch { }
    // ⚠️ 每次打开登录页都会 new 一个 WebViewController，不 dispose 会一直占着内存
    return () => { try { controller.dispose() } catch { } }
  }, [])

  async function handleSave() {
    setBusy(true)
    setMsg("正在提取 Cookie...")
    try {
      const cookies = await controller.getAllCookies()
      const list = (cookies || []).filter((c: any) => String(c.domain || "").indexOf("douyin.com") >= 0 && c.value)
      // 同名 cookie 可能有多条（不同 domain/path）→ 按 name 去重，后写覆盖前写，避免拼接出重复键
      const map = new Map<string, string>()
      for (const c of list) map.set(String(c.name), String(c.value))
      const str = Array.from(map.entries()).map(([k, v]) => `${k}=${v}`).join("; ")
      if (!str || !hasDouyinAuthCookie(str)) {
        setMsg("没拿到登录态（sessionid 缺失），请确认已经登录成功再保存")
        setBusy(false)
        return
      }
      const checked = await validateCookieString(str)
      if (!checked.valid) {
        setMsg("服务端仍判定未登录：" + checked.detail)
        setBusy(false)
        return
      }
      Storage.set(KEY_COOKIE, str)
      // 新会话的 UIFID 可能还没写入；旧缓存属于上一个会话，清掉让 ensureUifid 重新取
      clearUifid()
      onDone(str)
      dismiss()
    } catch (e: any) {
      setMsg("提取失败：" + String(e?.message || e))
      setBusy(false)
    }
  }

  return (
    <NavigationStack>
      <VStack
        spacing={0}
        navigationTitle="登录抖音"
        toolbar={{
          topBarLeading: <Button title="取消" action={() => dismiss()} />,
          topBarTrailing: busy ? <ProgressView /> : <Button title="保存" action={handleSave} />,
        }}
      >
        <WebView controller={controller} frame={{ maxWidth: "infinity", maxHeight: "infinity" }} />
        <HStack spacing={6} padding={10} frame={{ maxWidth: "infinity" }} background="secondarySystemBackground">
          <Image systemName={busy ? "clock" : "info.circle"} font="caption" foregroundStyle="secondaryLabel" />
          <Text font="caption2" foregroundStyle="secondaryLabel" frame={{ maxWidth: "infinity", alignment: "leading" }}>{msg}</Text>
        </HStack>
      </VStack>
    </NavigationStack>
  )
}

// ─── 切换用户弹窗 ───
function SwitchUserView({ onSwitch, currentUid }: { onSwitch: (uid: string) => void; currentUid: string }) {
  const dismiss = Navigation.useDismiss()
  // 惰性初始化：Storage 读取只在打开面板时跑一次（原先写在 render 里，每次重渲染都读盘 + JSON.parse）
  const [users] = useState(() => loadSavedUsers())
  const [switching, setSwitching] = useState(false)

  return (
    <VStack frame={{ maxWidth: "infinity", maxHeight: "infinity" }} background="systemBackground">
      <NavigationStack>
        <List navigationTitle="切换抖音号">
          {users.length === 0 ? (
            <VStack frame={{ maxWidth: "infinity", height: 300 }} alignment="center" spacing={16}>
              <Image systemName="person.2.slash" font="largeTitle" foregroundStyle="tertiaryLabel" />
              <Text font="title3" bold foregroundStyle="secondaryLabel">还没有保存的抖音号</Text>
              <Text font="callout" foregroundStyle="tertiaryLabel">去「设置」标签页添加</Text>
            </VStack>
          ) : (
            <Section>
              {/* 用网格展示 */}
              <VStack>
                <LazyVGrid columns={[
                  { size: { type: "flexible", min: 80, max: 120 }, spacing: 12 },
                  { size: { type: "flexible", min: 80, max: 120 }, spacing: 12 },
                  { size: { type: "flexible", min: 80, max: 120 }, spacing: 12 },
                ]} spacing={16} padding={16}>
                  {users.map((u) => (
                    <VStack key={u.id} spacing={6} alignment="center" frame={{ maxWidth: "infinity" }} onTapGesture={() => {
                      if (u.id === currentUid) { dismiss(); return }
                      setSwitching(true); saveSecUid(u.id); dismiss(); onSwitch(u.id)
                    }}>
                      {u.avatar ? (
                        <Image imageUrl={u.avatar} resizable scaleToFill frame={{ width: 64, height: 64 }} clipShape={{ type: "rect", cornerRadius: 32 }} />
                      ) : (
                        <VStack frame={{ width: 64, height: 64 }} background="systemGray4" clipShape={{ type: "rect", cornerRadius: 32 }} alignment="center">
                          <Image systemName="person.fill" font="title2" foregroundStyle="secondaryLabel" />
                        </VStack>
                      )}
                      <Text font="caption" lineLimit={1}>{u.nickname || u.id.slice(0, 10)}</Text>
                      {u.id === currentUid ? <Text font="caption2" foregroundStyle="systemBlue">当前</Text> : null}
                    </VStack>
                  ))}
                </LazyVGrid>
              </VStack>
            </Section>
          )}
        </List>
      </NavigationStack>
    </VStack>
  )
}

// ─── Cookie 工具函数 ───

function hasDouyinAuthCookie(cookie: string): boolean {
  return /(?:^|;\s*)(sessionid|sessionid_ss|sid_guard|sid_tt|uid_tt)=([^;]{6,})/.test(cookie)
}

async function validateCookieString(cookie: string): Promise<{ valid: boolean; detail: string }> {
  const trimmed = cookie.trim()
  if (!trimmed || trimmed.length < 50 || !hasDouyinAuthCookie(trimmed)) {
    return { valid: false, detail: "未检测到登录 Cookie" }
  }
  try {
    // ⚠️ 2026-10-17 真机实测：im/user/info 对**任何** Cookie 都回 status_code=0 + "url does not match"，
    // 所以以前这里长期「假阳性」——设置页显示「Cookie 有效」，服务端其实早就不认这个会话了。
    // 能真正判断登录态的只有 profile/self：未登录时回 status_code=8 / "用户未登录"。
    const resp = await fetch(
      "https://www.douyin.com/aweme/v1/web/user/profile/self/?device_platform=webapp&aid=6383&publish_video_strategy_type=2",
      {
        method: "GET",
        headers: {
          "User-Agent": MOBILE_UA,
          "Cookie": trimmed,
          "Referer": "https://www.douyin.com/",
          "Accept": "application/json",
        },
      }
    )
    if (!resp.ok) return { valid: false, detail: `检查失败: HTTP ${resp.status}` }
    const text = await resp.text()
    let json: any
    try { json = JSON.parse(text) } catch { return { valid: false, detail: "Cookie 校验返回异常" } }
    const u = json?.user || {}
    if (json.status_code === 0 && (u.uid || u.nickname)) {
      // 昵称在顶部“当前用户”卡片里已有，这里只报状态，避免长文本被截成省略号
      return { valid: true, detail: "已登录" }
    }
    if (json.status_code === 8) return { valid: false, detail: "登录已失效，请重新登录" }
    if (json.status_code === 3 || json.status_code === -99) return { valid: false, detail: "Cookie 已过期，请重新登录" }
    return { valid: false, detail: `校验失败: ${json.status_code ?? "未知状态"}` }
  } catch (e: any) {
    return { valid: false, detail: `检查失败: ${e.message || e}` }
  }
}

/**
 * 网格卡片的固定尺寸（用户 2026-10-12 要求）。
 * 原因：标题长短不一（1 行 vs 2 行）会让卡片高度不同 → 封面高低不齐。
 * 所以：封面固定高 + 标题区固定高（顶部对齐）+ 卡片整体固定高。
 */
const GRID_COVER_HEIGHT = 200

function copyShareUrl(video: VideoInfo) {
  try {
    const r: any = Pasteboard.setString(getShareUrl(video))
    if (r && typeof r.catch === "function") r.catch(() => { })
  } catch { }
  try { HapticFeedback.selection() } catch { }
}

function VideoGridCard({ video, cardWidth, onOpen, onMenu }: { video: VideoInfo; cardWidth: number; onOpen: () => void; onMenu: () => void }) {
  const coverWidth = cardWidth
  // 菜单不再挂在卡片上：每张卡自带一个 confirmationDialog = 每张卡多 5+ 个原生节点
  // （message Text + 3 个 Button），一屏 20 张卡就是 100+ 个无用节点，
  // 滚动与切页都要付这份钱。改成卡片只发信号，由页面统一弹一个。
  // 长按后松手可能误触发 onTapGesture（Scripting 不区分长按/点击）→ 用 ref 挡住那次点击
  const longPressJustFired = useRef(false)
  return (
    <VStack
      key={video.aweme_id}
      spacing={5}
      frame={{ width: cardWidth, alignment: "top" }}
      overlay={{
        alignment: "topTrailing",
        content: (
          <VStack padding={7} allowsHitTesting={false}>
            {video.is_top ? (
              <HStack padding={{ horizontal: 6, vertical: 2 }} background="black" opacity={0.55} clipShape={{ type: "rect", cornerRadius: 4 }} spacing={3}>
                <Image systemName="pin.fill" font="caption2" foregroundStyle="white" />
                <Text font="caption2" foregroundStyle="white">置顶</Text>
              </HStack>
            ) : null}
          </VStack>
        ),
      }}
    >
      <VStack frame={{ width: coverWidth, height: GRID_COVER_HEIGHT }} background="systemGray5" clipShape={{ type: "rect", cornerRadius: 8 }} clipped overlay={{ alignment: "center", content: (
        <VStack
          frame={{ width: coverWidth, height: GRID_COVER_HEIGHT }}
          background="black"
          opacity={0.001}
          contentShape="rect"
          onTapGesture={() => {
            if (longPressJustFired.current) { longPressJustFired.current = false; return }
            onOpen()
          }}
          onLongPressGesture={{ minDuration: 500, perform: () => { longPressJustFired.current = true; onMenu() } }}
        />
      )}}>
        {video.cover ? <Image imageUrl={video.cover} resizable scaleToFill frame={{ width: coverWidth, height: GRID_COVER_HEIGHT }} clipped allowsHitTesting={false} overlay={{ alignment: "bottom", content: (
          <HStack spacing={4} padding={4} frame={{ maxWidth: "infinity" }}>
            {video.duration > 0 && video.images.length === 0 ? (
              <HStack padding={{ horizontal: 4, vertical: 1 }} background="black" opacity={0.55} clipShape={{ type: "rect", cornerRadius: 3 }} spacing={2}>
                <Image systemName="play.fill" font={8} foregroundStyle="white" />
                <Text font={10} foregroundStyle="white" lineLimit={1} fixedSize={{ horizontal: true, vertical: false }}>{formatDuration(video.duration)}</Text>
              </HStack>
            ) : null}
            {video.images.length > 0 ? (
              <HStack padding={{ horizontal: 4, vertical: 1 }} background="black" opacity={0.55} clipShape={{ type: "rect", cornerRadius: 3 }} spacing={2}>
                <Image systemName="photo.on.rectangle" font={8} foregroundStyle="white" />
                <Text font={10} foregroundStyle="white" lineLimit={1} fixedSize={{ horizontal: true, vertical: false }}>{video.images.length}</Text>
              </HStack>
            ) : null}
            <Spacer />
            <HStack padding={{ horizontal: 4, vertical: 1 }} background="black" opacity={0.55} clipShape={{ type: "rect", cornerRadius: 3 }} spacing={2}>
              <Image systemName="heart.fill" font={8} foregroundStyle="white" />
              <Text font={10} foregroundStyle="white" lineLimit={1} fixedSize={{ horizontal: true, vertical: false }}>{formatCount(video.digg_count)}</Text>
            </HStack>
          </HStack>
        )}} />
        : <VStack frame={{ width: coverWidth, height: GRID_COVER_HEIGHT }} alignment="center" allowsHitTesting={false}><Image systemName="play.rectangle" font="largeTitle" foregroundStyle="tertiaryLabel" /></VStack>}
      </VStack>
      {/* 标题区固定高度 + 左上对齐：1 行 / 2 行标题都占同一块，卡片高度就一致了 */}
      <HStack spacing={4} frame={{ width: cardWidth }}>
        <Text
          font="caption"
          foregroundStyle="secondaryLabel"
          lineLimit={1}
          frame={{ maxWidth: "infinity", alignment: "leading" }}
        >
          {video.desc || " "}
        </Text>
        <Button action={onMenu}>
          <Image
            systemName="ellipsis"
            font="caption"
            foregroundStyle="tertiaryLabel"
            padding={4}
            contentShape="rect"
          />
        </Button>
      </HStack>
    </VStack>
  )
}

function GridSkeletonCard({ cardWidth }: { cardWidth: number }) {
  return (
    <VStack spacing={5} frame={{ width: cardWidth, alignment: "top" }}>
      <VStack frame={{ width: cardWidth, height: GRID_COVER_HEIGHT }} background="systemGray5" clipShape={{ type: "rect", cornerRadius: 8 }} />
      <VStack frame={{ width: Math.round(cardWidth * 0.75), height: 9 }} background="systemGray5" clipShape={{ type: "rect", cornerRadius: 4 }} />
    </VStack>
  )
}

/**
 * 作品列表缓存（模块级）。
 * 目的（用户 2026-10-12 明确要求）：切标签页 / 进作品详情后返回 / 组件重挂载时
 * **不再自动重新拉取**；只有「切换用户」（头像或设置页）或「手动点右上角刷新」才重载。
 */
const worksCache: {
  uid: string
  videos: VideoInfo[]
  cursor: number
  /** 下一页要用的游标（= 上一页的 max_cursor）；到底后可能越界 */
  resumeCursor: number
  hasMore: boolean
  totalCount: number
  /** 这份缓存对应的 Cookie 指纹：登录/换号后变了就必须重拉，不能拿旧数据充数 */
  cookieSig: string
  userInfo: { nickname: string; avatar: string }
} = { uid: "", videos: [], cursor: 0, resumeCursor: 0, hasMore: false, totalCount: 0, cookieSig: "", userInfo: { nickname: "", avatar: "" } }

/** Cookie 指纹（长度 + 首尾 8 字符 + sessionid 片段）：只用来判断“登录态变了没”，不落盘完整凭据 */
function cookieSignature(): string {
  const c = (Storage.get<string>(KEY_COOKIE) || "").trim()
  if (!c) return ""
  const sid = (c.match(/(?:^|;\s*)sessionid=([^;]+)/) || ["", ""])[1] || ""
  return `${c.length}:${c.slice(0, 8)}:${c.slice(-8)}:${sid.length}:${sid.slice(0, 6)}`
}

/**
 * 首屏重拉的重入锁 + 请求序号。
 * ⚠️ 必须互斥：两次并发重拉会让 Python 签名在串行队列里排队，后一个超时 →
 * markSignerDead → 回退到分享页（条数更少）→ 把已经拿到的完整列表覆盖成残缺的。
 */
let resetInFlight: { uid: string; seq: number } | null = null
let loadSeq = 0

/**
 * 后台续拉的令牌：切用户 / 刷新时自增 → 旧的后台循环在下一个检查点自行退出。
 * 为什么要后台续拉：首屏 30 条先上屏保证手感，剩下的页在背后一页一页拉（每页 ~2s），
 * 拉到的条目实时追到列表里。不能一次性全拉 —— 328 条要 11 页 ≈ 22s，会卡住首屏。
 */
let bgPullToken = 0
let bgPullBusy = false
let bgPending: { uid: string; cursor: number; token: number } | null = null

/**
 * 每个用户的首屏快照（内存）。
 * 切回看过的账号 → 立刻上屏（0ms），再静默刷新一次。
 * 为什么需要：首屏必须走 Python 签名（冷启动 3–4s），来回切账号时每次白等太难受。
 */
const listCache = new Map<string, {
  videos: VideoInfo[]; cursor: number; hasMore: boolean; totalCount: number
  userInfo: { nickname: string; avatar: string }; cookieSig: string; ts: number
}>()
const LIST_CACHE_TTL = 30 * 60 * 1000

// ─── 跨进程首屏快照（写到 Storage）───
// 内存 listCache 只能管住同一次进程；App 重开时它空了，就得白等一次 Python 冷启动（3–6s）。
// 把「当前用户上一次的首屏 + 第几页」写进 Storage，下次打开先立即上屏再静默刷新。
const KEY_LAST_LIST = "douyin_last_list"

interface LastListSnap {
  videos: VideoInfo[]; cursor: number; hasMore: boolean; totalCount: number
  userInfo: { nickname: string; avatar: string }
}

/**
 * 快照里存的游标是「最后成功那一页的请求游标」而不是下一页游标。（2026-11-03）
 * 为什么：下一页游标到底时会越界（停在服务端收口的末尾）→ 从那里继续只能拿到空页，
 * 于是“空页→判定到底→又存回 false”变成死循环，这也是“停在 90 条”的真因。
 * 存在请求游标则最多重拉一页（去重无害），永远能自己自洽。
 */
function loadLastList(uid: string): LastListSnap | null {
  if (!uid) return null
  try {
    const raw = Storage.get<string>(KEY_LAST_LIST) || ""
    if (!raw) return null
    const o: any = safeJSONParse(raw)
    if (!o || o.uid !== uid) return null
    if (o.cookieSig && o.cookieSig !== cookieSignature()) return null
    if (!Array.isArray(o.videos) || o.videos.length === 0) return null
    const vids: VideoInfo[] = o.videos
    const total = Number(o.totalCount) || 0
    const resume = Number(o.resumeCursor)
    return {
      videos: vids,
      // 没存过 resumeCursor（旧版快照）→ 只能从头拉
      cursor: Number.isFinite(resume) && resume > 0 ? resume : 0,
      // ⚠️ 不信快照里的 hasMore=false：以前被服务端提前收口时存下的 false 会让下次启动
      // 直接显示“接口没有更多”（2026-11-03 碰到的 90/219）。只要条数少于总数就当还有。
      hasMore: o.hasMore === true || (total > 0 && vids.length < total),
      totalCount: total,
      userInfo: o.userInfo && typeof o.userInfo === "object"
        ? { nickname: String(o.userInfo.nickname || ""), avatar: String(o.userInfo.avatar || "") }
        : { nickname: "", avatar: "" },
    }
  } catch { return null }
}

function saveLastList() {
  try {
    if (!worksCache.uid || worksCache.videos.length === 0) return
    Storage.set(KEY_LAST_LIST, JSON.stringify({
      uid: worksCache.uid,
      cookieSig: cookieSignature(),
      ts: Date.now(),
      // 不截断：截到 90 条会让快照永远“不完整”→ 每次启动都从头拉一遍（慢的根源之一）。
      // 400 条足够覆盖绝大多数账号；单条 ~1.5KB 时 400 条 ≈ 600KB，Storage 吃得下。
      videos: worksCache.videos.slice(0, 400),
      cursor: worksCache.cursor,
      resumeCursor: worksCache.resumeCursor,
      hasMore: worksCache.hasMore,
      totalCount: worksCache.totalCount,
      userInfo: worksCache.userInfo,
    }))
  } catch { }
}

// ─── iCloud 同步（iCloud Drive 单文件 + 字段级双向合并）───
// 为什么不用 CloudSharedData：它要求先在设置里手动建 store 再填 UUID，
// 对“打开开关就该能同步”的场景太重。iCloud Drive 上一个 JSON 就够了，
// 多设备各写一份时做字段级合并，避开整体覆盖。
const KEY_ICLOUD_ON = "douyin_icloud_on"
const KEY_ICLOUD_LAST = "douyin_icloud_last"
const SYNC_DIR = "JingHuaShuiYue"
const SYNC_FILE = "sync.json"
const SYNC_SCHEMA = 2

type SyncResult = "ok" | "disabled" | "nocloud" | "error"
interface SyncStatus { at: number; result: SyncResult; users: number; detail?: string }

function icloudSyncOn(): boolean { return (Storage.get<string>(KEY_ICLOUD_ON) ?? "1") !== "0" }
function setIcloudSyncOn(v: boolean) { try { Storage.set(KEY_ICLOUD_ON, v ? "1" : "0") } catch { } }

function loadSyncStatus(): SyncStatus | null {
  try {
    const raw = Storage.get<string>(KEY_ICLOUD_LAST) || ""
    if (!raw) return null
    const o: any = safeJSONParse(raw)
    if (!o || typeof o.result !== "string") return null
    return {
      at: Number(o.at) || 0,
      result: o.result as SyncResult,
      users: Number(o.users) || 0,
      detail: typeof o.detail === "string" ? o.detail : undefined,
    }
  } catch { return null }
}
function saveSyncStatus(s: SyncStatus) { try { Storage.set(KEY_ICLOUD_LAST, JSON.stringify(s)) } catch { } }

function icloudReady(): boolean {
  try { return FileManager.isiCloudEnabled === true } catch { return false }
}

function syncFilePath(): string {
  const dir = FileManager.iCloudDocumentsDirectory + "/" + SYNC_DIR
  if (!FileManager.existsSync(dir)) FileManager.createDirectorySync(dir, true)
  return dir + "/" + SYNC_FILE
}

/** 用户列表按 id 合并：空字段让位、计数取大、savedAt 取早（“添加时间”不变） */
export function mergeSavedUserLists(local: SavedUser[], remote: SavedUser[]): SavedUser[] {
  const map = new Map<string, SavedUser>()
  for (const u of local) if (u?.id) map.set(u.id, { ...u })
  for (const u of remote) {
    if (!u?.id) continue
    const cur = map.get(u.id)
    if (!cur) { map.set(u.id, { ...u }); continue }
    const out: SavedUser = { ...cur }
    const strFields: (keyof SavedUser)[] = ["nickname", "avatar", "shortId", "signature", "ipLocation"]
    for (const k of strFields) {
      const cv = out[k] as string | undefined
      const nv = u[k] as string | undefined
      if (!cv && nv) (out as any)[k] = nv
    }
    if (!out.gender && u.gender) out.gender = u.gender
    const numFields = ["totalFavorited", "followingCount", "followerCount"] as const
    for (const k of numFields) {
      const cv = Number(out[k] || 0)
      const nv = Number(u[k] || 0)
      if (nv > cv) (out as any)[k] = nv
    }
    const sa = out.savedAt || 0
    const sb = u.savedAt || 0
    out.savedAt = sa && sb ? Math.min(sa, sb) : (sa || sb)
    map.set(u.id, out)
  }
  return Array.from(map.values()).sort((x, y) => (y.savedAt || 0) - (x.savedAt || 0))
}

/**
 * 双向合并一次：读云端 → 合并 → 写回本地 Storage → 写回云端。
 * 不调它会覆盖别的设备新增的条目；调了才能在两边都拿到并集。
 * 注：**不同步 Cookie、不同步当前用户**（各设备各自登录/各自选号）；
 * schema 2 起**不再同步观看历史**（历史功能已移除），旧文件里的 history 字段忽略。
 */
function syncWithCloud(): SyncStatus {
  if (!icloudSyncOn()) {
    const s: SyncStatus = { at: Date.now(), result: "disabled", users: 0 }
    return s
  }
  if (!icloudReady()) {
    const s: SyncStatus = { at: Date.now(), result: "nocloud", users: 0, detail: "iCloud 未登录或未授权" }
    saveSyncStatus(s)
    return s
  }

  const localUsers = loadSavedUsers()
  let remote: any = null
  try {
    const f = syncFilePath()
    if (FileManager.existsSync(f)) {
      const txt = FileManager.readAsStringSync(f)
      if (txt) remote = safeJSONParse(txt)
    }
  } catch { remote = null }

  const users = mergeSavedUserLists(localUsers, Array.isArray(remote?.users) ? remote.users : [])

  try {
    Storage.set(KEY_SAVED_USERS, JSON.stringify(users))
  } catch { }

  try {
    FileManager.writeAsStringSync(syncFilePath(), JSON.stringify({
      schema: SYNC_SCHEMA,
      updatedAt: Date.now(),
      users,
    }))
  } catch (e: any) {
    const s: SyncStatus = {
      at: Date.now(), result: "error", users: users.length,
      detail: String(e?.message || e).slice(0, 60),
    }
    saveSyncStatus(s)
    return s
  }
  const s: SyncStatus = { at: Date.now(), result: "ok", users: users.length }
  saveSyncStatus(s)
  return s
}

/** 本地改动后延迟推一次（合并写，不覆盖别处） */
let cloudSyncTimer: any = null
function scheduleCloudSync() {
  if (!icloudSyncOn() || !icloudReady()) return
  if (cloudSyncTimer) { try { clearTimeout(cloudSyncTimer) } catch { } }
  cloudSyncTimer = setTimeout(() => {
    cloudSyncTimer = null
    try { syncWithCloud() } catch { }
  }, 2500)
}

// ─── 标签页激活总线 ───
// 目的：切 Tab 时页面的 **JS 完全不重渲染**。
// 旧写法给三个页面传 `isActive: boolean` → 切一次 Tab 就有两个页面的 props 变了，
// 它们的 render body 全跑一遍，整棵 List / LazyVGrid 重新桥接给 SwiftUI——
// 这就是「切 Tab 卡一下」的来源。激活只影响 effect（拉数据/刷新），不该影响渲染。
let currentTabIndex = 0
const tabActivationListeners = new Set<(index: number) => void>()

/** 由 App 在 tabIndex 真的变了时调用（同号重按不广播，避免无意义重拉）*/function publishActiveTab(index: number) {
  if (index === currentTabIndex) return
  currentTabIndex = index
  tabActivationListeners.forEach((fn) => { try { fn(index) } catch { } })
}

/**
 * 页面激活钩子（不引起任何重渲染）。
 * `tab === undefined` → 独立页 / 模态页：挂载即算激活，只跑一次。
 * `tab` 为数字 → 注册到总线，只有轮到自己时才跑。
 */
function useActivation(tab: number | undefined, onActivate: () => void) {
  // 用 ref 拿最新闭包：激活时要看到当前 state，而不是首次渲染时的快照
  const cb = useRef(onActivate)
  cb.current = onActivate
  useEffect(() => {
    if (tab === undefined) {
      cb.current()
      return
    }
    const fn = (i: number) => { if (i === tab) cb.current() }
    tabActivationListeners.add(fn)
    if (currentTabIndex === tab) cb.current()
    return () => { tabActivationListeners.delete(fn) }
  }, [tab])
}

// ─── 主页 ───
export function HomeView({ dismissApp, tab, homeTab }: { dismissApp?: () => void; tab?: number; homeTab?: boolean }) {
  // 跑在 App 首页 Tab 里时（入口传 homeTab）：没有「关闭 App」这个概念，
  // 顶栏改成放「收藏 / 设置」入口（用户 2026-10-12 要求；3.13 历史换收藏）。
  // 用显式 prop 而不是 Script.env：preview_ui 里 env 不是 home_screen，靠它判断没法验证。
  const inHomeTab = homeTab === true
  const gridCardWidth = getGridCardWidth()
  const [secUid, setSecUid] = useState(() => loadSecUid())
  const [boot] = useState(() => loadLastList(loadSecUid()))
  // 注意：Storage 读取只能放在惰性初始化里（每个只跑一次），不能在 render 里每次读。
  const [videos, setVideos] = useState<VideoInfo[]>(() => (worksCache.uid !== "" && worksCache.uid === loadSecUid() ? worksCache.videos : (boot?.videos || [])))
  // 有上次的快照就**不显示骨架**：直接先上屏，再静默刷新
  const [loading, setLoading] = useState(() => !!loadSecUid() && (boot?.videos?.length || 0) === 0)
  const [error, setError] = useState("")
  const [cursor, setCursor] = useState(() => (worksCache.uid !== "" && worksCache.uid === loadSecUid() ? worksCache.cursor : (boot?.cursor || 0)))
  const [hasMore, setHasMore] = useState(() => (worksCache.uid !== "" && worksCache.uid === loadSecUid() ? worksCache.hasMore : (boot?.hasMore || false)))
  const [totalCount, setTotalCount] = useState(() => (worksCache.uid !== "" && worksCache.uid === loadSecUid() ? worksCache.totalCount : (boot?.totalCount || 0)))
  const [loadingMore, setLoadingMore] = useState(false)
  // 「加载更多」防连击（state 在同一帧内不可靠）
  const loadMoreRef = useRef(false)
  const [bgLoading, setBgLoading] = useState(false)
  const [bgLoaded, setBgLoaded] = useState(0)
  const [userInfo, setUserInfo] = useState<{ nickname: string; avatar: string }>(() => {
    if (worksCache.uid !== "" && worksCache.uid === loadSecUid()) return worksCache.userInfo
    if (boot && (boot.userInfo.nickname || boot.userInfo.avatar)) return boot.userInfo
    // 冷启动时 worksCache 还是空的 → 先用已保存资料当标题/头像，避免先闪一下「抖音作品」
    const u = loadCurrentSavedUser()
    return { nickname: u?.nickname || "", avatar: u?.avatar || "" }
  })

  // 把跨进程快照灌进内存缓存（必须比首屏拉取那个 effect 先跑）
  useEffect(() => {
    if (!boot) return
    const uid = loadSecUid()
    if (!uid) return
    if (worksCache.uid === uid && worksCache.videos.length > 0) return
    worksCache.uid = uid
    worksCache.videos = boot.videos
    worksCache.cursor = boot.cursor
    worksCache.resumeCursor = boot.cursor
    worksCache.hasMore = boot.hasMore
    worksCache.totalCount = boot.totalCount
    if (boot.userInfo.nickname || boot.userInfo.avatar) worksCache.userInfo = boot.userInfo
    worksCache.cookieSig = cookieSignature()
  }, [])

  async function doLoadVideos(reset: boolean, uidParam?: string) {
    const targetUid = uidParam || loadSecUid()
    if (!targetUid) { setError("请先设置抖音号"); return }
    // 加载更多：连续点击只认第一次（state 在同一帧内可能还是旧值，用 ref 最稳）
    // 放在 uid 校验之后，否则提前 return 会把锁永久留在 true
    if (!reset) {
      if (loadMoreRef.current) return
      loadMoreRef.current = true
    }
    // 首屏重拉：同号重复请求直接丢弃（避免并发排队）；换了号则作废旧请求
    if (reset) {
      if (resetInFlight) {
        if (resetInFlight.uid === targetUid) return
        loadSeq++          // 作废旧号的请求（它的结果会被 seq 检查丢弃）
        resetInFlight = null
      }
    }
    const seq = ++loadSeq
    if (reset) resetInFlight = { uid: targetUid, seq }
    // 请求开始时的 Cookie 指纹：写入缓存时用它（而不是完成时），
    // 否则刷新途中去登录，旧列表会被标成新签名 → 下次切回首页不会重拉。
    const sigAtStart = cookieSignature()
    const c = reset ? 0 : cursor
    if (reset) {
      // 作废正在跑的后台续拉（它会在下一个检查点退出）
      bgPullToken++
      bgPending = null
      setBgLoading(false)
      setBgLoaded(0)
      // 有该账号的旧快照 → 立刻上屏（0ms），不再整页 loading；请求回来后静默替换
      const snap = listCache.get(targetUid)
      const hit = !!snap && snap.cookieSig === sigAtStart && (Date.now() - snap.ts) < LIST_CACHE_TTL && snap.videos.length > 0
      if (hit && snap) {
        // 快照里的昵称/头像可能是早期脏数据（空）→ 回退到已保存用户，避免标题又变「抖音作品」
        const knownUser = loadSavedUsers().find((u) => u.id === targetUid)
        const snapInfo = (snap.userInfo.nickname || snap.userInfo.avatar)
          ? snap.userInfo
          : { nickname: knownUser?.nickname || "", avatar: knownUser?.avatar || "" }
        worksCache.uid = targetUid
        worksCache.videos = snap.videos
        worksCache.cursor = snap.cursor
        worksCache.resumeCursor = snap.cursor
        worksCache.hasMore = snap.hasMore
        worksCache.totalCount = snap.totalCount
        worksCache.userInfo = snapInfo
        worksCache.cookieSig = sigAtStart
        setVideos(snap.videos)
        setCursor(snap.cursor)
        setHasMore(snap.hasMore)
        setTotalCount(snap.totalCount)
        setUserInfo(snapInfo)
        setLoading(false)
        setBgLoaded(snap.videos.length)
      } else {
        const sameUser = worksCache.uid === targetUid && worksCache.videos.length > 0
        if (sameUser) {
          // 同号刷新（例如刚打开 App 用的是跨进程快照）：列表继续显示，静默替换
          setVideos(worksCache.videos)
          setCursor(worksCache.cursor)
          setHasMore(worksCache.hasMore)
          setTotalCount(worksCache.totalCount)
          setLoading(false)
        } else {
          setLoading(true); setVideos([]); setTotalCount(0); worksCache.totalCount = 0
          // ⚠️ 必须同时清空内存列表：否则后面的 reset 合并（为了不让刷新倒退）
          // 会把上一个用户的作品一起接进来（2026-11-03 串号 bug）。
          worksCache.videos = []
          worksCache.cursor = 0
          worksCache.resumeCursor = 0
          worksCache.hasMore = false
          // 切号时先把标题/头像换成目标号的（没有就清空），避免拉取失败时顶部还挂着上一个账号
          const known = loadSavedUsers().find((u) => u.id === targetUid)
          const pre = { nickname: known?.nickname || "", avatar: known?.avatar || "" }
          setUserInfo(pre)
          worksCache.userInfo = pre
        }
      }
    } else { setLoadingMore(true) }
    setError("")
    let succeeded = false
    try {
      const result = await fetchUserPosts(targetUid, c, reset ? {} : { signerOnly: true })
      if (seq !== loadSeq) return   // 已经有更新的请求了，这次结果作废
      succeeded = true
      if (reset) {
        // 只有同一个用户才允许“保留旧列表合并”（防止刷新时从 90 倒退到 30）；
        // 切号时必须彻底换掉，否则会把上一个人的作品拼进来。
        const sameUserNow = worksCache.uid === targetUid
        const prev = sameUserNow ? worksCache.videos : []
        if (prev.length > result.videos.length) {
          const ids = new Set(result.videos.map((v) => v.aweme_id))
          const merged = result.videos.concat(prev.filter((v) => v.aweme_id && !ids.has(v.aweme_id)))
          worksCache.videos = merged
          setVideos(merged)
        } else {
          setVideos(result.videos)
          worksCache.videos = result.videos
        }
      } else {
        const base = worksCache.videos.length > 0 ? worksCache.videos : videos
        const existingIds = new Set(base.map((v) => v.aweme_id))
        const merged = [...base, ...result.videos.filter((v) => !existingIds.has(v.aweme_id))]
        worksCache.videos = merged
        setVideos(merged)
      }
      worksCache.uid = targetUid
      worksCache.cursor = result.maxCursor
      // 这份游标是“能拉到数据的那一页的请求游标”：下次冷启动从这页重拉（去重后无副作用）
      worksCache.resumeCursor = c
      worksCache.hasMore = result.hasMore
      worksCache.cookieSig = sigAtStart
      if (result.totalCount > 0) worksCache.totalCount = result.totalCount
      setCursor(result.maxCursor)
      setHasMore(result.hasMore)
      setTotalCount(worksCache.totalCount)
      // 作者信息：
      // ⚠️ 分享页通道拿到的条目**没有 author 字段**（author_nickname / author_avatar 都是空串），
      // 空值绝不能覆盖已有昵称/头像 —— 否则标题变「抖音作品」、设置页变「未命名」、头像也丢了。
      const saved = loadSavedUsers().find((u) => u.id === targetUid)
      const prevInfo = worksCache.userInfo
      const first = result.videos.length > 0 ? result.videos[0] : null
      const info = {
        nickname: (first?.author_nickname || "").trim() || prevInfo.nickname || saved?.nickname || "",
        avatar: (first?.author_avatar || "").trim() || prevInfo.avatar || saved?.avatar || "",
      }
      if (info.nickname || info.avatar) {
        worksCache.userInfo = info
        setUserInfo(info)
      }
      if (first) {
        const ipLoc = first.author_ip_location || ""
        if (saved) {
          saveUser({
            ...saved,
            nickname: info.nickname || saved.nickname,
            avatar: info.avatar || saved.avatar,
            ipLocation: ipLoc || saved.ipLocation || "",
          })
        } else {
          saveUser({ id: targetUid, ...info, savedAt: Date.now(), ipLocation: ipLoc || "" })
        }
      }
      // 写快照（放在 userInfo 合并之后，快照里的昵称/头像才是对的）
      listCache.set(targetUid, {
        videos: result.videos, cursor: result.maxCursor, hasMore: result.hasMore,
        totalCount: worksCache.totalCount, userInfo: worksCache.userInfo,
        cookieSig: sigAtStart, ts: Date.now(),
      })
      // 昵称/头像仍然空（典型：走了分享页通道）或还没拿到作品总数 → 用免签资料接口补一次。
      // 别让标题、设置页、切换用户面板里出现「抖音作品 / 未命名」；
      // aweme_count 也只有这里能拿到（列表接口的 author 不带计数）。
      if (!info.nickname && !info.avatar || worksCache.totalCount <= 0) {
        fetchUserProfile(targetUid).then((p) => {
          if (!p) return
          const cur = loadSavedUsers().find((u) => u.id === targetUid)
          if (cur) {
            saveUser({
              ...cur,
              ...(p.nickname ? { nickname: p.nickname } : {}),
              ...(p.avatar ? { avatar: p.avatar } : {}),
              ...(p.shortId ? { shortId: p.shortId } : {}),
              ...(p.awemeCount ? { awemeCount: p.awemeCount } : {}),
            })
          }
          if (worksCache.uid !== targetUid) return
          const nn = worksCache.userInfo.nickname || p.nickname || ""
          const av = worksCache.userInfo.avatar || p.avatar || ""
          if (nn || av) {
            worksCache.userInfo = { nickname: nn, avatar: av }
            setUserInfo(worksCache.userInfo)
          }
          // 作品总数：拿到后重算底部文案；已经拉全了就把 hasMore 收掉，别让后台继续白跑
          const total = Number(p.awemeCount) || 0
          if (total > 0) {
            lastAwemeCount = total
            worksCache.totalCount = total
            setTotalCount(total)
            if (worksCache.videos.length >= total) {
              worksCache.hasMore = false
              setHasMore(false)
              bgPullToken++
              setBgLoading(false)
            }
            saveLastList()
          }
        }).catch(() => { })
      }
    } catch (e) {
      const err: any = e
      // 分页失败是内部状态（后台会自动重试），不要把技术文案弹到顶栏
      if (seq === loadSeq && !err?.silent) setError((e as Error).message)
    } finally {
      if (!reset) loadMoreRef.current = false
      // 只由「当前这次请求」释放锁，避免被丢弃的旧请求把锁提前清掉
      if (reset && resetInFlight && resetInFlight.seq === seq) resetInFlight = null
      if (seq === loadSeq) {
        if (succeeded) saveLastList()   // 跨进程首屏快照（不管还有没有更多都存）
        if (reset) setLoading(false)
        else setLoadingMore(false)
      }
    }
    // 首屏已上屏 / 手动点了一次「加载更多」→ 剩下的页都交给后台一路补齐（不阻塞 UI）
    // 只有本次请求真的成功了才启动后台：失败还拉只会再失败一次
    if (succeeded && seq === loadSeq && (worksCache.hasMore || worksCache.videos.length < worksCache.totalCount)) {
      saveLastList()
      const token = bgPullToken
      setBgLoaded(worksCache.videos.length)
      pullRestInBackground(targetUid, worksCache.cursor, token)
    }
  }

  /**
   * 后台逐页续拉：每拉一页就合并进列表（去重），不阻塞滚动。
   * 切号/刷新会使 token 失效 → 本循环在下一个检查点退出。
   */
  async function pullRestInBackground(uid: string, startCursor: number, token: number) {
    if (bgPullBusy) {
      // 排队时记「最新的游标」，否则恢复后会从旧位置重拉一遍
      bgPending = { uid, cursor: worksCache.cursor || startCursor, token }
      return
    }
    bgPullBusy = true
    setBgLoading(true)
    let cur = startCursor || worksCache.cursor
    let batches = 0
    let failStreak = 0
    let endStreak = 0
    // 后台轨迹写进 Storage（最近 40 行）：出问题能直接看，不用猜
    const bgLog = (msg: string) => {
      try {
        const prev = Storage.get<string>("douyin_bg_log") || ""
        const lines = (prev ? prev.split("\n") : []).concat([`${new Date().toTimeString().slice(0, 8)} ${msg}`])
        Storage.set("douyin_bg_log", lines.slice(-40).join("\n"))
      } catch { }
    }
    const flushUI = () => {
      setVideos(worksCache.videos)
      setCursor(worksCache.cursor)
      setHasMore(worksCache.hasMore)
      setTotalCount(worksCache.totalCount)
    }
    try {
      while (token === bgPullToken && batches < 40) {
        // 前台正在重拉时让路：Python.run 是串行队列，抢队列会把首屏拖到超时 → 然后降级分享页
        let guard = 0
        while (resetInFlight && guard < 150) {
          await sleep(200); guard++
          if (token !== bgPullToken) return
        }
        if (token !== bgPullToken) return

        let r: { videos: VideoInfo[]; maxCursor: number; hasMore: boolean } | null = null
        let failMsg = ""
        try {
          // 一次只拉一页（每页 20 条 ≈ 3.6–4.2s）：页面小、不易被吊住，UI 也能及时追加
          r = await fetchUserPostsOnce(uid, cur, { noCooldown: true, signerOnly: true, batch: 1, count: POST_PAGE_SIZE })
        } catch (e: any) { r = null; failMsg = String(e?.message || e).slice(0, 60) }

        if (!r) {
          failStreak++
          bgLog(`fail#${failStreak} cur=${cur} ${failMsg}`)
          if (failStreak >= 6) { bgLog(`give up ×${failStreak}（已 ${worksCache.videos.length} 条）`); break }
          await sleep(Math.min(1500 * failStreak, 8000))
          if (token !== bgPullToken) return
          continue
        }
        // ⚠️ 拿到数据后必须再确认一次：切号发生在 await 期间时，
        // token 已经变了，这里还把旧用户的页 merge 进来就是串号。
        if (token !== bgPullToken) return
        failStreak = 0
        const base = worksCache.videos
        const seen = new Set(base.map((v) => v.aweme_id))
        const add = r.videos.filter((v) => v.aweme_id && !seen.has(v.aweme_id))
        const prevCursor = cur
        if (add.length > 0) worksCache.videos = base.concat(add)
        if (r.videos.length > 0) {
          batches++
          // 能拉到数据的这一页的请求游标：冷启动续拉时从这里重拉（去重后无副作用，永远自洽）
          worksCache.resumeCursor = prevCursor
        }
        worksCache.cursor = r.maxCursor || prevCursor
        if (lastAwemeCount > 0) worksCache.totalCount = lastAwemeCount
        bgLog(`ok cur=${prevCursor} 返回${r.videos.length} 新增${add.length} 合计${worksCache.videos.length}/${worksCache.totalCount} more=${r.hasMore ? 1 : 0} next=${r.maxCursor}`)

        // 服务端说“没有更多”时按差额判断可信度：
        //   差额很小（≤ max(5, 15%)）→ 就是正常尾页，立即收工（以前一律三次确认，白等 27s）。
        //   差额很大 → 大概率提前收口，同游标再试一次才认。
        const gap = worksCache.totalCount > 0 ? worksCache.totalCount - worksCache.videos.length : 0
        const suspicious = gap > Math.max(5, Math.floor(worksCache.totalCount * 0.15))
        if (r.videos.length === 0 || r.hasMore !== true) {
          endStreak++
          setBgLoaded(worksCache.videos.length)
          flushUI()
          const needMore = r.videos.length === 0 || suspicious
          if (!needMore || endStreak >= 2) {
            worksCache.hasMore = false
            bgLog(`end cur=${prevCursor} 共 ${worksCache.videos.length}/${worksCache.totalCount}（确认×${endStreak} gap=${gap}）`)
            flushUI()
            saveLastList()
            break
          }
          cur = prevCursor
          await sleep(2500)
          if (token !== bgPullToken) return
          continue
        }
        endStreak = 0
        worksCache.hasMore = true
        setBgLoaded(worksCache.videos.length)
        flushUI()
        saveLastList()
        cur = r.maxCursor || prevCursor
        if (cur === prevCursor) {
          // 游标没前进：服务端在原地打转
          endStreak++
          if (endStreak >= 2) {
            worksCache.hasMore = false
            bgLog(`cursor stuck ×${endStreak} → 判定到底，共 ${worksCache.videos.length} 条`)
            flushUI()
            saveLastList()
            break
          }
          await sleep(2500)
          continue
        }
        // 降频：留一点间隔（实测连续 3 页无间隔也能全过，不用 3.5s 那么保守）
        await sleep(900)
      }
    } finally {
      // 只有“自己还是当前后台”才推 UI，否则切号后会把旧状态盖到新列表上
      if (token === bgPullToken) flushUI()
      bgPullBusy = false
      if (token === bgPullToken) setBgLoading(false)
      const p = bgPending
      bgPending = null
      if (p && p.token === bgPullToken) pullRestInBackground(p.uid, p.cursor, p.token)
    }
  }

  useActivation(tab, () => {
    const activeUid = loadSecUid()
    if (activeUid !== secUid) {
      // 用户变了（在设置页或头像处切换）→ 自动刷新
      setSecUid(activeUid)
      doLoadVideos(true, activeUid)
      return
    }
    // 同一用户：有缓存就不动 —— 切标签页 / 进详情返回都不重拉。
    // ⚠️ 例外：Cookie 变过（刚去设置页「获取 Cookie」登录过）必须重拉 ——
    // 登录前接口只给公开作品，登录后才多出未公开的那些（实测一次 4 条 → 8 条）。
    if (worksCache.uid === activeUid && worksCache.videos.length > 0 && cookieSignature() === worksCache.cookieSig) {
      // 命缓存但是上次没翻完（退出 App / 切走时中断）→ 继续在后台补齐，不重拉首屏
      if (worksCache.hasMore && !bgPullBusy) {
        setBgLoaded(worksCache.videos.length)
        pullRestInBackground(activeUid, worksCache.cursor, bgPullToken)
      }
      return
    }
    doLoadVideos(true, activeUid)
  })

  // 历史数据被分享页“空作者”清空过 → 首页打开时补一次当前用户的昵称/头像
  useActivation(tab, () => {
    const uid = loadSecUid()
    if (!uid) return
    const saved = loadSavedUsers().find((u) => u.id === uid)
    if (saved?.nickname && saved?.avatar) return
    fetchUserProfile(uid).then((p) => {
      if (!p) return
      const cur = loadSavedUsers().find((u) => u.id === uid)
      if (cur) {
        saveUser({
          ...cur,
          ...(p.nickname ? { nickname: p.nickname } : {}),
          ...(p.avatar ? { avatar: p.avatar } : {}),
        })
      }
      if (worksCache.uid === uid || worksCache.uid === "") {
        const nn = worksCache.userInfo.nickname || p.nickname || ""
        const av = worksCache.userInfo.avatar || p.avatar || ""
        if (nn || av) {
          worksCache.userInfo = { nickname: nn, avatar: av }
          setUserInfo(worksCache.userInfo)
        }
      }
    }).catch(() => { })
  })

  // Home Tab 是常驻实例（切走/切回不会重建，改代码也不会热更新 → 长按 Home 图标 Reload）。
  // 这里只做两件真实有价值的事：
  //   1) 从别的 Tab 切回来时，如果 Cookie 变了（刚去设置页登录/刷新过）→ 自动重拉，不用再手动刷新；
  //   2) 已经在首页又点一次 Home → 只在列表有缺口（videos < totalCount）时补拉，完整时不动。
  useEffect(() => {
    if (!inHomeTab) return
    let lastCookie = Storage.get<string>(KEY_COOKIE) || ""
    let off: (() => void) | null = null
    try {
      off = Script.onHomeTabEvent((event) => {
        if (event === "selected") {
          const cur = Storage.get<string>(KEY_COOKIE) || ""
          if (cur !== lastCookie) { lastCookie = cur; doLoadVideos(true) }
        } else if (event === "reselected") {
          // 再点一次 Home：后台已经在续拉就别插手；否则有下一页就续拉一页（便宜）
          if (!bgLoading && !bgPullBusy && worksCache.hasMore) doLoadVideos(false)
        } else if (event === "deselected") {
          // 切到别的 Tab：立即作废后台续拉（否则它会一直占着 Python 串行队列，
          // 用户去设置页/回来刷新时首屏请求会被挤到超时 → 降级分享页 → 只剩 15 条）
          bgPullToken++
          bgPending = null
        }
      })
    } catch { off = null }
    return () => { try { off?.() } catch { } }
  }, [])

  function handleSwitchUser(uid: string) {
    setSecUid(uid)
    doLoadVideos(true, uid)
  }

  // 页面级作品菜单：整页只维护一个对话框，卡片只负责发信号。
  // （卡片自管对话框会为每张卡多建 message/actions 节点，见 VideoGridCard 注释）
  const [menu, setMenu] = useState<{ video: VideoInfo; index: number; list: VideoInfo[] } | null>(null)
  const openMenu = useCallback((video: VideoInfo, index: number, list: VideoInfo[]) => {
    setMenu({ video, index, list })
  }, [])
  const menuDialog = useMemo(() => {
    const t = menu
    // ⚠️ 必须**恒传一个对象**：传 undefined 会报 Failed to set "confirmationDialog", invalid arguments
    // （与 TabView 的 sheet 不同）。用 isPresented 开关。
    return {
      title: "作品操作",
      isPresented: t !== null,
      onChanged: (shown: boolean) => { if (!shown) setMenu(null) },
      message: <Text>{t ? (t.video.desc || "选择要执行的操作") : ""}</Text>,
      actions: (
        <VStack>
          <Button title="复制链接" action={() => { if (t) copyShareUrl(t.video); setMenu(null) }} />
          <Button title="打开作品" action={() => { setMenu(null); if (t) openVideo(t.video, t.index, t.list) }} />
          <Button title="取消" role="cancel" action={() => setMenu(null)} />
        </VStack>
      ),
    }
  }, [menu])

  // 网格内容 memo：loading / error / 用户信息等状态变化时，不重建几百张卡片的虚拟树。
  // 并且用 LazyVGrid（原先是 VStack + 手写分行，会把成百条卡片一次性全部构建）。
  const gridContent = useMemo(() => (
    <LazyVGrid columns={[
      { size: gridCardWidth, spacing: 14 },
      { size: gridCardWidth, spacing: 14 },
      { size: gridCardWidth, spacing: 14 },
    ]} spacing={16}>
      {videos.map((v, i) => (
        <VideoGridCard
          key={v.aweme_id}
          video={v}
          cardWidth={gridCardWidth}
          onOpen={() => openVideo(v, i, videos)}
          onMenu={() => openMenu(v, i, videos)}
        />
      ))}
    </LazyVGrid>
  ), [videos, gridCardWidth, openMenu])

  // ⚠️ 2026-10-17 真机实测：接口返回的条目数会少于 aweme_count（实测 4 vs 7）。
  // 差的那些是未公开作品（仅自己可见/朋友可见），服务端只对真实登录会话放出。
  // 所以「已加载全部作品」不能硬编码，必须拿总数对比。
  // ⚠️ 底部提示只在「确实没拿全」时出现（用户 2026-11-01 反馈：8 条全出来了还在提示「仅显示最近 8 条」）
  // 总数未知（totalCount=0，比如只走了分享页）且 hasMore=false → 完全没有“缺”的证据，宁可不说话
  // 差额很小时（≤3 条或 ≤3%）当它已经全了：实测 214/219 这种差 5 条的情况，
  // 接口确实不再返回，为几条去提示用户只会让人以为又少拉了。
  const listGap = totalCount > 0 ? totalCount - videos.length : 0
  // 总数未知（资料接口还没回来）时，只要接口说没更多就直接算“加载完毕”
  const listComplete = totalCount > 0
    ? listGap <= Math.max(3, Math.floor(totalCount * 0.03))
    : (!hasMore && videos.length > 0)
  const listShort = totalCount > 0 && !listComplete

  return (
    <NavigationStack>
      {/* ⚠️ confirmationDialog 不能挂在 List 上（真机实测：Failed to set "confirmationDialog", invalid arguments）
          → 挂在包住 List 的 VStack 上；List 仍然铺满。 */}
      <VStack confirmationDialog={menuDialog}>
      <List
        navigationTitle={userInfo.nickname || "抖音作品"}
        refreshable={async () => { await doLoadVideos(true) }}
        toolbar={{
          topBarLeading: dismissApp ? <Button title="关闭" action={() => dismissApp?.()} /> : undefined,
          topBarTrailing: (
            <HStack spacing={10}>
              {inHomeTab ? (
                <Menu label={<Image systemName="ellipsis.circle" font="title3" />}>
                  <Button title="收藏" systemImage="heart" action={() => { Navigation.present(<FavoritesView />) }} />
                  <Button title="设置" systemImage="gear" action={() => { Navigation.present(<SettingsView onCookieChanged={() => { doLoadVideos(true) }} />) }} />
                </Menu>
              ) : null}
              {/* 刷新：图标按钮 */}
              <Button action={() => doLoadVideos(true)} disabled={loading}>
                <Image systemName="arrow.clockwise" font="title3" />
              </Button>
              {userInfo.avatar ? (
                <Image
                  imageUrl={userInfo.avatar}
                  resizable scaleToFill
                  frame={{ width: 28, height: 28 }}
                  clipShape={{ type: "rect", cornerRadius: 14 }}
                  onTapGesture={() => {
                    Navigation.present(<SwitchUserView onSwitch={handleSwitchUser} currentUid={secUid} />)
                  }}
                />
              ) : (
                <Image
                  systemName="person.circle"
                  font="title2"
                  foregroundStyle="systemBlue"
                  onTapGesture={() => {
                    Navigation.present(<SwitchUserView onSwitch={handleSwitchUser} currentUid={secUid} />)
                  }}
                />
              )}
            </HStack>
          ),
        }}
      >
        {error ? (
          <Section>
            <VStack padding={{ vertical: 8, horizontal: 4 }} spacing={8} frame={{ maxWidth: "infinity" }}>
              <HStack spacing={6}>
                <Image systemName="exclamationmark.triangle.fill" foregroundStyle="systemRed" font="subheadline" />
                <Text font="subheadline" foregroundStyle="systemRed">{error}</Text>
              </HStack>
              {error.includes("Cookie") || error.includes("__ac_signature") ? (
                <VStack padding={12} background="secondarySystemBackground" clipShape={{ type: "rect", cornerRadius: 10 }} spacing={8} alignment="leading">
                  <Text font="caption" bold>💡 建议</Text>
                  <Text font="caption" foregroundStyle="secondaryLabel">登录抖音后会自动获取 Cookie，作品列表才能完整（含仅自己可见的作品）。</Text>
                  <HStack spacing={8} frame={{ maxWidth: "infinity", alignment: "leading" }}>
                    <Button
                      title="获取 Cookie"
                      systemImage="person.crop.circle.badge.checkmark"
                      buttonStyle="borderedProminent"
                      action={() => { Navigation.present(<DouyinLoginView onDone={() => { doLoadVideos(true) }} />) }}
                    />
                  </HStack>
                </VStack>
              ) : null}
            </VStack>
          </Section>
        ) : null}

        {loading ? (
          <Section>
            <VStack padding={{ horizontal: 12 }}>
              <LazyVGrid columns={[
                { size: gridCardWidth, spacing: 14 },
                { size: gridCardWidth, spacing: 14 },
                { size: gridCardWidth, spacing: 14 },
              ]} spacing={16}>
                {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
                  <GridSkeletonCard key={i} cardWidth={gridCardWidth} />
                ))}
              </LazyVGrid>
            </VStack>
          </Section>
        ) : videos.length === 0 ? (
          <Section>
            <VStack frame={{ maxWidth: "infinity", height: 300 }} alignment="center" spacing={8}>
              <Image systemName="video.slash" font="title" foregroundStyle="tertiaryLabel" />
              <Text font="callout" foregroundStyle="secondaryLabel" padding={{ top: 4 }}>暂无作品</Text>
            </VStack>
          </Section>
        ) : (
          <Section>
            <VStack padding={{ horizontal: 12 }} spacing={16}>
              {gridContent}
              {hasMore ? (
                <VStack padding={{ vertical: 16 }} frame={{ maxWidth: "infinity" }} alignment="center" spacing={6}>
                  {bgLoading ? (
                    <VStack spacing={6} frame={{ maxWidth: "infinity" }} alignment="center">
                      <HStack spacing={8}>
                        <ProgressView />
                        <Text font="caption" foregroundStyle="secondaryLabel">后台加载中… 已 {bgLoaded} 条</Text>
                      </HStack>
                      <Text font="caption2" foregroundStyle="tertiaryLabel">可以正常滑动/播放，剩下的会自动补齐</Text>
                    </VStack>
                  ) : loadingMore ? (
                    <HStack spacing={8}><ProgressView /><Text font="caption" foregroundStyle="secondaryLabel">加载更多...</Text></HStack>
                  ) : (
                    <Button action={() => doLoadVideos(false)}>
                      <HStack padding={{ horizontal: 20, vertical: 10 }} background="secondarySystemBackground" clipShape={{ type: "rect", cornerRadius: 8 }} spacing={6}>
                        <Image systemName="arrow.down.circle" font="caption" />
                        <Text font="subheadline">加载更多</Text>
                      </HStack>
                    </Button>
                  )}
                </VStack>
              ) : videos.length > 0 ? (
                listShort ? (
                  // 只陈述事实，不断言“登录后就能看到”（用户 2026-11-01 反馈：明明登录了还在提示重新登录）。
                  // aweme_count 是作者主页显示的总数，包含作者自己设为私密的作品：
                  // 只要你不是作者本人，登录了自己也照样看不到。另外图文笔记不走移动端列表接口。
                  <VStack padding={14} spacing={8} frame={{ maxWidth: "infinity" }} alignment="leading">
                    <HStack spacing={6} frame={{ maxWidth: "infinity" }}>
                      <Image systemName="info.circle" font="caption" foregroundStyle="tertiaryLabel" />
                      <Text font="subheadline" frame={{ maxWidth: "infinity", alignment: "leading" }}>
                        已加载 {videos.length} 条 · 接口没有更多
                      </Text>
                    </HStack>
                    <Text font="caption2" foregroundStyle="tertiaryLabel" lineLimit={5} frame={{ maxWidth: "infinity", alignment: "leading" }}>
                      账号显示 {totalCount} 条，接口只返回到这里
                    </Text>
                  </VStack>
                ) : listComplete ? (
                  <VStack padding={{ vertical: 16 }} frame={{ maxWidth: "infinity" }} alignment="center">
                    <Text font="caption" foregroundStyle="tertiaryLabel">已加载全部 {videos.length} 条</Text>
                  </VStack>
                ) : null
              ) : null}
            </VStack>
          </Section>
        )}
      </List>
      </VStack>
    </NavigationStack>
  )
}

// ─── 收藏 ───
// 数据源就是上面的 douyin_favorites（存整条 VideoInfo + fav_at），
// 所以卡片直接复用作品页的 VideoGridCard；本页只负责排序、菜单和取消收藏。
export function FavoritesView({ dismissApp, tab }: { dismissApp?: () => void; tab?: number }) {
  const gridCardWidth = getGridCardWidth()
  const [favs, setFavs] = useState<FavItem[]>(() => loadFavorites())
  // 取消收藏要用最新列表，但 setState updater 里不能写 Storage（updater 必须纯）→ ref 镜像
  const favsRef = useRef(favs)
  favsRef.current = favs
  useActivation(tab, () => { setFavs(loadFavorites()) })

  // 整页只有一个作品菜单（卡片只发信号）
  const [menu, setMenu] = useState<{ item: FavItem; index: number } | null>(null)
  const openMenu = useCallback((item: FavItem, index: number) => { setMenu({ item, index }) }, [])
  // 从收藏页进播放页后可能刚取消/新增了收藏 → 回来重读一次，避免列表显示旧状态
  const openAndRefresh = useCallback(async (item: FavItem, index: number) => {
    await openVideo(item, index, favsRef.current)
    setFavs(loadFavorites())
  }, [])
  const menuDialog = useMemo(() => {
    const t = menu
    // ⚠️ 恒传对象（undefined 会报 Failed to set "confirmationDialog", invalid arguments）
    return {
      title: "收藏操作",
      isPresented: t !== null,
      onChanged: (shown: boolean) => { if (!shown) setMenu(null) },
      message: <Text>{t ? (t.item.desc || "选择要执行的操作") : ""}</Text>,
      actions: (
        <VStack>
          <Button title="复制链接" action={() => { if (t) copyShareUrl(t.item); setMenu(null) }} />
          <Button title="打开作品" action={() => { setMenu(null); if (t) void openAndRefresh(t.item, t.index) }} />
          <Button title="取消收藏" role="destructive" action={() => {
            if (!t) { setMenu(null); return }
            removeFavorite(t.item.aweme_id)
            setFavs(loadFavorites())
            setMenu(null)
          }} />
          <Button title="取消" role="cancel" action={() => setMenu(null)} />
        </VStack>
      ),
    }
  }, [menu])

  const gridContent = useMemo(() => (
    <LazyVGrid columns={[
      { size: gridCardWidth, spacing: 14 },
      { size: gridCardWidth, spacing: 14 },
      { size: gridCardWidth, spacing: 14 },
    ]} spacing={16}>
      {favs.map((v, i) => (
        <VideoGridCard
          key={v.aweme_id}
          video={v}
          cardWidth={gridCardWidth}
          onOpen={() => { void openAndRefresh(v, i) }}
          onMenu={() => openMenu(v, i)}
        />
      ))}
    </LazyVGrid>
  ), [favs, gridCardWidth, openMenu, openAndRefresh])

  return (
    <NavigationStack>
      <VStack confirmationDialog={menuDialog}>
      <List
        navigationTitle="收藏"
        toolbar={{
          topBarLeading: dismissApp ? <Button title="关闭" action={() => dismissApp?.()} /> : undefined,
          topBarTrailing: favs.length > 0 ? (
            <Button title="清空" action={() => { clearFavorites(); setFavs([]) }} />
          ) : undefined,
        }}
      >
        {favs.length === 0 ? (
          <Section>
            <VStack frame={{ maxWidth: "infinity", height: 300 }} alignment="center" spacing={12}>
              <Image systemName="heart.slash" font="largeTitle" foregroundStyle="tertiaryLabel" />
              <Text font="title3" bold foregroundStyle="secondaryLabel">还没有收藏</Text>
              <Text font="callout" foregroundStyle="tertiaryLabel">在播放页点心形按钮把作品收藏到这里</Text>
            </VStack>
          </Section>
        ) : (
          <Section>
            <VStack padding={{ horizontal: 12 }} spacing={12}>
              <Text font="caption" foregroundStyle="tertiaryLabel" frame={{ maxWidth: "infinity", alignment: "leading" }}>共 {favs.length} 条 · 按收藏时间排序</Text>
              {gridContent}
            </VStack>
          </Section>
        )}
      </List>
      </VStack>
    </NavigationStack>
  )
}

// ─── 设置 ───
function CacheClearRow({ stat, message, clearing, onClear }: {
  stat: { files: number; bytes: number } | null
  message: string
  clearing: boolean
  onClear: () => void
}) {
  const detail = !stat
    ? "统计中…"
    : stat.files === 0
      ? "暂无缓存"
      : `${stat.files} 个视频 · ${formatBytes(stat.bytes)}`
  return (
    <HStack spacing={10} frame={{ maxWidth: "infinity" }} alignment="center" padding={{ vertical: 6 }}>
      <Image systemName="internaldrive" font="subheadline" foregroundStyle="secondaryLabel" />
      <VStack spacing={2} alignment="leading">
        <Text font="subheadline">视频缓存</Text>
        <Text font="caption2" foregroundStyle="tertiaryLabel" lineLimit={2}>{message || detail}</Text>
      </VStack>
      <Spacer />
      <Button
        title={clearing ? "清理中…" : "一键清理"}
        buttonStyle="borderless"
        disabled={clearing || (stat?.files ?? 0) === 0}
        action={onClear}
      />
    </HStack>
  )
}

export function SettingsView({ tab, onCookieChanged }: { tab?: number; onCookieChanged?: () => void }) {  const [inputValue, setInputValue] = useState("")
  const [cookieValue, setCookieValue] = useState("")
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState<{ type: string; text: string }>({ type: "", text: "" })
  const [cookieStatus, setCookieStatus] = useState<{ checking: boolean; valid: boolean; detail: string }>({ checking: true, valid: false, detail: "检查中..." })
  const [savingCookie, setSavingCookie] = useState(false)
  // 首次渲染直接读取作品页已写入的当前用户，避免等 effect 后顶部仍是空白。
  const [savedInfo, setSavedInfo] = useState<SavedUser | null>(() => loadCurrentSavedUser())
  const [savedUsers, setSavedUsers] = useState<SavedUser[]>(() => loadSavedUsers())
  const [currentUid, setCurrentUid] = useState(() => loadSecUid())
  // 抖音号点击复制后的“已复制”反馈（1.5s 自动复位）
  const [copiedId, setCopiedId] = useState(false)
  // iCloud 同步
  const [syncOn, setSyncOn] = useState(() => icloudSyncOn())
  const [syncBusy, setSyncBusy] = useState(false)
  const [syncStat, setSyncStat] = useState<SyncStatus | null>(() => loadSyncStatus())
  const [cloudReady] = useState(() => icloudReady())
  // 视频缓存（设置页“增强”分区）
  const [cacheStat, setCacheStat] = useState<{ files: number; bytes: number } | null>(null)
  const [cacheClearing, setCacheClearing] = useState(false)
  const [cacheMsg, setCacheMsg] = useState("")
  const syncTitle = !cloudReady
    ? "iCloud 不可用"
    : !syncOn
      ? "已关闭同步"
      : syncBusy
        ? "同步中…"
        : syncStat?.result === "ok"
          ? "已同步"
          : syncStat?.result === "error"
            ? "同步失败"
            : "尚未同步"
  const syncDetail = !cloudReady
    ? "在系统设置里登录 iCloud 并允许 Scripting 使用"
    : !syncOn
      ? "打开后会把已保存的用户合并到 iCloud"
      : syncStat?.result === "ok"
        ? `${syncStat.users} 个用户 · ${new Date(syncStat.at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`
        : syncStat?.result === "error"
          ? (syncStat.detail || "读写 iCloud 文件失败")
          : "打开设置页会自动同步一次"

  function refreshSavedUsers() {
    const users = loadSavedUsers()
    setSavedUsers(users)
    const uid = loadSecUid()
    setCurrentUid(uid)
    if (uid) {
      const users = loadSavedUsers(); const found = users.find((u) => u.id === uid)
      if (found) {
        setSavedInfo(found)
        // 缺资料时异步获取
        if (!found.totalFavorited || !found.shortId || !found.signature || !found.ipLocation || !found.nickname || !found.avatar) {
          fetchUserProfile(uid).then((profile) => {
            if (profile) {
              const all = loadSavedUsers().map((u) => u.id === uid ? {
                ...u,
                ...(profile.nickname ? { nickname: profile.nickname } : {}),
                ...(profile.avatar ? { avatar: profile.avatar } : {}),
                ...(profile.shortId ? { shortId: profile.shortId } : {}),
                ...(profile.totalFavorited ? { totalFavorited: profile.totalFavorited } : {}),
                ...(profile.followingCount ? { followingCount: profile.followingCount } : {}),
                ...(profile.followerCount ? { followerCount: profile.followerCount } : {}),
                ...(profile.signature ? { signature: profile.signature } : {}),
                ...(profile.ipLocation ? { ipLocation: profile.ipLocation } : {}),
                ...(profile.gender ? { gender: profile.gender } : {}),
                id: u.id, savedAt: u.savedAt,
              } : u)
              Storage.set(KEY_SAVED_USERS, JSON.stringify(all))
          const newUsers = loadSavedUsers()
              setSavedUsers(newUsers)
              const updated = newUsers.find((u) => u.id === uid)
              if (updated && loadSecUid() === uid) setSavedInfo(updated)
            }
          }).catch(() => {})
        }
      }
      else {
        // 兼容只有当前 uid、尚未写入用户列表的旧数据：立即显示占位并主动补齐资料。
        const placeholder: SavedUser = { id: uid, nickname: "", avatar: "", savedAt: Date.now() }
        setSavedInfo(placeholder)
        fetchUserProfile(uid).then((profile) => {
          if (!profile || loadSecUid() !== uid) return
          const user: SavedUser = {
            ...placeholder,
            ...profile,
            id: uid,
            savedAt: placeholder.savedAt,
            nickname: profile.nickname || "",
            avatar: profile.avatar || "",
          }
          saveUser(user)
          const newUsers = loadSavedUsers()
          setSavedUsers(newUsers)
          if (loadSecUid() === uid) setSavedInfo(newUsers.find((u) => u.id === uid) || user)
        }).catch(() => {})
      }
    } else { setSavedInfo(null) }
    // 顺带补齐其他已保存用户里缺昵称/头像的（历史上被分享页“空作者”污染过）。
    // 一次最多 8 个、每个间隔 300ms，避免瞬间打满免签资料接口。
    void (async () => {
      const miss = loadSavedUsers().filter((u) => u.id !== uid && (!u.nickname || !u.avatar)).slice(0, 8)
      if (miss.length === 0) return
      let changed = false
      for (const u of miss) {
        try {
          const p = await fetchUserProfile(u.id)
          if (!p) continue
          const cur = loadSavedUsers().find((x) => x.id === u.id)
          if (!cur) continue
          if ((p.nickname && !cur.nickname) || (p.avatar && !cur.avatar)) {
            saveUser({
              ...cur,
              ...(p.nickname ? { nickname: p.nickname } : {}),
              ...(p.avatar ? { avatar: p.avatar } : {}),
              ...(p.shortId ? { shortId: p.shortId } : {}),
            })
            changed = true
          }
        } catch { }
        await sleep(300)
      }
      if (changed) setSavedUsers(loadSavedUsers())
    })()
  }

  useActivation(tab, () => {
    // ⚠️ 这一段全是**同步 I/O**：iCloud 文件读写（iCloud 文档没下载完时可能几百 ms～秒级）+ 扫缓存目录。
    // 旧写法在「切到设置页」的那一帧就同步跑，直接把 Tab 切换动画卡住 →
    // 现在推迟到切换完成后（150ms），并给自动同步加 5 分钟节流；手动同步按钮不受影响。
    setTimeout(() => {
      try {
        const last = loadSyncStatus()?.at || 0
        if (icloudSyncOn() && Date.now() - last > 5 * 60 * 1000) {
          setSyncStat(syncWithCloud())
        }
      } catch { }
      refreshSavedUsers()
      setCacheStat(videoCacheStats())
    }, 150)
  })

  // 检查 Cookie 状态
  useEffect(() => {
    const checkedCookie = Storage.get<string>(KEY_COOKIE) || ""
    ;(async () => {
      const result = await validateCookieString(checkedCookie)
      if ((Storage.get<string>(KEY_COOKIE) || "") === checkedCookie) {
        setCookieStatus({ checking: false, valid: result.valid, detail: result.detail })
      }
    })()
  }, [])

  async function handleCookieSave() {
    const candidate = cookieValue.trim()
    if (!candidate) {
      setCookieStatus({ checking: false, valid: false, detail: "请输入 Cookie" })
      return
    }
    setSavingCookie(true)
    setCookieStatus({ checking: true, valid: false, detail: "正在校验..." })
    const result = await validateCookieString(candidate)
    if (result.valid) {
      Storage.set(KEY_COOKIE, candidate)
      clearUifid()
      setCookieValue("")
      onCookieChanged?.()
    }
    setCookieStatus({ checking: false, valid: result.valid, detail: result.detail })
    setSavingCookie(false)
  }

  async function handleSave() {
    const t = inputValue.trim()
    if (!t) { setStatus({ type: "error", text: "请输入抖音号" }); return }
    setSaving(true); setStatus({ type: "", text: "" })
    try {
      const r = await resolveSecUid(t)
      if (r.error) { setStatus({ type: "error", text: r.error }); setSaving(false); return }
      saveSecUid(r.secUid)
      let nn = r.nickname || ""; let av = r.avatar || ""
      let fullUser: SavedUser = {
        id: r.secUid, nickname: nn, avatar: av, savedAt: Date.now(),
        shortId: r.shortId || "", totalFavorited: r.totalFavorited || 0,
        followingCount: r.followingCount || 0, followerCount: r.followerCount || 0,
        signature: r.signature || "", ipLocation: r.ipLocation || "", gender: r.gender ?? 0,
      }
      if (!nn) {
        try { const posts = await fetchUserPosts(r.secUid, 0); if (posts.videos.length > 0) { const p = posts.videos[0]; nn = p.author_nickname; av = p.author_avatar; fullUser.nickname = nn; fullUser.avatar = av } } catch { /* ignore */ }
      }
      // 异步补充资料：不阻塞保存
      fetchUserProfile(r.secUid).then((profile) => {
        if (profile) {
          const all = loadSavedUsers().map((u) => u.id === r.secUid ? {
            ...u,
            ...(profile.nickname ? { nickname: profile.nickname } : {}),
            ...(profile.avatar ? { avatar: profile.avatar } : {}),
            ...(profile.shortId ? { shortId: profile.shortId } : {}),
            ...(profile.totalFavorited ? { totalFavorited: profile.totalFavorited } : {}),
            ...(profile.followingCount ? { followingCount: profile.followingCount } : {}),
            ...(profile.followerCount ? { followerCount: profile.followerCount } : {}),
            ...(profile.signature ? { signature: profile.signature } : {}),
            ...(profile.ipLocation ? { ipLocation: profile.ipLocation } : {}),
            ...(profile.gender ? { gender: profile.gender } : {}),
            id: u.id, savedAt: u.savedAt,
          } : u)
          Storage.set(KEY_SAVED_USERS, JSON.stringify(all))
          setSavedUsers(loadSavedUsers())
          const updated = loadSavedUsers().find((x) => x.id === r.secUid)
          if (updated && loadSecUid() === r.secUid) setSavedInfo(updated)
        }
      }).catch(() => {})
      saveUser(fullUser)
      setSavedInfo(fullUser); setInputValue("")
      refreshSavedUsers()
    } catch (e) { setStatus({ type: "error", text: (e as Error).message }) }
    setSaving(false)
  }

  return (
    <NavigationStack>
      <List navigationTitle="设置">
        <Section>
          <VStack padding={16} spacing={12} frame={{ maxWidth: "infinity" }}>
            <HStack spacing={0} frame={{ maxWidth: "infinity" }}>
              <Text font="headline" bold>当前用户</Text>
              <Spacer />
              {savedInfo ? (
                <Image systemName="arrow.clockwise" font="headline" foregroundStyle="systemBlue" onTapGesture={() => {
                  const uid = loadSecUid()
                  if (uid) {
                    fetchUserProfile(uid).then((profile) => {
                      if (profile) {
                        const all = loadSavedUsers().map((u) => u.id === uid ? {
                          ...u,
                          ...(profile.nickname ? { nickname: profile.nickname } : {}),
                          ...(profile.avatar ? { avatar: profile.avatar } : {}),
                          ...(profile.shortId ? { shortId: profile.shortId } : {}),
                          ...(profile.totalFavorited ? { totalFavorited: profile.totalFavorited } : {}),
                          ...(profile.followingCount ? { followingCount: profile.followingCount } : {}),
                          ...(profile.followerCount ? { followerCount: profile.followerCount } : {}),
                          ...(profile.signature ? { signature: profile.signature } : {}),
                          ...(profile.ipLocation ? { ipLocation: profile.ipLocation } : {}),
                          ...(profile.gender ? { gender: profile.gender } : {}),
                          id: u.id, savedAt: u.savedAt,
                        } : u)
                        Storage.set(KEY_SAVED_USERS, JSON.stringify(all))
                        const newUsers = loadSavedUsers()
                        setSavedUsers(newUsers)
                        const updated = newUsers.find((x) => x.id === uid)
                        if (updated) setSavedInfo(updated)
                      }
                    }).catch(() => {})
                  }
                }} />
              ) : null}
            </HStack>
            {savedInfo ? (
              <VStack spacing={12} frame={{ maxWidth: "infinity" }}>
                <HStack spacing={12}>
                  {savedInfo.avatar ? <Image imageUrl={savedInfo.avatar} resizable scaleToFill frame={{ width: 56, height: 56 }} clipShape={{ type: "rect", cornerRadius: 28 }} /> : <VStack frame={{ width: 56, height: 56 }} background="systemGray4" clipShape={{ type: "rect", cornerRadius: 28 }} alignment="center"><Image systemName="person.fill" font="title2" foregroundStyle="tertiaryLabel" /></VStack>}
                  <VStack spacing={2} alignment="leading">
                    <Text font="title3" bold>{savedInfo.nickname || "抖音用户"}</Text>
                    {savedInfo.shortId ? (
                      <HStack
                        spacing={5}
                        padding={{ vertical: 3, horizontal: 4 }}
                        contentShape="rect"
                        onTapGesture={() => {
                          const v = savedInfo.shortId || ""
                          if (!v) return
                          try { HapticFeedback.selection() } catch { }
                          try { Pasteboard.setString(v).catch(() => { }) } catch { }
                          setCopiedId(true)
                          setTimeout(() => setCopiedId(false), 1500)
                        }}
                      >
                        <Text font="subheadline" foregroundStyle="secondaryLabel">抖音号: {savedInfo.shortId}</Text>
                        <Image
                          systemName={copiedId ? "checkmark.circle.fill" : "doc.on.doc"}
                          font="caption2"
                          foregroundStyle={copiedId ? "systemGreen" : "tertiaryLabel"}
                        />
                        {copiedId ? <Text font="caption2" foregroundStyle="systemGreen">已复制</Text> : null}
                      </HStack>
                    ) : null}
                  </VStack>
                </HStack>
                {(savedInfo.totalFavorited || savedInfo.followingCount || savedInfo.followerCount) ? (
                  <HStack spacing={0} frame={{ maxWidth: "infinity" }}>
                    <VStack frame={{ maxWidth: "infinity" }} alignment="center" spacing={2}>
                      <Text font="headline" bold>{formatCount(savedInfo.totalFavorited || 0)}</Text>
                      <Text font="caption" foregroundStyle="secondaryLabel">获赞</Text>
                    </VStack>
                    <VStack frame={{ maxWidth: "infinity" }} alignment="center" spacing={2}>
                      <Text font="headline" bold>{formatCount(savedInfo.followingCount || 0)}</Text>
                      <Text font="caption" foregroundStyle="secondaryLabel">关注</Text>
                    </VStack>
                    <VStack frame={{ maxWidth: "infinity" }} alignment="center" spacing={2}>
                      <Text font="headline" bold>{formatCount(savedInfo.followerCount || 0)}</Text>
                      <Text font="caption" foregroundStyle="secondaryLabel">粉丝</Text>
                    </VStack>
                  </HStack>
                ) : null}
                {savedInfo.signature ? <Text font="subheadline" foregroundStyle="secondaryLabel" lineLimit={3}>{savedInfo.signature}</Text> : null}
                {(savedInfo.ipLocation || savedInfo.gender) ? (
                  <HStack spacing={16}>
                    {savedInfo.ipLocation ? <HStack spacing={4}><Image systemName="location.fill" font="caption" foregroundStyle="tertiaryLabel" /><Text font="caption" foregroundStyle="tertiaryLabel">{savedInfo.ipLocation}</Text></HStack> : null}
                    {savedInfo.gender === 1 ? <Text font="caption" foregroundStyle="tertiaryLabel">♂ 男</Text> : savedInfo.gender === 2 ? <Text font="caption" foregroundStyle="tertiaryLabel">♀ 女</Text> : null}
                  </HStack>
                ) : null}
              </VStack>
            ) : (
              <Text foregroundStyle="secondaryLabel">尚未设置</Text>
            )}
          </VStack>
        </Section>

        <Section title="添加/修改抖音号">
          <TextField
            title="抖音号"
            prompt="粘贴抖音号 / 链接 / sec_uid"
            value={inputValue}
            onChanged={(val: string) => setInputValue(val)}
          />
          <Button
            title={saving ? "解析中..." : "保存"}
            action={handleSave}
            disabled={saving || !inputValue.trim()}
          />
          {status.text ? (
            <Text font="caption" foregroundStyle={status.type === "error" ? "systemRed" : "systemGreen"}>
              {status.text}
            </Text>
          ) : null}
        </Section>

        <Section title="Cookie 配置">
          <VStack padding={12} spacing={12} frame={{ maxWidth: "infinity" }}>
            <HStack spacing={8} frame={{ maxWidth: "infinity" }}>
              {cookieStatus.checking ? (
                <ProgressView foregroundStyle="systemBlue" />
              ) : (
                <Image
                  systemName={cookieStatus.valid ? "checkmark.seal.fill" : "exclamationmark.triangle.fill"}
                  foregroundStyle={cookieStatus.valid ? "systemGreen" : "systemOrange"}
                  font="body"
                />
              )}
              <VStack spacing={0} alignment="leading">
                <Text font="body" bold>抖音登录</Text>
                <Text font="caption" foregroundStyle="secondaryLabel">{cookieStatus.checking ? "正在校验..." : cookieStatus.detail}</Text>
              </VStack>
              <Spacer />
              <Button
                title="获取 Cookie"
                buttonStyle="borderless"
                disabled={cookieStatus.checking}
                action={() => {
                  Navigation.present(<DouyinLoginView onDone={(ck: string) => {
                    validateCookieString(ck).then((r) => setCookieStatus({ checking: false, valid: r.valid, detail: r.detail }))
                    onCookieChanged?.()
                  }} />)
                }}
              />
            </HStack>

            {!cookieStatus.valid ? (
              <VStack spacing={8} frame={{ maxWidth: "infinity" }}>
                <TextField
                  title="Cookie"
                  prompt="粘贴抖音 Cookie"
                  value={cookieValue}
                  onChanged={(val: string) => setCookieValue(val)}
                />
                <HStack frame={{ maxWidth: "infinity" }}>
                  <Spacer />
                  <Button title={savingCookie ? "校验中..." : "校验并保存"} action={handleCookieSave} disabled={savingCookie || !cookieValue.trim()} />
                </HStack>
              </VStack>
            ) : null}
          </VStack>
        </Section>

        <Section title="增强">
          {!cloudReady ? (
            <VStack spacing={4} alignment="leading" padding={{ vertical: 4 }} frame={{ maxWidth: "infinity" }}>
              <Text font="body">iCloud 不可用</Text>
              <Text font="caption" foregroundStyle="secondaryLabel">在系统设置里登录 iCloud 并允许 Scripting 使用，才能跨设备同步。</Text>
            </VStack>
          ) : (
            <VStack spacing={12} frame={{ maxWidth: "infinity" }}>
              <Toggle
                title="同步已保存的用户"
                systemImage="icloud"
                value={syncOn}
                onChanged={(v: boolean) => {
                  setSyncOn(v)
                  setIcloudSyncOn(v)
                  if (v) {
                    try { setSyncStat(syncWithCloud()) } catch { }
                    refreshSavedUsers()
                  }
                }}
              />
              <HStack spacing={10} frame={{ maxWidth: "infinity" }} alignment="center" padding={{ vertical: 6 }}>
                <Image
                  systemName={syncStat?.result === "ok" ? "checkmark.icloud" : "icloud.slash"}
                  font="subheadline"
                  foregroundStyle={syncStat?.result === "ok" ? "systemGreen" : "secondaryLabel"}
                />
                <VStack spacing={2} alignment="leading">
                  <Text font="subheadline">{syncTitle}</Text>
                  <Text font="caption2" foregroundStyle="tertiaryLabel" lineLimit={2}>{syncDetail}</Text>
                </VStack>
                <Spacer />
                <Button
                  title={syncBusy ? "同步中…" : "立即同步"}
                  buttonStyle="borderless"
                  disabled={syncBusy || !syncOn}
                  action={() => {
                    setSyncBusy(true)
                    setTimeout(() => {
                      try { setSyncStat(syncWithCloud()) } catch { }
                      setSyncBusy(false)
                      refreshSavedUsers()
                    }, 30)
                  }}
                />
              </HStack>
            </VStack>
          )}

          {/* 一键清理视频缓存 */}
          <CacheClearRow
            stat={cacheStat}
            message={cacheMsg}
            clearing={cacheClearing}
            onClear={() => {
              setCacheClearing(true)
              setTimeout(() => {
                const removed = clearVideoCache()
                setCacheStat(videoCacheStats())
                setCacheMsg(removed > 0 ? `已清理 ${removed} 个视频` : "没有可清理的缓存")
                setCacheClearing(false)
                setTimeout(() => setCacheMsg(""), 2500)
              }, 30)
            }}
          />
        </Section>

        <Section title={`已保存用户（${savedUsers.length}）`}>
          {savedUsers.length === 0 ? (
            <Text font="caption" foregroundStyle="secondaryLabel">暂无已保存的用户</Text>
          ) : (
            savedUsers.map((u) => (
              <HStack
                key={u.id}
                spacing={12}
                padding={{ vertical: 8, leading: 0, trailing: 0 }}
                trailingSwipeActions={{
                  allowsFullSwipe: false,
                  actions: [
                    <Button tint="systemRed" action={() => {
                      const users = loadSavedUsers().filter((x) => x.id !== u.id)
                      Storage.set(KEY_SAVED_USERS, JSON.stringify(users))
                      if (u.id === loadSecUid()) {
                        if (users.length > 0) saveSecUid(users[0].id)
                        else Storage.remove(KEY_SEC_UID)
                      }
                      refreshSavedUsers()
                    }}>
                      <VStack spacing={2}>
                        <Image systemName="trash" font="body" />
                        <Text font="caption" foregroundStyle="tertiaryLabel">删除</Text>
                      </VStack>
                    </Button>,
                  ],
                }}
              >
                <HStack spacing={12} frame={{ maxWidth: "infinity" }} onTapGesture={() => {
                  if (u.id !== currentUid) { saveSecUid(u.id); refreshSavedUsers() }
                }}>
                  {u.avatar ? <Image imageUrl={u.avatar} resizable scaleToFill frame={{ width: 36, height: 36 }} clipShape={{ type: "rect", cornerRadius: 18 }} /> : <VStack frame={{ width: 36, height: 36 }} background="systemGray4" clipShape={{ type: "rect", cornerRadius: 18 }} alignment="center"><Image systemName="person.fill" font="caption" foregroundStyle="tertiaryLabel" /></VStack>}
                  <VStack spacing={0} frame={{ maxWidth: "infinity" }} alignment="leading">
                    <Text font="subheadline" frame={{ maxWidth: "infinity", alignment: "leading" }}>{u.nickname || "未命名"}</Text>
                  </VStack>
                  {u.id === currentUid ? (
                    <Text font="caption" foregroundStyle="systemBlue">当前</Text>
                  ) : null}
                </HStack>
              </HStack>
            ))
          )}
        </Section>
      </List>
    </NavigationStack>
  )
}

// ─── 主入口 ───

// ─── 版本更新说明（新版本首次打开时以底部 Sheet 展示） ───
const UPDATE_NOTES: { version: string; date: string; items: string[] }[] = [
  {
    version: "3.13.11",
    date: "2026-11-29",
    items: [
      "修复：楼中楼一直显示「暂无回复」——App 接口会校验设备号，随机 iid 被判断 -99999，已改用与 Cookie 配套的固定设备号",
    ],
  },
  {
    version: "3.13.10",
    date: "2026-11-29",
    items: [
      "修复：评论图片在某些返回形态下丢失（url_list 直接为数组时）",
      "优化：缩略图用小图、原图只用于预览与保存，不再整张占内存",
      "优化：图片缓存限 64 张小图，加载失败 60 秒内不重复请求",
    ],
  },
  {
    version: "3.13.9",
    date: "2026-11-29",
    items: [
      "新增：评论里的 [表情] 显示为真图片（内置 214 个抖音表情映射）",
      "新增：评论图片可点击全屏预览，并可保存无水印原图到相册",
      "优化：网络图统一走 UIImage 缓存，不再出现空白占位不加载",
    ],
  },
  {
    version: "3.13.8",
    date: "2026-11-29",
    items: [
      "新增：楼中楼真正可用——改走 App 端免签通道（api5 + Aweme UA + 登录 Cookie）",
      "修复：回复条数不对、展开为空的问题（实测与服务端计数一致）",
      "优化：取不到回复时显示「暂无回复」并支持重新展开",
    ],
  },
  {
    version: "3.13.7",
    date: "2026-11-29",
    items: [
      "新增：抖音风控票据 bd-ticket-guard 纯算法实现（页面材料 + HMAC 验签头）",
      "优化：楼中楼请求按页面真实参数复刻（www-hj / webid / uid / cut_version）",
      "修复：楼中楼同一作品只请求一次，不再重复空等",
    ],
  },
  {
    version: "3.13.6",
    date: "2026-11-29",
    items: [
      "修复：楼中楼展开后白等，现在同一个作品只试一次，拿不到立即给结果",
      "优化：回复文案改为如实说明「抖音网页端不下发这些回复」",
    ],
  },
  {
    version: "3.13.5",
    date: "2026-11-29",
    items: [
      "新增：评论支持展开楼中楼（展开 N 条回复、缩进展示、可加载更多）",
      "优化：回复拿不到时明确提示「服务端未提供回复内容」，不再点了没反应",
    ],
  },
  {
    version: "3.13.4",
    date: "2026-11-29",
    items: [
      "新增：登录后评论可加载全部（单页 20 条，可翻页）",
      "修复：评论只显示 10 条、「加载更多」重复拉同一批",
      "优化：完整评论拿不到时自动退回热门 10 条，不阻塞面板",
    ],
  },
  {
    version: "3.13.3",
    date: "2026-11-29",
    items: [
      "新增：登录状态下评论改走签名通道，可加载全部评论并翻页",
      "修复：评论面板「加载更多」会重复拉同一批（免签接口 cursor 无效）",
      "优化：评论全部在脚本内加载，不再跳转外部",
    ],
  },
  {
    version: "3.13.2",
    date: "2026-11-29",
    items: [
      "优化：删除旧分享面板链路（shareVideo / ShareProgressView / ExportStepIndicator）",
      "优化：删除未被调用的 WebView 取列表兜底 fetchViaWebView",
    ],
  },
  {
    version: "3.13.1",
    date: "2026-11-29",
    items: [
      "优化：清理无用代码与遗留测试文件",
      "优化：注释与文档同步到收藏页现状",
    ],
  },
  {
    version: "3.13",
    date: "2026-11-29",
    items: [
      "新增：历史页改为收藏页，收藏的作品直接显示成卡片",
      "优化：收藏改为保存整条作品，封面与标题不用再请求",
      "优化：不再记录观看历史，iCloud 只同步已保存的用户",
    ],
  },
  {
    version: "3.12",
    date: "2026-11-29",
    items: [
      "优化：切 Tab 不再重建页面，只走原生切换",
      "优化：卡片自带的操作菜单改为整页一个对话框，每屏少上百个节点",
      "优化：设置页的 iCloud 同步与扫盘延后执行并加节流，不再卡住切换动画",
      "优化：历史页分组下标改为一次遍历，不再 O(n²)",
    ],
  },
  {
    version: "3.11",
    date: "2026-11-17",
    items: [
      "修复：长按菜单在列表里命中整页，回退为卡片自管菜单，并修复长按松手误触发打开",
    ],
  },
  {
    version: "3.10",
    date: "2026-11-17",
    items: [
      "修复：作品页/历史页长按菜单改用系统 contextMenu，位置跟随按压点、不再无限乱跳",
    ],
  },
  {
    version: "3.9",
    date: "2026-11-15",
    items: [
      "修复：图文作品卡片底部不再显示时长标签（之前时长/图片数/点赞三个标签挤在一起显示不全）",
    ],
  },
  {
    version: "3.8",
    date: "2026-11-15",
    items: [
      "优化：下载改为按钮内圆形百分比进度，完成后提示下载完成（不再跳转日志界面）",
    ],
  },
  {
    version: "3.7",
    date: "2026-11-15",
    items: [
      "优化：图文作品播放页按钮与视频一致，右侧操作栏直接保存当前页",
      "优化：移除播放页截帧按钮",
    ],
  },
  {
    version: "3.6.3",
    date: "2026-11-15",
    items: [
      "修复：截帧改用独立解码的 extractFrame，不再依赖当前显示帧，真机验证能存出画面",
    ],
  },
  {
    version: "3.6.2",
    date: "2026-11-15",
    items: [
      "修复：截帧报「Timer requires its active script」错误，改掉截图超时写法并先暂停再取帧",
    ],
  },
  {
    version: "3.6.1",
    date: "2026-11-15",
    items: [
      "修复：播放中途网络中断（Input/output error）自动暂停，现自动重连并续播",
    ],
  },
  {
    version: "3.6",
    date: "2026-11-15",
    items: [
      "新增：播放页支持上下滑切换作品，滑到底自动加载下一页",
      "新增：评论面板，可直接看作品评论并分页加载",
      "新增：心形按钮收藏作品到本地（抖音点赞需要登录态，当前 Cookie 没有）",
      "修复：截帧存相册（先取原生帧，拿不到再解码一帧兑底）",
      "优化：播放页改为全屏呈现，下拉不再误关，右上角 ✕ 关闭",
      "优化：图文作品的页码与导出按钮不再被底部文案遮住",
    ],
  },
  {
    version: "3.5",
    date: "2026-11-15",
    items: [
      "新增：播放页右侧操作栏（点赞 / 评论 / 链接 / 保存 / 缓存 / 截帧）",
      "新增：播放页支持画中画，可边看边刷列表",
      "新增：播放页可一键截取当前画面存相册",
      "新增：单击暂停 / 长按 2 倍速 / 点进度线跳转",
      "优化：播放内核换成新播放器，直链过期自动换地址重试",
    ],
  },
  {
    version: "3.4",
    date: "2026-11-15",
    items: [
      "新增：历史页可按「全部 / 视频 / 图文」筛选",
      "优化：设置页去掉顶部应用信息卡",
    ],
  },
  {
    version: "3.3",
    date: "2026-11-14",
    items: [
      "优化：作品卡片时长与点赞改为一行小字，不再被挤成省略号",
    ],
  },
  {
    version: "3.2",
    date: "2026-11-14",
    items: [
      "新增：历史页按「今天 / 昨天 / N 天前 / 具体日期」分组",
    ],
  },
  {
    version: "3.1",
    date: "2026-11-14",
    items: [
      "新增：播放页左上角显示作者头像、昵称与作品标题",
    ],
  },
  {
    version: "3.0",
    date: "2026-11-14",
    items: [
      "优化：历史页改用「…」按钮删除，与作品页交互一致",
      "优化：设置页顶部新增应用信息卡",
    ],
  },
  {
    version: "2.9",
    date: "2026-11-14",
    items: [
      "新增：每张作品标题右侧的「…」按钮，点它直接弹操作菜单",
    ],
  },
  {
    version: "2.8",
    date: "2026-11-14",
    items: [
      "新增：长按作品弹出操作菜单（复制链接 / 打开）",
      "新增：设置页顶部显示应用信息卡",
    ],
  },
  {
    version: "2.7",
    date: "2026-11-14",
    items: [
      "优化：历史页卡片与作品页统一，去掉白底、标题改为一行",
    ],
  },
  {
    version: "2.6",
    date: "2026-11-14",
    items: [
      "修复：长按依旧会作用于整页，现改为只作用于单张封面",
      "优化：长按封面直接复制作品链接，并在页内提示",
    ],
  },
  {
    version: "2.5",
    date: "2026-11-14",
    items: [
      "修复：长按作品会弹出整页菜单，现在只作用于单张封面",
    ],
  },
  {
    version: "2.4",
    date: "2026-11-14",
    items: [
      "新增：作品卡片长按可复制链接，或直接打开",
      "优化：作品页去掉顶部资料卡，回到纯列表",
    ],
  },
  {
    version: "2.3",
    date: "2026-11-14",
    items: [
      "新增：作品页顶部头像与「作品 / 粉丝 / 获赞」资料卡",
      "优化：切换抖音号后资料数字同步更新",
    ],
  },
  {
    version: "2.2",
    date: "2026-11-14",
    items: [
      "新增：作品页支持下拉刷新",
      "新增：加载时显示骨架占位，不再空等转圈",
      "优化：作品卡片去掉白底，封面圆角通栏，时长与点赞叠在封面上，标题改一行",
      "优化：历史记录与设置收进右上角菜单，工具栏更干净",
    ],
  },
  {
    version: "2.1",
    date: "2026-11-05",
    items: [
      "修复：「立即同步」「一键清理」改为纯文字按钮，与「已同步」「视频缓存」两行对齐",
      "修复：作品页「加载更多」连续点击会重复请求",
      "优化：点开作品加防重复触发，连点只打开一次",
    ],
  },
  {
    version: "2.0",
    date: "2026-11-05",
    items: [
      "新增：视频可以缓存到本机，下次打开直接播本地，断网也能看",
      "新增：设置里「增强」分区，iCloud 同步与缓存管理放到一起，可一键清理缓存",
      "修复：播放页不能下拉关闭",
      "优化：播放页恢复系统控件，界面更干净",
    ],
  },
  {
    version: "1.0.60",
    date: "2026-11-05",
    items: [
      "新增：设置里「增强」分区，iCloud 同步与缓存管理放在一起",
      "新增：一键清理视频缓存，显示缓存个数与占用大小",
      "优化：清理后立即刷新占用，没缓存时按钮自动置灰",
    ],
  },
  {
    version: "1.0.59",
    date: "2026-11-05",
    items: [
      "修复：播放页不能下拉关闭",
      "优化：播放页恢复原来的样子（系统播放控件、界面干净）",
      "优化：缓存改成存本地文件，下次点开直接播本地，不联网",
    ],
  },
  {
    version: "1.0.58",
    date: "2026-11-05",
    items: [
      "新增：播放控件（拖进度、前后 10 秒、播/停，设置里有倍速与音轨）",
      "新增：视频可缓存到本机，下次打开直接播本地文件，断网也能看",
      "优化：缓存/下载/画中画收到控件栏上方一行，画面不再被角标遮住",
    ],
  },
  {
    version: "1.0.57",
    date: "2026-11-05",
    items: [
      "新增：视频页换成系统新一代播放器，画面自带手势",
      "新增：双击左右半屏前后 10 秒，横滑拖进度，右侧竖滑音量、左侧竖滑亮度，长按 2 倍速",
      "新增：视频页支持画中画",
      "优化：播放页不再有系统控件条挡画面，打开准备时间约 0.9 秒",
    ],
  },
  {
    version: "1.0.56",
    date: "2026-11-03",
    items: [
      "修复：打开后要等很久才出作品（Python 首次调用会丢输出，白跑一次 4–8 秒）",
      "修复：作品只加载到几十条就不再增加（每页 30 条时接口会卡住不回，超时后放弃）",
      "优化：每页改成 20 条并加上硬超时，翻页耗时降到 3–4 秒一页",
      "优化：作品总数改用免签资料接口（约 2 秒），不再拖慢首屏",
      "优化：首屏快照不再只存 90 条，换回自己的账号能直接看到全部",
    ],
  },
  {
    version: "1.0.55",
    date: "2026-11-03",
    items: [
      "修复：切换用户后，上一个用户的作品会混进新用户的列表",
      "修复：切换瞬间旧后台请求返回时可能把旧数据写进新列表",
    ],
  },
  {
    version: "1.0.54",
    date: "2026-11-03",
    items: [
      "修复：作品只加载到几十条就显示「接口没有更多」（旧缓存里的「已到底」标记被当真了）",
      "修复：后台翻页改成一页一次、间隔 2.5 秒，服务端提前收口时会重试三次才判定结束",
      "优化：数据明显不全时，下次打开会从头重新补齐，不再拿旧游标续拉",
    ],
  },
  {
    version: "1.0.53",
    date: "2026-11-03",
    items: [
      "修复：底部「差的 N 条可能是私密 / 图文」的推测文案（实测拉到底证明差的就是接口不给）",
      "优化：差额在 3 条以内（或 3% 以下）直接算已加载全部，不再为几条打扰",
    ],
  },
  {
    version: "1.0.52",
    date: "2026-11-03",
    items: [
      "新增：锁屏与控制中心会显示正在看的作品和作者，可以直接暂停/继续",
      "新增：短视频自动循环播放，与抖音 App 一致",
      "新增：缓冲时显示「缓冲中」，不再停在那一帧让人以为卡死",
      "优化：来电或闹钟打断结束后自动接着播",
    ],
  },
  {
    version: "1.0.51",
    date: "2026-11-02",
    items: [
      "新增：iCloud 同步——已保存的用户与观看历史自动跨设备同步",
      "新增：设置页可以看同步状态、手动立即同步、随时关闭",
      "优化：同步采用双向合并（两边都保留），不会用这台设备覆盖另一台",
      "优化：去掉设置里的诊断页（平时用不上，占地方）",
    ],
  },
  {
    version: "1.0.50",
    date: "2026-11-02",
    items: [
      "修复：顶部会冒出「分页只走签名通道」这类技术文案，现在分页失败完全不打扰你",
      "修复：作品停在 30 条不再往下出——分页失败会自己隔几秒重试，不再一次就放弃",
      "优化：打开 App 立刻显示上次的作品，不再每次都白等 Python 启动",
      "优化：同一个账号刷新时不再清空列表再重画",
    ],
  },
  {
    version: "1.0.49",
    date: "2026-11-02",
    items: [
      "优化：后台补页时一次连拉 2 页，作品多的账号补全快四分之一",
      "优化：翻页结果按作品 ID 去重，重复内容不会进列表",
      "修复：分页中途某页失败时，已拉到的页不再被整体丢弃",
      "优化：删掉底部永不出现的「分页失败」提示分支",
      "优化：打开首页时不再先闪一下「暂无作品」",
    ],
  },
  {
    version: "1.0.48",
    date: "2026-11-02",
    items: [
      "优化：后台补页时每 3 页才刷新一次列表，作品多时滑动更稳",
      "优化：播放地址探活结果缓存 10 分钟，重复点开不再每次多等一个往返",
      "优化：签名用的设备画像固定（之前每页随机换机，容易被风控盯上）",
      "优化：切回旧账号时若快照里昵称/头像是空的，自动回退到已保存资料",
    ],
  },
  {
    version: "1.0.47",
    date: "2026-11-02",
    items: [
      "修复：只拿到第一页就提示「已显示 30 / 共 155，差的都是私密作品」——分页请求失败被误判成已到末页",
      "优化：翻页只走签名通道（分享页只支持首页），失败保留「加载更多」并自动重试一次",
    ],
  },
  {
    version: "1.0.46",
    date: "2026-11-02",
    items: [
      "修复：昵称/头像偶发丢失（已保存用户变「未命名」、标题变「抖音作品」、切换面板显示 sec_uid）",
      "修复：底部一直挂着「加载更多」——现在点一次就会自动补到完，服务端给空页时也会正确结束",
      "优化：冷启动先显示已保存的昵称/头像，不再先闪一下「抖音作品」",
    ],
  },
  {
    version: "1.0.45",
    date: "2026-11-01",
    items: [
      "新增：设置页「当前用户」里的抖音号可点击复制（有「已复制」提示）",
      "优化：Cookie 状态行不再显示被截断的昵称",
    ],
  },
  {
    version: "1.0.44",
    date: "2026-11-01",
    items: [
      "修复：已登录时仍提示「重新登录后即可看到」（实际差的可能是作者的私密作品或图文笔记，登录也看不到）",
      "优化：底部只如实说明差几条及可能原因，不再给没用的「重新登录」按钮",
    ],
  },
  {
    version: "1.0.43",
    date: "2026-11-01",
    items: [
      "优化：切换账号时首屏更快（不再同步续拉多余页，剩余作品交给后台补）",
      "优化：切回看过的账号时立即显示上次列表（30 分钟内），不再重新等",
    ],
  },
  {
    version: "1.0.42",
    date: "2026-11-01",
    items: [
      "修复：作品已经全部显示时，底部仍提示「仅显示最近 N 条」",
      "优化：底部只在实际缺作品时提示；去掉了没用的「看全部」按钮",
    ],
  },
  {
    version: "1.0.41",
    date: "2026-11-01",
    items: [
      "修复：登录着却只显示最近 15 条（后台续拉把签名请求队列堵满，首屏请求排队超时后降级到了分享页）",
      "优化：后台续拉降频，切到其他页面立即暂停，且永远给前台请求让路",
      "优化：请求超时后暂停签名通道 90 秒，避免连续刷新把队列越堆越多",
      "修复：底部提示区分「没登录」与「签名通道这次没成功」",
    ],
  },
  {
    version: "1.0.40",
    date: "2026-11-01",
    items: [
      "新增：切换用户后首屏先上屏，剩下的作品在后台逐页自动补齐（底部显示进度，不卡界面）",
      "新增：启动 App 时若上次没翻完，会自动继续补齐",
      "优化：底部文案区分「后台加载中」与「手动加载更多」",
    ],
  },
  {
    version: "1.0.39",
    date: "2026-11-01",
    items: [
      "修复：诊断里作品数量看着像没拉全——现在写明「首屏 X 条 / 共 Y 条，是否还有更多」，并新增「拉取全部作品」逐页拉完再对比总数",
    ],
  },
  {
    version: "1.0.38",
    date: "2026-11-01",
    items: [
      "新增：诊断页（登录态 / 签名器 / 作品列表 / 播放直链 四项分层自检），设置页与加载失败提示里都能进",
      "修复：历史记录里的旧视频点开黑屏——播放前自动检测直链，过期就重新获取",
      "优化：网页端签名（a_bogus）与浏览器逐字节一致（官方 4 条基准全过）",
    ],
  },
  {
    version: "1.0.37",
    date: "2026-10-17",
    items: [
      "修复：切换账号后短暂显示上一个账号的作品和昵称",
      "修复：一次请求超时会让作品只剩 15 条，且 5 分钟内不恢复",
      "修复：滑到最后一页会突然只剩 15 条",
      "修复：分页失败被误报成「作品仅自己可见」",
      "修复：在首页再点一次 Home 会整轮重新加载",
      "修复：登录后首页不自动刷新",
      "修复：反复打开登录页会占用内存",
      "优化：首屏请求超时收紧，加载更快",
    ],
  },
  {
    version: "1.0.36",
    date: "2026-10-17",
    items: [
      "修复：置顶作品不显示",
      "新增：置顶作品卡片显示「置顶」角标",
    ],
  },
  {
    version: "1.0.35",
    date: "2026-10-17",
    items: [
      "修复：置顶作品被排到列表末尾",
      "修复：连续刷新会导致列表变少",
      "修复：列表偶发顺序颠倒（最旧在前）",
    ],
  },
  {
    version: "1.0.34",
    date: "2026-10-17",
    items: [
      "修复：登录后「运行脚本」入口仍显示登录前的旧列表",
      "优化：列表排序改为置顶优先",
    ],
  },
  {
    version: "1.0.33",
    date: "2026-10-17",
    items: [
      "新增：从设置页登录后切回首页，列表自动刷新",
      "优化：再点一次 Home 只在有下一页时补拉",
    ],
  },
  {
    version: "1.0.32",
    date: "2026-10-17",
    items: [
      "新增：设置页「获取 Cookie」，一键登录抖音并自动保存",
      "修复：登录态失效时仍显示「Cookie 有效」",
      "修复：作品显示不全（未公开作品拿不到）",
      "优化：作品页显示「已显示 4 / 共 7 条」并给出重新登录入口",
    ],
  },
  {
    version: "1.0.31",
    date: "2026-10-17",
    items: [
      "修复小号作品显示不全（如 8 条只显示 4 条）：首页条目 < 20 时自动续拉最多 2 页",
      "自动跨页按 aweme_id 去重，合并后重新按发布时间降序排",
    ],
  },
  {
    version: "1.0.30",
    date: "2026-10-17",
    items: [
      "修复：作品只显示最早的几条，刷新也拉不到最新",
      "优化：列表按发布时间展示",
    ],
  },
  {
    version: "1.0.29",
    date: "2026-10-14",
    items: [
      "修复：作品列表不完整、不能翻页",
      "新增：登录后可完整加载全部作品，下滑继续加载",
    ],
  },
  {
    version: "1.0.28",
    date: "2026-10-14",
    items: [
      "修正作品页底部文案：不再谎报「已加载全部作品」（现在只有第一页 15 条）",
      "底部改为：仅显示最近 N 条 + 原因说明 + 「重试」与「看全部」（跳浏览器）",
      "定位进度：用你仓库的签名器（X-Argus/X-Gorgon/X-Ladon/X-Khronos/X-SS-STUB 全带）实测作品接口仍返空 → 不是算法问题，是抖音对匿名读取的门禁",
    ],
  },
  {
    version: "1.0.27",
    date: "2026-10-14",
    items: [
      "作品页提速：分享页 WebView 改为跨页复用，不再每次重建（之前每次白等 2-3 秒）",
      "闲置 45 秒自动释放引用，不会常驻占内存",
      "网页端签名通道升级为现行算法（补 a_bogus，纯本地计算，新增 abogus.ts）",
      "签名通道若被拦（空响应/blocked）会自动标记 10 分钟不再尝试，避免每次白等",
      "实测：网页接口现在返空（抖音额外校验 msToken 等浏览器态）→ 主通道仍是分享页渲染",
      "分享页支持下滑尝试多取作品（能多拿就多拿）",
    ],
  },
  {
    version: "1.0.26",
    date: "2026-10-14",
    items: [
      "修复作品页打不开（HTTP 403）：平台改了网页端 Argus 签名算法，旧签名已失效",
      "新增免签名通道：用 WebView 渲染移动分享页，从页面里直接取作品列表（不再依赖 uifid/签名）",
      "播放地址不在分享页里 → 改成点开时用移动端 detail 接口补（那条通道免签且已验证可用）",
      "旧的网页签名通道保留为后备，并加了 9 秒硬超时（之前会卡住不返回）",
      "实测：签名通道下请求会被服务端拖住；移动端 post 接口目前一律返空列表（IP 级风控）",
    ],
  },
  {
    version: "1.0.25",
    date: "2026-10-12",
    items: [
      "顶栏顺序调整（首页 Tab）：历史 → 刷新 → 设置 → 头像",
      "「刷新」由文字按钮改为图标按钮（arrow.clockwise），与左右入口统一",
    ],
  },
  {
    version: "1.0.24",
    date: "2026-10-12",
    items: [
      "首页 Tab 直接显示作品页，不再套一层菜单",
      "历史 / 设置 移到作品页顶栏（首页环境才显示这两个入口，图标按钮）",
      "首页不再多包一层 NavigationStack（作品页自带，避免嵌套）",
    ],
  },
  {
    version: "1.0.23",
    date: "2026-10-12",
    items: [
      "新增 App 首页 Home Tab（home_screen_default_ui.tsx）：在设置里打开 Show Home Tab 后出现",
      "首页做成「导航入口页」：作品 / 历史 / 设置 三个入口，功能一样不少",
      "代码拆成 shared.tsx（无副作用，两边共用）+ index.tsx（纯入口）",
      "首页 Tab 里不再显示「关闭」按钮（那里不存在退出 App 的概念）",
    ],
  },
  {
    version: "1.0.22",
    date: "2026-10-12",
    items: [
      "更新弹窗重新设计（参考你自己的 115获取Cookie / FileStore）",
      "改为固定高度的底部小卡片（不再撑满整屏）+ 拖拽指示条",
      "标题/正文用原生字号与行距，按钮改成系统的 emphasized 样式",
      "首次使用与版本更新文案分开：「首次使用」多一段用途说明、首次使用才给「开始使用」；版本更新弹窗无按钮，下滑关闭",
    ],
  },
  {
    version: "1.0.21",
    date: "2026-10-12",
    items: [
      "下载提速：去掉两个「白跑的往返」",
      "① 不再单独发 HEAD 探大小 —— 直接复用选档探测时已经拿到的文件总大小",
      "② 探测取到的那 128KB 文件头直接当第一块，不再丢掉重下",
      "详情加 60 秒缓存：反复导出同一作品不再重新请求（更快、也更少触发风控）",
      "画质探测次数减少：ratio 只试目标值 + 1080 保底（服务端会自动下调）",
      "下载本身不变：仍是官方 CDN 直连 + 4MB 分块（失败自动重试 3 次）",
    ],
  },
  {
    version: "1.0.20",
    date: "2026-10-12",
    items: [
      "作品 / 历史卡片改为固定尺寸：标题长短（1 行 / 2 行）不再把卡片撑成不同高",
      "标题区固定高 + 左上对齐，所以每张卡的首行标题都在同一条线上",
      "标题仍最多显示 2 行，超出省略；网格现在行内、行间都整齐对齐",
    ],
  },
  {
    version: "1.0.19",
    date: "2026-10-12",
    items: [
      "播放页去掉关闭按钮（它是 sheet，下滑即可关闭）",
      "下载按钮移到右下角、AVKit 进度条上方（底部那一行是系统的全屏/PiP，所以往上让开）",
      "下载按钮改成 AVKit 同款样式：裸白色字形，不再用毛玻璃圆底（原来看起来格格不入）",
      "位置偏移集中在 PLAYER_DOWNLOAD_TRAILING/BOTTOM_INSET 两个常量，好微调",
    ],
  },
  {
    version: "1.0.18",
    date: "2026-10-12",
    items: [
      "播放页按钮排进 AVKit 同一条控件栏：下载在「音量」右边，关闭在「投屏」左边",
      "按钮全部改用原生做法：系统毛玻璃底 + 语义色 label（跟随系统深/浅色，不再手写颜色）",
      "按钮尺寸改为 iOS 标准 44×44；下载图标改用 arrow.down.circle",
      "图文页码徽标也改成毛玻璃 + 语义色，不再用黑底 58% 透明",
      "对齐偏移集中为 PLAYER_BAR_LEADING/TRAILING_INSET 三个常量，好微调",
    ],
  },
  {
    version: "1.0.17",
    date: "2026-10-12",
    items: [
      "播放页按钮位置调整：关闭 + 下载收成左上角一列",
      "原先把「下载」放在右上，正好压在 AVKit 自己的按钮（画中画/全屏）上，看着像一堆按钮叠着",
      "AVKit 控件集中在右上与底部，现在与我们的按钮完全错开",
    ],
  },
  {
    version: "1.0.16",
    date: "2026-10-12",
    items: [
      "播放页重做：控件只占顶部一条，不再用全屏浮层盖住播放器（原生控件栏现在能正常响应触摸）",
      "关闭按钮在任何状态都在（加载中、播放失败也能退）",
      "悬浮按钮改用系统毛玻璃（以前黑底半透压在视频上看不清）",
      "收起/退出时暂停播放：不会再后台一直响",
      "图文作品与视频作品的控件位置统一；图文下载仍在每页底部（带页码，导出不错图）",
    ],
  },
  {
    version: "1.0.15",
    date: "2026-10-12",
    items: [
      "流畅度全面优化（代码审查后逐项修）",
      "作品网格改为懒加载：以前会把成百张卡片一次性全部建出来，现在只建可见区域",
      "切标签页不再重建其他页面（页面级 memo + 回调稳定化）",
      "消除 render 期的磁盘/Storage 读取（切换用户面板、作品页缓存判断）",
      "历史页卡片日期不再每帧重新格式化",
    ],
  },
  {
    version: "1.0.14",
    date: "2026-10-12",
    items: [
      "作品页不再每次进入/返回就重新加载：切标签页、看完作品返回都保持原样",
      "只有两种情况会自动重载：切换用户（点头像或在设置页切换）",
      "需要更新时点右上角「刷新」按钮即可",
      "列表缓存到内存，首次进入（无缓存）仍会自动加载",
    ],
  },
  {
    version: "1.0.13",
    date: "2026-10-12",
    items: [
      "画质校准到 2K：上限设为 1440p，不再追 4K/8K（那是平台硬门禁，已在 1.0.12 里查清并记录）",
      "解除上一版的 1080p 下限：作品本身只有 720p 时就下 720p，不再拦截（这种情况很少，因为现在最低都 1080）",
      "优先级不变：能拿 1440 就给 1440，其次 1080",
    ],
  },
  {
    version: "1.0.12",
    date: "2026-10-12",
    items: [
      "画质优先级明确：有 2K(1440p) 就下 2K，其次 1080p",
      "新增画质下限（默认 1080p）：平台只给 720p 的作品不再静默下载，而是直接告知原因并取消（低于 1080 等于没进步）",
      "因低于下限取消时，不会回退到更低清地址",
    ],
  },
  {
    version: "1.0.11",
    date: "2026-10-12",
    items: [
      "观看也保证最高画质：作品最高档是自研编码时，播放改用 play 接口取同分辨率正码（不再只给 720p）",
      "拿不到最高档时诊断会写明原因（例：最高 1080p 档为抖音自研编码，Apple 设备无法使用）",
      "实测确认：2K/1440p 本身就是标准编码 hvc1，脚本会直接选它（1440×2560 / 2560×1440 已验证）",
    ],
  },
  {
    version: "1.0.10",
    date: "2026-10-12",
    items: [
      "画质恢复：最高档是抖音自研编码（bvc2）时不再只能降到 720p",
      "改用 play 接口的 ratio 参数取回同分辨率的【标准编码】版本（实测 1080×1920 H.264，可存相册可播放）",
      "bit_rate[] 里的自研编码档已彻底剔除，不再参与选档，也不再刷一堆「跳过」提示",
      "诊断信息只留一行画质结论（例：画质 1080×1920 avc1）",
    ],
  },
  {
    version: "1.0.9",
    date: "2026-10-12",
    items: [
      "修复：下载完成后「Photos 保存失败」—— 真因是选到了抖音自研编码档位（fourcc=bvc2），iOS 既不能解码也不能存相册",
      "现在下载前会读文件头的视频编码，自动跳过 bvc2 这类系统不支持的档位，改用能存能放的最高画质档（H.264/HEVC）",
      "观看路径也一并修好：只用标准编码档，避免自研编码造成黑屏/播放失败",
      "诊断信息会写明跳过了哪个档位及其编码（例：跳过 1080p：bvc2 是抖音自研编码，iOS 不能存相册/播放）",
    ],
  },
  {
    version: "1.0.8",
    date: "2026-10-12",
    items: [
      "修复：点下载偶发失败 —— 推荐流里混进了【直播间卡片】（aweme_type 101），它没有播放地址、详情必被平台过滤，点它必然失败",
      "这类条目现在直接从列表剔除（既放不了也下不了，留着只会误导）",
      "真遇到受限作品时提示更明确：「该作品已被平台限制（core_dep）」，不再是一句模糊的失败",
      "下载更稳：分块 512KB → 4MB，单块失败自动重试 3 次（不再一抖动就整包重下），并去掉大文件的双倍内存占用",
    ],
  },
  {
    version: "1.0.7",
    date: "2026-10-12",
    items: [
      "修复：竖屏作品仍被降到 576x1024 —— 改为按【短边】取最高画质档",
      "两个坑：① 按字段名选会选到低清兼容档；② 拿 height 比 1080 在竖屏下会把 540p 当上限",
      "观看与下载现在共用同一条选档逻辑，都取最高可用画质",
    ],
  },
  {
    version: "1.0.6",
    date: "2026-10-12",
    items: [
      "修复：下载画质被降到 576p —— 改为按清晰度选档，优先 1080p",
      "原因：移动端详情接口的 play_addr_h264 是 576p 兼容档，真正的 1080p 在 bit_rate[] 里",
      "现在会自动选 1920x1080 那一档；想要更高可改 PREFERRED_VIDEO_HEIGHT",
    ],
  },
  {
    version: "1.0.5",
    date: "2026-10-12",
    items: [
      "作品详情 / 去水印：优先走移动端接口，免 Cookie、免 uifid、免签名，直接拿无水印直链",
      "用户信息：优先走免签接口，shortId / 获赞 / IP 地区自动补全",
      "作品列表：新增移动端免签通道，被限流或返回空时自动回退原有网页端签名通道",
      "修正：移动端接口的 iid 必须用真实 install_id（用 device_id 顶替会返回空列表）",
    ],
  },
]

function UpdateNotesView({ notes, isFirstRun, onClose }: {
  notes: { version: string; date: string; items: string[] }
  isFirstRun: boolean
  onClose: () => void
}) {
  return (
    // 样式参考用户自己的「115获取Cookie」更新弹窗：
    //   固定高度（presentationDetents）+ 拖拽指示条 + 左对齐 + 行距 + 原生 emphasized 按钮
    <VStack
      alignment="leading"
      spacing={16}
      padding={22}
      presentationDetents={[isFirstRun ? 380 : 300]}
      presentationDragIndicator="visible"
    >
      <VStack alignment="leading" spacing={4}>
        <Text font={20} fontWeight="bold">
          {isFirstRun ? "首次使用" : "本次更新"} · v{notes.version}
        </Text>
        <Text font={13} foregroundStyle="secondaryLabel">{notes.date}</Text>
      </VStack>
      {isFirstRun ? (
        <Text font={15} lineSpacing={4} foregroundStyle="secondaryLabel">
          查看作品与收藏；解析无水印视频、图文与动图，保存到相册或分享给朋友。
        </Text>
      ) : null}
      <VStack alignment="leading" spacing={10}>
        {notes.items.map((t, i) => (
          <Text key={i} font={14} lineSpacing={4}>{"• " + t}</Text>
        ))}
      </VStack>
      {/* 版本更新弹窗一律不放按钮（用户 2026-10-30 定稿，所有脚本适用），下滑关闭；只有首次使用才给「开始使用」 */}
      {isFirstRun ? (
        <Button
          title="开始使用"
          systemImage="arrow.right.circle.fill"
          buttonStyle="borderedProminent"
          action={onClose}
        />
      ) : null}
    </VStack>
  )
}

export function App() {
  const dismiss = Navigation.useDismiss()
  const [tabIndex, setTabIndex] = useState(0)
  // 新版本首次打开：展示本次更新内容
  const [updateNotes, setUpdateNotes] = useState<typeof UPDATE_NOTES[number] | null>(() => {
    try {
      if (Storage.get<string>(KEY_SEEN_VERSION) === SCRIPT_VERSION) return null
      return UPDATE_NOTES[0] || null
    } catch { return null }
  })
  // 从没看过弹窗（Storage 里没这个 key）→ 当作「首次使用」，文案与按钮不同
  const [isFirstRun] = useState(() => {
    try { return !Storage.contains(KEY_SEEN_VERSION) } catch { return false }
  })

  function closeUpdateNotes() {
    try { Storage.set(KEY_SEEN_VERSION, SCRIPT_VERSION) } catch {}
    setUpdateNotes(null)
  }

  // 页面元素**只建一次**：不依赖 active 状态 → 切 Tab 时三个元素引用都不变，
  // SwiftUI 只做原生 Tab 切换，不会重建任何页面树；激活逻辑走激活总线（useActivation）。
  const dismissApp = useCallback(() => { dismiss() }, [dismiss])
  const handleTabIndexChanged = useCallback((index: number) => {
    publishActiveTab(index)
    setTabIndex(index)
  }, [])
  const homePage = useMemo(() => <HomeView dismissApp={dismissApp} tab={0} />, [dismissApp])
  const favPage = useMemo(() => <FavoritesView dismissApp={dismissApp} tab={1} />, [dismissApp])
  const settingsPage = useMemo(() => <SettingsView tab={2} />, [])

  return (
    <TabView
      tabIndex={tabIndex}
      onTabIndexChanged={handleTabIndexChanged}
      sheet={updateNotes ? {
        isPresented: true,
        onChanged: (presented: boolean) => { if (!presented) closeUpdateNotes() },
        content: <UpdateNotesView notes={updateNotes} isFirstRun={isFirstRun} onClose={closeUpdateNotes} />,
      } : undefined}
    >
      <Tab title="作品" systemImage="rectangle.grid.2x2" value={0}>
        {homePage}
      </Tab>
      <Tab title="收藏" systemImage="heart" value={1}>
        {favPage}
      </Tab>
      <Tab title="设置" systemImage="gear" value={2}>
        {settingsPage}
      </Tab>
    </TabView>
  )
}

