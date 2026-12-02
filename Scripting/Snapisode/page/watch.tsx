// 「播放页」—— 点播放后进入的**页面**：
//
//   ┌──────────────────────────────┐
//   │  视频区（内置全套控件）         │  ← VideoPlaybackPlayer + 自建 上一集/选集/下一集
//   └──────────────────────────────┘
//     剧名 / 第 N 集 / 分辨率 / 共 N 集
//     操作条：上一集 · 选集 · 下一集 · 横屏 · 播放设置（音轨/字幕/弹幕/后台音频/画中画）
//     题材标签 / 剧情简介 / 选集（分页，滑到底自动翻）
//
// ⚠️⚠️ 换播放器（1.55）后仍要守的几条：
//   1. **源必须先 open 成功、再挂播放器视图**（`loaded` 门控）。
//      在 AVPlayer 时代先挂视图后装源会「只有声音没画面」；新引擎同样建议先准备再挂。
//   2. **选集必须分页**：200 集的剧全铺出来要滚好几屏，还会把整页 LazyVGrid 全部构建。
//   3. **收起 / 关掉脚本时必须自己把播放停下来**：播放器是原生对象、不挂 React 树，
//      音频会话又是 playback 类别（允许后台出声）—— 不管就是「界面都收起来了，声音还在响」。
//      做法：把 suspend / resume / finish 登记进 `playback.ts`，由 index.tsx 在收起 / 退出时统一叫停。
//      ⚠️ 例外：画中画正在放、或用户开了「后台音频」，这时候**不能停**（那正是他要的）。
//   4. **第一集可以是「还没准备好的 Promise」**：详情页不等播放地址就推开本页（= 点播放秒进）。
//   5. **提前准备好下一集**：起播后 + 看到一半时各预取一次（`prefetch`）。
//
// 会话所有权：`take` 的结果才能 release 上一个；卸载时先摘回调再 release。

import { Button, Device, GeometryReader, HStack, Image, LazyVGrid, List, NavigationStack, ProgressView, ScrollView, Section, Stepper, Text, Toggle, VideoPlaybackPlayer, VStack, ZStack, useEffect, useMemo, useRef, useState } from "scripting"
import { ACCENT, Chip, GRID_SPACING, PAGE_BOTTOM_PADDING, PAGE_PADDING, PageBackground, SECTION_SPACING, SectionHeading, TagLabel } from "../design"
import { EpisodePicker, type Playable, type Playlist, type PlaylistEntry } from "../player"
import { PlayerEngine, engineMessage, type EngineCallbacks } from "../playback-engine"
import { registerPlayback } from "../playback"
import { findSubtitle, importSubtitle, subtitleFileName } from "../subtitles"
import { danmakuFileName, findDanmaku, importDanmaku, loadDanmakuStyle, saveDanmakuStyle } from "../danmaku"
import { episodeDanmaku } from "../client"

/** 播放倍速记忆（上游行为：倍速会记住）。 */
const RATE_KEY = "snapisode_playback_rate_v1"
function loadRate(): number {
  const value = Storage.get<number>(RATE_KEY)
  return typeof value === "number" && value >= 0.5 && value <= 3 ? value : 1
}
function saveRate(value: number): void {
  Storage.set(RATE_KEY, value)
}

/** 视频区高度：和参考脚本一致（不是全屏，下面留给选集与简介）。 */
const PLAYER_HEIGHT = 220
const REPORT_INTERVAL_MS = 12000
const PREFETCH_TTL_MS = 5 * 60 * 1000
/** 看过这一比例就先把下一集备好（用户要求：超过 50%）。 */
const PREFETCH_AT = 0.5
/** 倒数几秒后自动播放下一集 */
const COUNTDOWN = 4
/** 选集分页：每页集数（5 列 × 6 行）。 */
const EPISODE_PAGE_SIZE = 30
const EPISODE_COLUMNS = 5

export function WatchPage({ playlist, meta }: {
  playlist: Playlist
  meta?: { intro?: string; tags?: string[] }
}) {
  // 只负责量尺寸：宽 > 高（横过来）就自动切全屏，不需要用户再点按钮
  return <GeometryReader>{proxy => (
    <WatchView playlist={playlist} meta={meta} width={proxy.size.width} height={proxy.size.height} />
  )}</GeometryReader>
}

