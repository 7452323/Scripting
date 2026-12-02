export interface Category {
  id: string
  name: string
  children?: Category[]
}

export interface Drama {
  id: string
  source?: string
  sourceId?: string
  title?: string
  name?: string
  desc?: string
  intro?: string
  cover?: unknown
  coverUrl?: unknown
  cover_url?: unknown
  image?: unknown
  imageUrl?: unknown
  image_url?: unknown
  img?: unknown
  pic?: unknown
  picture?: unknown
  poster?: unknown
  thumb?: unknown
  thumbnail?: unknown
  totalEpisode?: number | string
  total_episode?: number | string
  chapterCount?: number | string
  chapter_count?: number | string
  episodeCount?: number | string
  episode_count?: number | string
  total?: number | string
  episodes?: number | string
  duration?: number | string
  channelName?: string
  category?: string
  categoryName?: string
  category_name?: string
  typeName?: string
  type_name?: string
  sortName?: string
  sort_name?: string
  remark?: string
  badge?: string
  score?: string
  views?: string
  heat?: string
  onlineDate?: string
  tags?: string[]
  releaseStatus?: string
  vip?: boolean
}

export interface Chapter {
  id: string
  source?: string
  title: string
  videoUrl?: string
  currentEpisode?: number | string | null
  mediaSize?: number
  pageUrl?: string
  referer?: string
  vertical?: boolean
  mediaType?: "video" | "audio" | string
  vip?: boolean
}

export interface DramaPage {
  items: Drama[]
  hasMore: boolean
  warning?: string
}

export interface DramaDetailResult {
  drama: Drama
  chapters: Chapter[]
}

export interface MediaCredentials {
  cookie?: string
  origin?: string
  referer?: string
  userAgent?: string
  expiresMs?: number
  omitFetchMetadata?: boolean
}

export interface MediaResult {
  url: string
  referer?: string
  playlist?: string
  hlsKey?: number[] | string | Uint8Array
  cencKey?: number[] | string | Uint8Array
  quality?: number
  durationMs?: number
  credentials?: MediaCredentials
  variants?: MediaResult[]
  headers?: Record<string, string>
}

export interface RankingBoard {
  id: string
  name: string
  description?: string
}

export interface RankingItem {
  rank: number
  drama: Drama
  metric?: string
}

export interface RankingPage {
  items: RankingItem[]
  hasMore?: boolean
  totalPages?: number
  updatedText?: string
}

export interface DanmakuCommentItem {
  id?: string
  time: number
  text: string
  mode?: "scroll" | "reverse" | "top" | "bottom"
  color?: string
  fontSize?: number
  author?: string
}

export interface ModuleManifest {
  id: string
  name: string
  version: string
  description?: string
  runtime: "js" | string
  api: number
  hosts: string[]
  capabilities?: string[]
  adult: boolean
  allowEmptyCatalog?: boolean
  group?: string
  groupName?: string
  entryName?: string
  skipVipPrompt?: boolean
  aliases?: string[]
  hostSuffixes?: string[]
  baseUrl?: string
  noHostRotation?: boolean
  keepDetailEpisodes?: boolean
  continuousFeed?: boolean
  browserFingerprint?: boolean
  rankings?: RankingBoard[]
  mediaAuthPaths?: string[]
}

export interface InstalledModuleInfo {
  id: string
  manifest: ModuleManifest
  enabled: boolean
  bundled: boolean
  path: string
  error?: string
}

export interface ModuleIndexEntry {
  id: string
  name: string
  version: string
  description: string
  api: number
  adult: boolean
  repo: string
  tag: string
  sha256: {
    "manifest.json": string
    "main.js": string
  }
}

export interface WatchEntry {
  drama: Drama
  chapterId: string
  chapterTitle: string
  episodeIndex: number
  positionSec: number
  durationSec: number
  updatedAt: number
}

export interface FollowEntry {
  drama: Drama
  followedAt: number
  lastCheckedAt?: number
  latestEpisodeCount?: number
  hasUpdate?: boolean
  updatedCount?: number
}

export type CoverBlurMode = "off" | "adult" | "all"
export type PlayerDecodeMode = "hardware4k" | "auto" | "system"

export interface AppSettings {
  coverBlurMode: CoverBlurMode
  showAdultModulesInStore: boolean
  defaultPlaybackRate: number
  autoNextEpisode: boolean
  danmakuEnabled: boolean
  playerDecodeMode: PlayerDecodeMode
  termsAcceptedVersion: number
  activeSourceId: string
  recentSearches: string[]
}

export interface WebDavConfig {
  url: string
  directory: string
  username: string
  autoSync: boolean
}

export interface DiagnosticEntry {
  id: string
  time: number
  level: "info" | "warn" | "error"
  source: string
  message: string
}

export function displayTitle(drama: Drama | undefined | null): string {
  if (!drama) return "未命名"
  const t = (drama.title ?? "").trim()
  if (t) return t
  const n = (drama.name ?? "").trim()
  if (n) return n
  return "短剧"
}

export function coverUrlOf(drama: Drama | undefined | null): string {
  if (!drama) return ""
  const candidates = [
    drama.coverUrl,
    drama.cover_url,
    drama.cover,
    drama.imageUrl,
    drama.image_url,
    drama.image,
    drama.poster,
    drama.pic,
    drama.picture,
    drama.img,
    drama.thumb,
    drama.thumbnail,
  ]
  for (const c of candidates) {
    if (typeof c === "string") {
      const trimmed = c.trim()
      if (/^https?:\/\//i.test(trimmed)) return trimmed
    } else if (c && typeof c === "object") {
      const obj = c as Record<string, unknown>
      for (const k of ["url", "src", "href"]) {
        const v = obj[k]
        if (typeof v === "string" && /^https?:\/\//i.test(v.trim())) {
          return v.trim()
        }
      }
    }
  }
  return ""
}

export function episodeNumberOf(chapter: Chapter, fallback: number): number {
  const raw = chapter.currentEpisode
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.floor(raw)
  }
  if (typeof raw === "string") {
    const parsed = parseInt(raw.trim(), 10)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return fallback
}

export function totalEpisodeCountOf(drama: Drama | undefined | null): number | null {
  if (!drama) return null
  const candidates = [
    drama.totalEpisode,
    drama.total_episode,
    drama.chapterCount,
    drama.chapter_count,
    drama.episodeCount,
    drama.episode_count,
    drama.total,
    drama.episodes,
  ]
  for (const c of candidates) {
    if (typeof c === "number" && Number.isFinite(c) && c > 0) return Math.floor(c)
    if (typeof c === "string") {
      const n = parseInt(c.trim(), 10)
      if (Number.isFinite(n) && n > 0) return n
    }
  }
  return null
}

export function sourceIdOf(drama: Drama): string {
  if (drama.sourceId && drama.sourceId.trim()) return drama.sourceId.trim()
  const idx = drama.id.indexOf(":")
  if (idx >= 0 && idx < drama.id.length - 1) return drama.id.slice(idx + 1)
  return drama.id
}
