/**
 * 非红果站源的「发现」页 —— 结构与红果发现页一致：
 *   顶部一行可横滑的 Chip → 下面网格（底部「加载更多」）
 *
 * 红果的 Chip 是「分类 / 榜单」，非红果站点没有同构的分类接口，
 * 所以这里的 Chip 换成**其它可用站源**：点一下直接切站，省得回顶栏。
 */
import { Button, HStack, Image, LazyVGrid, ProgressView, ScrollView, Text, VStack, ZStack, useEffect, useObservable, useRef, useState } from "scripting"
import type { Drama } from "../client"
import { ACCENT, Chip, COVER_ASPECT, GRID_SPACING, LoadingState, PAGE_BOTTOM_PADDING, PAGE_PADDING, PageBackground, SECTION_SPACING, SectionHeading, StateCard, gridColumns } from "../design"
import { activeProvider, readySources, saveActiveSource, sourceInfo, type SourceId } from "../sources"
import { DramaArtwork } from "./components"
import { DetailPage } from "./detail"

export function SourceDiscover(props: { source: SourceId; onSwitchSource: (id: SourceId) => void; onLibraryChanged: () => void }) {
  const { source, onSwitchSource, onLibraryChanged } = props
  const [items, setItems] = useState<Drama[]>([])
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState("")
  const [selected, setSelected] = useState<Drama | null>(null)
  const [rankings, setRankings] = useState<{ title: string; items: Drama[] }[]>([])
  const presented = useObservable(false)
  const generation = useRef(0)

  async function load(next: number) {
    const current = ++generation.current
    const provider = activeProvider()
    if (!provider.browse) { setError("这个站源暂时没有列表"); setLoading(false); return }
    if (next > 1) setLoadingMore(true); else { setLoading(true); setError("") }
    try {
      const rows = await provider.browse(next)
      if (current !== generation.current) return
      setItems(current2 => next === 1 ? rows : [...current2, ...rows])
      setPage(next)
      setDone(rows.length === 0)
    } catch (reason) {
      if (current !== generation.current) return
      setError(reason instanceof Error ? reason.message : String(reason))
      if (next > 1) setDone(true)
    } finally {
      if (current === generation.current) { setLoading(false); setLoadingMore(false) }
    }
  }

  useEffect(() => { void load(1) }, [source])

  /** 榜单：只有声明了 rankings 的模块才有；失败不影响主列表。 */
  useEffect(() => {
    let alive = true
    setRankings([])
    const provider = activeProvider()
    if (!provider.rankings) return
    void provider.rankings().then(rows => { if (alive) setRankings(rows) }).catch(() => { })
    return () => { alive = false }
  }, [source])

  const info = sourceInfo(source)
  const others = readySources()
  const columns = gridColumns()

  return <ZStack frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
    <PageBackground />
    <ScrollView navigationTitle="发现" navigationBarTitleDisplayMode="large"
      navigationDestination={{ isPresented: presented, content: selected ? <DetailPage drama={selected} onLibraryChanged={onLibraryChanged} /> : <VStack /> }}>
      <VStack spacing={SECTION_SPACING} alignment="leading" padding={{ top: 4, bottom: PAGE_BOTTOM_PADDING }} frame={{ maxWidth: "infinity" }}>
        <ScrollView axes="horizontal" scrollIndicator="hidden">
          <HStack spacing={9} padding={{ horizontal: PAGE_PADDING }}>
            {others.map(item => <Chip key={item.id} title={item.name} selected={item.id === source} action={() => {
              if (item.id === source) return
              saveActiveSource(item.id)
              onSwitchSource(item.id)
            }} />)}
          </HStack>
        </ScrollView>

        {loading ? <LoadingState title={`正在加载 ${info.name}`} minHeight={320} />
          : error && !items.length ? <VStack padding={{ horizontal: PAGE_PADDING }} frame={{ maxWidth: "infinity" }}>
              <StateCard title="加载失败" description={error} systemImage="wifi.exclamationmark" tint="systemRed" actionTitle="重试" action={() => { void load(1) }} />
            </VStack>
          : undefined}

        {rankings.map(group => (
          <VStack key={`rank_${group.title}`} spacing={10} alignment="leading" frame={{ maxWidth: "infinity" }}>
            <VStack padding={{ horizontal: PAGE_PADDING }} frame={{ maxWidth: "infinity" }}>
              <SectionHeading title={group.title} subtitle="榜单" />
            </VStack>
            <ScrollView axes="horizontal" scrollIndicator="hidden">
              <HStack spacing={12} padding={{ horizontal: PAGE_PADDING }}>
                {group.items.map(item => (
                  <VStack key={item.id} spacing={6} alignment="leading" frame={{ width: 104 }} contentShape="rect"
                    onTapGesture={() => { setSelected(item); presented.setValue(true) }}>
                    <DramaArtwork drama={item} width={104} height={Math.round(104 * COVER_ASPECT)} />
                    <Text font="caption" fontWeight="medium" lineLimit={2} frame={{ maxWidth: "infinity", alignment: "leading" }}>{item.title}</Text>
                    <Text font="caption2" foregroundStyle={ACCENT} lineLimit={1}>{`No.${item.rank}${item.hot ? ` · ${item.hot}` : ""}`}</Text>
                  </VStack>
                ))}
              </HStack>
            </ScrollView>
          </VStack>
        ))}

        {!loading && items.length ? <VStack spacing={12} alignment="leading" frame={{ maxWidth: "infinity" }}>
          <VStack padding={{ horizontal: PAGE_PADDING }} frame={{ maxWidth: "infinity" }}>
            <SectionHeading title={`${info.name} · 全部`} subtitle={info.subtitle} />
          </VStack>
          <LazyVGrid columns={columns} alignment="leading" spacing={GRID_SPACING} padding={{ horizontal: PAGE_PADDING }} frame={{ maxWidth: "infinity" }}>
            {items.map(item => <VStack key={item.id} spacing={6} alignment="leading" frame={{ maxWidth: "infinity" }}
              contentShape="rect" onTapGesture={() => { setSelected(item); presented.setValue(true) }}>
              <DramaArtwork drama={item} height={Math.round(100 * COVER_ASPECT)} />
              <Text font="caption" fontWeight="medium" lineLimit={2} frame={{ maxWidth: "infinity", alignment: "leading" }}>{item.title}</Text>
              {item.episodeLabel ? <Text font="caption2" foregroundStyle="tertiaryLabel" lineLimit={1} frame={{ maxWidth: "infinity", alignment: "leading" }}>{item.episodeLabel}</Text> : undefined}
            </VStack>)}
          </LazyVGrid>
        </VStack> : undefined}

        {!loading && !error && !items.length ? <VStack padding={{ horizontal: PAGE_PADDING }} frame={{ maxWidth: "infinity" }}>
          <StateCard title="这里还没有内容" description={`${info.name} 暂时没有返回列表，可以换个站源或用搜索。`} systemImage="film" actionTitle="刷新" action={() => { void load(1) }} />
        </VStack> : undefined}

        {items.length && !done ? <Button frame={{ maxWidth: "infinity", minHeight: 44 }} disabled={loadingMore} action={() => { void load(page + 1) }}>
          <HStack spacing={8}>
            {loadingMore ? <ProgressView progressViewStyle="circular" tint={ACCENT} /> : <Image systemName="arrow.down.circle" />}
            <Text font="subheadline">{loadingMore ? "加载中…" : "加载更多"}</Text>
          </HStack>
        </Button> : undefined}
      </VStack>
    </ScrollView>
  </ZStack>
}