function WatchView({ playlist, meta, width, height }: {
  playlist: Playlist
  meta?: { intro?: string; tags?: string[] }
  width: number
  height: number
}) {
  /** 视频真实宽高比（拿不到就 16:9）：内联播放区按它撑高，不再留大片黑边。 */
  const [aspect, setAspect] = useState(16 / 9)
  /** 横屏即全屏：页面内容让位，播放器铺满整屏。 */
  const fullscreen = width > 0 && height > 0 && width > height
  /** 引擎回调只挂一次，但里面要读到最新的渲染闭包 → 统一走 ref 转发。 */
  const callbacksRef = useRef<EngineCallbacks>({})
  const [engine] = useState(() => new PlayerEngine({
    onState: snapshot => callbacksRef.current.onState?.(snapshot),
    onProgress: snapshot => callbacksRef.current.onProgress?.(snapshot),
    onReady: snapshot => callbacksRef.current.onReady?.(snapshot),
    onEnded: () => callbacksRef.current.onEnded?.(),
    onError: message => callbacksRef.current.onError?.(message),
    onTracks: tracks => callbacksRef.current.onTracks?.(tracks),
  }))

  const [entries, setEntries] = useState<PlaylistEntry[]>(playlist.entries)
  const [index, setIndex] = useState(playlist.startIndex)
  const [busy, setBusy] = useState("正在准备播放…")
  const [error, setError] = useState("")
  const [countdown, setCountdown] = useState(0)
  const [finished, setFinished] = useState(false)
  /** 源装成功后才挂播放器视图（见文件头第 1 条）。 */
  const [loaded, setLoaded] = useState(false)
  const [phase, setPhase] = useState<VideoPlaybackState>("idle")
  const [quality, setQuality] = useState(firstQuality(playlist))
  const [resolution, setResolution] = useState("")
  const [sheetMode, setSheetMode] = useState<"" | "picker" | "settings" | "more">("")
  /** 当前实际生效的字幕名（内嵌轨或字幕库文件），显示在播放设置里 */
  const [subtitleName, setSubtitleName] = useState("")
  /** 当前弹幕来源（弹幕库文件） */
  const [danmakuName, setDanmakuName] = useState("")
  /** 弹幕样式：字号与显示区域（区域 0.1–1，对应屏幕上部多少比例） */
  const [danmakuSize, setDanmakuSize] = useState(() => loadDanmakuStyle().size)
  const [danmakuArea, setDanmakuArea] = useState(() => loadDanmakuStyle().area)
  /** 最近一次加载的弹幕（改字号时要拿它重新注入） */
  const danmakuListRef = useRef<{ id: string; time: number; text: string }[]>([])
  const [toast, setToast] = useState("")
  /** 播放倍速：切换剧集后引擎会重建，所以用 effect 跟着 index / loaded 重新应用一次。 */
  const [rate, setRate] = useState(() => loadRate())
  // 换集 / 重新装源后引擎会重建，补一次倍速（幂等，拿不到控制器时引擎内部自己忽略）
  useEffect(() => {
    if (loaded) engine.setRate(rate)
  }, [loaded, index, rate])

  const entriesRef = useRef<PlaylistEntry[]>(playlist.entries)
  const indexRef = useRef(playlist.startIndex)
  const aliveRef = useRef(true)
  const sessionRef = useRef<Playable | null>(loadSeed(playlist))
  const startRef = useRef(playlist.startPosition ?? 0)
  const lastReportRef = useRef(0)
  const goSeqRef = useRef(0)
  const extendingRef = useRef(false)
  const prefetchRef = useRef<{ index: number; at: number; promise: Promise<Playable> } | null>(null)
  const goRef = useRef<(next: number, force?: boolean) => void>(() => { })
  const toastTimerRef = useRef<any>(null)
  /** 已收起（最小化）/ 已交出音频会话：这段时间里不许自动续播，否则收起来了还在响。 */
  const suspendedRef = useRef(false)

  /** 丢掉预取：⚠️ 必须把它 release 掉 —— 那个解密会话（含整集缓存缓冲）否则没人回收。 */
  function releasePrefetch() {
    const hit = prefetchRef.current
    prefetchRef.current = null
    if (!hit) return
    void hit.promise.then(playable => playable.release()).catch(() => { /* 预取本来就失败了 */ })
  }

  /** 提前把下一集准备好（5 分钟内有效）；失败也不冒泡。 */
  function prefetch(next: number) {
    if (next < 0 || next >= entriesRef.current.length) return
    const now = Date.now()
    const hit = prefetchRef.current
    if (hit && hit.index === next && now - hit.at < PREFETCH_TTL_MS) return
    if (hit) releasePrefetch()
    const promise = playlist.resolve(next)
    // 没人取走时也不能变成「未处理的 Promise 拒绝」
    promise.catch(() => { /* 真取走时在 go() 里报错 */ })
    prefetchRef.current = { index: next, at: now, promise }
  }

  async function take(next: number): Promise<Playable> {
    const hit = prefetchRef.current
    if (hit && hit.index === next) {
      prefetchRef.current = null
      return await hit.promise
    }
    releasePrefetch()
    return await playlist.resolve(next)
  }

  /** 进度回写（12 秒一次；切集/卸载时 force 补一次）。 */
  function reportProgress(force: boolean) {
    const callback = playlist.onProgress
    if (!callback) return
    const at = Date.now()
    if (!force && at - lastReportRef.current < REPORT_INTERVAL_MS) return
    lastReportRef.current = at
    try {
      callback(indexRef.current, Math.floor(engine.position), Math.floor(engine.duration))
    } catch { /* 记录进度失败不该影响播放 */ }
  }

  function showToast(text: string) {
    setToast(text)
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => { setToast(""); toastTimerRef.current = null }, 2000)
  }

  function haptic() { try { HapticFeedback.selection() } catch { /* 触感不可用不该带崩脚本 */ } }

  /** 画中画在放吗？（≈用户在 PiP 里看，那就交给系统继续放，别去暂停） */
  function inPictureInPicture(): boolean {
    return engine.pipState()?.active === true
  }

  /** 收起 / 被关掉：暂停并归还音频会话（画中画 / 后台音频除外）。 */
  function suspendLocal() {
    if (inPictureInPicture()) return
    if (engine.backgroundAudio) return
    suspendedRef.current = true
    reportProgress(true)
    engine.pause()
    SharedAudioSession.setActive(false, ["notifyOthersOnDeactivation"]).catch(() => { /* ignore */ })
  }

  /** 从最小化回来：把音频会话再占回来。**不自动续播** —— 声音突然响起来比多按一下更烦。 */
  function resumeLocal() {
    suspendedRef.current = false
    void SharedAudioSession.setCategory("playback", ["defaultToSpeaker"])
      .catch(() => { /* ignore */ })
      .then(() => SharedAudioSession.setActive(true))
      .catch(() => { /* ignore */ })
  }

  /** 页面离开：停播 + 归还音频会话 + 还掉解密会话 + 释放解码器。可重复调用（幂等）。 */
  function teardownLocal() {
    if (!aliveRef.current) return
    aliveRef.current = false
    reportProgress(true)
    engine.pause()
    sessionRef.current?.release()
    sessionRef.current = null
    releasePrefetch()
    if (toastTimerRef.current) { clearTimeout(toastTimerRef.current); toastTimerRef.current = null }
    // 播放页允许横屏，离开就还回去（否则整个脚本都会跟着横）
    Device.supportedInterfaceOrientations = Device.userConfiguredInterfaceOrientations
    SharedAudioSession.setActive(false, ["notifyOthersOnDeactivation"]).catch(() => { /* ignore */ })
    void engine.dispose()
  }

  /** 把一个已经准备好的资源交进播放器（open → 起播 → 记账）。 */
  async function commit(playable: Playable, next: number, startAt: number): Promise<void> {
    try {
      await engine.open(playable, startAt)
    } catch (reason) {
      playable.release()
      if (!aliveRef.current) return
      setBusy("")
      setError(engineMessage(reason))
      return
    }
    if (!aliveRef.current) { playable.release(); return }
    const previous = sessionRef.current
    sessionRef.current = playable
    indexRef.current = next
    setIndex(next)
    setQuality(playable.quality)
    setLoaded(true)
    setBusy("")
    setError("")
    setPhase(engine.state)
    const size = engine.videoSize()
    setResolution(size ? `${size.width}×${size.height}` : "")
    if (size && size.width > 0 && size.height > 0) setAspect(size.width / size.height)
    playlist.onSwitch(next, playable)
    if (previous && previous !== playable) previous.release()
    if (!suspendedRef.current) { engine.play().catch(() => { /* 起播失败会走 onError */ }) }
    prefetch(next + 1)
    void applyAutoSubtitle(next)
    void applyAutoDanmaku(next)
  }

  /**
   * 开播后自动接字幕：先看内嵌轨，再看本地字幕库。
   * ⚠️ 红果自己的播放模型**没有字幕轨**（只有 main_url / video_meta / encrypt_info），
   *    所以这一层就是我们自己提供的「字幕源」。open() 会清掉上一条字幕，所以每集都要重新接。
   */
  async function applyAutoSubtitle(next: number) {
    const entry = entriesRef.current[next]
    const episode = next + 1
    if (aliveRef.current) setSubtitleName("")
    try {
      const tracks = await engine.tracks()
      const embedded = tracks.find(track => track.kind === "subtitle")
      if (embedded) {
        await engine.selectSubtitleTrack(embedded.id)
        engine.subtitlesEnabled = true
        if (aliveRef.current) setSubtitleName(embedded.name || embedded.language || "内嵌字幕")
        return
      }
    } catch { /* 读不到轨道就当没有内嵌字幕 */ }
    const path = findSubtitle({ title: playlist.title, vid: entry?.vid, episode })
    if (!path) return
    try {
      await engine.loadSubtitleFile(path)
      engine.subtitlesEnabled = true
      engine.setSubtitleSize(26)
      if (aliveRef.current) setSubtitleName(subtitleFileName(path))
    } catch { /* 后缀不对 / 文件坏了：静默，用户可以去播放设置里手动导 */ }
  }

  /**
   * 开播后自动接弹幕：只看弹幕库（红果自家弹幕接口目前要登录/场景参数，暂不可用）。
   * 命名规则与字幕库一致：`<vid>.xml` > `<剧名>-12.xml` > `<剧名>.xml`，支持 B 站 XML 与 dandanplay JSON。
   */
  /** 把弹幕交给引擎（字号是逐条属性 → 改字号必须重新注入） */
  async function pushDanmaku(list: { id: string; time: number; text: string }[], size = danmakuSize, area = danmakuArea) {
    danmakuListRef.current = list
    engine.setDanmakuStyle({ area })
    await engine.loadDanmaku(list.map(item => ({ id: item.id, time: item.time, text: item.text, mode: "scroll" as const, fontSize: size })))
    engine.danmakuEnabled = true
  }

  /** 弹幕设置：字号 / 显示区域（0.1–1，屏幕上部占比） */
  function applyDanmakuStyle(size: number, area: number) {
    setDanmakuSize(size)
    setDanmakuArea(area)
    saveDanmakuStyle({ size, area })
    engine.setDanmakuStyle({ area })
    const list = danmakuListRef.current
    // ⚠️ 必须把新字号显式传进去：直接读 state 拿到的是上一次渲染的旧值（改了没反应就是这个）
    if (list.length) void pushDanmaku(list, size, area).catch(() => { /* 重排失败不响 */ })
  }

  async function applyAutoDanmaku(next: number) {
    const entry = entriesRef.current[next]
    const episode = next + 1
    if (aliveRef.current) setDanmakuName("")
    // ① 用户自己的弹幕文件优先（明确意图）
    const path = findDanmaku({ title: playlist.title, vid: entry?.vid, episode })
    if (path) {
      try {
        engine.setDanmakuStyle({ area: danmakuArea })
        await engine.loadDanmakuFile(path)
        engine.danmakuEnabled = true
        if (aliveRef.current) setDanmakuName(danmakuFileName(path))
        return
      } catch { /* 文件坏了 → 继续试服务端 */ }
    }
    // ② 红果原生弹幕（评论接口按时间窗取；没评论的集就是 0 条）
    const seriesId = playlist.seriesId
    if (!seriesId || !entry?.vid) return
    try {
      const list = await episodeDanmaku({ vid: entry.vid, seriesId, duration: engine.duration || 60 })
      if (!list.length || !aliveRef.current) return
      await pushDanmaku(list.map(item => ({ id: item.id, time: item.time, text: item.text })))
      if (aliveRef.current) setDanmakuName(`红果弹幕 ${list.length} 条`)
    } catch { /* 拉不到就算了，不影响播放 */ }
  }

  function go(next: number, force = false) {
    if (next < 0 || next >= entriesRef.current.length) return
    if (next === indexRef.current && !force) { setCountdown(0); return }
    setCountdown(0)
    setFinished(false)
    setError("")
    reportProgress(true)
    setBusy("正在准备下一集…")
    const seq = ++goSeqRef.current
    void take(next).then(playable => {
      // 连点/自动连播撞车时丢弃后到的旧结果，否则会把正在播的新集当 previous 释放掉
      if (seq !== goSeqRef.current || !aliveRef.current) { playable.release(); return }
      return commit(playable, next, 0)
    }).catch((reason: unknown) => {
      if (!aliveRef.current || seq !== goSeqRef.current) return
      setBusy("")
      setError(engineMessage(reason))
    })
  }
  goRef.current = go

  /** 播完一集：有下一集就接着播；没有就试接下一季（拿到就把条目追加到列表尾）。 */
  function reachNextSeason() {
    if (extendingRef.current) return
    const more = playlist.extend
    if (!more) { setFinished(true); return }
    extendingRef.current = true
    setBusy("正在接上下一季…")
    void more().then(items => {
      extendingRef.current = false
      if (!aliveRef.current) return
      if (!items?.length) { setBusy(""); setFinished(true); return }
      const appended = [...entriesRef.current, ...items]
      entriesRef.current = appended
      setEntries(appended)
      setBusy("")
      if (playlist.autoNext) setCountdown(COUNTDOWN)
    }).catch((reason: unknown) => {
      extendingRef.current = false
      if (!aliveRef.current) return
      setBusy("")
      setError(engineMessage(reason))
    })
  }

  /** 下一集：已经是本季最后一集时，改成试着接下一季。 */
  function nextEpisode() {
    const next = indexRef.current + 1
    if (next < entriesRef.current.length) { go(next); return }
    reachNextSeason()
  }

  /** 选集面板里点某一集：先关面板再切，避免两个呈现打架 */
  function pickEpisode(next: number) {
    setSheetMode("")
    haptic()
    go(next)
  }

  /** 进全屏：只收窄支持方向让系统转过去，尺寸一变 `fullscreen` 就为真（播放器铺满）。 */
  function enterFullscreen() {
    Device.supportedInterfaceOrientations = ["landscapeLeft", "landscapeRight"]
    haptic()
  }

  /** 退全屏：先竖回去，再恢复自由旋转（否则以后转屏又没反应了）。 */
  function exitFullscreen() {
    Device.supportedInterfaceOrientations = ["portrait"]
    haptic()
    setTimeout(() => {
      if (aliveRef.current) Device.supportedInterfaceOrientations = ["allButUpsideDown"]
    }, 900)
  }

  // ---- 引擎事件 → 页面状态 ----
  callbacksRef.current = {
    onState: snapshot => {
      if (!aliveRef.current) return
      setPhase(snapshot.state)
    },
    onProgress: () => {
      if (!aliveRef.current || suspendedRef.current) return
      reportProgress(false)
      const total = engine.duration
      if (total > 0 && engine.position / total >= PREFETCH_AT) prefetch(indexRef.current + 1)
    },
    onEnded: () => {
      if (!aliveRef.current) return
      reportProgress(true)
      const next = indexRef.current + 1
      if (next < entriesRef.current.length) {
        if (playlist.autoNext) setCountdown(COUNTDOWN)
        else { setBusy("这一集播完了"); prefetch(next) }
      } else {
        reachNextSeason()
      }
    },
    onError: message => {
      if (!aliveRef.current) return
      setBusy("")
      setError(message || "播放出错")
    },
  }

  // ① 初始化：音频会话与「准备第一集」并行 → 两者都好才装源 → 最后才允许挂画面
  useEffect(() => {
    Device.supportedInterfaceOrientations = ["allButUpsideDown"]
    const unregister = registerPlayback({ suspend: suspendLocal, resume: resumeLocal, finish: teardownLocal })
    void (async () => {
      try {
        await SharedAudioSession.setCategory("playback", ["defaultToSpeaker"])
        await SharedAudioSession.setActive(true)
      } catch { /* 音频会话失败也继续，至少能播 */ }
      let first: Playable
      try {
        first = await Promise.resolve(playlist.first)
      } catch (reason) {
        if (!aliveRef.current) return
        setBusy("")
        setError(engineMessage(reason))
        return
      }
      if (!aliveRef.current) { first.release(); return }
      await commit(first, playlist.startIndex, playlist.startPosition ?? 0)
    })()
    return () => {
      unregister()
      teardownLocal()
    }
    // 只挂载一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ② 自动连播倒数
  useEffect(() => {
    if (countdown <= 0) return
    if (countdown === 1) { goRef.current(indexRef.current + 1); return }
    const timer = setTimeout(() => setCountdown(value => (value > 0 ? value - 1 : 0)), 1000)
    return () => clearTimeout(timer)
  }, [countdown])

  // ③ 画面真正挂上后再补一次 play（open 时就起播了，但视图是下一帧才挂；补这一下能避开「有声音还没画面」的瞬间）
  useEffect(() => {
    if (!loaded) return
    if (!suspendedRef.current) { engine.play().catch(() => { /* 真正失败会走 onError */ }) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded])

  // ---- 选集分页（memo：切集/状态一变就会重渲染 —— 页码数组与格子文案都在这里算好，render 里不再跑正则）----
  const pages = useMemo(() => {
    const out: { entry: PlaylistEntry; text: string }[][] = []
    for (let at = 0; at < entries.length; at += EPISODE_PAGE_SIZE) {
      out.push(entries.slice(at, at + EPISODE_PAGE_SIZE).map((entry, offset) => ({ entry, text: episodeNumber(entry.label, at + offset) })))
    }
    return out
  }, [entries])
  const pageCount = Math.max(1, pages.length)
  const [page, setPage] = useState(() => Math.floor(playlist.startIndex / EPISODE_PAGE_SIZE))
  // 切集（自动连播也算）时自动跟到那一页 —— 和参考脚本一样
  useEffect(() => {
    const target = Math.floor(index / EPISODE_PAGE_SIZE)
    setPage(value => (value === target ? value : target))
  }, [index])
  const safePage = Math.min(page, Math.max(0, pageCount - 1))
  const pageEntries = pages[safePage] ?? []
  const pageFrom = safePage * EPISODE_PAGE_SIZE

  const total = entries.length
  const current = entries[index]
  const videoLabel = current?.label ?? `第 ${index + 1} 集`
  const tags = meta?.tags ?? []
  const canPrev = index > 0
  const canNext = index + 1 < total
  const buffering = phase === "buffering" || phase === "loading" || phase === "seeking"

  /** 播放器控件条末尾那只：上一集 / 选集 / 下一集（全屏时也够得着） */
  const overlayButtons = <HStack spacing={2}>
    <OverlayButton systemImage="backward.end.fill" label="上一集" disabled={!canPrev || !!busy} action={() => go(indexRef.current - 1)} />
    <OverlayButton systemImage="list.bullet" label="选集" action={() => setSheetMode("picker")} />
    <OverlayButton systemImage="forward.end.fill" label="下一集" disabled={!!busy} action={nextEpisode} />
  </HStack>

  const sheetContent = sheetMode === "picker"
    ? <EpisodePicker entries={entries} index={index} onPick={pickEpisode} onClose={() => setSheetMode("")} />
    : sheetMode === "settings"
      ? <PlaybackSettings engine={engine} title={playlist.title} episode={index + 1} episodeLabel={videoLabel} subtitleName={subtitleName} danmakuName={danmakuName} danmakuSize={danmakuSize} danmakuArea={danmakuArea} onDanmakuStyle={applyDanmakuStyle} rate={rate} onRate={value => { setRate(value); saveRate(value); engine.setRate(value) }} onClose={() => setSheetMode("")} onToast={showToast} />
      : <VStack />

  /** 内联播放区高度：按 16:9 原生观感（视频比 16:9 更宽时跟随宽高比，不留黑边） */
  const displayAspect = Math.max(aspect, 16 / 9)
  const inlineHeight = Math.max(180, Math.min(Math.round(width / displayAspect), Math.round(height * 0.6)))

  return <ZStack frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
    background={fullscreen ? "black" : undefined}
    ignoresSafeArea={fullscreen}
    sheet={{
      isPresented: sheetMode !== "",
      onChanged: value => { if (!value) setSheetMode("") },
      content: sheetContent,
    }}>
    {fullscreen ? undefined : <PageBackground />}
    <VStack spacing={0} alignment="leading" frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
      {/* 视频区：内联时按宽高比撑高（不留黑边）；横屏时铺满整屏。⚠️ 只有 open 成功后（loaded）才挂播放器视图 */}
      <ZStack frame={fullscreen ? { maxWidth: "infinity", maxHeight: "infinity" } : { maxWidth: "infinity", height: inlineHeight }} background="black">
        {loaded ? <VideoPlaybackPlayer
          controller={engine.controller}
          title={videoLabel}
          language="zh"
          gestures
          showFullscreenButton={false}
          autoHideDelay={3}
          videoGravity="resizeAspect"
          bottomTrailing={overlayButtons}
          topTrailing={fullscreen ? <OverlayButton systemImage="arrow.down.right.and.arrow.up.left" label="退出全屏" action={exitFullscreen} /> : undefined}
          onError={reason => setError(engineMessage(reason))}
          frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
        /> : undefined}

        {!loaded || error ? <VStack spacing={10} frame={{ maxWidth: "infinity", maxHeight: "infinity" }} background="black">
          {error
            ? <Image systemName="exclamationmark.triangle" font="title3" foregroundStyle="white" />
            : <ProgressView progressViewStyle="circular" tint="white" />}
          <Text font="footnote" foregroundStyle="white" multilineTextAlignment="center" lineLimit={3} frame={{ maxWidth: "infinity" }}>
            {error || busy || "正在准备播放…"}
          </Text>
          {error ? <Button title="重试" buttonStyle="bordered" tint="white" action={() => goRef.current(indexRef.current, true)} /> : undefined}
        </VStack> : undefined}

        {/* 切集准备中：只盖一层不抢触摸的提示条（播放器还在放上一集） */}
        {loaded && !error && !!busy ? <VStack frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "top" }} padding={{ top: 12 }} allowsHitTesting={false}>
          <HStack spacing={7} padding={{ horizontal: 12, vertical: 6 }} background="rgba(0,0,0,0.62)" clipShape={{ type: "capsule", style: "continuous" }}>
            <ProgressView progressViewStyle="circular" tint="white" controlSize="mini" />
            <Text font="caption" foregroundStyle="white">{busy}</Text>
          </HStack>
        </VStack> : undefined}
      </ZStack>

      <ScrollView frame={{ maxWidth: "infinity", maxHeight: fullscreen ? 0 : "infinity" }} opacity={fullscreen ? 0 : 1} allowsHitTesting={!fullscreen}>
        <VStack spacing={SECTION_SPACING} alignment="leading" padding={{ horizontal: PAGE_PADDING, top: 16, bottom: PAGE_BOTTOM_PADDING }} frame={{ maxWidth: "infinity" }}>
          <VStack spacing={7} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
            <Text font="title3" fontWeight="bold" lineLimit={2} frame={{ maxWidth: "infinity", alignment: "leading" }}>{playlist.title}</Text>
            <HStack spacing={10}>
              <Text font="caption" fontWeight="semibold" foregroundStyle={ACCENT}>{videoLabel}</Text>
              {quality > 0 ? <Text font="caption" foregroundStyle="secondaryLabel">{`${quality}p`}</Text> : undefined}
              {resolution ? <Text font="caption" foregroundStyle="secondaryLabel">{resolution}</Text> : undefined}
              <Text font="caption" foregroundStyle="secondaryLabel">{`共 ${total} 集`}</Text>
              {buffering && loaded ? <Text font="caption" foregroundStyle="secondaryLabel">缓冲中</Text> : undefined}
            </HStack>
          </VStack>

          {/* 操作条：播放器控件里的常用项在大屏上不好点，这里给一排系统按钮 */}
          <ScrollView axes="horizontal" scrollIndicator="hidden" frame={{ maxWidth: "infinity" }}>
            <HStack spacing={8}>
              <Button title="上一集" systemImage="backward.end.fill" buttonStyle="bordered" disabled={!canPrev || !!busy} action={() => go(indexRef.current - 1)} />
              <Button title="选集" systemImage="list.bullet.rectangle" buttonStyle="bordered" action={() => setSheetMode("picker")} />
              <Button title="下一集" systemImage="forward.end.fill" buttonStyle="bordered" disabled={!!busy} action={nextEpisode} />
              <Button title="全屏" systemImage="arrow.up.left.and.arrow.down.right" buttonStyle="bordered" action={enterFullscreen} />
              <Button title="播放设置" systemImage="captions.bubble" buttonStyle="bordered" action={() => setSheetMode("settings")} />
            </HStack>
          </ScrollView>

          {tags.length ? <ScrollView axes="horizontal" scrollIndicator="hidden">
            <HStack spacing={8}>
              {tags.slice(0, 6).map(tag => <TagLabel key={tag} text={tag} />)}
            </HStack>
          </ScrollView> : undefined}

          {/* 简介放在选集上面（用户要求）：先读剧情再挑集 */}
          {meta?.intro ? <VStack spacing={8} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
            <SectionHeading title="剧情简介" />
            <Text font="footnote" foregroundStyle="secondaryLabel" lineSpacing={3} frame={{ maxWidth: "infinity", alignment: "leading" }}>{meta.intro}</Text>
          </VStack> : undefined}

          <VStack spacing={12} alignment="leading" frame={{ maxWidth: "infinity" }}>
            <SectionHeading title="选集" subtitle={pageCount > 1 ? `第 ${pageFrom + 1}-${pageFrom + pageEntries.length} 集 · 共 ${total} 集` : `共 ${total} 集`} />
            <LazyVGrid columns={EPISODE_CELLS} alignment="leading" spacing={10} frame={{ maxWidth: "infinity", alignment: "leading" }}>
              {pageEntries.map((cell, at) => {
                const realIndex = pageFrom + at
                const active = realIndex === index
                return <VStack key={`${cell.entry.vid}-${realIndex}`} spacing={0} padding={{ vertical: 9 }}
                  frame={{ maxWidth: "infinity", minHeight: 38 }}
                  background={active ? ACCENT : "secondarySystemFill"}
                  clipShape={{ type: "rect", cornerRadius: 10, style: "continuous" }}
                  contentShape="rect"
                  onTapGesture={() => goRef.current(realIndex)}>
                  <Text font="footnote" fontWeight={active ? "semibold" : "regular"} lineLimit={1}
                    foregroundStyle={active ? "white" : "label"}
                    frame={{ maxWidth: "infinity" }}>
                    {cell.text}
                  </Text>
                </VStack>
              })}
            </LazyVGrid>

            {pageCount > 1 ? <ScrollView axes="horizontal" scrollIndicator="hidden" frame={{ maxWidth: "infinity" }}>
              <HStack spacing={8}>
                {pages.map((_cells, pageIndex) => {
                  const active = pageIndex === safePage
                  return <Button key={pageIndex} buttonStyle="plain"
                    frame={{ minHeight: 34 }}
                    accessibilityLabel={`第 ${pageIndex + 1} 页选集`}
                    action={() => setPage(pageIndex)}>
                    <Text font="footnote" fontWeight={active ? "semibold" : "regular"}
                      foregroundStyle={active ? "white" : "label"}
                      padding={{ horizontal: 12, vertical: 7 }}
                      background={active ? ACCENT : "secondarySystemFill"}
                      clipShape={{ type: "capsule", style: "continuous" }}>
                      {`${pageIndex + 1}`}
                    </Text>
                  </Button>
                })}
              </HStack>
            </ScrollView> : undefined}
          </VStack>
        </VStack>
      </ScrollView>
    </VStack>

    {/* 倒数 / 看完 / 出错：不再遮挡整个画面，只做一张小卡片 */}
    {(countdown > 0 || finished) ? <VStack frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "center" }}>
      {countdown > 0 ? card(<>
        <Text font="headline" fontWeight="bold" foregroundStyle="white" frame={{ maxWidth: "infinity" }} multilineTextAlignment="center">
          {`即将播放 ${entries[index + 1]?.label ?? "下一集"}`}
        </Text>
        <Text font="subheadline" foregroundStyle="white" opacity={0.8} frame={{ maxWidth: "infinity" }} multilineTextAlignment="center">
          {`${Math.max(1, countdown - 1)} 秒后自动开始`}
        </Text>
        <HStack spacing={10} frame={{ maxWidth: "infinity" }}>
          <Button title="立即播放" tint="white" frame={{ maxWidth: "infinity" }} action={() => go(indexRef.current + 1)} />
          <Button title="取消" frame={{ maxWidth: "infinity" }} action={() => setCountdown(0)} />
        </HStack>
      </>) : undefined}
      {finished ? card(<>
        <Text font="headline" fontWeight="bold" foregroundStyle="white" frame={{ maxWidth: "infinity" }} multilineTextAlignment="center">{`已看完 ${total} 集`}</Text>
        <HStack spacing={10} frame={{ maxWidth: "infinity" }}>
          <Button title="重播本集" tint="white" frame={{ maxWidth: "infinity" }} action={() => { void engine.replay().catch(() => { /* ignore */ }) }} />
          <Button title="收起" frame={{ maxWidth: "infinity" }} action={() => setFinished(false)} />
        </HStack>
      </>) : undefined}
    </VStack> : undefined}

    {toast ? <VStack frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "bottom" }} padding={{ bottom: 96 }} allowsHitTesting={false}>
      <Text font="footnote" foregroundStyle="white" padding={{ horizontal: 14, vertical: 8 }} background="rgba(0,0,0,0.74)" clipShape={{ type: "capsule", style: "continuous" }}>{toast}</Text>
    </VStack> : undefined}
  </ZStack>
}

