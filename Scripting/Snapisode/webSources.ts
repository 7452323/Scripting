/**
 * HTML 站源适配（P2）—— 从参考实现 `zhoufuweigg/guoapp` 的 `provider_hanxiaoquan.go` 移植。
 *
 * 为什么不用「通用 MacCMS 适配器」：实测这些站**都没有** `/api.php/provide/vod/`（404），
 * 只能按站抓 HTML。这里先把「韩小圈」跑通；其它站按同一模板各自补规则。
 *
 * ⚠️ 播放地址来自播放页里的 `var now = "<m3u8>"`（参考实现同样的取法）。
 *    HTML 结构一变就会失配，所以失败要报清楚，别静默返回空列表。
 */
import { fetch } from "scripting"
import { huangdouCall, utf8Fix } from "./huangdou"
import { displayableCover } from "./covers"
import * as yeguo from "./yeguo"
import type { Drama, DramaDetail, Episode, StreamOption } from "./client"

const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"

async function getHTML(url: string): Promise<string> {
  // ⚠️ 硬超时：Scripting 的 fetch 无 AbortSignal 时会一直挂着 → 页面永远停在「正在搜索」
  const response = await withDeadline(fetch(url, { headers: { "user-agent": UA, "accept-language": "zh-CN,zh;q=0.9" } }), 12000, "站点请求")
  if (!response.ok) throw new Error(`站点返回 ${response.status}`)
  return await withDeadline(response.text(), 12000, "站点读取")
}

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

function decode(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCharCode(Number(dec)))
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&").replace(/<[^>]+>/g, "").trim()
}

function fixURL(raw: string, base: string): string {
  const value = raw.trim()
  if (!value) return ""
  if (value.startsWith("//")) return `https:${value}`
  if (value.startsWith("http")) return value
  if (value.startsWith("/")) return base + value
  return `${base}/${value.replace(/^\.?\//, "")}`
}

// ---------------------------------------------------------------- 黄豆短剧（加密接口）

function huangdouDrama(row: any): Drama {
  const count = Number(row?.episode_count ?? 0) || 0
  return {
    id: String(row?.id ?? row?.drama_id ?? ""),
    title: utf8Fix(String(row?.name ?? row?.title ?? "")),
    cover: displayableCover(row?.img ?? row?.cover ?? ""),
    intro: utf8Fix(String(row?.description ?? "")),
    episodeCount: count,
    episodeLabel: count ? `共 ${count} 集` : "",
    tags: utf8Fix(String(row?.category ?? "")).split(/[、,，]/).filter(Boolean).slice(0, 4),
    hot: String(row?.hot_rate ?? ""),
    rank: 0,
  }
}

/** 黄豆的剧名（VIP 集要拿它去别的站源找同名剧）。 */
const huangdouTitles = new Map<string, string>()
/** 跨站补片结果缓存（同一集反复播不用再查一遍，实测一次要 2~3 秒）。 */
const crossCache = new Map<string, { at: number; options: StreamOption[] }>()

