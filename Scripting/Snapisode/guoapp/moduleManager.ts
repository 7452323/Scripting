import * as crypto from "node:crypto"
import * as vm from "node:vm"
import { Buffer } from "node:buffer"
import { fetch } from "scripting"
import { transformSyncModuleToAsync } from "./asyncifier"
import { ModuleHostRuntime } from "./hostBridge"
import { isValidModuleId, isValidSha256Hex, validateExternalHttpUrl } from "./security"
import type {
  Category,
  DanmakuCommentItem,
  DiagnosticEntry,
  Drama,
  DramaDetailResult,
  DramaPage,
  InstalledModuleInfo,
  MediaResult,
  ModuleIndexEntry,
  ModuleManifest,
  RankingPage,
} from "./types"

const MODULE_INDEX_URLS = [
  "https://raw.githubusercontent.com/guoapp-modules/index/main/index.json",
  "https://cdn.jsdelivr.net/gh/guoapp-modules/index@main/index.json",
  "https://fastly.jsdelivr.net/gh/guoapp-modules/index@main/index.json",
  "https://testingcf.jsdelivr.net/gh/guoapp-modules/index@main/index.json",
]

const MODULE_FILE_PATTERNS = [
  (repo: string, tag: string, file: string) => `https://raw.githubusercontent.com/${repo}/${tag}/${file}`,
  (repo: string, tag: string, file: string) => `https://cdn.jsdelivr.net/gh/${repo}@${tag}/${file}`,
  (repo: string, tag: string, file: string) => `https://fastly.jsdelivr.net/gh/${repo}@${tag}/${file}`,
  (repo: string, tag: string, file: string) => `https://testingcf.jsdelivr.net/gh/${repo}@${tag}/${file}`,
]

const MAX_MANIFEST_BYTES = 64 * 1024
const MAX_ENTRY_BYTES = 4 * 1024 * 1024
const MAX_ZIP_BYTES = 8 * 1024 * 1024

const BUNDLED_JSEXAMPLE_MANIFEST: ModuleManifest = {
  id: "jsexample",
  name: "JS 示例",
  version: "1.0.0",
  description: "假数据示例模块，不访问网络，可用于测试界面与模块规范",
  runtime: "js",
  api: 1,
  adult: false,
  hosts: [],
  capabilities: ["search"],
  allowEmptyCatalog: true,
}

const BUNDLED_JSEXAMPLE_CODE = `const categories = [
  { id: "romance", name: "言情" },
  { id: "suspense", name: "悬疑" },
];
const dramasPerPage = 12;
const pages = 3;
const episodes = 8;

function validCategory(category) {
  return category === "" || categories.some((entry) => entry.id === category);
}

function drama(sourceId) {
  const title = "JS 示例短剧 " + sourceId;
  return {
    id: host.dramaId(sourceId),
    source: host.source,
    sourceId,
    title,
    name: title,
    desc: "JS 示例模块生成的演示数据。你可以在「我的 › 站源模块」中安装在线仓库或本地 .zip 站源模块。",
    intro: "JS 示例模块生成的演示数据。",
    totalEpisode: episodes,
    tags: ["示例", "离线演示"],
    releaseStatus: "已完结",
  };
}

function dramaPage(page, sourceId) {
  if (page < 1 || page > pages) {
    return { items: [], hasMore: false };
  }
  const items = [];
  for (let offset = 1; offset <= dramasPerPage; offset++) {
    items.push(drama(sourceId((page - 1) * dramasPerPage + offset)));
  }
  return { items, hasMore: page < pages };
}

module.exports = {
  validCategory,
  categories() {
    return categories;
  },
  catalogPage(page, category) {
    if (!validCategory(category)) {
      throw new Error("JS 示例模块没有分类 " + category);
    }
    const prefix = category || categories[0].id;
    return dramaPage(page, (index) => prefix + "-" + index);
  },
  search(page, query) {
    if (query.trim() === "") {
      return { items: [], hasMore: false };
    }
    return dramaPage(page, (index) => "search-" + index);
  },
  detail(sourceId) {
    if (sourceId.trim() === "") {
      throw new Error("JS 示例模块剧集 ID 为空");
    }
    const chapters = [];
    for (let episode = 1; episode <= episodes; episode++) {
      chapters.push({
        id: host.chapterId(sourceId, String(episode)),
        source: host.source,
        title: "第 " + episode + " 集",
        currentEpisode: episode,
      });
    }
    return { drama: drama(sourceId), chapters };
  },
  resolveMedia() {
    throw new Error("JS 示例模块只有假数据，不能播放；请安装在线站源模块后播放");
  },
};
`