/** 卡片外壳（倒数 / 看完） */
function card(children: any) {
  return <VStack spacing={12} padding={{ horizontal: 22, vertical: 18 }} background="rgba(0,0,0,0.74)" clipShape={{ type: "rect", cornerRadius: 18, style: "continuous" }} frame={{ maxWidth: 300 }}>
    {children}
  </VStack>
}

/** 播放器控件条里的小圆钮（只有字形可点很难按，所以给足 30×30 + contentShape） */
function OverlayButton(props: { systemImage: string; label: string; disabled?: boolean; action: () => void }) {
  const dim = props.disabled === true
  return <Button action={props.action} disabled={dim} buttonStyle="plain" contentShape="rect"
    frame={{ width: 30, height: 30 }}
    accessibilityLabel={props.label}>
    <Image systemName={props.systemImage} font="footnote" fontWeight="semibold" foregroundStyle="white" opacity={dim ? 0.4 : 1} />
  </Button>
}

/** 第一集如果是现成的资源，先把清晰度显示出来（还没准备好时显示 0，等 commit 再更新） */
function firstQuality(playlist: Playlist): number {
  return playlist.first instanceof Promise ? 0 : playlist.first.quality
}

/** `first` 可能是个 Promise —— 那种情况先当空的，等 commit 时再记账 */
function loadSeed(playlist: Playlist): Playable | null {
  return playlist.first instanceof Promise ? null : playlist.first
}