function titleKey(text: string): string {
  return text.replace(/[\s：:！!？?，,。.、·・\-—_…~「」『』《》〈〉（）()\[\]【】'"“”‘’]/g, "").toLowerCase()
}

/**
 * 跨站源补片：黄豆的会员集服务端只发 10 秒试看，这里按**同名**去野果 / 黄果找完整版。
 * 只在标题完全一致时才用，避免看错剧。
 */
async function crossSourceStreams(title: string, seq: number): Promise<StreamOption[] | null> {
  const key = titleKey(title)
  if (!key) return null
  const cacheKey = `${key}|${seq}`
  const cached = crossCache.get(cacheKey)
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.options
  const adapters: { search: (keyword: string) => Promise<Drama[]>; detail: (id: string) => Promise<DramaDetail>; streams: (vid: string) => Promise<StreamOption[]> }[] = [
    { search: yeguo.search, detail: yeguo.detail, streams: yeguo.streams },
    { search: huangguo.search, detail: huangguo.detail, streams: huangguo.streams },
  ]
  for (const adapter of adapters) {
    try {
      const list = await adapter.search(title)
      const hit = list.find(item => titleKey(item.title) === key)
      if (!hit) continue
      const info = await adapter.detail(hit.id)
      const episode = info.episodes.find(item => item.index === seq) ?? info.episodes[seq - 1] ?? info.episodes[0]
      if (!episode) continue
      const options = await adapter.streams(episode.vid)
      const best = options[options.length - 1]
      if (!best) continue
      const result = [{ ...best, note: best.note ?? `来自其他站源 · 第${seq}集` }]
      crossCache.set(cacheKey, { at: Date.now(), options: result })
      return result
    } catch { /* 这个站源没有就换下一个 */ }
  }
  return null
}

export const huangdou = {
  search: async (keyword: string): Promise<Drama[]> => {
    const body = keyword.trim()
      ? { keywords: keyword.trim(), page: "1", page_size: "50" }
      : { page: "1", page_size: "30" }
    const result = await huangdouCall("/drama/list", body)
    const rows: any[] = result?.data?.list ?? []
    return rows.map(huangdouDrama).filter(item => item.id)
  },

  browse: async (page: number): Promise<Drama[]> => {
    const result = await huangdouCall("/drama/list", { page: String(page), page_size: "30" })
    const rows: any[] = result?.data?.list ?? []
    return rows.map(huangdouDrama).filter(item => item.id)
  },

  detail: async (id: string): Promise<DramaDetail> => {
    const result = await huangdouCall("/drama/detail", { id })
    const row = result?.data?.data ?? result?.data ?? {}
    const base = huangdouDrama(row)
    huangdouTitles.set(id, base.title)
    const list: any[] = Array.isArray(row?.episodes) ? row.episodes : []
    const episodes: Episode[] = []
    if (list.length) {
      for (const entry of list) {
        if (entry?.playable === false) continue
        const seq = Number(entry?.seq ?? entry?.episode ?? episodes.length + 1) || episodes.length + 1
        // `type: "vip"` / `is_buy: false` = 这集要会员（服务端只给 10 秒试看），选集里标出来
        const vip = String(entry?.type ?? "").toLowerCase() === "vip" || entry?.is_buy === false
        const label = utf8Fix(String(entry?.name ?? `第${seq}集`))
        episodes.push({ index: seq, vid: `${id}#${seq}`, duration: 0, cover: "", summary: vip ? `${label} · VIP` : label })
      }
    } else {
      for (let seq = 1; seq <= base.episodeCount; seq++) {
        episodes.push({ index: seq, vid: `${id}#${seq}`, duration: 0, cover: "", summary: `第${seq}集` })
      }
    }
    if (!episodes.length) throw new Error("黄豆没有返回可播放的分集")
    return { ...base, id, episodeCount: Math.max(episodes.length, base.episodeCount), episodes }
  },

  streams: async (vid: string): Promise<StreamOption[]> => {
    const [id, seq] = vid.split("#")
    if (!id || !seq) throw new Error("黄豆分集地址无效")
    const result = await huangdouCall("/drama/play", { id, seq })
    const data = result?.data ?? {}
    /** 接口现在主要给 `lines[]`（多线路），旧字段 `m3u8` 只在免费集上给完整 HLS。 */
    const urls: string[] = []
    const push = (value: unknown) => {
      const text = String(value ?? "").trim()
      if (/^https?:\/\//.test(text) && !urls.includes(text)) urls.push(text)
    }
    push(data.m3u8)
    if (Array.isArray(data.lines)) for (const line of data.lines) push(line?.url)
    push(data.play_url ?? data.playUrl ?? data.url)
    // 优先完整 HLS；没有就退到第一条可用线路
    const picked = urls.find(item => item.includes(".m3u8")) ?? urls[0] ?? ""
    const preview = data.is_preview === true
    // 会员集（或干脆没给地址）：先去别的站源找同名完整版，找不到再退回试看 / 报错
    if (preview || !picked) {
      const title = huangdouTitles.get(id)
      if (title) {
        const alternative = await crossSourceStreams(title, Number(seq))
        if (alternative) return alternative
      }
    }
    if (!picked) throw new Error("黄豆没有返回播放地址（可能需要会员）")
    return [{ url: picked, quality: 0, codec: "", spade: "", note: preview ? "试看 · 本集需会员" : undefined }]
  },
}

// ---------------------------------------------------------------- 黄果（镜像站 HTML）

const HUANGGUO = "https://ttvoij.ediayikma.cc"

function huangguoCards(html: string): Drama[] {
  const out: Drama[] = []
  const seen = new Set<string>()
  const re = /<a class="hg-drama-card__cover-link" href="\/video\/(\d+)\/">\s*<img[^>]*data-src="([^"]+)"[^>]*alt="([^"]*)"/g
  let match: RegExpExecArray | null
  while ((match = re.exec(html))) {
    const id = match[1]
    if (seen.has(id)) continue
    seen.add(id)
    out.push({
      id,
      title: decode(match[3]),
      cover: displayableCover(match[2]),
      coverEncrypted: true,
      intro: "",
      episodeCount: 0,
      episodeLabel: "",
      tags: [],
      hot: "",
      rank: 0,
    })
  }
  return out
}

export const huangguo = {
  /** ⚠️ 镜像站的首页**没有分页**（`/` 永远返回同一批），但站内还有分类页可用（见 `sections`）。
   *  所以在第 2 页之后直接返空，避免「加载更多」无限重复同一批。 */
  browse: async (page: number): Promise<Drama[]> => {
    if (page > 1) return []
    const html = await getHTML(HUANGGUO + "/")
    return huangguoCards(html)
  },

  /**
   * 首页分区：实测站内有这几个列表页（2026-10-30 从首页导航拓下来的），
   * 正好能给首页铺出与红果一致的多个横滑分区。
   */
  sections: async (): Promise<{ title: string; items: Drama[] }[]> => {
    const entries: { title: string; path: string }[] = [
      { title: "热门推荐", path: "/" },
      { title: "AI 短剧", path: "/ai-duanju/" },
      { title: "AI 漫剧", path: "/ai-manju/" },
      { title: "AI 换脸", path: "/ai-huanlian/" },
      { title: "AI 魔改", path: "/ai-mogai/" },
      { title: "热播榜", path: "/ranks/hot/" },
    ]
    const pages = await Promise.all(entries.map(item => getHTML(HUANGGUO + item.path).catch(() => "")))
    const out: { title: string; items: Drama[] }[] = []
    const seen = new Set<string>()
    for (let i = 0; i < entries.length; i++) {
      const rows = huangguoCards(pages[i]).filter(item => !seen.has(item.id))
      if (!rows.length) continue
      for (const item of rows) seen.add(item.id)
      out.push({ title: entries[i].title, items: rows })
    }
    return out
  },

  search: async (keyword: string): Promise<Drama[]> => {
    const kw = keyword.trim()
    if (!kw) return huangguoCards(await getHTML(HUANGGUO + "/"))
    const html = await getHTML(`${HUANGGUO}/search/?q=${encodeURIComponent(kw)}`).catch(() => "")
    return html ? huangguoCards(html) : []
  },

  detail: async (id: string): Promise<DramaDetail> => {
    const html = await getHTML(`${HUANGGUO}/video/${encodeURIComponent(id)}/`)
    const title = decode((/<title>([^<]*)<\/title>/.exec(html) ?? [])[1] ?? "").replace(/\s*-\s*短剧.*$/, "").trim()
    if (!title) throw new Error("黄果详情页结构已变化")
    const cover = /<meta property="og:image" content="([^"]+)"/.exec(html)?.[1]
      ?? /<img[^>]*data-src="(https?:\/\/[^"]+)"[^>]*alt=/.exec(html)?.[1] ?? ""
    const intro = decode(/<meta name="description" content="([^"]*)"/.exec(html)?.[1] ?? "")
    const episodes: Episode[] = []
    const seen = new Set<string>()
    // 分集列表形如：
    //   <a class="hg-web-play__ep is-active" href="/video/8612/"     data-ep-id="1">01</a>
    //   <a class="hg-web-play__ep"            href="/video/8612/ep-2/" data-ep-id="2">02</a>
    // ⚠️ 第 1 集的 href **没有** `ep-1` 后缀（就是详情页本身），旧正则只认 `ep-(\d+)` → 选集从第 2 集开始。
    //    所以现在按 `data-ep-id` 定位，href 任意。
    const epRe = new RegExp(`href="((?:https?:\\/\\/[^"\\/]+)?\\/video\\/${id}\\/[^"]*)"[^>]*data-ep-id="(\\d+)"`, "g")
    let match: RegExpExecArray | null
    while ((match = epRe.exec(html))) {
      const path = match[1]
      const seq = Number(match[2])
      if (!seq || seen.has(String(seq))) continue
      seen.add(String(seq))
      episodes.push({ index: seq, vid: path, duration: 0, cover: "", summary: `第${seq}集` })
    }
    // 兜底：老结构（只有 `ep-N` 链接、没有 data-ep-id）
    if (!episodes.length) {
      const legacy = new RegExp(`href="(?:https?:\\/\\/[^"\\/]+)?\\/video\\/${id}\\/ep-(\\d+)\\/"`, "g")
      while ((match = legacy.exec(html))) {
        const seq = Number(match[1])
        if (!seq || seen.has(String(seq))) continue
        seen.add(String(seq))
        episodes.push({ index: seq, vid: `/video/${id}/ep-${seq}/`, duration: 0, cover: "", summary: `第${seq}集` })
      }
    }
    if (!episodes.length) episodes.push({ index: 1, vid: `/video/${id}/`, duration: 0, cover: "", summary: "第1集" })
    episodes.sort((a, b) => a.index - b.index)
    return { id, title, cover: displayableCover(cover), coverEncrypted: true, intro, episodeCount: episodes.length, episodeLabel: `共 ${episodes.length} 集`, tags: [], hot: "", rank: 0, episodes }
  },

  streams: async (vid: string): Promise<StreamOption[]> => {
    const html = await getHTML(vid.startsWith("http") ? vid : HUANGGUO + vid)
    const media = Array.from(new Set(Array.from(html.matchAll(/https?:\/\/[^"'\s<>]+?\.m3u8[^"'\s<>]*/g)).map(x => x[0].replace(/\\u0026/g, "&").replace(/&amp;/g, "&"))))
    const url = media.find(item => item.includes("auth_key")) ?? media[0]
    if (!url) throw new Error("这一集没有找到播放地址")
    return [{ url, quality: 0, codec: "", spade: "" }]
  },
}

// ---------------------------------------------------------------- MacCMS 采集站（通用）

/**
 * MacCMS 标准采集接口（`/api.php/provide/vod/`）的通用适配器。
 *
 * 优点：一次写完就能接**任意** MacCMS 站（只要它开了这个接口），不用为每个站写 HTML 解析。
 * 实测可用的短剧站：
 *  - 量子资源 `https://cj.lziapi.com`（有「短剧」分类 t=46，返回 `vod_play_url`）
 *
 * ⚠️ 已知限制：它的 `vod_play_url` 是 `https://v.lzcdn27.com/share/<id>` 这种**分享页**，
 *    直接拉返回 404（可能需要站内播放页或过期令牌）→ 浏览/搜索/详情可用，**播放待解**。
 */
export function maccmsSource(base: string) {
  const root = base.replace(/\/$/, "")

  async function api(params: string): Promise<any> {
    const response = await withDeadline(fetch(`${root}/api.php/provide/vod/?${params}`, {
      headers: { "user-agent": UA, accept: "application/json", referer: `${root}/` },
    }), 12000, "采集接口")
    if (!response.ok) throw new Error(`采集接口返回 ${response.status}`)
    const text = await withDeadline(response.text(), 12000, "采集接口读取")
    try { return JSON.parse(text) } catch { throw new Error("采集接口返回的不是 JSON") }
  }

  function toDrama(row: any): Drama {
    const remarks = String(row?.vod_remarks ?? "")
    const count = Number((/(\d+)/.exec(remarks) ?? [])[1] ?? 0) || Number(row?.vod_total ?? 0) || 0
    return {
      id: String(row?.vod_id ?? ""),
      title: decode(String(row?.vod_name ?? "")),
      cover: displayableCover(row?.vod_pic ?? ""),
      intro: decode(String(row?.vod_blurb ?? row?.vod_content ?? "")),
      episodeCount: count,
      episodeLabel: remarks,
      tags: String(row?.vod_class ?? "").split(",").filter(Boolean).slice(0, 6),
      hot: "",
      rank: 0,
    }
  }

  return {
    /** 空关键词 → 拉「短剧」分类（t=46）；有关键词 → 走 wd 搜索。 */
    search: async (keyword: string): Promise<Drama[]> => {
      const query = keyword.trim()
        ? `ac=detail&wd=${encodeURIComponent(keyword.trim())}&pg=1`
        : `ac=detail&t=46&pg=1`
      const data = await api(query)
      return (Array.isArray(data?.list) ? data.list : []).map(toDrama).filter((item: Drama) => item.id)
    },

    /** 短剧分类（t=46）的翻页列表。 */
    browse: async (page: number): Promise<Drama[]> => {
      const data = await api(`ac=detail&t=46&pg=${page}`)
      return (Array.isArray(data?.list) ? data.list : []).map(toDrama).filter((item: Drama) => item.id)
    },

    detail: async (id: string): Promise<DramaDetail> => {
      const data = await api(`ac=detail&ids=${encodeURIComponent(id)}`)
      const row = (Array.isArray(data?.list) ? data.list : [])[0]
      if (!row) throw new Error("采集接口没有返回这部剧")
      const base = toDrama(row)
      // vod_play_url 形如 `第01集$url#第02集$url`（可能有多条线路，用 vod_play_from 分隔）
      const groups = String(row?.vod_play_url ?? "").split("$$$")
      const episodes: Episode[] = []
      for (const group of groups) {
        for (const row2 of group.split("#")) {
          const [label, url] = row2.split("$")
          if (!url || !/^https?:\/\//.test(url)) continue
          episodes.push({ index: episodes.length + 1, vid: url.trim(), duration: 0, cover: "", summary: decode(label ?? "") })
        }
        if (episodes.length) break
      }
      if (!episodes.length) throw new Error("这部剧没有可用的分集地址")
      return {
        ...base,
        id,
        episodeCount: Math.max(episodes.length, base.episodeCount),
        episodeLabel: base.episodeLabel || `共 ${episodes.length} 集`,
        episodes,
      }
    },

    /** `vid` 就是分集直链；能不能播取决于上游（宏量分享页目前 404）。 */
    streams: async (vid: string): Promise<StreamOption[]> => {
      if (!/^https?:\/\//.test(vid)) throw new Error("分集地址无效")
      return [{ url: vid, quality: 0, codec: "", spade: "" }]
    },
  }
}

// ---------------------------------------------------------------- 鬼片网

const GUIPIAN = "https://guipianwu.com"

/** 列表页卡片：`<a class="video-link" href="/nv/{id}.html" title="...">`（首页与 /list/N.html 同构）。 */
function guipianCards(html: string): Drama[] {
  const out: Drama[] = []
  const card = /<a class="video-link" href="\/nv\/(\d+)\.html"[^>]*title="([^"]*)"/g
  let match: RegExpExecArray | null
  const seen = new Set<string>()
  while ((match = card.exec(html))) {
    if (seen.has(match[1])) continue
    seen.add(match[1])
    const chunk = html.slice(match.index, match.index + 900)
    const cover = /data-(?:original|background)="([^"]+)"/.exec(chunk)?.[1]
      ?? /<img[^>]*src="([^"]+)"/.exec(chunk)?.[1] ?? ""
    const note = /<div class="video-duration">([\s\S]*?)<\/div>/.exec(chunk)?.[1] ?? ""
    out.push({
      id: match[1],
      title: decode(match[2]),
      cover: displayableCover(fixURL(cover, GUIPIAN)),
      intro: "",
      episodeCount: 0,
      episodeLabel: decode(note),
      tags: [],
      hot: "",
      rank: 0,
    })
  }
  return out
}

