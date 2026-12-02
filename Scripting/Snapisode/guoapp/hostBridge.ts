import * as crypto from "node:crypto"
import * as zlib from "node:zlib"
import { Buffer } from "node:buffer"
import { AbortController, Headers, type RequestInit, fetch } from "scripting"
import { clearCfSession, getCfSession, isCloudflareChallenge, solveCloudflareChallenge } from "./cfSession"
import { ecdhP256, ecdhP256KeyPair } from "./p256"
import { assertModuleAllowedUrl, sanitizeFolderName, validateExternalHttpUrl } from "./security"
import type { MediaResult, ModuleManifest } from "./types"

const DEFAULT_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
const MAX_FETCH_LIMIT = 20 * 1024 * 1024
const DEFAULT_FETCH_LIMIT = 4 * 1024 * 1024
const MAX_CACHE_ENTRIES = 512
const MAX_CACHE_VALUE_BYTES = 1024 * 1024

interface CacheEntry {
  value: string
  expiresAt: number // 0 = never expires
}

export interface HostBridgeOptions {
  manifest: ModuleManifest
  onLog?: (level: "info" | "warn" | "error", source: string, message: string) => void
}

type CryptoBuffer = Uint8Array<ArrayBuffer>

function toBuf(u8: Uint8Array): CryptoBuffer {
  return Buffer.from(u8.buffer as ArrayBuffer, u8.byteOffset, u8.byteLength) as unknown as CryptoBuffer
}

function bytesOf(input: unknown): Uint8Array {
  if (input == null) return new Uint8Array(0)
  if (input instanceof Uint8Array) return new Uint8Array(input)
  if (input instanceof ArrayBuffer) return new Uint8Array(input)
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(new Uint8Array(input.buffer as ArrayBuffer, input.byteOffset, input.byteLength))
  }
  if (typeof input === "string") {
    return new Uint8Array(Buffer.from(input, "utf8"))
  }
  if (Array.isArray(input)) {
    return Uint8Array.from(input.map((n) => Number(n) & 0xff))
  }
  return new Uint8Array(Buffer.from(String(input), "utf8"))
}

function toBase64(input: unknown): string {
  return Buffer.from(bytesOf(input)).toString("base64")
}

function fromBase64(text: string): Uint8Array {
  const clean = text.trim()
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) && !/^[A-Za-z0-9\-_]*={0,2}$/.test(clean)) {
    throw new Error("Base64 内容无效")
  }
  const normalized = clean.replace(/-/g, "+").replace(/_/g, "/")
  return new Uint8Array(Buffer.from(normalized, "base64"))
}

function hkdfSha256Sync(
  secret: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array,
  length: number
): Uint8Array {
  if (length <= 0 || length > 1024) {
    throw new Error("HKDF 派生长度无效")
  }
  const actualSalt = salt.length > 0 ? toBuf(salt) : toBuf(new Uint8Array(32))
  const prk = toBuf(new Uint8Array(crypto.createHmac("sha256", actualSalt).update(toBuf(secret)).digest()))
  const blocks: Uint8Array[] = []
  let prev: CryptoBuffer = toBuf(new Uint8Array(0))
  let total = 0
  let counter = 1
  while (total < length) {
    const hmac = crypto.createHmac("sha256", prk)
    if (prev.length > 0) hmac.update(prev)
    if (info.length > 0) hmac.update(toBuf(info))
    hmac.update(toBuf(Uint8Array.of(counter)))
    const block = toBuf(new Uint8Array(hmac.digest()))
    blocks.push(new Uint8Array(block))
    prev = block
    total += block.length
    counter += 1
  }
  const out = new Uint8Array(length)
  let offset = 0
  for (const b of blocks) {
    const take = Math.min(b.length, length - offset)
    out.set(b.subarray(0, take), offset)
    offset += take
  }
  return out
}

