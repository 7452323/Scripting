/**
 * 小果模块生态 → Snapisode 的**独立站源**（17 个，不再是一个聚合源）。
 *
 * 每个模块 = 一个 SourceProvider（id 形如 `gq_jinguoduanju`），
 * 搜索/首页/详情/播放都只走它自己的模块，互不干扰。
 *
 * 引擎来自本地脚本「小果影视」/ 上游 Xanerix/guoapp（已移植到 ./guoapp/）。
 */
import type { Drama, DramaDetail, SearchResult, StreamOption } from "./client"
import type { SourceProvider, SourceInfo } from "./sources"
import { moduleManager } from "./guoapp/moduleManager"

/** 模块清单（与 guoapp-modules/index 对应；顺序即设置页顺序）。 */
export const GUOAPP_MODULES: { id: string; name: string; tint: string; note: string }[] = [
  { id: "jinguoduanju", name: "禁果短剧", tint: "#FF6B6B", note: "推荐 · 分类短剧 · 在线搜索" },
  { id: "heitao", name: "黑桃", tint: "#1C1C1E", note: "分类短剧 · 在线搜索" },
  { id: "dsd", name: "帝果", tint: "#FF9500", note: "分类视频 · 在线搜索" },
  { id: "beabox", name: "笔盒", tint: "#7C5CFF", note: "分类视频 · 在线搜索" },
  { id: "huangju", name: "剧果", tint: "#F0654A", note: "热门 · 最新 · 分类短剧" },
  { id: "ikanbot", name: "爱看机器人", tint: "#34C759", note: "全网聚合 · 多线路" },
  { id: "hanime1", name: "Hanime1", tint: "#FF2D55", note: "分类视频 · 多清晰度" },
  { id: "chaoliu", name: "潮流AV", tint: "#FF3B30", note: "分类视频 · 1080P/720P" },
  { id: "guipian", name: "鬼片", tint: "#5A5F73", note: "鬼片 · 电视剧 · 动漫" },
  { id: "hanxiaoquan", name: "韩小圈", tint: "#7C5CFF", note: "韩剧 · 韩国电影 · 综艺动漫" },
  { id: "huangguo-old", name: "黄果旧版", tint: "#C7A252", note: "旧 API 剧库" },
  { id: "huangguo-video", name: "黄果视频", tint: "#D8A05A", note: "视频剧集" },
  { id: "huangguoai", name: "黄果 AI", tint: "#AF52DE", note: "AI 短剧" },
  { id: "huangdou", name: "黄豆", tint: "#D8A05A", note: "精选短剧" },
  { id: "missav", name: "MissAV", tint: "#FF3B30", note: "分类视频 · 在线搜索" },
  { id: "sorani", name: "青空", tint: "#39B7FF", note: "番剧 · 剧场动画 · 特摄" },
  { id: "yeguo", name: "野果", tint: "#62B96A", note: "分类短剧 · 在线搜索" },
]

type ChapterRef = {
  moduleId: string
  drama: any
  chapter: any
  index: number
  total: number
}

/** 播放阶段要用到的章节对象（详情时缓存）。 */
const chapterRefs = new Map<string, ChapterRef>()

function toDrama(moduleId: string, row: any): Drama {
  const sourceId = String(row?.sourceId ?? row?.id ?? "")
  const episodes = Number(row?.totalEpisode ?? row?.episodeCount ?? 0) || 0
  return {
    id: `${moduleId}:${sourceId}`,
    title: String(row?.title ?? row?.name ?? "未命名"),
    cover: String(row?.cover ?? row?.image ?? ""),
    intro: String(row?.desc ?? row?.intro ?? row?.description ?? ""),
    episodeCount: episodes,
    episodeLabel: episodes > 0 ? `全${episodes}集` : "",
    tags: Array.isArray(row?.tags) ? row.tags.map((t: any) => String(t)).slice(0, 6) : [],
    hot: String(row?.releaseStatus ?? ""),
    rank: 0,
    coverProxy: true,
    sourceId: `gq_${moduleId}`,
  }
}

let boot: Promise<void> | null = null

/**
 * 补模块清单里漏声明的访问域名。
 * ⚠ 野果模块的 manifest.hosts 漏了 `analyze.ukbitjmg.cc`，导致引擎直接拒绝请求
 *    （报「模块清单未声明访问域名」）。模块本体不改，只在安装后的 manifest 里补上。
 */
async function patchModuleHosts(moduleId: string, domains: string[]): Promise<void> {
  try {
    const path = `${moduleManager.modulesRoot()}/${moduleId}/manifest.json`
    if (!(await FileManager.exists(path))) return
    const raw = await FileManager.readAsString(path)
    const manifest = JSON.parse(raw)
    const hosts: string[] = Array.isArray(manifest.hosts) ? manifest.hosts.map((h: any) => String(h)) : []
    let changed = false
    for (const domain of domains) {
      if (!hosts.includes(domain)) {
        hosts.push(domain)
        changed = true
      }
    }
    if (!changed) return
    manifest.hosts = hosts
    await FileManager.writeAsString(path, JSON.stringify(manifest, null, 2))
    await moduleManager.reloadAll()
  } catch {
    /* 补域名失败不影响其它源 */
  }
}