export const guipian = {
  search: async (keyword: string): Promise<Drama[]> => {
    // 站点搜索接口已停用（参考实现也是改成 RSS/列表匹配）→ 这里拓首页 + 前几个分类页，按标题过滤
    const paths = ["/", "/list/1.html", "/list/2.html", "/list/3.html"]
    const pages = await Promise.all(paths.map(path => getHTML(GUIPIAN + path).catch(() => "")))
    const needle = keyword.trim().toLowerCase()
    const out: Drama[] = []
    const seen = new Set<string>()
    for (const html of pages) {
      for (const item of guipianCards(html)) {
        if (seen.has(item.id)) continue
        if (needle && !item.title.toLowerCase().includes(needle)) continue
        seen.add(item.id)
        out.push(item)
        if (out.length >= 60) break
      }
    }
    return out
  },

  /** 列表流：第 N 页 `/list/{N}.html`。
   *  ⚠ 2026-10-30 实测：`/list/1_2.html` 这种写法**服务器会忽略参数退回第 1 页**
   *  （两页 HTML 只差 6 字节），真正分页是 `/list/2.html`、`/list/3.html`，与第 1 页零重叠。
   */
  browse: async (page: number): Promise<Drama[]> => {
    const html = await getHTML(`${GUIPIAN}/list/${Math.max(1, Math.floor(page))}.html`).catch(() => "")
    return html ? guipianCards(html) : []
  },

  detail: async (id: string): Promise<DramaDetail> => {
    const html = await getHTML(`${GUIPIAN}/nv/${encodeURIComponent(id)}.html`)
    const title = decode(/<h1 class="media-title[^"]*">([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? "")
    if (!title) throw new Error("鬼片网详情页结构已变化（找不到标题）")
    const cover = /<div class="detail-img"><img[^>]+src="([^"]+)"/.exec(html)?.[1]
      ?? /<div class="detail-cover[^"]*"[^>]*data-original="([^"]+)"/.exec(html)?.[1] ?? ""
    const intro = /简介：([\s\S]*?)<\/li>/.exec(html)?.[1] ?? ""
    const episodes: Episode[] = []
    const seen = new Set<string>()
    const episodeRe = /<li><a title='([^']*)' href='([^']+)'/g
    let match: RegExpExecArray | null
    while ((match = episodeRe.exec(html))) {
      const path = match[2]
      if (!/\/play\//.test(path) || seen.has(path)) continue
      seen.add(path)
      episodes.push({ index: episodes.length + 1, vid: path, duration: 0, cover: "", summary: decode(match[1]) })
    }
    if (!episodes.length) throw new Error("鬼片网详情页里没有解析到分集")
    return {
      id,
      title,
      cover: displayableCover(fixURL(cover, GUIPIAN)),
      intro: decode(intro),
      episodeCount: episodes.length,
      episodeLabel: `共 ${episodes.length} 集`,
      tags: [],
      hot: "",
      rank: 0,
      episodes,
    }
  },

  streams: async (vid: string): Promise<StreamOption[]> => {
    const html = await getHTML(fixURL(vid, GUIPIAN))
    const now = /var\s+now\s*=\s*["']([^"']+)["']/.exec(html)?.[1]
    const candidates = [now, ...(html.match(/https?:\/\/[^"'\s<>\\]+\.(?:m3u8|mp4)(?:\?[^"'\s<>\\]*)?/g) ?? [])]
      .filter((item): item is string => !!item)
      .map(item => item.replace(/\\\//g, "/"))
    const url = candidates.find(item => /^https?:\/\//.test(item))
    if (!url) throw new Error("这一集没有找到可播放地址")
    return [{ url, quality: 0, codec: "", spade: "" }]
  },
}


const HANXIAOQUAN = "https://www.jennyhow.com"

export const hanxiaoquan = {
  search: async (keyword: string): Promise<Drama[]> => {
    // ⚠️ 站点自己的 `/search.php` 实测 503（已封）→ 改成「抓分类列表 + 标题过滤」。
    const categories = ["1", "2", "3", "4"]
    const needle = keyword.trim().toLowerCase()
    const pages = await Promise.all(categories.map(id => getHTML(`${HANXIAOQUAN}/hxq/${id}.html`).catch(() => "")))
    const out: Drama[] = []
    const seen = new Set<string>()
    for (const html of pages) {
      const card = /<a href="\/hanxiaoquan\/(\d+)\.html"[^>]*title="([^"]*)"/g
      let match: RegExpExecArray | null
      while ((match = card.exec(html))) {
        const id = match[1]
        if (seen.has(id)) continue
        const title = decode(match[2])
        if (needle && !title.toLowerCase().includes(needle)) continue
        seen.add(id)
        const chunk = html.slice(match.index, match.index + 900)
        const cover = /<img[^>]*data-src="([^"]+)"/.exec(chunk)?.[1] ?? ""
        const note = /class="module-item-text"[^>]*>([^<]*)</.exec(chunk)?.[1] ?? ""
        out.push({
          id,
          title,
          cover: displayableCover(fixURL(cover, HANXIAOQUAN)),
          intro: "",
          episodeCount: Number((/(\d+)/.exec(note) ?? [])[1] ?? 0) || 0,
          episodeLabel: decode(note),
          tags: [],
          hot: "",
          rank: 0,
        })
        if (out.length >= 60) break
      }
    }
    return out
  },

  /** 分类流：第 1 页 `/hxq/1.html`，之后 `/hxq/1-{page}.html`。 */
  browse: async (page: number): Promise<Drama[]> => {
    const path = page <= 1 ? "/hxq/1.html" : `/hxq/1-${page}.html`
    const html = await getHTML(HANXIAOQUAN + path)
    const out: Drama[] = []
    const seen = new Set<string>()
    const card = /<a href="\/hanxiaoquan\/(\d+)\.html"[^>]*title="([^"]*)"/g
    let match: RegExpExecArray | null
    while ((match = card.exec(html))) {
      if (seen.has(match[1])) continue
      seen.add(match[1])
      const chunk = html.slice(match.index, match.index + 900)
      const cover = /<img[^>]*data-src="([^"]+)"/.exec(chunk)?.[1] ?? ""
      const note = /class="module-item-text"[^>]*>([^<]*)</.exec(chunk)?.[1] ?? ""
      out.push({
        id: match[1], title: decode(match[2]), cover: displayableCover(fixURL(cover, HANXIAOQUAN)), intro: "",
        episodeCount: Number((/(\d+)/.exec(note) ?? [])[1] ?? 0) || 0, episodeLabel: decode(note),
        tags: [], hot: "", rank: 0,
      })
    }
    return out
  },

  detail: async (id: string): Promise<DramaDetail> => {
    const html = await getHTML(`${HANXIAOQUAN}/hanxiaoquan/${encodeURIComponent(id)}.html`)
    const title = decode(/<h1 class="page-title"[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? "")
    if (!title) throw new Error("韩小圈详情页结构已变化（找不到标题）")
    const cover = /property="og:image"\s+content="([^"]+)"/.exec(html)?.[1]
      ?? /<div class="video-cover">[\s\S]*?<img[^>]*data-src="([^"]+)"/.exec(html)?.[1]
      ?? ""
    const introRaw = /<span class="video-info-itemtitle">简介<\/span>\s*<div class="video-info-item[^"]*">([\s\S]*?)<\/div>/.exec(html)?.[1]
      ?? /\<meta name="description" content="([^"]*)"/.exec(html)?.[1]
      ?? ""
    const episodes: Episode[] = []
    const episodeRe = /<a title="([^"]*)" href="(\/play\/\d+-\d+-\d+\.html)"/g
    let match: RegExpExecArray | null
    const seen = new Set<string>()
    while ((match = episodeRe.exec(html))) {
      if (seen.has(match[2])) continue
      seen.add(match[2])
      episodes.push({ index: episodes.length + 1, vid: match[2], duration: 0, cover: "", summary: decode(match[1]) })
    }
    if (!episodes.length) throw new Error("韩小圈详情页里没有解析到分集")
    return {
      id,
      title,
      cover: displayableCover(fixURL(cover, HANXIAOQUAN)),
      intro: decode(introRaw),
      episodeCount: episodes.length,
      episodeLabel: `共 ${episodes.length} 集`,
      tags: [],
      hot: "",
      rank: 0,
      episodes,
    }
  },

  /** `vid` 存的是播放页路径（`/play/{id}-{line}-{ep}.html`）。 */
  streams: async (vid: string): Promise<StreamOption[]> => {
    const html = await getHTML(fixURL(vid, HANXIAOQUAN))
    const now = /var\s+now\s*=\s*["']([^"']+)["']/.exec(html)?.[1]
    const candidates = [now, ...(html.match(/https?:\/\/[^"'\s<>\\]+\.(?:m3u8|mp4)(?:\?[^"'\s<>\\]*)?/g) ?? [])]
      .filter((item): item is string => !!item)
      .map(item => item.replace(/\\\//g, "/"))
    const url = candidates.find(item => /^https?:\/\//.test(item))
    if (!url) throw new Error("这一集没有找到可播放地址")
    return [{ url, quality: 0, codec: "", spade: "" }]
  },
}