function preserveIntegers(jsonText: string): string {
  // Replace JSON integers > Number.MAX_SAFE_INTEGER (16+ digits) outside string literals with quoted strings
  let out = ""
  let inString = false
  let escaped = false
  let i = 0
  while (i < jsonText.length) {
    const ch = jsonText[i]
    if (inString) {
      out += ch
      if (escaped) {
        escaped = false
      } else if (ch === "\\") {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      i++
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      i++
      continue
    }
    if ((ch === "-" || (ch >= "0" && ch <= "9")) && (i === 0 || /[\s,:\[]/.test(jsonText[i - 1]))) {
      const m = jsonText.slice(i).match(/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/)
      if (m) {
        const numStr = m[0]
        if (!numStr.includes(".") && !numStr.includes("e") && !numStr.includes("E")) {
          const digits = numStr.startsWith("-") ? numStr.slice(1) : numStr
          if (digits.length >= 16) {
            const val = BigInt(numStr)
            if (val > BigInt(Number.MAX_SAFE_INTEGER) || val < BigInt(Number.MIN_SAFE_INTEGER)) {
              out += `"${numStr}"`
              i += numStr.length
              continue
            }
          }
        }
        out += numStr
        i += numStr.length
        continue
      }
    }
    out += ch
    i++
  }
  return out
}

interface HtmlNode {
  tag?: string
  attrs?: Record<string, string>
  text?: string
  children?: HtmlNode[]
}

const VOID_HTML_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input",
  "link", "meta", "param", "source", "track", "wbr",
])

function decodeHtmlEntities(text: string): string {
  if (!text || !text.includes("&")) return text
  const named: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: "\u00a0",
  }
  return text.replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (entity, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X"
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10)
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity
    }
    return Object.prototype.hasOwnProperty.call(named, body) ? named[body] : entity
  })
}

function parseHtmlTree(html: string): HtmlNode {
  const root: HtmlNode = { tag: "document", children: [] }
  const stack: HtmlNode[] = [root]
  const tokenRegex =
    /<!--[\s\S]*?-->|<\/([a-zA-Z0-9:-]+)\s*>|<([a-zA-Z0-9:-]+)((?:\s+[^<>]*?)?)\s*(\/?)>|([^<]+)/g
  const attrRegex = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g

  let match: RegExpExecArray | null
  while ((match = tokenRegex.exec(html)) !== null) {
    if (match[1]) {
      const closeTag = match[1].toLowerCase()
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === closeTag) {
          stack.length = i
          break
        }
      }
    } else if (match[2]) {
      const tag = match[2].toLowerCase()
      const attrs: Record<string, string> = {}
      const rawAttrs = match[3] || ""
      if (rawAttrs.trim()) {
        attrRegex.lastIndex = 0
        let am: RegExpExecArray | null
        while ((am = attrRegex.exec(rawAttrs)) !== null) {
          if (am[1]) {
            attrs[am[1].toLowerCase()] = decodeHtmlEntities(am[2] ?? am[3] ?? am[4] ?? "")
          }
        }
      }
      const node: HtmlNode = { tag, attrs, children: [] }
      const parent = stack[stack.length - 1]
      if (!parent.children) parent.children = []
      parent.children.push(node)
      const selfClosing = match[4] === "/" || VOID_HTML_TAGS.has(tag)
      if (!selfClosing && (tag === "script" || tag === "style")) {
        // 原始文本标签内的 '<' '>' 不作为子标签解析，避免内联脚本比较符破坏 DOM 栈
        const closeRe = new RegExp(`</${tag}\\s*>`, "i")
        const rest = html.slice(tokenRegex.lastIndex)
        const endMatch = closeRe.exec(rest)
        if (endMatch) {
          const rawText = rest.slice(0, endMatch.index)
          if (rawText) node.children!.push({ text: rawText })
          tokenRegex.lastIndex += endMatch.index + endMatch[0].length
        } else {
          if (rest) node.children!.push({ text: rest })
          tokenRegex.lastIndex = html.length
        }
      } else if (!selfClosing) {
        stack.push(node)
      }
    } else if (match[5]) {
      const text = decodeHtmlEntities(match[5])
      if (text) {
        const parent = stack[stack.length - 1]
        if (!parent.children) parent.children = []
        parent.children.push({ text })
      }
    }
  }
  return root
}

