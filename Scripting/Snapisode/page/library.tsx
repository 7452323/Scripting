import { Button, HStack, Image, ScrollView, Text, VStack, ZStack, useEffect, useMemo, useObservable, useState } from "scripting"
import { repairDrama, seriesExists, type Drama } from "../client"
import { PAGE_BOTTOM_PADDING, PAGE_PADDING, PageBackground, SECTION_SPACING, SectionHeading, StateCard } from "../design"
import { clearHistory, loadFollowUpdates, loadFavourites, loadHistory, removeFavourite, removeHistory, replaceFavourite, replaceHistory, saveFollowUpdates, type FollowUpdate, type HistoryRecord } from "../storage"
import { providerFor } from "../sources"
import { DramaRowList } from "./components"
import { DetailPage } from "./detail"

export function LibraryPage({ revision, onLibraryChanged }: { revision: number; onLibraryChanged: () => void }) {
  const [selected, setSelected] = useState<Drama | null>(null), presented = useObservable(false)
  // ⚠️ 以前在 render 里直接读两个 Storage 键并排序：资料库页任意 setState（含「检查失效记录」时每批 4 条刷新进度）
  //    都会重读 + 重建整张表 → 卡。改为 state + 仅在数据版本变化时读。
  const [favourites, setFavourites] = useState<Drama[]>(() => loadFavourites())
  const [history, setHistory] = useState<HistoryRecord[]>(() => loadHistory())
  useEffect(() => {
    setFavourites(loadFavourites())
    setHistory(loadHistory())
  }, [revision])
  const [cleanup, setCleanup] = useState<{ running: boolean; checked: number; total: number; removed: number; note: string }>({ running: false, checked: 0, total: 0, removed: 0, note: "" })
  /** 追剧更新：dramaId → 最新集数。只在用户点「检查更新」时刷新（不做后台轮询）。 */
  const [updates, setUpdates] = useState<Record<string, FollowUpdate>>(() => loadFollowUpdates())
  const [checking, setChecking] = useState("")
  const [checkNote, setCheckNote] = useState("")
  const updateCount = Object.keys(updates).filter(id => favourites.some(item => item.id === id)).length

  function favouriteSubtitle(drama: Drama): string {
    const up = updates[drama.id]
    if (up) return `更新至 ${up.count} 集`
    return drama.episodeCount ? `全 ${drama.episodeCount} 集` : ""
  }

  /** 批量检查追剧更新：只查带 sourceId 的（小果的 17 个源），串行分批避免触发站方风控。 */
  async function checkUpdates() {
    const targets = favourites.filter(item => Boolean(item.sourceId))
    if (!targets.length) {
      setCheckNote("这些收藏没有站源标记（早期记录），无法自动检查更新；重新收藏一次即可。")
      return
    }
    const next: Record<string, FollowUpdate> = { ...updates }
    let changed = 0
    let failed = 0
    for (let at = 0; at < targets.length; at += 3) {
      const batch = targets.slice(at, at + 3)
      const results = await Promise.all(batch.map(async drama => {
        try {
          const detail = await providerFor(drama.sourceId!).detail(drama.id, { fresh: true })
          return { drama, latest: detail.episodes.length || detail.episodeCount || 0 }
        } catch {
          return { drama, latest: -1 }
        }
      }))
      for (const row of results) {
        if (row.latest < 0) { failed += 1; continue }
        const known = Number(row.drama.episodeCount) || 0
        if (row.latest > known) {
          next[row.drama.id] = { count: row.latest, at: Date.now() }
          changed += 1
        } else if (next[row.drama.id]) {
          delete next[row.drama.id]
        }
      }
      setChecking(`${Math.min(at + 3, targets.length)}/${targets.length}`)
    }
    saveFollowUpdates(next)
    setUpdates(next)
    setChecking("")
    const parts: string[] = []
    if (changed) parts.push(`${changed} 部有更新`)
    if (failed) parts.push(`${failed} 部没查成（网络/风控）`)
    setCheckNote(parts.length ? parts.join("，") : "检查完成，暂时没有新集")
  }

  /**
   * 把收藏 / 历史里**已经打不开**的记录修好或清掉。
   *
   * ⚠️ 老版本把 19 位 id 当 JS 数字解析过（被四舍五入），历史里存的 id 就是坏的；
   * 所以先按剧名回站内**重新定位**（能修就修，把记录接回去），修不了才当成真下架删掉。
   * 检查走的是与详情同样的 `seriesExists`（只有「这个 id 不存在」才判死），
   * 且为**手动**触发，避免网络抖动时误删。
   */
  async function pruneDead() {
    const ids = Array.from(new Set([...loadFavourites().map(item => item.id), ...loadHistory().map(item => item.drama.id)]))
    if (!ids.length) {
      setCleanup({ running: false, checked: 0, total: 0, removed: 0, note: "没有可检查的记录。" })
      return
    }
    const targets = ids.slice(0, 60)
    setCleanup({ running: true, checked: 0, total: targets.length, removed: 0, note: "" })
    const titleOf = (id: string) => favourites.find(item => item.id === id)?.title ?? history.find(item => item.drama.id === id)?.drama.title ?? ""
    let checked = 0, removed = 0, repaired = 0, unknown = 0
    const dead: { id: string; title: string }[] = []
    for (let i = 0; i < targets.length; i += 4) {
      const batch = targets.slice(i, i + 4)
      const results = await Promise.all(batch.map(async id => ({ id, state: await seriesExists(id) })))
      for (const row of results) {
        checked++
        // ⚠️ 只有「确认不存在」才动手；断网 / 超时 / 上游抖动（unknown）一律跳过，绝不删本地数据
        if (row.state !== "missing") { if (row.state === "unknown") unknown++; continue }
        // ⚠️ 先试着重定位（老版本把 19 位 id 存成了四舍五入的数字）：**能修就修，修不了才进待删名单**
        const title = titleOf(row.id)
        const fixed = title ? await repairDrama({ id: row.id, title }) : null
        if (fixed) {
          replaceFavourite(row.id, fixed)
          replaceHistory(row.id, fixed)
          repaired++
        } else {
          dead.push({ id: row.id, title })
        }
      }
      setCleanup({ running: true, checked, total: targets.length, removed, note: "" })
    }

    // ⚠️ 删除是不可逆的，所以要用户确认一次再删（上游抖动时也可能回「服务异常」）
    if (dead.length) {
      const sample = dead.slice(0, 3).map(item => `《${item.title || item.id}》`).join("、")
      const more = dead.length > 3 ? ` 等 ${dead.length} 条` : ""
      const ok = await Dialog.confirm({
        title: `确认清理 ${dead.length} 条记录？`,
        message: `这些在红果上查不到了${sample ? `：${sample}${more}` : ""}。删除后收藏和历史里的这些条目会消失，无法恢复。`,
        confirmLabel: "清理",
        cancelLabel: "先留着",
      })
      if (ok) {
        for (const item of dead) {
          removeFavourite(item.id)
          removeHistory(item.id)
          removed++
        }
      }
    }

    onLibraryChanged()
    const capped = ids.length > targets.length ? "（一次最多检查 60 条，可再点一次继续）" : ""
    const parts: string[] = []
    if (repaired) parts.push(`修正了 ${repaired} 条能重新找到的`)
    if (removed) parts.push(`清掉了 ${removed} 条确认已下架的`)
    else if (dead.length) parts.push(`${dead.length} 条待清理（你选择了先留着）`)
    if (unknown) parts.push(`${unknown} 条因网络问题没查成（已跳过，没动它们）`)
    setCleanup({
      running: false, checked, total: targets.length, removed,
      note: parts.length ? `${parts.join("、")}（共检查 ${checked} 条）${capped}` : `检查了 ${checked} 条，全部正常 ${capped}`,
    })
  }
  function open(drama: Drama) { setSelected(drama); presented.setValue(true) }
  const historySubtitle = useMemo(
    () => new Map(history.map(item => [item.drama.id, `看到第 ${item.index} 集 · ${new Date(item.playedAt).toLocaleDateString()} · ${item.quality}p`])),
    [history],
  )
  /** 播放记录按「今天 / 昨天 / 更早」分组（对齐小果影视上游的观看记录）。 */
  const historyGroups = useMemo(() => {
    const now = new Date()
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
    const startYesterday = startToday - 24 * 60 * 60 * 1000
    const today: HistoryRecord[] = []
    const yesterday: HistoryRecord[] = []
    const earlier: HistoryRecord[] = []
    for (const item of history) {
      const at = Number(item.playedAt) || 0
      if (at >= startToday) today.push(item)
      else if (at >= startYesterday) yesterday.push(item)
      else earlier.push(item)
    }
    return [
      { key: "today", title: "今天", items: today },
      { key: "yesterday", title: "昨天", items: yesterday },
      { key: "earlier", title: "更早", items: earlier },
    ].filter(group => group.items.length > 0)
  }, [history])
  return <ZStack frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
    <PageBackground />
    <ScrollView navigationTitle="资料库" navigationBarTitleDisplayMode="large"
      navigationDestination={{ isPresented: presented, content: selected ? <DetailPage drama={selected} onLibraryChanged={onLibraryChanged} /> : <VStack /> }}>
      <VStack key={String(revision)} spacing={SECTION_SPACING} alignment="leading" padding={{ horizontal: PAGE_PADDING, top: 8, bottom: PAGE_BOTTOM_PADDING }}>
        <VStack spacing={12} alignment="leading" frame={{ maxWidth: "infinity" }}>
          <SectionHeading title="收藏" subtitle={updateCount ? `${favourites.length} 部 · ${updateCount} 部有更新` : `${favourites.length} 部短剧 · 仅保存在本机`} />
          {favourites.length ? <DramaRowList items={favourites} subtitle={favouriteSubtitle} onOpen={open} /> : <StateCard title="暂无收藏" description="在短剧详情页选择收藏后，会直接显示在这里。" systemImage="heart" />}
          {favourites.length ? <Button
            title={checking ? `正在检查 ${checking}…` : "检查追剧更新"}
            systemImage="arrow.clockwise"
            disabled={checking !== ""}
            frame={{ maxWidth: "infinity", minHeight: 44 }}
            action={() => { void checkUpdates() }} /> : undefined}
          {checkNote ? <HStack spacing={6} frame={{ maxWidth: "infinity", alignment: "leading" }}>
            <Image systemName="info.circle" font="footnote" foregroundStyle="secondaryLabel" />
            <Text font="footnote" foregroundStyle="secondaryLabel" frame={{ maxWidth: "infinity", alignment: "leading" }}>{checkNote}</Text>
          </HStack> : undefined}
        </VStack>
        <VStack spacing={12} alignment="leading" frame={{ maxWidth: "infinity" }}>
          <SectionHeading title="播放历史" subtitle={`${history.length} 条记录 · 按今天 / 昨天 / 更早分组`} />
          {history.length
            ? historyGroups.map(group => (
              <VStack key={group.key} spacing={6} alignment="leading" frame={{ maxWidth: "infinity" }}>
                <Text font="subheadline" fontWeight="semibold" foregroundStyle="secondaryLabel">{`${group.title} · ${group.items.length}`}</Text>
                <DramaRowList items={group.items.map(item => item.drama)} subtitle={drama => historySubtitle.get(drama.id)} onOpen={open} />
              </VStack>
            ))
            : <StateCard title="暂无播放记录" description="播放剧集后，最近观看记录会显示在这里。" systemImage="clock.arrow.circlepath" />}
          {history.length ? <Button title="清除播放历史" systemImage="trash" tint="systemRed" frame={{ maxWidth: "infinity", minHeight: 44 }} action={() => { clearHistory(); onLibraryChanged() }} /> : undefined}
          <Button title={cleanup.running ? `正在检查 ${cleanup.checked}/${cleanup.total}…` : "检查失效记录"} systemImage="checkmark.seal"
            disabled={cleanup.running} frame={{ maxWidth: "infinity", minHeight: 44 }} action={() => { void pruneDead() }} />
          {cleanup.note ? <HStack spacing={6} frame={{ maxWidth: "infinity", alignment: "leading" }}>
            <Image systemName="info.circle" font="footnote" foregroundStyle="secondaryLabel" />
            <Text font="footnote" foregroundStyle="secondaryLabel" frame={{ maxWidth: "infinity", alignment: "leading" }}>{cleanup.note}</Text>
          </HStack> : undefined}
        </VStack>
      </VStack>
    </ScrollView>
  </ZStack>
}
