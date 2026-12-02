/**
 * 播放引擎 —— 新播放器 API（`VideoPlaybackController`，Scripting 3.3.0 / iOS 17+）的薄封装。
 *
 * 为什么换掉 `AVPlayer`：
 *   1. **能开的东西变多了**：新引擎自带 MP4/MKV/WebM 解封装，H.264/HEVC/**AV1/VP9**，
 *      AAC/AC3/EAC3/TrueHD/DTS/FLAC/ALAC/Opus/Vorbis/MP3 全在一个播放器里；
 *      `remux` 后端还能把 HEVC 塞进本地 HLS 窗口，HDR / 杜比视界也有专门的还原路径。
 *   2. **播放器自带全套控件**（`VideoPlaybackPlayer`）：进度、倍速 0.25–4、音量、音轨、字幕、
 *      弹幕、章节、画中画、后台音频、全屏 —— 这些以前全得自己拼，拼出来还不是系统观感。
 *   3. **字幕 / 弹幕是一等公民**：`loadSubtitles` / `loadSubtitleFile`（SRT/VTT/ASS/SSA/PGS/VobSub）、
 *      `loadDanmakuFile`（B 站 XML / dandanplay JSON）、延迟、字号、透明度都有现成开关。
 *
 * 本文件只负责「把一集资源放进去、把事件拿出来」，不做任何 UI：
 *   · 打开失败时**按后端自动回退**（auto → native → system，带请求头时只用 native 并再试一次软解）；
 *   · 事件统一转成回调，页面卸载时 `dispose()` 一次收干净实现。
 *
 * ⚠️ 真机实测（3.3.0 build 46）：
 *   · 本地 `http://127.0.0.1:<port>` 的解密代理地址，native 后端能正常拉流播放（bufferedUntil 会往前走）；
 *   · 纯本地文件 native / system 都能播；
 *   · **headless（`scripting-ts run`）下 native 会报「Prepare native video in the foreground or enable
 *     background audio」** —— 这是运行环境限制，App 内前台播放不受影响。做探针时临时把
 *     `backgroundAudioEnabled = true` 就能绕过去。
 */
import type { Playable } from "./player"

export type EngineCallbacks = {
  /** 播放状态变化（loading / ready / playing / paused / buffering / seeking / ended / failed） */
  onState?: (snapshot: VideoPlaybackSnapshot) => void
  /** 周期性进度（原生按秒级节奏发，不是逐帧） */
  onProgress?: (snapshot: VideoPlaybackSnapshot) => void
  /** 准备好（可以定位 / 起播） */
  onReady?: (snapshot: VideoPlaybackSnapshot) => void
  onEnded?: () => void
  onError?: (message: string) => void
  onTracks?: (tracks: readonly VideoPlaybackTrack[]) => void
}

/** 去掉 `Error: ` 前缀，给用户看的短消息 */
export function engineMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  const trimmed = text.replace(/^Error:\s*/, "").trim()
  return trimmed || "未知错误"
}

export class PlayerEngine {
  readonly controller: VideoPlaybackController
  private offs: (() => void)[] = []
  private opened = false
  private closed = false
  private callbacks: EngineCallbacks

  constructor(callbacks: EngineCallbacks = {}) {
    this.callbacks = callbacks
    this.controller = new VideoPlaybackController()
    const listen = <E extends keyof VideoPlaybackEvents>(event: E, handler: (value: VideoPlaybackEvents[E]) => void) => {
      try {
        this.offs.push(this.controller.on(event, value => { if (!this.closed) handler(value) }))
      } catch { /* 事件订阅失败不该带崩页面 */ }
    }
    listen("state", snapshot => this.callbacks.onState?.(snapshot))
    listen("progress", snapshot => this.callbacks.onProgress?.(snapshot))
    listen("ready", snapshot => this.callbacks.onReady?.(snapshot))
    listen("ended", () => this.callbacks.onEnded?.())
    listen("error", value => this.callbacks.onError?.(value.message || "播放出错"))
    listen("tracks", value => this.callbacks.onTracks?.(value.tracks))
  }