/** 选集格子只显示集号（多季时 label 是「第2季 · 第5集」，格子放不下）。 */
function episodeNumber(label: string, at: number): string {
  const match = /第(\d+)集/.exec(label)
  return match ? match[1] : String(at + 1)
}

/** 列定义固定（5 列），模块级缓存即可，避免每帧新建数组。 */
const EPISODE_CELLS: { size: { type: "flexible" }; spacing: number }[] = []
for (let at = 0; at < EPISODE_COLUMNS; at++) EPISODE_CELLS.push({ size: { type: "flexible" }, spacing: at === EPISODE_COLUMNS - 1 ? 0 : GRID_SPACING })

const SUBTITLE_SIZES: { label: string; size: number }[] = [
  { label: "小", size: 20 },
  { label: "中", size: 26 },
  { label: "大", size: 34 },
]
const DANMAKU_OPACITIES: { label: string; value: number }[] = [
  { label: "淡", value: 0.5 },
  { label: "中", value: 0.75 },
  { label: "浓", value: 1 },
]
const DANMAKU_SIZES: { label: string; size: number }[] = [
  { label: "小", size: 18 },
  { label: "中", size: 24 },
  { label: "大", size: 30 },
]
/** 位置 = 弹幕占用屏幕上部的比例（1 = 整个画面） */
const DANMAKU_AREAS: { label: string; area: number }[] = [
  { label: "顶部", area: 0.3 },
  { label: "上半屏", area: 0.5 },
  { label: "全屏", area: 1 },
]

