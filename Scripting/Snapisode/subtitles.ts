/**
 * 字幕库：把播放器自带的外挂字幕能力「接到能用的地方」。
 *
 * 为什么需要单独一层：
 *   · 红果的播放模型里**没有字幕轨**（实测 `multi_video_model` 只给 main_url / video_meta /
 *     encrypt_info / check_info；TTVideoEngine 那条 `/video/subtitle/v1/…?sub_ids=&format=&languages=`
 *     要服务端先下发 sub_ids 才有得拉，红果不下发）——所以字幕只能由我们这边提供；
 *   · 新播放器（VideoPlaybackController）本身已经支持 SRT/VTT/ASS/SSA/PGS 和内嵌轨，
 *     缺的是「用户放进来的文件怎么被自动找到」。
 *
 * 用户视角的约定：
 *   把字幕丢进  `Scripting/Snapisode字幕/`，文件名任选其一：
 *     `<剧名>.srt`           整部剧通用
 *     `<剧名>-<集号>.srt`     某一集（也认「<剧名> 第12集」「<剧名>_12」「<剧名>/12.srt」）
 *     `<vid>.srt`            最精确（红果每集一个 vid）
 *   支持 srt / vtt / ass / ssa / sup / idx。播放时自动匹配并开启；
 *   在播放设置里手动导入的字幕会**按剧名记住**，下次自动用。
 */

const MAP_KEY = "snapisode_subtitle_map_v1"
const DIR_NAME = "Snapisode字幕"
const EXTS = ["srt", "vtt", "ass", "ssa", "sup", "idx"]

/** 字幕库目录（iCloud 可用就放 iCloud，这样和脚本在一起、能同步；否则退回本机 Documents）。 */
export function subtitleDir(): string {
  try {
    if (FileManager.isiCloudEnabled) return `${trimSlash(FileManager.iCloudDocumentsDirectory)}/${DIR_NAME}`
  } catch { /* iCloud 不可用时退回本机 */ }
  return `${trimSlash(FileManager.documentsDirectory)}/${DIR_NAME}`
}

function trimSlash(path: string): string {
  return path.endsWith("/") ? path.slice(0, -1) : path
}

export function ensureSubtitleDir(): string {
  const dir = subtitleDir()
  try {
    if (!FileManager.existsSync(dir)) FileManager.createDirectorySync(dir, true)
  } catch { /* 建目录失败不该带崩播放 */ }
  return dir
}

function fileNameOf(path: string): string {
  const cut = path.lastIndexOf("/")
  return cut >= 0 ? path.slice(cut + 1) : path
}

export function subtitleFileName(path: string): string { return fileNameOf(path) }

/** 去掉扩展名，方便和剧名/集号比对。 */
function stemOf(name: string): string {
  const cut = name.lastIndexOf(".")
  return (cut > 0 ? name.slice(0, cut) : name).trim()
}

function extOf(name: string): string {
  const cut = name.lastIndexOf(".")
  return cut > 0 ? name.slice(cut + 1).toLowerCase() : ""
}

/** 文件名里不能出现的字符（剧名里常有 `:` `/`）。 */
function safeName(text: string): string {
  return text.replace(/[\\/:*?"<>|]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "字幕"
}

type SubtitleMap = Record<string, string>

function loadMap(): SubtitleMap {
  try {
    const saved = Storage.get<SubtitleMap>(MAP_KEY)
    return saved && typeof saved === "object" ? saved : {}
  } catch { return {} }
}

/** 记住「这部剧用哪个字幕」（按剧名归一化后当键）。 */
export function rememberSubtitle(title: string, path: string): void {
  if (!title || !path) return
  try {
    const map = loadMap()
    map[safeName(title)] = path
    Storage.set(MAP_KEY, map)
  } catch { /* ignore */ }
}

export function recallSubtitle(title: string): string | null {
  const path = loadMap()[safeName(title)]
  if (!path) return null
  try { return FileManager.existsSync(path) ? path : null } catch { return null }
}

/** 把用户挑的字幕复制进字幕库（原文件可能在其他 App 的沙盒里，下次就没了）。 */
export function importSubtitle(title: string, sourcePath: string, episode?: number): string {
  const dir = ensureSubtitleDir()
  const ext = extOf(sourcePath) || "srt"
  const base = episode && episode > 1 ? `${safeName(title)}-${episode}` : safeName(title)
  const target = `${dir}/${base}.${ext}`
  try {
    if (sourcePath !== target) FileManager.copyFileSync(sourcePath, target)
    // VobSub 需要同名的 .sub 一起带过来
    if (ext === "idx") {
      const sibling = sourcePath.replace(/\.idx$/i, ".sub")
      if (FileManager.existsSync(sibling)) FileManager.copyFileSync(sibling, target.replace(/\.idx$/i, ".sub"))
    }
  } catch { /* 复制失败时仍然返回目标路径，让调用方去报错 */ }
  rememberSubtitle(title, target)
  return target
}

/**
 * 在字幕库里找这一集能用的字幕。
 * 优先级：vid > 剧名-集号 > 剧名（整部通用）> 子目录 `<剧名>/<集号>`。
 */
export function findSubtitle(options: { title: string; vid?: string; episode?: number }): string | null {
  const { title, vid, episode = 0 } = options
  const dir = subtitleDir()
  let names: string[] = []
  try {
    if (!FileManager.existsSync(dir)) return null
    names = FileManager.readDirectorySync(dir)
  } catch { return null }

  const files = names.filter(name => EXTS.includes(extOf(name)))
  const byStem = new Map<string, string>()
  for (const name of files) byStem.set(stemOf(name).toLowerCase(), `${dir}/${name}`)

  const wanted: string[] = []
  if (vid) wanted.push(vid)
  const safe = safeName(title)
  if (episode > 0) {
    wanted.push(`${safe}-${episode}`, `${safe} ${episode}`, `${safe} 第${episode}集`, `${safe}_${episode}`)
  }
  wanted.push(safe)

  for (const key of wanted) {
    const hit = byStem.get(key.toLowerCase())
    if (hit) return hit
  }

  // 子目录：`Snapisode字幕/<剧名>/12.srt`
  if (episode > 0) {
    const nested = `${dir}/${safe}/${episode}`
    for (const ext of EXTS) {
      try { if (FileManager.existsSync(`${nested}.${ext}`)) return `${nested}.${ext}` } catch { /* ignore */ }
    }
  }

  // 最后：按剧名记过的那份（用户手动导入过）
  const remembered = recallSubtitle(title)
  if (remembered) return remembered
  if (vid) {
    const exact = recallSubtitle(vid)
    if (exact) return exact
  }
  return null
}