interface LoadedModuleInstance {
  info: InstalledModuleInfo
  exports: Record<string, any>
  hostRuntime: ModuleHostRuntime
}

export class ModuleManager {
  private readonly loaded = new Map<string, LoadedModuleInstance>()
  private onLog?: (level: DiagnosticEntry["level"], source: string, message: string) => void
  private onChanged?: () => void

  setLogger(logger: (level: DiagnosticEntry["level"], source: string, message: string) => void) {
    this.onLog = logger
  }

  setOnChanged(listener: () => void) {
    this.onChanged = listener
  }

  private notifyChanged() {
    this.onChanged?.()
  }

  private baseDir(): string {
    const root = FileManager.appGroupDocumentsDirectory || FileManager.documentsDirectory
    return `${root}/guoapp_scripting`
  }

  modulesRoot(): string {
    return `${this.baseDir()}/modules`
  }

  private disabledSet(): Set<string> {
    const list = Storage.get<string[]>("guoapp.modules.disabled") ?? []
    return new Set(Array.isArray(list) ? list : [])
  }

  private saveDisabledSet(set: Set<string>): void {
    Storage.set("guoapp.modules.disabled", Array.from(set))
  }

  private removedBundledSet(): Set<string> {
    const list = Storage.get<string[]>("guoapp.modules.bundledRemoved") ?? []
    return new Set(Array.isArray(list) ? list : [])
  }

  private saveRemovedBundledSet(set: Set<string>): void {
    Storage.set("guoapp.modules.bundledRemoved", Array.from(set))
  }

  async init(): Promise<void> {
    const root = this.modulesRoot()
    if (!(await FileManager.exists(root))) {
      await FileManager.createDirectory(root, true)
    }
    await this.ensureBundledSeeded()
    await this.reloadAll()
  }

  private async ensureBundledSeeded(): Promise<void> {
    const removed = this.removedBundledSet()
    if (removed.has("jsexample")) return
    const dir = `${this.modulesRoot()}/jsexample`
    const manifestPath = `${dir}/manifest.json`
    const entryPath = `${dir}/main.js`
    if (!(await FileManager.exists(manifestPath)) || !(await FileManager.exists(entryPath))) {
      if (!(await FileManager.exists(dir))) {
        await FileManager.createDirectory(dir, true)
      }
      await FileManager.writeAsString(manifestPath, JSON.stringify(BUNDLED_JSEXAMPLE_MANIFEST, null, 2))
      await FileManager.writeAsString(entryPath, BUNDLED_JSEXAMPLE_CODE)
    }
  }

  validateManifest(rawText: string): ModuleManifest {
    if (Buffer.byteLength(rawText, "utf8") > MAX_MANIFEST_BYTES) {
      throw new Error("manifest.json 超过 64 KB 限制")
    }
    const manifest = JSON.parse(rawText) as ModuleManifest
    if (!manifest || typeof manifest !== "object") throw new Error("manifest.json 无效")
    if (!isValidModuleId(manifest.id)) {
      throw new Error("模块标识只能用小写字母、数字、下划线和连字符，最长 32 个字符")
    }
    if (!manifest.name || !String(manifest.name).trim()) {
      throw new Error("模块缺少名称")
    }
    if (manifest.runtime !== "js") {
      throw new Error(`不支持的模块运行时: ${String(manifest.runtime)}`)
    }
    if (manifest.api !== 1) {
      throw new Error(`模块接口版本为 ${String(manifest.api)}，当前仅支持 1`)
    }
    if (typeof manifest.adult !== "boolean") {
      throw new Error("模块缺少 adult 布尔声明")
    }
    if (!Array.isArray(manifest.hosts)) {
      manifest.hosts = []
    }
    if (manifest.mediaAuthPaths) {
      for (const p of manifest.mediaAuthPaths) {
        if (typeof p !== "string" || !p.startsWith("/")) {
          throw new Error("mediaAuthPaths 每一项须以 / 开头")
        }
      }
    }
    return manifest
  }

