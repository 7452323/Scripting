import { Button, Image, Navigation, NavigationStack, Script, Tab, TabView, Text, Toolbar, ToolbarItem, VStack, useCallback, useObservable, useMemo, useState, type Color } from "scripting"
import { ACCENT, IconButton } from "../design"
import { countryLabel, loadCountry, saveCountry } from "../country"
import { suspendPlayback } from "../playback"
import { loadActiveSource, readySources, saveActiveSource, sourceInfo, type SourceId } from "../sources"
import { DiscoverPage } from "./discover"
import { DownloadsPage } from "./downloads"
import { BROWSE_RANK } from "./feed"
import { HomePageContent } from "./home"
import { LibraryPage } from "./library"
import { RELEASE_KEY, RELEASE_VERSION, ReleaseNotesSheet } from "./releaseNotes"
import { SearchPage } from "./search"
import { SettingsPage } from "./settings"
import { SourceDiscover } from "./sourceDiscover"
import { SourceHome } from "./sourceHome"
import { SourcePickerPage } from "./sourcePicker"

const TAB_HOME = 0
const TAB_DISCOVER = 1
const TAB_LIBRARY = 2
const TAB_SEARCH = 3

export function SnapisodeApp() {
  const selection = useObservable(TAB_HOME)
  const [revision, setRevision] = useState(0)
  // 发现页正在浏览的频道（"" = 第一个频道，BROWSE_RANK = 榜单）；首页的「更多」和顶栏榜单都改它
  const [browse, setBrowse] = useState("")
  // 「更多 / 榜单」点击计数器：目标频道和当前一样时也能强制重新加载（否则是静默 no-op）
  const [browseNonce, setBrowseNonce] = useState(0)
  const settingsPresented = useObservable(false)
  /** 选源页（原生 List，23 个源可滚动）。 */
  const sourcePickerPresented = useObservable(false)
  /** 下载页现在是**右上角按钮推开的页面**（1.27.0：底部 tab 移到「榜单」旁边）。 */
  const downloadsPresented = useObservable(false)
  /**
   * 首次使用 / 版本更新提示：只在「没确认过当前版本」时弹一次。
   * ⚠️ 惰性初始化只读一次 Storage（别在 render 里读），关掉弹窗才写入已读版本。
   */
  const [notesKind, setNotesKind] = useState<"first" | "update" | null>(() =>
    Storage.get<string>(RELEASE_KEY) === RELEASE_VERSION ? null : (Storage.contains(RELEASE_KEY) ? "update" : "first"))
  const dismissNotes = useCallback(() => {
    Storage.set(RELEASE_KEY, RELEASE_VERSION)
    setNotesKind(null)
  }, [])
  const bump = useCallback(() => setRevision(value => value + 1), [])
  /** 当前站源（顶栏中间那颗按钮显示它的名字 + 颜色）。 */
  const [source, setSource] = useState<SourceId>(() => loadActiveSource())
  /** 国家筛选：只有声明了 `countries` 的站源才可选（目前是 Pornhub），选择持久化在 `country.ts`。 */
  const [country, setCountry] = useState<string>(() => loadCountry())
  const dismiss = Navigation.useDismiss()
  // ⚠️ 关闭按钮：先自己叫停播放器再关页面 ——
  //    播放器是原生对象，不随页面/JS 树一起停，等 present 的 promise 落地才停就晚了（声音还在响）。
  const close = useCallback(() => { suspendPlayback(); dismiss() }, [dismiss])

  const openBrowse = useCallback((channel: string) => {
    setBrowse(channel)
    setBrowseNonce(value => value + 1)
    selection.setValue(TAB_DISCOVER)
  }, [selection])

  /**
   * 切换站源。
   * ⚠️ 用 `Dialog.actionSheet` 而不是自建菜单：顶栏里的 `navigationDestination` / sheet 很容易和工具栏生命周期打架，
   *    而 actionSheet 是系统模态，和 1.27.0 那种「下载页推页面」互不影响。
   * 选完只改「搜索/详情」的归属——首页/发现/资料库仍然是红果的内容（P2 阶段还做不到全站聚合）。
   */
  /** 打开原生选源页：23 个源在 actionSheet 里装不下，后面几项会点不到。 */
  const openSourcePicker = useCallback(() => { sourcePickerPresented.setValue(true) }, [sourcePickerPresented])

  /** 选完源：写 Storage → 切 tab 数据 → 关闭选源页。 */
  const applySource = useCallback((id: SourceId) => {
    saveActiveSource(id)
    setSource(id)
    bump()
    sourcePickerPresented.setValue(false)
    try { HapticFeedback.selection() } catch { /* 触感不可用不该带崩脚本 */ }
  }, [bump, sourcePickerPresented])

  /**
   * 选国家 / 地区。
   * ⚠️ 同理用 `Dialog.actionSheet`：顶栏不放自建菜单，避免和工具栏生命周期打架。
   * 选完 `bump()` → 首页 / 发现 / 搜索三个 tab 的元素都重建，数据自然跟着换国家。
   */
  const pickCountry = useCallback(async () => {
    const info = sourceInfo(source)
    const list = info.countries ?? []
    if (!list.length) {
      await Dialog.alert({
        title: "这个站源不区分国家",
        message: `「${info.name}」的内容只有单一地区。切到 Pornhub 短片这类分地区的站源后再选。`,
      })
      return
    }
    const index = await Dialog.actionSheet({
      title: "选择国家 / 地区",
      message: "首页、发现和搜索都会只看这个国家的内容；选择会被记住。",
      actions: list.map(item => ({ label: item.id === country ? `✓ ${item.name}` : `${item.flag} ${item.name}` })),
    })
    if (index === null) return
    const picked = list[index]
    if (!picked) return
    saveCountry(picked.id)
    setCountry(picked.id)
    bump()
    try { HapticFeedback.selection() } catch { /* 触感不可用不该带崩脚本 */ }
  }, [country, source, bump])

  // 页面级 memo：避免切 tab 时把页面的虚拟树全部重建（会明显卡顿）。
  // ⚠️ 必须拆成两组：`browse`（频道/榜单）只有「发现」页关心，
  //    以前写在同一个 memo 的依赖里 → 每次切频道会把首页/资料库/搜索一起重建，白卡一下。
  const [homeTab, libraryTab, searchTab] = useMemo(() => [
    <Tab key={`home_${source}`} title="首页" systemImage="house" value={TAB_HOME}>
      {source === "hongguo"
        ? <HomePageContent onLibraryChanged={bump} onBrowse={openBrowse} />
        : <SourceHome source={source} onLibraryChanged={bump} onBrowse={openBrowse} />}
    </Tab>,
    <Tab key="library" title="资料库" systemImage="play.square.stack" value={TAB_LIBRARY}><LibraryPage revision={revision} onLibraryChanged={bump} /></Tab>,
    <Tab key="search" title="搜索" systemImage="magnifyingglass" value={TAB_SEARCH}><SearchPage onLibraryChanged={bump} onSwitchSource={id => { setSource(id); bump() }} /></Tab>,
  ], [revision, source, selection])
  const discoverTab = useMemo(() =>
    <Tab key={`discover_${source}`} title="发现" systemImage="square.grid.2x2" value={TAB_DISCOVER}>
      {source === "hongguo"
        ? <DiscoverPage channel={browse} nonce={browseNonce} onChannelChange={setBrowse} onLibraryChanged={bump} />
        : <SourceDiscover source={source} onSwitchSource={id => { setSource(id); bump() }} onLibraryChanged={bump} />}
    </Tab>, [revision, browse, browseNonce, source, selection])
  // 顺序必须与 TAB_* 常量一致（TabView 的页码就是数组下标）
  const pages = useMemo(
    () => [homeTab, discoverTab, libraryTab, searchTab],
    [homeTab, discoverTab, libraryTab, searchTab])

  // ⚠️ 顶栏必须 memo：以前每次 revision 变化（收藏、切集、播放开始/结束、下载完成）
  //    都会新建整个 <Toolbar>，SwiftUI 于是重建工具栏按钮（与 Tab children 同一类问题）。
  //    → 所以下载页的 navigationDestination 没挂在这里（挂了就得带 revision 依赖），而是挂在 TabView 上。
  const toolbar = useMemo(() => (<Toolbar>
    <ToolbarItem placement="topBarLeading" sharedBackgroundVisibility="visible">
      <IconButton systemName="xmark" label="关闭 Snapisode" action={close} />
    </ToolbarItem>
    <ToolbarItem placement="topBarLeading" sharedBackgroundVisibility="visible">
      <IconButton systemName="globe.asia.australia" label={`选择国家（当前${countryLabel(country)}）`}
        tint={country ? ACCENT : undefined} action={pickCountry} />
    </ToolbarItem>
    <ToolbarItem placement="topBarTrailing" sharedBackgroundVisibility="visible">
      <Button action={openSourcePicker} buttonStyle="plain" contentShape="rect"
        navigationDestination={{ isPresented: sourcePickerPresented, content: <SourcePickerPage current={source} onPick={applySource} /> }}
        accessibilityLabel={`切换站源（当前${sourceInfo(source).name}）`}>
        <Image systemName="dot.radiowaves.left.and.right" foregroundStyle={sourceInfo(source).tint as Color} />
      </Button>
    </ToolbarItem>
    <ToolbarItem placement="topBarTrailing" sharedBackgroundVisibility="visible">
      <IconButton systemName="arrow.down.circle" label="离线下载" action={() => downloadsPresented.setValue(true)} />
    </ToolbarItem>
    <ToolbarItem placement="topBarTrailing" sharedBackgroundVisibility="visible">
      <Button action={() => settingsPresented.setValue(true)} buttonStyle="plain" contentShape="rect"
        navigationDestination={{ isPresented: settingsPresented, content: <SettingsPage onLibraryChanged={bump} /> }} accessibilityLabel="设置">
        <Image systemName="gearshape" foregroundStyle="label" />
      </Button>
    </ToolbarItem>
    {Script.supportsMinimization() ? <ToolbarItem placement="topBarTrailing" sharedBackgroundVisibility="visible">
      <IconButton systemName="arrow.down.right.and.arrow.up.left" label="最小化 Snapisode"
        action={() => { suspendPlayback(); if (!Script.isMinimized()) Script.minimize().catch(() => {}) }} />
    </ToolbarItem> : undefined}
  </Toolbar>), [browse, openBrowse, close, bump, settingsPresented, downloadsPresented, openSourcePicker, applySource, sourcePickerPresented, pickCountry, country, source])

  return <NavigationStack>
    <TabView selection={selection} tint={ACCENT} toolbar={toolbar}
      sheet={notesKind ? { isPresented: true, onChanged: (visible: boolean) => { if (!visible) dismissNotes() }, content: <ReleaseNotesSheet kind={notesKind} onDismiss={dismissNotes} /> } : undefined}
      navigationDestination={{ isPresented: downloadsPresented, content: <DownloadsPage revision={revision} onLibraryChanged={bump} /> }}>
      {pages}
    </TabView>
  </NavigationStack>
}

/** 非红果站源的首页/发现占位：这两个流只有红果提供，不装作有内容。 */
function SourcePlaceholder({ source, onSearch }: { source: SourceId; onSearch: () => void }) {
  const info = sourceInfo(source)
  return <VStack spacing={12} alignment="center" padding={{ horizontal: 28, vertical: 40 }} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
    <Image systemName="dot.radiowaves.left.and.right" font="largeTitle" foregroundStyle={info.tint as Color} />
    <Text font="headline" frame={{ maxWidth: "infinity" }}>{`当前站源 · ${info.name}`}</Text>
    <Text font="footnote" foregroundStyle="secondaryLabel" multilineTextAlignment="center" frame={{ maxWidth: "infinity" }}>{info.subtitle}</Text>
    <Text font="caption" foregroundStyle="tertiaryLabel" multilineTextAlignment="center" frame={{ maxWidth: "infinity" }}>这个站源只有搜索与详情（首页 / 发现流仍是红果专属）。用搜索找剧吧。</Text>
    <Button title="去搜索" systemImage="magnifyingglass" tint={info.tint as Color} frame={{ minHeight: 42 }} action={onSearch} />
  </VStack>
}