  get state(): VideoPlaybackState { return this.controller.state }
  get position(): number { return Number(this.controller.position) || 0 }
  get duration(): number { return Number(this.controller.duration) || 0 }
  get mediaInfo(): VideoPlaybackInfo { return this.controller.mediaInfo }

  /** 实际播放分辨率（来自轨道信息，比「档位标签」可信） */
  videoSize(): { width: number; height: number } | null {
    try {
      const tracks = this.controller.mediaInfo?.tracks ?? []
      const video = tracks.find(track => track.kind === "video")
      if (video?.width && video.height) return { width: video.width, height: video.height }
    } catch { /* mediaInfo 在没开播时可能不可读 */ }
    return null
  }

  /**
   * 打开一集。
   *
   * 回退顺序（每一档都先 `stop()`，否则旧源会占着解码器）：
   *   · 带请求头（Pornhub 这类防盗链直链）→ native → native + 软解
   *     ⚠️ `system` 后端**显式拒绝**自定义请求头，所以带头的源只有 native 一条路。
   *   · 离线下载的 HLS（本地 `.ts` 拼接文件）→ system → native → auto
   *     文档里 native 的封装列表只写了 MP4/MKV/MOV/WebM，TS 不保底；system（AVPlayer）历来能播。
   *   · 其余（本地解密代理 / 本地 mp4）→ auto → native → system
   *     auto 会自己挑：普通媒体走 native、无自定义头的 HLS 走 system。
   */
  async open(playable: Playable, startAt = 0): Promise<VideoPlaybackInfo> {
    const headers = playable.headers && Object.keys(playable.headers).length ? playable.headers : undefined
    const lower = playable.url.split("?")[0].toLowerCase()
    const transportStream = lower.endsWith(".ts") || lower.endsWith(".m2ts")
    const attempts: VideoPlaybackOpenOptions[] = headers
      ? [{ backend: "native", headers }, { backend: "native", headers, decoder: "software" }]
      : transportStream
        ? [{ backend: "system" }, { backend: "native" }, { backend: "auto" }]
        : [{ backend: "auto" }, { backend: "native" }, { backend: "system" }]

    let lastError: unknown = null
    for (const options of attempts) {
      if (this.closed) throw new Error("播放器已关闭")
      try {
        await this.stop()
        const info = await this.controller.open(playable.url, options)
        this.opened = true
        if (startAt > 1) {
          // 接着上次看：定位失败就从头播，不要因此报错
          try { await this.controller.seek(startAt) } catch { /* ignore */ }
        }
        return info
      } catch (error) {
        lastError = error
      }
    }
    throw new Error(engineMessage(lastError))
  }

  /** 停掉当前源（之后还能 open 另一集）。 */
  async stop(): Promise<void> {
    if (!this.opened) return
    this.opened = false
    try { await this.controller.stop() } catch { /* 旧源已经死掉时 stop 会 reject，忽略即可 */ }
  }

  async play(): Promise<void> { await this.controller.play() }

  /** 暂停是同步的，且**随时可调**（页面收起 / 退出时用） */
  pause(): void { try { this.controller.pause() } catch { /* ignore */ } }

  async seek(seconds: number): Promise<number> { return await this.controller.seek(Math.max(0, seconds)) }

  /** `ended` 之后再播要**先 seek(0)**：原生媒体不会自己回卷。 */
  async replay(): Promise<void> {
    try { await this.controller.seek(0) } catch { /* ignore */ }
    await this.play()
  }

  setRate(rate: number): void { try { this.controller.playbackRate = rate } catch { /* ignore */ } }
  setVolume(volume: number): void { try { this.controller.volume = volume } catch { /* ignore */ } }
  setBackgroundAudio(enabled: boolean): void { try { this.controller.backgroundAudioEnabled = enabled } catch { /* ignore */ } }
  get backgroundAudio(): boolean { try { return this.controller.backgroundAudioEnabled } catch { return false } }