/** 首次使用：拉索引、安装并启用全部模块（并发 4 个，失败跳过）。 */
export function ensureGuoappReady(): Promise<void> {
  if (boot) return boot
  boot = (async () => {
    await moduleManager.init()
    if (moduleManager.listEnabledModules().length === 0) {
      const index = await moduleManager.fetchOnlineIndex()
      const queue = [...index.items]
      const worker = async () => {
        for (;;) {
          const entry = queue.shift()
          if (!entry) return
          try {
            await moduleManager.installFromStore(entry, index.mirrorIndex)
            await moduleManager.setEnabled(entry.id, true)
          } catch {
            /* 单个源装失败不影响其它源 */
          }
        }
      }
      await Promise.all([worker(), worker(), worker(), worker()])
    }
    // 已安装的模块也每次启动补一次（幂等）
    await patchModuleHosts("yeguo", ["analyze.ukbitjmg.cc"])
  })().catch(error => {
    boot = null
    throw error
  })
  return boot
}

/** 每个模块一个 provider：搜索/首页/详情/播放都只走它自己。 */
export function makeGuoappProvider(moduleId: string, name: string, tint: string, note: string): SourceProvider {
  const sourceId = `gq_${moduleId}`

  return {
    info: {
      id: sourceId,
      name,
      subtitle: `小果源 · ${note}`,
      tint,
      playback: "direct",
      ready: true,
    } as SourceInfo,

    search: async keyword => {
      await ensureGuoappReady()
      const page = await moduleManager.search(moduleId, 1, keyword)
      return (page.items ?? []).map((row: any) => toDrama(moduleId, row))
    },

    searchPage: async (keyword, page): Promise<SearchResult> => {
      if (page > 1) return { items: [], page, totalPages: 1, hasMore: false, total: 0 }
      await ensureGuoappReady()
      const result = await moduleManager.search(moduleId, 1, keyword)
      const items = (result.items ?? []).map((row: any) => toDrama(moduleId, row))
      return { items, page: 1, totalPages: 1, hasMore: false, total: items.length }
    },

    browse: async page => {
      await ensureGuoappReady()
      const cats = await moduleManager.categories(moduleId).catch(() => [])
      const category = cats[0]?.id ?? ""
      const result = await moduleManager.catalogPage(moduleId, page, category).catch(() => ({ items: [] } as any))
      return (result.items ?? []).map((row: any) => toDrama(moduleId, row))
    },

    sections: async () => {
      await ensureGuoappReady()
      const cats = await moduleManager.categories(moduleId).catch(() => [])
      const picked = cats.slice(0, 4)
      const out: { title: string; items: Drama[] }[] = []
      for (const cat of picked) {
        try {
          const page = await moduleManager.catalogPage(moduleId, 1, cat.id)
          const items = (page.items ?? []).slice(0, 12).map((row: any) => toDrama(moduleId, row))
          if (items.length) out.push({ title: cat.name, items })
        } catch { /* 分类拉不到就跳过 */ }
      }
      return out
    },

    /** 榜单：模块 manifest 声明了 rankings 且实现 rankingPage 时生效（黄豆 / 黄果 AI）。 */
    rankings: async () => {
      await ensureGuoappReady()
      const installed = moduleManager.getModule(moduleId)
      const boards = installed?.manifest?.rankings ?? []
      if (!boards.length) return []
      const out: { title: string; items: Drama[] }[] = []
      for (const board of boards.slice(0, 4)) {
        try {
          const page = await moduleManager.rankingPage(moduleId, board.id, 1)
          const items = (page.items ?? []).slice(0, 12).map((row: any, at: number) => {
            const drama = toDrama(moduleId, row?.drama ?? row)
            return {
              ...drama,
              rank: Number(row?.rank ?? at + 1) || at + 1,
              hot: String(row?.metric ?? drama.hot ?? ""),
            }
          })
          if (items.length) out.push({ title: board.name, items })
        } catch { /* 单个榜单失败不影响其它 */ }
      }
      return out
    },

    detail: async (id, options): Promise<DramaDetail> => {
      await ensureGuoappReady()
      const prefix = `${moduleId}:`
      const realId = String(id).startsWith(prefix) ? String(id).slice(prefix.length) : String(id)
      const result: any = await moduleManager.detail(moduleId, realId)
      const chapters: any[] = result?.chapters ?? []
      const base = toDrama(moduleId, result?.drama ?? {})
      const episodes = chapters.map((chapter: any, at: number) => {
        const index = Number(chapter?.currentEpisode ?? at + 1) || at + 1
        const vid = String(chapter?.id ?? `${realId}-${index}`)
        chapterRefs.set(vid, {
          moduleId,
          drama: result?.drama ?? {},
          chapter,
          index: at,
          total: chapters.length,
        })
        return { index, vid, duration: 0, cover: "", summary: String(chapter?.title ?? "") }
      })
      return {
        ...base,
        id,
        episodes,
        episodeCount: Math.max(base.episodeCount, episodes.length),
        episodeLabel: episodes.length ? `全${episodes.length}集` : base.episodeLabel,
      }
    },

    streams: async (vid): Promise<StreamOption[]> => {
      const ref = chapterRefs.get(vid)
      if (!ref) throw new Error("请重新打开详情页再播放")
      const media: any = await moduleManager.resolveMedia(ref.moduleId, ref.drama, ref.chapter, ref.index, ref.total)
      const toOption = (item: any, at: number): StreamOption => ({
        url: String(item?.url ?? ""),
        quality: Number(item?.quality ?? 0) || 0,
        codec: String(item?.codec ?? "h264"),
        spade: "",
        headers: (item?.headers ?? (item?.referer ? { referer: String(item.referer) } : undefined)) as any,
        note: at === 0 ? name : undefined,
      })
      const options: StreamOption[] = []
      const main = toOption(media, 0)
      if (main.url) options.push(main)
      if (Array.isArray(media?.variants)) {
        media.variants.forEach((item: any, at: number) => {
          const option = toOption(item, at + 1)
          if (option.url) options.push(option)
        })
      }
      if (!options.length) throw new Error("没有取到播放地址")
      return options
    },
  }
}