function parseModuleUrl(raw: string) {
  const input = String(raw ?? "")
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(input)
  if (hasScheme) {
    let u: URL
    try {
      u = new URL(input)
    } catch {
      throw new Error("地址无效")
    }
    return {
      scheme: u.protocol.replace(/:$/, ""),
      host: u.host,
      hostname: u.hostname,
      port: u.port,
      path: u.pathname,
      query: u.search.startsWith("?") ? u.search.slice(1) : "",
      fragment: u.hash.startsWith("#") ? u.hash.slice(1) : "",
      userInfo: !!(u.username || u.password),
      href: u.href,
    }
  }
  if (input.startsWith("//")) {
    let u: URL
    try {
      u = new URL(`http:${input}`)
    } catch {
      throw new Error("地址无效")
    }
    return {
      scheme: "",
      host: u.host,
      hostname: u.hostname,
      port: u.port,
      path: u.pathname,
      query: u.search.startsWith("?") ? u.search.slice(1) : "",
      fragment: u.hash.startsWith("#") ? u.hash.slice(1) : "",
      userInfo: !!(u.username || u.password),
      href: `//${u.host}${u.pathname}${u.search}${u.hash}`,
    }
  }
  // 相对路径（如 /video1/.../index.m3u8?sign=...）：与 Go url.Parse 对齐，保留 scheme=""
  try {
    new URL(input, "http://rel.invalid/")
  } catch {
    throw new Error("地址无效")
  }
  const hashIdx = input.indexOf("#")
  const beforeHash = hashIdx >= 0 ? input.slice(0, hashIdx) : input
  const fragment = hashIdx >= 0 ? input.slice(hashIdx + 1) : ""
  const qIdx = beforeHash.indexOf("?")
  const path = qIdx >= 0 ? beforeHash.slice(0, qIdx) : beforeHash
  const query = qIdx >= 0 ? beforeHash.slice(qIdx + 1) : ""
  return {
    scheme: "",
    host: "",
    hostname: "",
    port: "",
    path,
    query,
    fragment,
    userInfo: false,
    href: input,
  }
}