  // ---- 音轨 / 字幕 ----

  async tracks(): Promise<readonly VideoPlaybackTrack[]> {
    try { return await this.controller.getTracks() } catch { return [] }
  }

  async selectAudioTrack(id: string): Promise<void> { await this.controller.selectAudioTrack(id) }
  async selectSubtitleTrack(id: string | null): Promise<void> { await this.controller.selectSubtitleTrack(id) }

  /** 外挂字幕文件：SRT / VTT / ASS / SSA / PGS(.sup) / VobSub(.idx，需同名 .sub) */
  async loadSubtitleFile(path: string, trackIndex?: number): Promise<void> {
    await this.controller.loadSubtitleFile(path, trackIndex)
  }
  async loadSubtitleText(text: string, format: "srt" | "vtt" | "ass" | "ssa"): Promise<void> {
    await this.controller.loadSubtitles(text, format)
  }
  clearSubtitles(): void { try { this.controller.clearSubtitles() } catch { /* ignore */ } }
  set subtitlesEnabled(value: boolean) { try { this.controller.subtitlesEnabled = value } catch { /* ignore */ } }
  get subtitlesEnabled(): boolean { try { return this.controller.subtitlesEnabled } catch { return false } }
  set subtitleDelay(value: number) { try { this.controller.subtitleDelay = value } catch { /* ignore */ } }
  get subtitleDelay(): number { try { return this.controller.subtitleDelay } catch { return 0 } }
  setSubtitleSize(fontSize: number): void {
    try { this.controller.setSubtitleStyle({ fontSize, position: "bottom" }) } catch { /* ignore */ }
  }

  // ---- 弹幕 ----

  async loadDanmakuFile(path: string, format?: "json" | "xml"): Promise<VideoDanmakuImportReport> {
    return await this.controller.loadDanmakuFile(path, format)
  }
  /** 直接喂评论数组（红果原生弹幕走这条） */
  async loadDanmaku(comments: readonly VideoDanmakuComment[]): Promise<void> {
    await this.controller.loadDanmaku(comments)
  }
  async loadDanmakuText(text: string, format: "json" | "xml"): Promise<VideoDanmakuImportReport> {
    return await this.controller.loadDanmakuText(text, format)
  }
  clearDanmaku(): void { try { this.controller.clearDanmaku() } catch { /* ignore */ } }
  setDanmakuStyle(options: { speed?: number; area?: number; blockedWords?: readonly string[]; blockedAuthors?: readonly string[] }): void {
    try { this.controller.setDanmakuStyle(options) } catch { /* ignore */ }
  }

  set danmakuEnabled(value: boolean) { try { this.controller.danmakuEnabled = value } catch { /* ignore */ } }
  get danmakuEnabled(): boolean { try { return this.controller.danmakuEnabled } catch { return false } }
  set danmakuOpacity(value: number) { try { this.controller.danmakuOpacity = value } catch { /* ignore */ } }
  get danmakuOpacity(): number { try { return this.controller.danmakuOpacity } catch { return 1 } }

  // ---- 画中画 / 取帧 ----

  pipState(): VideoPictureInPictureState | null {
    try { return this.controller.getPictureInPictureState() } catch { return null }
  }
  async startPictureInPicture(): Promise<void> { await this.controller.startPictureInPicture() }
  stopPictureInPicture(): void { try { this.controller.stopPictureInPicture() } catch { /* ignore */ } }

  /** 当前画面（不含字幕 / 弹幕 / 控件），保存到相册由页面决定 */
  async snapshot(): Promise<UIImage> { return await this.controller.snapshot() }

  /** 彻底收摊：摘监听 + 释放解码器与本地文件租约。 */
  async dispose(): Promise<void> {
    if (this.closed) return
    this.closed = true
    for (const off of this.offs) { try { off() } catch { /* ignore */ } }
    this.offs = []
    try { await this.controller.dispose() } catch { /* 已经 dispose 过 / 源被换掉时忽略 */ }
  }
}
