import { Button, HStack, Image, List, Picker, Script, Section, Spacer, Text, Toggle, useObservable, useState } from "scripting"
import { BANNER_SECONDS_OPTIONS, CACHE_LIMIT_OPTIONS, clearFavourites, loadFavourites, loadSettings, normalizeBannerSeconds, saveSettings } from "../storage"
import { cacheTotalBytes, clearCache, enforceCacheLimit, loadCache } from "../cache"
import { formatBytes } from "../downloads"
import { RELEASE_VERSION } from "./releaseNotes"
import { ModulesPage } from "./modules"

const QUALITIES = [360, 480, 540, 720, 1080]

const AUTHOR = {
  name: "Scripting",
  handle: "github.com/7452323",
  url: "https://github.com/7452323",
  avatarFile: "avatar_small.png",
}

/**
 * 设置页 —— **原生 List 版**（1.74.0）。
 *
 * 换成 `List` + `Section` + `Picker` / `Toggle` / `Button`：
 * 分组、行高、点按反馈、深浅色全部交给系统，不再自绘卡片与胶囊。
 */
export function SettingsPage({ onLibraryChanged }: { onLibraryChanged: () => void }) {
  const [quality, setQuality] = useState(() => loadSettings().quality)
  const [autoNext, setAutoNext] = useState(() => loadSettings().autoNext)
  const [crossSeason, setCrossSeason] = useState(() => loadSettings().crossSeason)
  const [bannerSeconds, setBannerSeconds] = useState(() => loadSettings().bannerSeconds)
  const [autoCache, setAutoCache] = useState(() => loadSettings().autoCache)
  const [cacheLimitMB, setCacheLimitMB] = useState(() => loadSettings().cacheLimitMB)
  const [cacheState, setCacheState] = useState(() => {
    const list = loadCache()
    return { count: list.length, bytes: cacheTotalBytes(list) }
  })
  const [cacheNote, setCacheNote] = useState("")
  const [cleared, setCleared] = useState(false)
  const modulesPresented = useObservable(false)
  const [favourites, setFavourites] = useState(() => loadFavourites().length)

  function refreshCacheState() {
    const list = loadCache()
    setCacheState({ count: list.length, bytes: cacheTotalBytes(list) })
  }

  async function openRepository() {
    try { HapticFeedback.selection() } catch { /* 触感不可用不该带崩脚本 */ }
    try {
      if (!await Safari.openURL(AUTHOR.url)) throw new Error("false")
    } catch {
      try { await Dialog.alert({ title: "打不开链接", message: "可以手动访问 " + AUTHOR.handle }) } catch { /* ignore */ }
    }
  }

  function chooseAutoCache(value: boolean) { setAutoCache(value); saveSettings({ autoCache: value }) }
  function chooseCacheLimit(value: number) {
    setCacheLimitMB(value)
    saveSettings({ cacheLimitMB: value })
    const freed = enforceCacheLimit(value)
    refreshCacheState()
    setCacheNote(freed ? `已按新上限清理了 ${formatBytes(freed)}。` : "")
    onLibraryChanged()
  }
  function dropCache() { clearCache(); refreshCacheState(); setCacheNote("已清空自动缓存。"); onLibraryChanged() }
  const limitLabel = cacheLimitMB >= 1024 ? `${cacheLimitMB / 1024} GB` : `${cacheLimitMB} MB`

  function choose(value: number) { setQuality(value); saveSettings({ quality: value }) }
  function chooseAutoNext(value: boolean) { setAutoNext(value); saveSettings({ autoNext: value }) }
  function chooseCrossSeason(value: boolean) { setCrossSeason(value); saveSettings({ crossSeason: value }) }
  function chooseBannerSeconds(value: number) {
    const seconds = normalizeBannerSeconds(value)
    setBannerSeconds(seconds)
    saveSettings({ bannerSeconds: seconds })
  }

  return (
    <List navigationTitle="设置" navigationBarTitleDisplayMode="inline">
      <Section footer={<Text>小果的 17 个站源都由模块提供；这里可以看安装情况、启用 / 停用、从在线仓库更新或卸载。</Text>}>
        <Button
          title="站源模块"
          systemImage="square.stack.3d.up"
          action={() => modulesPresented.setValue(true)}
          navigationDestination={{ isPresented: modulesPresented, content: <ModulesPage /> }}
        />
      </Section>

      <Section header={<Text>播放</Text>} footer={<Text>默认清晰度同时作用于在线播放与下载；已下载的旧文件不会自动重下。</Text>}>
        <Picker title="默认清晰度" pickerStyle="menu" value={quality} onChanged={(value: number) => choose(Number(value))}>
          {QUALITIES.map(value => <Text key={String(value)} tag={value}>{`${value}p`}</Text>)}
        </Picker>
        <Picker title="首页轮播速度" pickerStyle="menu" value={bannerSeconds} onChanged={(value: number) => chooseBannerSeconds(Number(value))}>
          {BANNER_SECONDS_OPTIONS.map(value => <Text key={String(value)} tag={value}>{`${value} 秒`}</Text>)}
        </Picker>
        <Toggle title="自动连播" value={autoNext} onChanged={chooseAutoNext} />
        <Toggle title="跨季连播" value={crossSeason} onChanged={chooseCrossSeason} />
      </Section>

      <Section
        header={<Text>缓存</Text>}
        footer={<Text>已缓存 {cacheState.count} 集 / {formatBytes(cacheState.bytes)}；超过上限按「最近最少用」自动淘汰。{cacheNote ? `\n${cacheNote}` : ""}</Text>}
      >
        <Toggle title="自动缓存" value={autoCache} onChanged={chooseAutoCache} />
        <Picker title="缓存上限" pickerStyle="menu" value={cacheLimitMB} onChanged={(value: number) => chooseCacheLimit(Number(value))}>
          {CACHE_LIMIT_OPTIONS.map(value => <Text key={String(value)} tag={value}>{value >= 1024 ? `${value / 1024} GB` : `${value} MB`}</Text>)}
        </Picker>
        <Button title="清空自动缓存" systemImage="trash" tint="systemRed" disabled={cacheState.count === 0} action={dropCache} />
      </Section>

      <Section header={<Text>下载</Text>} footer={<Text>在剧集详情页点「下载」，整集会在本机解成明文 mp4 存到 App Group 目录（不进 iCloud）。导出可存到「照片」或「文件」。</Text>}>
        <HStack>
          <Text>保存清晰度</Text>
          <Spacer />
          <Text foregroundStyle="secondaryLabel">{`${quality}p · 上限 ${limitLabel}`}</Text>
        </HStack>
      </Section>

      <Section header={<Text>本机数据</Text>} footer={<Text>{cleared ? "已清空收藏。" : `收藏 ${favourites} 部 · 历史与收藏只保存在本机`}</Text>}>
        <Button title="清空收藏" systemImage="heart.slash" tint="systemRed" action={() => {
          clearFavourites()
          setCleared(true)
          setFavourites(0)
          onLibraryChanged()
        }} />
      </Section>

      <Section header={<Text>关于</Text>}>
        <HStack>
          <Text>版本</Text>
          <Spacer />
          <Text foregroundStyle="secondaryLabel">{RELEASE_VERSION}</Text>
        </HStack>
        <Button action={() => { void openRepository() }} accessibilityLabel="在浏览器中打开作者的 GitHub 主页 github.com/7452323">
          <HStack spacing={12} frame={{ maxWidth: "infinity" }}>
            <Image filePath={`${Script.directory}/${AUTHOR.avatarFile}`} resizable={true} frame={{ width: 36, height: 36 }} clipShape="circle" />
            <Text frame={{ maxWidth: "infinity", alignment: "leading" }}>{AUTHOR.name}</Text>
            <Image systemName="arrow.up.right" font="caption" foregroundStyle="tertiaryLabel" />
          </HStack>
        </Button>
      </Section>

      <Section footer={<Text>内容版权归各站源所有，本脚本只做浏览与播放，不提供破解会员或付费内容的能力。</Text>}>
        <Text font="footnote" foregroundStyle="secondaryLabel">直连红果 App 协议；加密流仅在本机边拉边解，不上传。</Text>
      </Section>
    </List>
  )
}