  private compileModule(manifest: ModuleManifest, rawCode: string, path: string, enabled: boolean): LoadedModuleInstance {
    if (Buffer.byteLength(rawCode, "utf8") > MAX_ENTRY_BYTES) {
      throw new Error("main.js 超过 4 MB 限制")
    }
    const asyncCode = transformSyncModuleToAsync(rawCode)
    const hostRuntime = new ModuleHostRuntime({
      manifest,
      onLog: (level, source, msg) => this.onLog?.(level, source, msg),
    })
    const hostObj = hostRuntime.createHostObject()

    const moduleObj: { exports: Record<string, any> } = { exports: {} }
    const sandbox = {
      module: moduleObj,
      exports: moduleObj.exports,
      host: hostObj,
      console: {
        log: (...args: unknown[]) => this.onLog?.("info", manifest.id, args.map(String).join(" ")),
        warn: (...args: unknown[]) => this.onLog?.("warn", manifest.id, args.map(String).join(" ")),
        error: (...args: unknown[]) => this.onLog?.("error", manifest.id, args.map(String).join(" ")),
      },
      JSON,
      Math,
      Date,
      Array,
      Object,
      String,
      Number,
      Boolean,
      RegExp,
      Map,
      Set,
      Promise,
      Error,
      TypeError,
      RangeError,
      BigInt,
      Uint8Array,
      parseInt,
      parseFloat,
      isNaN,
      isFinite,
      encodeURIComponent,
      decodeURIComponent,
      encodeURI,
      decodeURI,
    }
    const context = vm.createContext(sandbox)
    const wrapped = `(function(module, exports, host) {\n${asyncCode}\n})`
    const loader = vm.runInContext(wrapped, context, {
      filename: `${manifest.id}/main.js`,
      timeout: 5000,
    })
    loader(moduleObj, moduleObj.exports, hostObj)

    return {
      info: {
        id: manifest.id,
        manifest,
        enabled,
        bundled: manifest.id === "jsexample",
        path,
      },
      exports: moduleObj.exports,
      hostRuntime,
    }
  }

  async reloadAll(): Promise<InstalledModuleInfo[]> {
    this.loaded.clear()
    const root = this.modulesRoot()
    if (!(await FileManager.exists(root))) return []
    const entries = await FileManager.readDirectory(root, false)
    const disabled = this.disabledSet()

    for (const name of entries) {
      if (name.startsWith(".")) continue
      const dir = `${root}/${name}`
      if (!(await FileManager.isDirectory(dir))) continue
      const manifestPath = `${dir}/manifest.json`
      const entryPath = `${dir}/main.js`
      try {
        const rawManifest = await FileManager.readAsString(manifestPath)
        const manifest = this.validateManifest(rawManifest)
        if (manifest.id !== name) {
          throw new Error(`模块目录名 ${name} 与清单 id ${manifest.id} 不一致`)
        }
        const rawCode = await FileManager.readAsString(entryPath)
        const instance = this.compileModule(manifest, rawCode, dir, !disabled.has(manifest.id))
        this.loaded.set(manifest.id, instance)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        this.onLog?.("error", name, `加载模块失败: ${msg}`)
        this.loaded.set(name, {
          info: {
            id: name,
            manifest: {
              id: name,
              name,
              version: "0.0.0",
              runtime: "js",
              api: 1,
              adult: false,
              hosts: [],
            },
            enabled: false,
            bundled: name === "jsexample",
            path: dir,
            error: msg,
          },
          exports: {},
          hostRuntime: new ModuleHostRuntime({
            manifest: {
              id: name,
              name,
              version: "0.0.0",
              runtime: "js",
              api: 1,
              adult: false,
              hosts: [],
            },
          }),
        })
      }
    }
    return this.listModules()
  }

  listModules(): InstalledModuleInfo[] {
    return Array.from(this.loaded.values())
      .map((m) => m.info)
      .sort((a, b) => {
        if (a.id === "jsexample" && b.id !== "jsexample") return 1
        if (b.id === "jsexample" && a.id !== "jsexample") return -1
        return a.manifest.name.localeCompare(b.manifest.name, "zh-Hans-CN")
      })
  }

  listEnabledModules(): InstalledModuleInfo[] {
    return this.listModules().filter((m) => m.enabled && !m.error)
  }

