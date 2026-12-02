/**
 * 弹幕库：把播放器自带的弹幕能力接到「能用的地方」。
 *
 * 现状（2026-11-08 实测 + 逆向 `红果短剧_7.4.3.ipa`）：
 *   · 红果 App **确实有弹幕**（`RKMPCommunity_danmaku_kmp*` 一整套 KMP 渲染 + 发送/点赞事件
 *     `publish_danmu_comment` / `digg_danmu_comment` / `danmu_area`），数据来自评论接口
 *     `POST /novel/commentapi/comment/list/{group_id}/v1/`（请求模型带
 *     `start_offset_time` / `end_offset_time` / `playlet_item_duration` / `need_danmaku_guide_type`）。
 *   · 但该接口对未登录的第三方客户端一律回 `103001 参数错误` +
 *     `cannot found handler key:0:0:8662:SmartHot`（说明还差一个服务端场景参数），
 *     试过 group_id/item_id/series_id/comment_scene/scene/comment_type/时间窗 全组合都没过 ——
 *     所以**红果自家弹幕暂时拿不到**。
 *
 * 因此这里提供「弹幕库」：用户把 B 站格式 XML / dandanplay JSON 放进
 * `iCloud/Scripting/Snapisode弹幕/`，文件名规则与字幕库一致，播放时自动加载并开启。
 */

const MAP_KEY = "snapisode_danmaku_map_v1"
const DIR_NAME = "Snapisode弹幕"
const EXTS = ["xml", "json"]

function trimSlash(path: string): string {
  return path.endsWith("/") ? path.slice(0, -1) : path
}

export function danmakuDir(): string {
  try {
    if (FileManager.isiCloudEnabled) return `${trimSlash(FileManager.iCloudDocumentsDirectory)}/${DIR_NAME}`
  } catch { /* iCloud 不可用时退回本机 */ }
  return `${trimSlash(FileManager.documentsDirectory)}/${DIR_NAME}`
}

export function ensureDanmakuDir(): string {
  const dir = danmakuDir()
  try { if (!FileManager.existsSync(dir)) FileManager.createDirectorySync(dir, true) } catch { /* ignore */ }
  return dir
}

function fileNameOf(path: string): string {
  const cut = path.lastIndexOf("/")
  return cut >= 0 ? path.slice(cut + 1) : path
}

export function danmakuFileName(path: string): string { return fileNameOf(path) }

/** 弹幕样式（字号 / 显示区域）持久化 */
export type DanmakuStyle = { size: number; area: number }
const STYLE_KEY = "snapisode_danmaku_style_v1"

export function loadDanmakuStyle(): DanmakuStyle {
  try {
    const saved = Storage.get<DanmakuStyle>(STYLE_KEY)
    const size = Number(saved?.size)
    const area = Number(saved?.area)
    return {
      size: Number.isFinite(size) && size >= 14 && size <= 40 ? Math.round(size) : 24,
      area: Number.isFinite(area) && area >= 0.1 && area <= 1 ? area : 0.5,
    }
  } catch {
    return { size: 24, area: 0.5 }
  }
}

export function saveDanmakuStyle(style: DanmakuStyle): void {
  try { Storage.set(STYLE_KEY, style) } catch { /* ignore */ }
}

function stemOf(name: string): string {
  const cut = name.lastIndexOf(".")
  return (cut > 0 ? name.slice(0, cut) : name).trim()
}

function extOf(name: string): string {
  const cut = name.lastIndexOf(".")
  return cut > 0 ? name.slice(cut + 1).toLowerCase() : ""
}

function safeName(text: string): string {
  return text.replace(/[\\/:*?"<>|]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "弹幕"
}

type DanmakuMap = Record<string, string>

function loadMap(): DanmakuMap {
  try {
    const saved = Storage.get<DanmakuMap>(MAP_KEY)
    return saved && typeof saved === "object" ? saved : {}
  } catch { return {} }
}

export function rememberDanmaku(title: string, path: string): void {
  if (!title || !path) return
  try {
    const map = loadMap()
    map[safeName(title)] = path
    Storage.set(MAP_KEY, map)
  } catch { /* ignore */ }
}

export function recallDanmaku(title: string): string | null {
  const path = loadMap()[safeName(title)]
  if (!path) return null
  try { return FileManager.existsSync(path) ? path : null } catch { return null }
}

/** 把用户挑的弹幕文件复制进弹幕库（原文件在别的 App 沙盒里会消失）。 */
export function importDanmaku(title: string, sourcePath: string, episode?: number): string {
  const dir = ensureDanmakuDir()
  const ext = extOf(sourcePath) || "xml"
  const base = episode && episode > 1 ? `${safeName(title)}-${episode}` : safeName(title)
  const target = `${dir}/${base}.${ext}`
  try { if (sourcePath !== target) FileManager.copyFileSync(sourcePath, target) } catch { /* ignore */ }
  rememberDanmaku(title, target)
  return target
}

/** 找这一集能用的弹幕文件：vid > 剧名-集号 > 剧名。 */
export function findDanmaku(options: { title: string; vid?: string; episode?: number }): string | null {
  const { title, vid, episode = 0 } = options
  const dir = danmakuDir()
  let names: string[] = []
  try {
    if (!FileManager.existsSync(dir)) return recallDanmaku(title)
    names = FileManager.readDirectorySync(dir)
  } catch { return recallDanmaku(title) }

  const byStem = new Map<string, string>()
  for (const name of names) {
    if (!EXTS.includes(extOf(name))) continue
    byStem.set(stemOf(name).toLowerCase(), `${dir}/${name}`)
  }

  const safe = safeName(title)
  const wanted: string[] = []
  if (vid) wanted.push(vid)
  if (episode > 0) wanted.push(`${safe}-${episode}`, `${safe} ${episode}`, `${safe} 第${episode}集`, `${safe}_${episode}`)
  wanted.push(safe)
  for (const key of wanted) {
    const hit = byStem.get(key.toLowerCase())
    if (hit) return hit
  }
  return recallDanmaku(title)
}
