/**
 * 非红果站源的「首页」—— **结构与红果首页完全一致**：
 *   顶部大轮播（横幅） → 多个横向滑动的分区（每区带「更多」）
 *
 * 数据来源有两种（优先前者）：
 *   1. 站源自己有多个列表入口 → `provider.sections()`（黄果就是：AI 短剧 / AI 漫剧 / 热播榜…）
 *   2. 只有分页 `browse(page)` → 按页拼成「热门推荐 / 更多精选 / 持续更新」，并按 id 去重
 */
import { Button, HStack, Image, LazyHStack, ScrollView, Text, VStack, ZStack, useEffect, useObservable, useRef, useState } from "scripting"
import type { Drama } from "../client"
import { ACCENT, LoadingState, PAGE_BOTTOM_PADDING, PAGE_PADDING, PageBackground, SECTION_SPACING, SHELF_CARD_WIDTH, SHELF_COVER_HEIGHT, SectionHeading, StateCard } from "../design"
import { activeProvider, sourceInfo, type SourceId } from "../sources"
import { BannerCarousel, type BannerLike } from "./home"
import { DramaCard } from "./components"
import { DetailPage } from "./detail"

type Shelf = { title: string; items: Drama[] }

const FALLBACK_TITLES = ["热门推荐", "更多精选", "持续更新"]
const FALLBACK_PAGES = 3

export function SourceHome({ source, onLibraryChanged, onBrowse }: { source: SourceId; onLibraryChanged: () => void; onBrowse: (channel: string) => void }) {
  const [shelves, setShelves] = useState<Shelf[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [selected, setSelected] = useState<Drama | null>(null)
  const [nonce, setNonce] = useState(0)
  const presented = useObservable(false)
  const generation = useRef(0)

  async function load() {
    const current = ++generation.current
    setLoading(true); setError("")
    const provider = activeProvider()
    const alive = () => current === generation.current

    // ① 站源自带多个列表入口（黄果的分类页）
    if (provider.sections) {
      try {
        const list = await provider.sections()
        if (alive() && list.length) { setShelves(list); setLoading(false); return }
      } catch { /* 退回按页拼 */ }
    }

    // ② 只有分页
    if (!provider.browse) {
      if (alive()) { setError("这个站源暂时没有首页列表，可以用搜索。"); setLoading(false) }
      return
    }
    const collected: Shelf[] = []
    const seen = new Set<string>()
    let failure = ""
    for (let page = 1; page <= FALLBACK_PAGES; page++) {
      try {
        const rows = await provider.browse(page)
        // 去重：有些站源不支持分页，每页返回同一批 → 不要重复铺几个分区
        const fresh = rows.filter(item => !seen.has(item.id))
        if (!fresh.length) break
        for (const item of fresh) seen.add(item.id)
        collected.push({ title: FALLBACK_TITLES[collected.length] ?? `精选 ${collected.length + 1}`, items: fresh })
      } catch (reason) {
        if (!collected.length) failure = reason instanceof Error ? reason.message : String(reason)
        break
      }
    }
    if (!alive()) return
    setShelves(collected)
    if (!collected.length) setError(failure || "没有取到内容")
    setLoading(false)
  }

  useEffect(() => { void load() }, [source])

  function open(drama: Drama) { setSelected(drama); presented.setValue(true) }

  const info = sourceInfo(source)
  const first = shelves[0]?.items ?? []
  const banners: BannerLike[] = first.slice(0, 5).map(item => ({
    id: item.id, title: item.title, cover: item.cover, coverEncrypted: item.coverEncrypted,
    intro: [item.episodeLabel, item.tags.slice(0, 2).join("·")].filter(Boolean).join(" · "),
    tags: item.tags.slice(0, 2),
  }))

  return <ZStack frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
    <PageBackground />
    <ScrollView navigationTitle={info.name} navigationBarTitleDisplayMode="large"
      refreshable={async () => { setNonce(value => value + 1); await load() }}
      navigationDestination={{ isPresented: presented, content: selected ? <DetailPage drama={selected} onLibraryChanged={onLibraryChanged} /> : <VStack /> }}>
      <VStack key={`source-home-${source}-${nonce}`} spacing={SECTION_SPACING} alignment="leading" padding={{ top: 4, bottom: PAGE_BOTTOM_PADDING }}>
        {loading && !shelves.length ? <LoadingState title={`正在加载 ${info.name}`} minHeight={420} />
          : error && !shelves.length ? <VStack padding={{ horizontal: PAGE_PADDING }} frame={{ maxWidth: "infinity" }}>
              <StateCard title="加载失败" description={error} systemImage="wifi.exclamationmark" tint="systemRed" actionTitle="重新加载" action={() => { void load() }} />
            </VStack>
          : <>
            {banners.length ? <BannerCarousel items={banners} onOpen={banner => {
              const hit = first.find(item => item.id === banner.id) ?? first[0]
              if (hit) open(hit)
            }} /> : undefined}
            {shelves.map((shelf, index) => <VStack key={`${source}-shelf-${shelf.title}-${index}`} spacing={12} alignment="leading" frame={{ maxWidth: "infinity" }}>
              <VStack padding={{ horizontal: PAGE_PADDING }} frame={{ maxWidth: "infinity" }}>
                <SectionHeading title={shelf.title} subtitle={`精选 ${shelf.items.length} 部`} trailing={
                  <Button action={() => onBrowse("")} buttonStyle="plain" tint={ACCENT} accessibilityLabel="到发现页看更多">
                    <HStack spacing={2}><Text font="subheadline">更多</Text><Image systemName="chevron.right" font="caption2" /></HStack>
                  </Button>} />
              </VStack>
              <ScrollView axes="horizontal" scrollIndicator="hidden">
                <LazyHStack spacing={14} alignment="top" padding={{ horizontal: PAGE_PADDING }}>
                  {shelf.items.map(drama => <VStack key={`${index}-${drama.id}`} frame={{ width: SHELF_CARD_WIDTH }}>
                    <DramaCard drama={drama} width={SHELF_CARD_WIDTH} coverHeight={SHELF_COVER_HEIGHT} contentMode="fill" onOpen={open} />
                  </VStack>)}
                </LazyHStack>
              </ScrollView>
            </VStack>)}
          </>}
      </VStack>
    </ScrollView>
  </ZStack>
}
