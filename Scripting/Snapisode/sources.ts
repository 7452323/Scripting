/**
 * 站源注册表（P1）—— 每个站源只暴露四个能力，页面只认这个接口，不认具体站点。
 *
 * 为什么要这一层：参考实现（zhoufuweigg/guoapp）有 9~11 个站源，各有各的签名/接口；
 * 如果页面直接 import `client.ts`，每加一个站就要改一遍所有页面。
 * 现在：页面 → `activeProvider()` → 具体站源。
 *
 * P1 只落地红果（行为与之前完全一致）；P2 加 MacCMS 三站；P3 加黄豆/剧果/野果/帝果/黄果。
 */
import { backupStreams, detail as hongguoDetail, search as hongguoSearch, searchPage as hongguoSearchPage, streams as hongguoStreams, webStreams, type Drama, type DramaDetail, type SearchResult, type StreamOption } from "./client"
import { guipian, hanxiaoquan, huangguo, maccmsSource } from "./webSources"
import * as yeguo from "./yeguo"
import { pornhub } from "./pornhub"
import { GUOAPP_MODULES, makeGuoappProvider } from "./sourceGuoapp"
import { COUNTRIES, type Country } from "./country"

export type SourceId = string

export type SourceInfo = {
  id: SourceId
  name: string
  /** 一句话说明（设置页显示，避免用户不知道这站是什么） */
  subtitle: string
  /** 品牌色（胶囊/图标用） */
  tint: string
  /** 播放形态：cenc = 要过本地解密代理；direct = 直链，直接喂 AVPlayer */
  playback: "cenc" | "direct"
  /** 是否已经实现（未实现的在设置里灰掉，不假装能用） */
  ready: boolean
  /** 这个站源能按「国家 / 地区」筛的话，给出可选项（没这一项 = 不区分国家）。 */
  countries?: Country[]
}

/**
 * 站源清单。顺序即设置页顺序。
 * ⚠️ `ready: false` 的站源是**待接入**，不要因为它们出现在这里就以为能用。
 */
export const SOURCES: SourceInfo[] = [
  { id: "hongguo", name: "红果短剧", subtitle: "真人剧 / 漫剧 / AI 剧，App 协议直连", tint: "#FF9500", playback: "cenc", ready: true },
  { id: "hanxiaoquan", name: "韩小圈", subtitle: "韩剧 / 韩国电影 / 综艺 / 动漫（网页解析）", tint: "#7C5CFF", playback: "direct", ready: true },
  { id: "guipian", name: "鬼片网", subtitle: "鬼片 / 电视剧 / 动漫（网页解析）", tint: "#5A5F73", playback: "direct", ready: true },
  { id: "qingkong", name: "青空", subtitle: "番剧 / 剧场动画 / 特摄", tint: "#39B7FF", playback: "direct", ready: false },
  { id: "juguo", name: "剧果", subtitle: "热门 / 最新短剧（签名 Cookie）", tint: "#F0654A", playback: "direct", ready: false },
  { id: "yeguo", name: "野果", subtitle: "AI 短剧 · 加密接口（第一次使用会自己找域名+密钥）", tint: "#62B96A", playback: "direct", ready: true },
  { id: "huangguo", name: "黄果视频", subtitle: "网页解析（镜像站）· 直链 m3u8", tint: "#D8A05A", playback: "direct", ready: true },
  { id: "ljapi", name: "量子短剧", subtitle: "MacCMS 采集库 · 播放地址为分享页（404），暂不开放", tint: "#4C9AFF", playback: "direct", ready: false },
  { id: "pornhub", name: "Pornhub 短片", subtitle: "公开接口 · HLS 直取 240p~1080p", tint: "#FF9000", playback: "direct", ready: true, countries: COUNTRIES },
  // 小果模块生态：每个模块一个独立站源（gq_<moduleId>）
  ...GUOAPP_MODULES.map(module => ({
    id: `gq_${module.id}`,
    name: module.name,
    subtitle: `小果源 · ${module.note}`,
    tint: module.tint,
    playback: "direct" as const,
    ready: true,
  })),
]

/** 站源要实现的四个能力（P1 只用到后三个，`feeds` 留给 P2 的浏览页）。 */
export type SourceProvider = {
  info: SourceInfo
  search: (keyword: string) => Promise<Drama[]>
  /** 分页搜索（可选）：有就能「滑到底自动加载」，没有就只出第一页。 */
  searchPage?: (keyword: string, page: number) => Promise<SearchResult>
  /** 首页流（非红果站源用）：第 1 页开始，返回空数组表示到底了。 */
  browse?: (page: number) => Promise<Drama[]>
  /**
   * 首页分区（可选）：站源如果有多个列表入口（分类/榜单），直接给出多个分区，
   * 首页就能像红果那样「轮播 + 多个横滑区」。没实现就退回「按页拼」。
   */
  sections?: () => Promise<{ title: string; items: Drama[] }[]>
  /** 榜单（可选）：返回多组榜单，每组的 items 带 `rank`。 */
  rankings?: () => Promise<{ title: string; items: Drama[] }[]>
  detail: (id: string, options?: { fresh?: boolean }) => Promise<DramaDetail>
  /** 取某一集的播放资源；`seriesId` 给需要它的站源用（红果的网页兜底就要） */
  streams: (vid: string, seriesId?: string) => Promise<StreamOption[]>
}