function splitSetCookieLines(values: string[]): string[] {
  const out: string[] = []
  for (const raw of values) {
    const text = String(raw ?? "")
    if (!text.trim()) continue
    // 逗号后紧跟 name= 才视为下一条 Set-Cookie；Expires 的逗号后是 " 01 Dec ..."，不会被误拆
    const parts = text.split(/,(?=\s*[A-Za-z0-9!#$%&'*+.^_`|~-]+=)/)
    for (const part of parts) {
      const line = part.trim()
      if (line) out.push(line)
    }
  }
  return out
}

function headersToRecord(headers: Headers): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  headers.forEach((value, key) => {
    const k = key.toLowerCase()
    if (!out[k]) out[k] = []
    out[k].push(value)
  })
  // 模块按原样大小写读取 Set-Cookie；Headers 只按小写键聚合且会合并多值，这里补一份原始数组
  const raw: string[] = []
  const maybe = headers as unknown as { getSetCookie?: () => string[] }
  if (typeof maybe.getSetCookie === "function") {
    try {
      const list = maybe.getSetCookie()
      if (Array.isArray(list)) raw.push(...list.map((item) => String(item)))
    } catch {
      // 忽略：回退到已聚合的小写键
    }
  }
  if (raw.length === 0) raw.push(...(out["set-cookie"] || []))
  const lines = splitSetCookieLines(raw)
  if (lines.length > 0) out["Set-Cookie"] = lines
  return out
}

function m3u8DurationMs(playlist: string): number {
  let totalSec = 0
  for (const line of playlist.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed.startsWith("#EXTINF:")) {
      const val = parseFloat(trimmed.slice(8).split(",")[0])
      if (Number.isFinite(val) && val > 0) totalSec += val
    }
  }
  return Math.round(totalSec * 1000)
}

export class ModuleHostRuntime {
  private readonly manifest: ModuleManifest
  private readonly onLog?: HostBridgeOptions["onLog"]
  private readonly cache = new Map<string, CacheEntry>()
  private preferredSiteUrl = ""
  private mutexTail: Promise<void> = Promise.resolve()
  private inExclusive = false
  private nextTicket = 1

  constructor(options: HostBridgeOptions) {
    this.manifest = options.manifest
    this.onLog = options.onLog
    if (options.manifest.baseUrl) {
      this.preferredSiteUrl = options.manifest.baseUrl.replace(/\/+$/, "")
    }
  }

  private log(level: "info" | "warn" | "error", msg: string) {
    this.onLog?.(level, this.manifest.id, msg)
  }

  private async safeFetchHop(
    rawUrl: string,
    init: {
      method?: string
      headers?: Record<string, string>
      body?: Uint8Array | string | null
      timeoutMs?: number
      limit?: number
      followRedirects?: boolean
      requireModuleAllowlist?: boolean
      _cfRetried?: boolean
    }
  ): Promise<{ status: number; headers: Record<string, string[]>; body: Uint8Array; finalUrl: string; oversized: boolean }> {
    const limit = Math.min(Math.max(init.limit || DEFAULT_FETCH_LIMIT, 1024), MAX_FETCH_LIMIT)
    const timeoutMs = Math.min(Math.max(init.timeoutMs || 15000, 1000), 45000)

    const parsed = init.requireModuleAllowlist !== false
      ? assertModuleAllowedUrl(rawUrl, this.manifest.hosts)
      : validateExternalHttpUrl(rawUrl, false)

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    let redirectHops = 0
    let needCfSolve = false
    let cfTargetUrl = parsed.href
    try {
      const baseHeaders: Record<string, string> = {
        "User-Agent": DEFAULT_UA,
        ...(init.headers || {}),
      }
      const applyCfForHost = (hostname: string): Record<string, string> => {
        const hopHeaders: Record<string, string> = { ...baseHeaders }
        const cf = getCfSession(hostname)
        if (cf) {
          for (const k of Object.keys(hopHeaders)) {
            if (k.toLowerCase() === "user-agent") delete hopHeaders[k]
          }
          hopHeaders["User-Agent"] = cf.userAgent
          const existingCookieKey = Object.keys(hopHeaders).find((k) => k.toLowerCase() === "cookie")
          const existingCookie = existingCookieKey ? hopHeaders[existingCookieKey] : ""
          if (existingCookieKey && existingCookieKey !== "Cookie") delete hopHeaders[existingCookieKey]
          hopHeaders["Cookie"] = existingCookie ? `${existingCookie}; ${cf.cookie}` : cf.cookie
        }
        return hopHeaders
      }

      let currentUrl = parsed.href
      let currentHost = parsed.hostname
      let currentMethod = (init.method || (init.body != null ? "POST" : "GET")).toUpperCase()
      let currentBody: string | Buffer | undefined =
        init.body != null && currentMethod !== "GET" && currentMethod !== "HEAD"
          ? typeof init.body === "string"
            ? init.body
            : Buffer.from(init.body)
          : undefined

      let res: Awaited<ReturnType<typeof fetch>>
      for (;;) {
        const fetchInit: RequestInit = {
          method: currentMethod,
          headers: applyCfForHost(currentHost),
          timeout: Math.ceil(timeoutMs / 1000),
          signal: controller.signal,
          // Scripting 原生 handleRedirect 返回 nextReq 在 HTTP/2 301/302 跳转时会触发「网络连接已中断。」；
          // 改为返回 null 拦截自动跳转，手动逐跳校验 allowlist/SSRF 后再请求。
          handleRedirect: async () => null,
        }
        if (currentBody !== undefined) {
          fetchInit.body = currentBody
        }
        res = await fetch(currentUrl, fetchInit)
        const loc = res.headers.get("location")
        if (res.status >= 300 && res.status < 400 && loc) {
          if (!init.followRedirects) {
            throw new Error(`${this.manifest.name} 接口重定向异常`)
          }
          redirectHops += 1
          if (redirectHops > 5) {
            throw new Error(`${this.manifest.name} 重定向次数过多`)
          }
          let nextParsed: URL
          try {
            const nextHref = new URL(loc, currentUrl).href
            nextParsed =
              init.requireModuleAllowlist !== false
                ? assertModuleAllowedUrl(nextHref, this.manifest.hosts)
                : validateExternalHttpUrl(nextHref, false)
          } catch (err) {
            if (err instanceof Error && err.message.includes("模块清单未声明")) throw err
            if (err instanceof Error && err.message.includes("禁止访问")) throw err
            throw new Error(`${this.manifest.name} 重定向地址无效`)
          }
          if (res.status === 301 || res.status === 302 || res.status === 303) {
            if (currentMethod !== "GET" && currentMethod !== "HEAD") {
              currentMethod = "GET"
              currentBody = undefined
            }
          }
          currentUrl = nextParsed.href
          currentHost = nextParsed.hostname
          continue
        }
        break
      }
      const status = res.status
      const buf = new Uint8Array(await res.arrayBuffer())
      const finalUrl = res.url || currentUrl
      const preview = status >= 400 ? Buffer.from(buf.subarray(0, 8192)).toString("utf8") : ""
      if (!init._cfRetried && isCloudflareChallenge(status, res.headers, preview)) {
        cfTargetUrl = currentUrl
        clearCfSession(currentHost)
        clearCfSession(parsed.hostname)
        needCfSolve = true
      } else {
        if (status >= 200 && status < 300) {
          try {
            const finalParsed = new URL(finalUrl)
            this.preferredSiteUrl = `${finalParsed.protocol}//${finalParsed.host}`
          } catch {
            this.preferredSiteUrl = `${parsed.protocol}//${parsed.host}`
          }
        }
        return {
          status,
          headers: headersToRecord(res.headers),
          body: buf.length > limit ? buf.subarray(0, limit) : buf,
          finalUrl,
          oversized: buf.length > limit,
        }
      }
    } finally {
      clearTimeout(timer)
    }

    if (needCfSolve) {
      const solved = await solveCloudflareChallenge(cfTargetUrl, this.manifest.name)
      if (solved) {
        return await this.safeFetchHop(rawUrl, { ...init, _cfRetried: true })
      }
      throw new Error(`${this.manifest.name} 需要完成安全验证后才能访问，请重试并在验证页通过人机校验`)
    }
    throw new Error(`${this.manifest.name} 请求失败`)
  }

  createHostObject() {
    const id = this.manifest.id
    const self = this

    return {
      source: id,
      dramaId(sourceId: string): string {
        return `${id}:${String(sourceId ?? "")}`
      },
      chapterId(sourceId: string, key: string): string {
        return `${id}:${String(sourceId ?? "")}:${String(key ?? "")}`
      },
      retries: () => 2,
      maxPages: () => 20,
      preferredSite: () => self.preferredSiteUrl,
      catalogContext: () => ({ more: false, background: false }),
      isKnown: () => false,
      reportProgress: () => {},

      async reserve(req: { url: string; lane?: string; background?: boolean }): Promise<number> {
        assertModuleAllowedUrl(req.url, self.manifest.hosts)
        return self.nextTicket++
      },

      async sleep(ms: number): Promise<void> {
        const bounded = Math.min(Math.max(Number(ms) || 0, 0), 60000)
        await new Promise<void>((resolve) => setTimeout(() => resolve(), bounded))
      },

      async fetch(req: {
        method?: string
        url: string
        headers?: Record<string, string>
        body?: unknown
        binary?: boolean
        timeoutMs?: number
        limit?: number
        followRedirects?: boolean
        anyStatus?: boolean
        acceptStatus?: number[]
      }) {
        const bodyBytes = req.body != null ? bytesOf(req.body) : null
        const res = await self.safeFetchHop(req.url, {
          method: req.method,
          headers: req.headers,
          body: bodyBytes,
          timeoutMs: req.timeoutMs,
          limit: req.limit,
          followRedirects: req.followRedirects,
          requireModuleAllowlist: true,
        })
        const textBody = Buffer.from(res.body).toString("utf8")
        const accepted =
          req.anyStatus ||
          (res.status >= 200 && res.status < 300) ||
          (Array.isArray(req.acceptStatus) && req.acceptStatus.includes(res.status))
        if (!accepted) {
          const err = new Error(`${self.manifest.name} 请求失败 (HTTP ${res.status})`) as any
          err.status = res.status
          err.body = textBody
          err.blocked = res.status === 403 || res.status === 429
          err.backoff = res.status === 429 || res.status === 503
          err.oversized = res.oversized
          throw err
        }
        if (res.oversized) {
          const err = new Error(`${self.manifest.name} 返回的数据过大`) as any
          err.oversized = true
          throw err
        }
        return {
          status: res.status,
          headers: res.headers,
          body: req.binary ? res.body : textBody,
          blocked: false,
          oversized: false,
        }
      },

      async fetchText(req: {
        url: string
        referer?: string
        userAgent?: string
        cookie?: string
        noCache?: boolean
        body?: string
        mirrors?: string[]
      }) {
        const candidates = [req.url, ...(req.mirrors || [])]
        let lastErr: unknown = null
        for (const candidate of candidates) {
          try {
            assertModuleAllowedUrl(candidate, self.manifest.hosts)
            const headers: Record<string, string> = {}
            if (req.referer) headers["Referer"] = req.referer
            if (req.userAgent) headers["User-Agent"] = req.userAgent
            if (req.cookie) headers["Cookie"] = req.cookie
            if (req.noCache) headers["Cache-Control"] = "no-cache"
            if (req.body != null) headers["Content-Type"] = "application/json"

            const res = await self.safeFetchHop(candidate, {
              method: req.body != null ? "POST" : "GET",
              headers,
              body: req.body ?? null,
              followRedirects: true,
              requireModuleAllowlist: true,
            })
            const text = Buffer.from(res.body).toString("utf8")
            if (res.status < 200 || res.status >= 300) {
              const err = new Error(`${self.manifest.name} 请求失败 (HTTP ${res.status})`) as any
              err.status = res.status
              err.body = text
              err.blocked = res.status === 403 || res.status === 429
              throw err
            }
            return { body: text, url: res.finalUrl }
          } catch (err) {
            lastErr = err
          }
        }
        throw lastErr instanceof Error ? lastErr : new Error(`${self.manifest.name} 请求失败`)
      },

      async fetchPlaylist(req: {
        url: string
        referer?: string
        credentials?: { cookie?: string; origin?: string; referer?: string; userAgent?: string }
      }) {
        // 安全加固：对 fetchPlaylist 也强制校验协议、内网 SSRF 与来源白名单（如有声明）
        validateExternalHttpUrl(req.url, false)
        const headers: Record<string, string> = {}
        const ref = req.credentials?.referer || req.referer
        if (ref) headers["Referer"] = ref
        if (req.credentials?.origin) headers["Origin"] = req.credentials.origin
        if (req.credentials?.cookie) headers["Cookie"] = req.credentials.cookie
        if (req.credentials?.userAgent) headers["User-Agent"] = req.credentials.userAgent

        const res = await self.safeFetchHop(req.url, {
          method: "GET",
          headers,
          followRedirects: true,
          requireModuleAllowlist: false,
          limit: 4 * 1024 * 1024,
        })
        const text = Buffer.from(res.body).toString("utf8").replace(/^\ufeff/, "").trim()
        if (res.status !== 200 || !text.startsWith("#EXTM3U")) {
          throw new Error("站源未返回有效的 M3U8 播放列表")
        }
        return {
          playlist: text,
          url: res.finalUrl,
          durationMs: m3u8DurationMs(text),
        }
      },

      async prepareWebMedia(media: MediaResult): Promise<MediaResult> {
        validateExternalHttpUrl(media.url, false)
        return media
      },

      async finishMedia(media: MediaResult): Promise<MediaResult> {
        validateExternalHttpUrl(media.url, false)
        const parsed = new URL(media.url)
        if (parsed.pathname.toLowerCase().endsWith(".m3u8") && !media.playlist) {
          try {
            const headers: Record<string, string> = {}
            if (media.referer || media.credentials?.referer) {
              headers["Referer"] = media.credentials?.referer || media.referer || ""
            }
            if (media.credentials?.cookie) headers["Cookie"] = media.credentials.cookie
            if (media.credentials?.userAgent) headers["User-Agent"] = media.credentials.userAgent
            const res = await self.safeFetchHop(media.url, {
              method: "GET",
              headers,
              followRedirects: true,
              requireModuleAllowlist: false,
              limit: 4 * 1024 * 1024,
            })
            const text = Buffer.from(res.body).toString("utf8").replace(/^\ufeff/, "").trim()
            if (res.status === 200 && text.startsWith("#EXTM3U")) {
              return {
                ...media,
                url: res.finalUrl,
                playlist: text,
                durationMs: media.durationMs || m3u8DurationMs(text),
              }
            }
          } catch (err) {
            self.log("warn", `finishMedia 预取 M3U8 失败，回退直连播放: ${String(err)}`)
          }
        }
        return media
      },

      loadState(name: string): string {
        const safeName = sanitizeFolderName(name, "state")
        return Storage.get<string>(`guoapp.modstate.${id}.${safeName}`) ?? ""
      },

      saveState(name: string, value: string): void {
        const safeName = sanitizeFolderName(name, "state")
        if (!value) {
          Storage.remove(`guoapp.modstate.${id}.${safeName}`)
        } else {
          Storage.set(`guoapp.modstate.${id}.${safeName}`, String(value))
        }
      },

      cacheGet(key: string): string | null {
        const entry = self.cache.get(key)
        if (!entry) return null
        if (entry.expiresAt > 0 && Date.now() > entry.expiresAt) {
          self.cache.delete(key)
          return null
        }
        return entry.value
      },

      cacheSet(key: string, value: unknown, ttlMs = 0): void {
        if (value == null) {
          self.cache.delete(key)
          return
        }
        const text = String(value)
        if (Buffer.byteLength(text, "utf8") > MAX_CACHE_VALUE_BYTES) {
          throw new Error("缓存内容过大")
        }
        if (self.cache.size >= MAX_CACHE_ENTRIES) {
          const first = self.cache.keys().next().value
          if (first !== undefined) self.cache.delete(first)
        }
        self.cache.set(key, {
          value: text,
          expiresAt: ttlMs > 0 ? Date.now() + ttlMs : 0,
        })
      },

      async exclusive<T>(fn: () => T | Promise<T>): Promise<T> {
        if (typeof fn !== "function") throw new TypeError("exclusive 需要一个函数")
        if (self.inExclusive) throw new TypeError("exclusive 不可重入")
        let release!: () => void
        const prev = self.mutexTail
        self.mutexTail = new Promise<void>((r) => {
          release = r
        })
        await prev
        self.inExclusive = true
        try {
          return await fn()
        } finally {
          self.inExclusive = false
          release()
        }
      },

      log(message: string): void {
        self.log("info", String(message))
      },

      parseUrl: parseModuleUrl,
      resolveUrl(base: string, ref: string): string {
        return new URL(ref, base).href
      },
      parseHtml: parseHtmlTree,
      preserveIntegers,

      utf8Encode(text: string): Uint8Array {
        return new Uint8Array(Buffer.from(String(text), "utf8"))
      },
      utf8Decode(data: unknown): string {
        return Buffer.from(bytesOf(data)).toString("utf8")
      },
      hexEncode(data: unknown): string {
        return Buffer.from(bytesOf(data)).toString("hex")
      },
      hexDecode(text: string): Uint8Array {
        const clean = String(text).trim()
        if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
          throw new Error("十六进制内容无效")
        }
        return new Uint8Array(Buffer.from(clean, "hex"))
      },
      base64Encode: toBase64,
      base64Decode: fromBase64,
      md5(data: unknown): Uint8Array {
        return new Uint8Array(crypto.createHash("md5").update(toBuf(bytesOf(data))).digest())
      },
      sha256(data: unknown): Uint8Array {
        return new Uint8Array(crypto.createHash("sha256").update(toBuf(bytesOf(data))).digest())
      },
      sha512(data: unknown): Uint8Array {
        return new Uint8Array(crypto.createHash("sha512").update(toBuf(bytesOf(data))).digest())
      },
      randomBytes(size: number): Uint8Array {
        if (size < 0 || size > 1024) throw new Error("随机字节数无效")
        return new Uint8Array(crypto.randomBytes(size))
      },
      aesCbcEncrypt(key: unknown, iv: unknown, data: unknown): Uint8Array {
        const k = toBuf(bytesOf(key))
        const v = toBuf(bytesOf(iv))
        const d = toBuf(bytesOf(data))
        const alg = k.length === 16 ? "aes-128-cbc" : k.length === 24 ? "aes-192-cbc" : "aes-256-cbc"
        const cipher = crypto.createCipheriv(alg, k, v)
        cipher.setAutoPadding(false)
        return new Uint8Array(Buffer.concat([cipher.update(d), cipher.final()] as unknown as Uint8Array[]))
      },
      aesCbcDecrypt(key: unknown, iv: unknown, data: unknown): Uint8Array {
        const k = toBuf(bytesOf(key))
        const v = toBuf(bytesOf(iv))
        const d = toBuf(bytesOf(data))
        const alg = k.length === 16 ? "aes-128-cbc" : k.length === 24 ? "aes-192-cbc" : "aes-256-cbc"
        const decipher = crypto.createDecipheriv(alg, k, v)
        decipher.setAutoPadding(false)
        return new Uint8Array(Buffer.concat([decipher.update(d), decipher.final()] as unknown as Uint8Array[]))
      },
      aesGcmSeal(key: unknown, nonce: unknown, plain: unknown, aad?: unknown): Uint8Array {
        const k = toBuf(bytesOf(key))
        const n = toBuf(bytesOf(nonce))
        const p = toBuf(bytesOf(plain))
        const a = toBuf(bytesOf(aad))
        const alg = k.length === 16 ? "aes-128-gcm" : k.length === 24 ? "aes-192-gcm" : "aes-256-gcm"
        const cipher = crypto.createCipheriv(alg, k, n)
        if (a.length > 0) cipher.setAAD(a)
        const encrypted = Uint8Array.from(Buffer.concat([cipher.update(p), cipher.final()] as unknown as Uint8Array[]))
        const tag = Uint8Array.from(cipher.getAuthTag())
        const out = new Uint8Array(encrypted.length + tag.length)
        out.set(encrypted, 0)
        out.set(tag, encrypted.length)
        return out
      },
      aesGcmOpen(key: unknown, nonce: unknown, sealed: unknown, aad?: unknown): Uint8Array {
        const k = toBuf(bytesOf(key))
        const n = toBuf(bytesOf(nonce))
        const s = toBuf(bytesOf(sealed))
        const a = toBuf(bytesOf(aad))
        if (s.length < 16) throw new Error("AES-GCM 密文无效")
        const alg = k.length === 16 ? "aes-128-gcm" : k.length === 24 ? "aes-192-gcm" : "aes-256-gcm"
        const decipher = crypto.createDecipheriv(alg, k, n)
        if (a.length > 0) decipher.setAAD(a)
        decipher.setAuthTag(s.subarray(s.length - 16))
        try {
          return new Uint8Array(Buffer.concat([decipher.update(s.subarray(0, s.length - 16)), decipher.final()] as unknown as Uint8Array[]))
        } catch {
          throw new Error("AES-GCM 校验失败")
        }
      },
      ecdhP256KeyPair,
      ecdhP256(priv: unknown, pub: unknown): Uint8Array {
        return ecdhP256(bytesOf(priv), bytesOf(pub))
      },
      hkdfSha256(secret: unknown, salt: unknown, info: unknown, length: number): Uint8Array {
        return hkdfSha256Sync(bytesOf(secret), bytesOf(salt), bytesOf(info), length)
      },
      gzip(data: unknown): Uint8Array {
        return new Uint8Array(zlib.gzipSync(toBuf(bytesOf(data))))
      },
      gunzip(data: unknown): Uint8Array {
        const out = zlib.gunzipSync(toBuf(bytesOf(data)))
        if (out.length > MAX_FETCH_LIMIT) throw new Error("解压后内容过大")
        return new Uint8Array(out)
      },
    }
  }
}