/**
 * 播放设置：音轨 / 字幕 / 弹幕 / 后台音频 / 画中画。
 *
 * 这些都是新播放器 API 白送的能力（`VideoPlaybackController` 的 tracks / subtitles / danmaku /
 * backgroundAudio / pictureInPicture），以前用 AVPlayer 时根本做不出来 —— 所以这里只负责把
 * 「引擎上已有的开关」映射成系统控件，不额外记任何状态：每次打开面板都从引擎重新读一遍。
 */
export function PlaybackSettings(props: {
  engine: PlayerEngine
  title: string
  episode: number
  episodeLabel: string
  subtitleName: string
  danmakuName: string
  danmakuSize: number
  danmakuArea: number
  /** 当前倍速（0.75–2.0） */
  rate: number
  onRate: (rate: number) => void
  onDanmakuStyle: (size: number, area: number) => void
  onClose: () => void
  onToast: (text: string) => void
}) {
  const { engine, onClose, onToast } = props
  const [tracks, setTracks] = useState<readonly VideoPlaybackTrack[]>([])
  const [audioId, setAudioId] = useState("")
  const [subtitlesOn, setSubtitlesOn] = useState(() => engine.subtitlesEnabled)
  const [subtitleDelay, setSubtitleDelay] = useState(() => engine.subtitleDelay)
  const [subtitleSize, setSubtitleSize] = useState(26)
  const [externalSubtitle, setExternalSubtitle] = useState("")
  const [danmakuOn, setDanmakuOn] = useState(() => engine.danmakuEnabled)
  const [danmakuOpacity, setDanmakuOpacity] = useState(() => engine.danmakuOpacity)
  const [danmakuName, setDanmakuName] = useState("")
  const [backgroundAudio, setBackgroundAudio] = useState(() => engine.backgroundAudio)
  const [note, setNote] = useState("")
  const [busy, setBusy] = useState("")

  useEffect(() => {
    let alive = true
    void engine.tracks().then(list => {
      if (!alive) return
      setTracks(list)
      const audio = list.find(track => track.kind === "audio" && track.selected) ?? list.find(track => track.kind === "audio")
      if (audio) setAudioId(audio.id)
    })
    return () => { alive = false }
    // 只在面板打开时读一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const info = readMediaInfo(engine)
  const audioTracks = tracks.filter(track => track.kind === "audio")
  const subtitleTracks = tracks.filter(track => track.kind === "subtitle")
  const videoTrack = tracks.find(track => track.kind === "video")
  const audioTrack = audioTracks.find(track => track.id === audioId) ?? audioTracks[0]

  async function pickSubtitle() {
    setBusy("正在导入字幕…")
    setNote("")
    try {
      const files = await DocumentPicker.pickFiles({ allowsMultipleSelection: false })
      const path = files[0]
      if (!path) { setBusy(""); return }
      // 先复制进字幕库 → 下次播这部剧自动用（原文件在别的 App 沙盒里会消失）
      const saved = importSubtitle(props.title, path, props.episode)
      await engine.loadSubtitleFile(saved)
      engine.subtitlesEnabled = true
      setSubtitlesOn(true)
      setExternalSubtitle(subtitleFileName(saved))
      onToast("字幕已加载，并按剧名记住")
    } catch (reason) {
      setNote(`字幕导入失败：${engineMessage(reason)}`)
    } finally {
      setBusy("")
    }
  }

  async function pickDanmaku() {
    setBusy("正在导入弹幕…")
    setNote("")
    try {
      const files = await DocumentPicker.pickFiles({ allowsMultipleSelection: false })
      const path = files[0]
      if (!path) { setBusy(""); return }
      const saved = importDanmaku(props.title, path, props.episode)
      const report = await engine.loadDanmakuFile(saved)
      engine.danmakuEnabled = true
      setDanmakuOn(true)
      setDanmakuName(`${danmakuFileName(saved)}（${report.loaded} 条）`)
      onToast("弹幕已加载，并按剧名记住")
    } catch (reason) {
      setNote(`弹幕导入失败：${engineMessage(reason)}`)
    } finally {
      setBusy("")
    }
  }

  async function togglePip() {
    const state = engine.pipState()
    try {
      if (state?.active) { engine.stopPictureInPicture(); onToast("已关闭画中画"); return }
      await engine.startPictureInPicture()
      onToast("已开启画中画")
    } catch (reason) {
      setNote(`画中画不可用：${engineMessage(reason)}`)
    }
  }

  function applyDelay(next: number) {
    const value = Math.max(-5, Math.min(5, Math.round(next * 10) / 10))
    setSubtitleDelay(value)
    engine.subtitleDelay = value
  }

  function applySize(size: number) {
    setSubtitleSize(size)
    engine.setSubtitleSize(size)
  }

  return <NavigationStack>
    <List listStyle="insetGroup" navigationTitle="播放设置" navigationBarTitleDisplayMode="inline"
      presentationDetents={[560]} presentationDragIndicator="visible"
      toolbar={{ topBarTrailing: <Button title="完成" action={onClose} /> }}>

      {busy || note ? <Section>
        <Text font="footnote" foregroundStyle={busy ? "secondaryLabel" : "systemOrange"} lineLimit={4}>{busy || note}</Text>
      </Section> : undefined}

      <Section header={<Text font="subheadline" foregroundStyle="secondaryLabel">本集</Text>}>
        <InfoRow label="剧集" value={`${props.title} · ${props.episodeLabel}`} />
        {info ? <InfoRow label="播放后端" value={backendLabel(info.backend)} /> : undefined}
        {info?.container ? <InfoRow label="封装" value={info.container.split(",")[0]} /> : undefined}
        {videoTrack ? <InfoRow label="视频" value={videoLabelOf(videoTrack)} /> : undefined}
        {audioTrack ? <InfoRow label="音频" value={audioLabelOf(audioTrack)} /> : undefined}
      </Section>

      {audioTracks.length ? <Section header={<Text font="subheadline" foregroundStyle="secondaryLabel">音轨</Text>}>
        {audioTracks.map(track => <TrackRow key={track.id}
          title={audioLabelOf(track)}
          subtitle={track.language && track.language !== "und" ? track.language : (track.name || "默认")}
          selected={track.id === audioId}
          action={() => {
            setAudioId(track.id)
            void engine.selectAudioTrack(track.id).catch(reason => setNote(`切换音轨失败：${engineMessage(reason)}`))
          }} />)}
      </Section> : undefined}

      <Section header={<Text font="subheadline" foregroundStyle="secondaryLabel">弹幕设置</Text>}>
        <Toggle title="显示弹幕" value={danmakuOn} onChanged={value => {
          setDanmakuOn(value)
          engine.danmakuEnabled = value
        }} />
        {/* 用系统 Stepper：自建两个 Button 在 List 行里会被拉成整行，点哪里都算「＋」 */}
        <Stepper
          onIncrement={() => props.onDanmakuStyle(Math.min(40, props.danmakuSize + 2), props.danmakuArea)}
          onDecrement={() => props.onDanmakuStyle(Math.max(14, props.danmakuSize - 2), props.danmakuArea)}>
          <HStack spacing={10} frame={{ maxWidth: "infinity" }}>
            <Text font="body">字号</Text>
            <Text font="body" foregroundStyle="secondaryLabel" frame={{ maxWidth: "infinity", alignment: "trailing" }}>{`${props.danmakuSize}`}</Text>
          </HStack>
        </Stepper>
        <VStack spacing={8} alignment="leading" frame={{ maxWidth: "infinity" }}>
          <Text font="footnote" foregroundStyle="secondaryLabel">显示位置</Text>
          <HStack spacing={8}>
            {DANMAKU_AREAS.map(option => <Chip key={option.label} title={option.label}
              selected={Math.abs(props.danmakuArea - option.area) < 0.01}
              action={() => props.onDanmakuStyle(props.danmakuSize, option.area)} />)}
          </HStack>
        </VStack>
        <VStack spacing={8} alignment="leading" frame={{ maxWidth: "infinity" }}>
          <Text font="footnote" foregroundStyle="secondaryLabel">透明度</Text>
          <HStack spacing={8}>
            {DANMAKU_OPACITIES.map(option => <Chip key={option.label} title={option.label}
              selected={Math.abs(danmakuOpacity - option.value) < 0.01}
              action={() => { setDanmakuOpacity(option.value); engine.danmakuOpacity = option.value }} />)}
          </HStack>
        </VStack>
        {props.danmakuName && !danmakuName ? <Text font="footnote" foregroundStyle="secondaryLabel" frame={{ maxWidth: "infinity", alignment: "leading" }}>{`当前弹幕：${props.danmakuName}`}</Text> : undefined}
        <Button buttonStyle="plain" contentShape="rect" action={() => { void pickDanmaku() }}>
          <HStack spacing={8} frame={{ maxWidth: "infinity" }}>
            <Image systemName="text.bubble" foregroundStyle={ACCENT} />
            <Text font="body" frame={{ maxWidth: "infinity", alignment: "leading" }}>导入弹幕文件…</Text>
          </HStack>
        </Button>
        {danmakuName ? <HStack spacing={8} frame={{ maxWidth: "infinity" }}>
          <Text font="footnote" foregroundStyle="secondaryLabel" frame={{ maxWidth: "infinity", alignment: "leading" }}>{`已加载：${danmakuName}`}</Text>
          <Button title="清除" action={() => { engine.clearDanmaku(); setDanmakuName(""); onToast("弹幕已清除") }} />
        </HStack> : undefined}
        <Text font="caption" foregroundStyle="tertiaryLabel" lineLimit={3}>支持 B 站 XML、dandanplay JSON，最大 8 MB。</Text>
        <Text font="caption" foregroundStyle="tertiaryLabel" lineLimit={4}>{`自动匹配：在「文件」App → iCloud 云盘 → Scripting → Snapisode弹幕 里放 <剧名>.xml（或 <剧名>-${props.episode}.xml / <vid>.xml），播放时自动开启。`}</Text>
      </Section>

      <Section header={<Text font="subheadline" foregroundStyle="secondaryLabel">速度</Text>}>
        <HStack spacing={8} frame={{ maxWidth: "infinity" }}>
          {[0.75, 1, 1.25, 1.5, 2].map(value => (
            <Chip
              key={`rate_${value}`}
              title={`${value}×`}
              selected={Math.abs(props.rate - value) < 0.01}
              action={() => props.onRate(value)}
            />
          ))}
        </HStack>
        <Text font="caption" foregroundStyle="tertiaryLabel" lineLimit={2}>切集、切后台都保持这个速度；下一集从 1× 重新开始时也照样生效。</Text>
      </Section>

      <Section header={<Text font="subheadline" foregroundStyle="secondaryLabel">播放</Text>}>
        <Toggle title="后台音频" value={backgroundAudio} onChanged={value => {
          setBackgroundAudio(value)
          engine.setBackgroundAudio(value)
        }} />
        <Text font="caption" foregroundStyle="tertiaryLabel" lineLimit={3}>开启后收起脚本仍继续出声；不开则收起即暂停。</Text>
        <Button buttonStyle="plain" contentShape="rect" action={() => { void togglePip() }}>
          <HStack spacing={8} frame={{ maxWidth: "infinity" }}>
            <Image systemName="pip" foregroundStyle={ACCENT} />
            <Text font="body" frame={{ maxWidth: "infinity", alignment: "leading" }}>{engine.pipState()?.active ? "关闭画中画" : "开启画中画"}</Text>
          </HStack>
        </Button>
      </Section>
    </List>
  </NavigationStack>
}

function InfoRow(props: { label: string; value: string }) {
  return <HStack spacing={10} frame={{ maxWidth: "infinity" }}>
    <Text font="body">{props.label}</Text>
    <Text font="footnote" foregroundStyle="secondaryLabel" lineLimit={2} frame={{ maxWidth: "infinity", alignment: "trailing" }}>{props.value}</Text>
  </HStack>
}

function TrackRow(props: { title: string; subtitle?: string; selected: boolean; action: () => void }) {
  return <Button buttonStyle="plain" contentShape="rect" action={props.action} frame={{ maxWidth: "infinity" }}>
    <HStack spacing={8} frame={{ maxWidth: "infinity" }}>
      <VStack spacing={2} alignment="leading" frame={{ maxWidth: "infinity" }}>
        <Text font="body" fontWeight={props.selected ? "semibold" : "regular"} lineLimit={1} foregroundStyle={props.selected ? ACCENT : "label"}>{props.title}</Text>
        {props.subtitle ? <Text font="caption" foregroundStyle="secondaryLabel" lineLimit={1}>{props.subtitle}</Text> : undefined}
      </VStack>
      {props.selected ? <Image systemName="checkmark" font="subheadline" fontWeight="semibold" foregroundStyle={ACCENT} /> : undefined}
    </HStack>
  </Button>
}

function readMediaInfo(engine: PlayerEngine): VideoPlaybackInfo | null {
  try { return engine.mediaInfo ?? null } catch { return null }
}

function backendLabel(backend: string): string {
  if (backend === "native") return "原生解码（支持 AV1 / VP9 / MKV）"
  if (backend === "system") return "系统播放"
  if (backend === "remux") return "重封装（本地 HLS）"
  return backend
}

function videoLabelOf(track: VideoPlaybackTrack): string {
  const codec = track.codec ? track.codec.toUpperCase() : "视频"
  const size = track.width && track.height ? ` ${track.width}×${track.height}` : ""
  const fps = track.frameRate ? ` ${Math.round(track.frameRate)}fps` : ""
  const depth = track.bitDepth ? ` ${track.bitDepth}bit` : ""
  return `${codec}${size}${fps}${depth}`
}

function audioLabelOf(track: VideoPlaybackTrack): string {
  const codec = track.codec ? track.codec.toUpperCase() : "音频"
  const channels = track.channels ? ` ${track.channels} 声道` : ""
  const rate = track.sampleRate ? ` ${Math.round(track.sampleRate / 1000)}kHz` : ""
  return `${codec}${channels}${rate}`
}

function fileNameOf(path: string): string {
  const cut = path.lastIndexOf("/")
  return cut >= 0 ? path.slice(cut + 1) : path
}