/** 备用接口冷却：它现在对本机几乎总是回空，每集都白等 1.8 秒不值得。 */
let backupCoolUntil = 0

const hongguo: SourceProvider = {
  info: SOURCES[0],
  search: keyword => hongguoSearch(keyword),
  searchPage: (keyword, page) => hongguoSearchPage(keyword, page),
  detail: (id, options) => hongguoDetail(id, options),
  streams: async (vid, seriesId) => {
    try {
      // 正路：强签名（x-gorgon 强版 + x-helios + x-medusa）打 `multi_video_model`，
      // 实测能拿到 360/480/540/720/1080 五档 + CENC 内容密钥。
      return await hongguoStreams(vid)
    } catch (error) {
      // 兜底链：第三方解析接口（多数时候返回空）→ 官网公开直链（只有 360p，但零签名）。
      // 两条并行跑，谁先有结果用谁（备用优先，画质高）。
      const tasks: Promise<StreamOption[]>[] = [webStreams(vid)]
      if (seriesId && Date.now() > backupCoolUntil) {
        tasks.unshift(backupStreams(seriesId, vid).then(options => {
          if (!options.length) throw new Error("备用接口无地址")
          return options
        }).catch(reason => {
          // 回空/失败都冷却 10 分钟，避免下次又白等
          backupCoolUntil = Date.now() + 10 * 60 * 1000
          throw reason
        }))
      }
      const settled = await Promise.allSettled(tasks)
      for (const item of settled) {
        if (item.status === "fulfilled" && item.value.length) return item.value
      }
      throw error
    }
  },
}

/** 韩小圈：网页解析（没有开放 API），搜索 / 详情 / 播放地址都靠 HTML。 */
const hanxiaoquanProvider: SourceProvider = {
  info: SOURCES[1],
  search: keyword => hanxiaoquan.search(keyword),
  browse: page => hanxiaoquan.browse(page),
  detail: id => hanxiaoquan.detail(id),
  streams: vid => hanxiaoquan.streams(vid),
}

const guipianProvider: SourceProvider = {
  info: SOURCES[2],
  search: keyword => guipian.search(keyword),
  browse: page => guipian.browse(page),
  detail: id => guipian.detail(id),
  streams: vid => guipian.streams(vid),
}

const ljapiProvider: SourceProvider = {
  ...maccmsSource("https://cj.lziapi.com"),
  info: SOURCES.find(item => item.id === "ljapi")!,
  browse: page => maccmsSource("https://cj.lziapi.com").browse(page),
}

const huangguoProvider: SourceProvider = {
  info: SOURCES.find(item => item.id === "huangguo")!,
  search: keyword => huangguo.search(keyword),
  browse: page => huangguo.browse(page),
  sections: () => huangguo.sections(),
  detail: id => huangguo.detail(id),
  streams: vid => huangguo.streams(vid),
}

const yeguoProvider: SourceProvider = {
  info: SOURCES.find(item => item.id === "yeguo")!,
  search: keyword => yeguo.search(keyword),
  browse: page => yeguo.browse(page),
  detail: id => yeguo.detail(id),
  streams: vid => yeguo.streams(vid),
}

const pornhubProvider: SourceProvider = {
  info: SOURCES.find(item => item.id === "pornhub")!,
  search: keyword => pornhub.search(keyword),
  searchPage: (keyword, page) => pornhub.searchPage(keyword, page),
  browse: page => pornhub.browse(page),
  sections: () => pornhub.sections(),
  detail: id => pornhub.detail(id),
  streams: vid => pornhub.streams(vid),
}

const PROVIDERS: Partial<Record<SourceId, SourceProvider>> = {
  hongguo,
  hanxiaoquan: hanxiaoquanProvider,
  guipian: guipianProvider,
  ljapi: ljapiProvider,
  huangguo: huangguoProvider,
  yeguo: yeguoProvider,
  pornhub: pornhubProvider,
  ...Object.fromEntries(GUOAPP_MODULES.map(module => [
    `gq_${module.id}`,
    makeGuoappProvider(module.id, module.name, module.tint, module.note),
  ])),
}

const KEY = "hongguo_active_source_v1"

export function sourceInfo(id: SourceId): SourceInfo {
  return SOURCES.find(item => item.id === id) ?? SOURCES[0]
}

export function loadActiveSource(): SourceId {
  const saved = Storage.get<string>(KEY)
  const found = SOURCES.find(item => item.id === saved && item.ready)
  return found?.id ?? "hongguo"
}

export function saveActiveSource(id: SourceId): void {
  Storage.set(KEY, id)
}

/** 当前站源。⚠️ 永远返回一个**可用**的 provider：未实现的站源会自动回落到红果。 */
export function activeProvider(): SourceProvider {
  return PROVIDERS[loadActiveSource()] ?? hongguo
}

/** 指定站源的 provider（不改变全局选择）。页面里要「用红果搜/开详情、但不切站源」时用。 */
export function providerFor(id: SourceId): SourceProvider {
  return PROVIDERS[id] ?? hongguo
}

/** 哪些站源真的能切（设置页据此禁用其余项）。 */
export function readySources(): SourceInfo[] {
  return SOURCES.filter(item => item.ready && PROVIDERS[item.id])
}