  getModule(id: string): InstalledModuleInfo | undefined {
    return this.loaded.get(id)?.info
  }

  hasCapability(id: string, cap: string): boolean {
    const mod = this.loaded.get(id)
    if (!mod || !mod.info.enabled || mod.info.error) return false
    const caps = mod.info.manifest.capabilities || []
    return caps.includes(cap) || typeof mod.exports[cap] === "function"
  }

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    const set = this.disabledSet()
    if (enabled) set.delete(id)
    else set.add(id)
    this.saveDisabledSet(set)
    const mod = this.loaded.get(id)
    if (mod) mod.info.enabled = enabled
    this.notifyChanged()
  }

  async uninstall(id: string): Promise<void> {
    if (!isValidModuleId(id)) throw new Error("模块标识无效")
    const dir = `${this.modulesRoot()}/${id}`
    if (await FileManager.exists(dir)) {
      await FileManager.remove(dir)
    }
    this.loaded.delete(id)
    const disabled = this.disabledSet()
    disabled.delete(id)
    this.saveDisabledSet(disabled)
    if (id === "jsexample") {
      const removed = this.removedBundledSet()
      removed.add("jsexample")
      this.saveRemovedBundledSet(removed)
    }
    this.notifyChanged()
  }

  async installFiles(manifestText: string, codeText: string): Promise<InstalledModuleInfo> {
    const manifest = this.validateManifest(manifestText)
    // Dry-run compile before writing to disk
    this.compileModule(manifest, codeText, `${this.modulesRoot()}/${manifest.id}`, true)

    const targetDir = `${this.modulesRoot()}/${manifest.id}`
    const stagingDir = `${this.modulesRoot()}/.${manifest.id}.installing`
    if (await FileManager.exists(stagingDir)) await FileManager.remove(stagingDir)
    await FileManager.createDirectory(stagingDir, true)
    try {
      await FileManager.writeAsString(`${stagingDir}/manifest.json`, manifestText)
      await FileManager.writeAsString(`${stagingDir}/main.js`, codeText)
      if (await FileManager.exists(targetDir)) await FileManager.remove(targetDir)
      await FileManager.rename(stagingDir, targetDir)
    } finally {
      if (await FileManager.exists(stagingDir)) {
        try {
          await FileManager.remove(stagingDir)
        } catch {}
      }
    }

    if (manifest.id === "jsexample") {
      const removed = this.removedBundledSet()
      removed.delete("jsexample")
      this.saveRemovedBundledSet(removed)
    }
    await this.reloadAll()
    const installed = this.getModule(manifest.id)
    if (!installed || installed.error) {
      throw new Error(installed?.error || "模块安装后未能加载")
    }
    this.notifyChanged()
    return installed
  }

  async installFromZipFile(zipPath: string): Promise<InstalledModuleInfo> {
    const stat = await FileManager.stat(zipPath)
    if (stat.size > MAX_ZIP_BYTES) {
      throw new Error("模块压缩包超过 8 MB 限制")
    }
    const extractDir = `${FileManager.temporaryDirectory}/guoapp_unzip_${crypto.randomBytes(8).toString("hex")}`
    try {
      await Archive.extractZip({
        sourcePath: zipPath,
        destinationPath: extractDir,
        overwrite: "error",
        maxEntries: 64,
        maxEntryUncompressedBytes: MAX_ENTRY_BYTES,
        maxUncompressedBytes: MAX_ZIP_BYTES,
        maxExpansionRatio: 50,
      })

      let manifestPath = `${extractDir}/manifest.json`
      let entryPath = `${extractDir}/main.js`
      if (!(await FileManager.exists(manifestPath))) {
        const items = await FileManager.readDirectory(extractDir, false)
        const dirs: string[] = []
        for (const item of items) {
          if (item.startsWith(".") || item === "__MACOSX") continue
          const full = `${extractDir}/${item}`
          if (await FileManager.isDirectory(full)) dirs.push(full)
        }
        if (dirs.length === 1) {
          manifestPath = `${dirs[0]}/manifest.json`
          entryPath = `${dirs[0]}/main.js`
        }
      }
      if (!(await FileManager.exists(manifestPath)) || !(await FileManager.exists(entryPath))) {
        throw new Error("压缩包根目录或唯一子目录中缺少 manifest.json 或 main.js")
      }
      const manifestText = await FileManager.readAsString(manifestPath)
      const codeText = await FileManager.readAsString(entryPath)
      return await this.installFiles(manifestText, codeText)
    } finally {
      if (await FileManager.exists(extractDir)) {
        try {
          await FileManager.remove(extractDir)
        } catch {}
      }
    }
  }

  async installFromZipUrl(rawUrl: string): Promise<InstalledModuleInfo> {
    const parsed = validateExternalHttpUrl(rawUrl, true)
    const res = await fetch(parsed.href)
    if (!res.ok) throw new Error(`下载失败: HTTP ${res.status}`)
    const buf = new Uint8Array(await res.arrayBuffer())
    if (buf.length === 0 || buf.length > MAX_ZIP_BYTES) {
      throw new Error("安装包大小无效或超过 8 MB")
    }
    const tmpZip = `${FileManager.temporaryDirectory}/guoapp_dl_${crypto.randomBytes(8).toString("hex")}.zip`
    try {
      await FileManager.writeAsBytes(tmpZip, buf)
      return await this.installFromZipFile(tmpZip)
    } finally {
      if (await FileManager.exists(tmpZip)) {
        try {
          await FileManager.remove(tmpZip)
        } catch {}
      }
    }
  }

  async fetchOnlineIndex(): Promise<{ items: ModuleIndexEntry[]; mirrorIndex: number }> {
    const errors: string[] = []
    for (let i = 0; i < MODULE_INDEX_URLS.length; i++) {
      try {
        const res = await fetch(MODULE_INDEX_URLS[i])
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const data = (await res.json()) as { format: number; modules: ModuleIndexEntry[] }
        if (!data || data.format !== 1 || !Array.isArray(data.modules)) {
          throw new Error("索引格式无效")
        }
        const valid = data.modules.filter(
          (m) =>
            m.api === 1 &&
            isValidModuleId(m.id) &&
            /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(m.repo) &&
            /^v\d+\.\d+\.\d+$/.test(m.tag) &&
            isValidSha256Hex(m.sha256?.["manifest.json"] || "") &&
            isValidSha256Hex(m.sha256?.["main.js"] || "")
        )
        return { items: valid, mirrorIndex: i }
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err))
      }
    }
    throw new Error(`读取在线仓库索引失败: ${errors.join("；")}`)
  }

  private async fetchVerifiedStoreFile(
    entry: ModuleIndexEntry,
    file: "manifest.json" | "main.js",
    preferredMirror: number,
    maxBytes: number
  ): Promise<string> {
    const expectedHash = entry.sha256[file].toLowerCase()
    const errs: string[] = []
    for (let offset = 0; offset < MODULE_FILE_PATTERNS.length; offset++) {
      const idx = (preferredMirror + offset) % MODULE_FILE_PATTERNS.length
      const url = MODULE_FILE_PATTERNS[idx](entry.repo, entry.tag, file)
      try {
        const res = await fetch(url)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const rawBytes = new Uint8Array(await res.arrayBuffer())
        if (rawBytes.length > maxBytes) throw new Error("文件过大")
        const actualHash = crypto.createHash("sha256").update(rawBytes).digest("hex")
        if (actualHash !== expectedHash) {
          throw new Error("SHA-256 校验不匹配")
        }
        return Buffer.from(rawBytes).toString("utf8")
      } catch (err) {
        errs.push(err instanceof Error ? err.message : String(err))
      }
    }
    throw new Error(`下载 ${entry.name} 的 ${file} 失败: ${errs.join("；")}`)
  }

  async installFromStore(entry: ModuleIndexEntry, preferredMirror = 0): Promise<InstalledModuleInfo> {
    const manifestText = await this.fetchVerifiedStoreFile(entry, "manifest.json", preferredMirror, MAX_MANIFEST_BYTES)
    const codeText = await this.fetchVerifiedStoreFile(entry, "main.js", preferredMirror, MAX_ENTRY_BYTES)
    const parsed = this.validateManifest(manifestText)
    if (parsed.id !== entry.id) {
      throw new Error(`索引条目 ${entry.id} 与模块清单 ${parsed.id} 不符`)
    }
    return await this.installFiles(manifestText, codeText)
  }

  private async invoke<T>(id: string, fnName: string, ...args: unknown[]): Promise<T> {
    const mod = this.loaded.get(id)
    if (!mod) throw new Error(`站源 ${id} 未安装`)
    if (!mod.info.enabled) throw new Error(`站源 ${mod.info.manifest.name} 已停用`)
    if (mod.info.error) throw new Error(mod.info.error)
    const fn = mod.exports[fnName]
    if (typeof fn !== "function") {
      throw new Error(`站源 ${mod.info.manifest.name} 不支持 ${fnName}`)
    }
    return (await fn.apply(mod.exports, args)) as T
  }

  async categories(id: string, force = false): Promise<Category[]> {
    const raw = await this.invoke<Category[] | { items: Category[]; incomplete?: boolean }>(id, "categories", force)
    if (Array.isArray(raw)) return raw
    if (raw && Array.isArray(raw.items)) return raw.items
    return []
  }

  async catalogPage(id: string, page: number, category: string): Promise<DramaPage> {
    return await this.invoke<DramaPage>(id, "catalogPage", page, category)
  }

  async search(id: string, page: number, query: string): Promise<DramaPage> {
    return await this.invoke<DramaPage>(id, "search", page, query)
  }

  async suggestions(id: string, query: string): Promise<string[]> {
    if (!this.hasCapability(id, "suggestions")) return []
    const res = await this.invoke<string[]>(id, "suggestions", query)
    return Array.isArray(res) ? res : []
  }

  async detail(id: string, sourceId: string): Promise<DramaDetailResult> {
    return await this.invoke<DramaDetailResult>(id, "detail", sourceId)
  }

  async rankingPage(id: string, boardId: string, page: number): Promise<RankingPage> {
    return await this.invoke<RankingPage>(id, "rankingPage", boardId, page)
  }

  async resolveMedia(
    id: string,
    drama: Drama,
    chapter: DramaDetailResult["chapters"][number],
    index: number,
    total: number
  ): Promise<MediaResult> {
    const task = {
      dramaId: drama.id,
      dramaTitle: drama.title || drama.name || "短剧",
      chapter,
      index,
      total,
      outPath: "",
      releaseStatus: drama.releaseStatus || "",
      downloadQuality: 0,
    }
    return await this.invoke<MediaResult>(id, "resolveMedia", task)
  }

  async accountCommand<T = any>(id: string, command: string, input?: unknown): Promise<T> {
    return await this.invoke<T>(id, "account", command, input)
  }

  async danmaku(
    id: string,
    drama: Drama,
    chapter: DramaDetailResult["chapters"][number],
    index: number,
    total: number
  ): Promise<DanmakuCommentItem[]> {
    if (!this.hasCapability(id, "danmaku")) return []
    const task = {
      dramaId: drama.id,
      dramaTitle: drama.title || drama.name || "短剧",
      chapter,
      index,
      total,
      outPath: "",
    }
    const ids = await this.invoke<{ series?: string; video?: string } | null>(id, "danmakuIds", task)
    if (!ids || !ids.video) return []
    const comments = await this.invoke<any[]>(id, "danmaku", ids.series || "", ids.video, 0, 3600000)
    if (!Array.isArray(comments)) return []
    return comments
      .map((c, idx) => ({
        id: String(c.id ?? idx),
        time: typeof c.timeMs === "number" ? c.timeMs / 1000 : Number(c.time ?? 0),
        text: String(c.text ?? c.content ?? "").trim(),
        mode: (c.mode === "top" || c.mode === "bottom" || c.mode === "reverse" ? c.mode : "scroll") as DanmakuCommentItem["mode"],
        color: typeof c.color === "string" ? c.color : "#FFFFFF",
      }))
      .filter((c) => c.text.length > 0 && Number.isFinite(c.time))
  }

  getMediaAuthProvider(id: string) {
    const mod = this.loaded.get(id)
    if (!mod || !mod.info.manifest.mediaAuthPaths?.length) return undefined
    if (typeof mod.exports.mediaAuthorization !== "function") return undefined
    const paths = mod.info.manifest.mediaAuthPaths
    return async (address: string, referer: string) => {
      try {
        const u = new URL(address)
        if (!paths.some((p) => u.pathname.startsWith(p))) return null
        return await mod.exports.mediaAuthorization(address, referer)
      } catch {
        return null
      }
    }
  }
}

export const moduleManager = new ModuleManager()
