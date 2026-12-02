import { Button, HStack, Image, List, ProgressView, Section, Text, TextField, VStack, useObservable, useRef, useState, useEffect } from "scripting"
import { pagingDecision, type Drama } from "../client"
import { activeProvider, loadActiveSource, providerFor, saveActiveSource, sourceInfo, type SourceId } from "../sources"
import { ACCENT } from "../design"
import { DramaRow } from "./components"
import { DetailPage } from "./detail"
import { dbg, dbgStart } from "../debug"

/** 页面上的构建标记：排查时先看这串，能确认 App 里跑的是不是新包。 */
const BUILD_TAG = "1.63.0"

/** 最近搜索（上游默认保留 100 条，这里取 20 条足够用且不刷屏）。 */
const RECENT_KEY = "snapisode_recent_searches_v1"
const RECENT_LIMIT = 20
function loadRecentSearches(): string[] {
  const raw = Storage.get<string[]>(RECENT_KEY)
  return Array.isArray(raw) ? raw.filter(item => typeof item === "string" && item.trim() !== "").slice(0, RECENT_LIMIT) : []
}
function rememberSearch(word: string): string[] {
  const text = word.trim()
  const next = [text, ...loadRecentSearches().filter(item => item !== text)].slice(0, RECENT_LIMIT)
  Storage.set(RECENT_KEY, next)
  return next
}

export function SearchPage({ onLibraryChanged, onSwitchSource }: { onLibraryChanged: () => void; onSwitchSource?: (id: SourceId) => void }) {
  const [query, setQuery] = useState("")
  const [recent, setRecent] = useState<string[]>(() => loadRecentSearches())
  const [items, setItems] = useState<Drama[]>([])
  const [loading, setLoading] = useState(false)
  const [searched, setSearched] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<Drama | null>(null)
  /** 分页（红果一页 10 条，实测最多 11 页 / 108 部） */
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  /** 下一页拉取失败（**不等于「到底了」**，见 loadMore） */
  const [moreError, setMoreError] = useState(false)
  const presented = useObservable(false)
  const generation = useRef(0)
  /** 正在加载下一页（ref 是为了让 onAppear 的连发不会叠请求） */
  const moreRef = useRef(false)
  /** 当前结果属于哪个关键词（加载更多要接着它翻） */
  const wordRef = useRef("")
  /** 失败自动重试次数（每成功一次清零） */
  const retryRef = useRef(0)
  /** 自动预填页数（每次搜索重置；上限 6 页，之后交给滑动） */
  const autoFillRef = useRef(0)
  /** 当前站源名（副标题里显示，方便判断到底在搜哪个站） */
  const [sourceLabel, setSourceLabel] = useState(() => activeProvider().info.name)
  /** 当前站源支不支持分页（不支持时不说「到底了」） */
  const [paged, setPaged] = useState(true)
  /** 搜索实际用的站源（默认红果；不改变全局选择） */
  const [searchSource, setSearchSource] = useState<SourceId>(() => loadActiveSource())
  /** 当前结果对应的关键词（给页面上那行诊断用） */
  const [currentWord, setCurrentWord] = useState("")
  /** 已等待秒数：卡住时用户能看到「计时器有没有在动」 */
  const [elapsed, setElapsed] = useState(0)
  /** 还能不能继续翻：`hasMore` 或「总数比已显示多」
   *  ⚠️ 必须在 effect 之前算好 —— 声明在后面会在渲染时撞 TDZ。 */
  const canPage = hasMore || (page === 1 && total > items.length && items.length > 0)

  /** explicit 用于「试试这些」快捷词：以前那条路径不设 loading、也没有 generation 守卫，
   *  连点两个词会先发的慢响应后落（显示错的结果），失败还是静默的。 */
  async function run(explicit?: string, overrideId?: SourceId) {
    const word = (explicit ?? query).trim()
    if (!word || loading) return
    // 显式指定站源时（结果太少→「换个站搜」）连全局一起切，避免两处不一致
    if (overrideId && loadActiveSource() !== overrideId) {
      saveActiveSource(overrideId)
      onSwitchSource?.(overrideId)
    }
    const token = ++generation.current
    wordRef.current = word
    setCurrentWord(word)
    dbgStart("search", `run word=${word} override=${overrideId ?? "-"}`)
    moreRef.current = false
    retryRef.current = 0
    autoFillRef.current = 0
    setLoading(true); setSearched(true); setError(null); setMoreError(false)
    setItems([]); setPage(1); setTotal(0); setHasMore(false)
    try {
      // 搜索跟着**当前站源**走（各站源自己实现 searchPage；没有分页的只出一页）。
      const provider = overrideId ? providerFor(overrideId) : activeProvider()
      setSearchSource(provider.info.id)
      setSourceLabel(provider.info.name)
      dbg("search", `provider=${provider.info.id} paged=${typeof provider.searchPage === "function"}`)
      setPaged(Boolean(provider.searchPage))
      // 有分页能力（红果）就走分页接口；没有的站源仍然只给第一页
      dbg("search", "await page=1")
      const result = provider.searchPage
        ? await provider.searchPage(word, 1)
        : { items: await provider.search(word), page: 1, totalPages: 1, hasMore: false, total: 0 }
      if (token !== generation.current) return
      dbg("search", `got items=${result.items.length} hasMore=${result.hasMore} total=${result.total}`)
      setItems(result.items)
      setPage(result.page)
      setHasMore(result.hasMore)
      setTotal(result.total || result.items.length)
      if (result.items.length > 0) setRecent(rememberSearch(word))
    } catch (reason) {
      if (token !== generation.current) return
      dbg("search", `catch ${reason instanceof Error ? reason.message : String(reason)}`)
      setError(reason instanceof Error ? reason.message : String(reason))
      setItems([])
    } finally {
      dbg("search", "finally loading=false")
      if (token === generation.current) setLoading(false)
    }
  }

  /** 滑到底时自动接下一页（不做「点击加载更多」）。 */
  async function loadMore() {
    const provider = providerFor(searchSource)
    // 第一页就把 hasMore 判成 false 是最坑的一种：列表只出 10 条、底部直接「到底了」。
    // 只要「总数 > 已显示」就重新给一次机会（仅限 page=1，避免重复行导致死循环）。
    const retryFromStart = page === 1 && total > items.length && items.length > 0
    if (!provider.searchPage || moreRef.current || (!hasMore && !retryFromStart) || loading) return
    const token = generation.current
    moreRef.current = true
    setLoadingMore(true)
    setMoreError(false)
    const seen = new Set(items.map(item => item.id))
    try {
      let cursor = page
      let more = true
      let appended = 0
      // 一页可能全是上一页的重复（实测跨页有 ~6 条重复）→ 最多连拉 3 页，
      // 否则用户滑到底看不到任何新内容，会以为坏了。
      for (let round = 0; round < 3 && more; round++) {
        const next = await provider.searchPage(wordRef.current, cursor + 1)
        if (token !== generation.current) return
        const fresh = next.items.filter(item => !seen.has(item.id))
        for (const item of fresh) seen.add(item.id)
        if (fresh.length) {
          appended += fresh.length
          setItems(current => [...current, ...fresh])
        }
        cursor = Math.max(next.page, cursor + 1)
        if (next.total) setTotal(next.total)
        // 终止条件只看硬事实（见 client.pagingDecision）：
        //   · 返空 + 总数已拉齐 / 页码已超额 = 真到底；
        //   · 返空但总数没拉齐 = 服务端抽风 → 保留 hasMore 并重试，不显示「到底了」。
        const decision = pagingDecision({ returned: next.items.length, cursor, totalPages: next.totalPages, total: next.total, loaded: seen.size, serverSaysMore: next.hasMore })
        more = decision.more
        if (decision.suspicious) {
          setMoreError(true)
          if (retryRef.current < 2) {
            retryRef.current += 1
            setTimeout(() => { moreRef.current = false; void loadMore() }, 1000)
          }
        }
        console.log(`[search] page ${cursor} +${fresh.length} loaded=${seen.size}/${next.total || "?"} pages=${next.totalPages} more=${more}${decision.suspicious ? " (suspicious)" : ""}`)
        if (fresh.length) break
      }
      if (token !== generation.current) return
      setPage(cursor)
      setHasMore(more)
      if (appended === 0 && more) {
        // 整页都是重复：自动接着拉 —— 否则底部停在「继续下滑加载更多」，
        // 而列表高度没变、占位行不会重新 onAppear，用户就滑不动了。
        if (retryRef.current < 3) {
          retryRef.current += 1
          setTimeout(() => { moreRef.current = false; void loadMore() }, 300)
        } else {
          retryRef.current = 0
        }
      } else {
        retryRef.current = 0
      }
    } catch {
      // ⚠️ 关键：拉取失败**不能**当成「已经到底了」——以前这里直接 setHasMore(false)，
      //   一次 429/超时就会让后面几十页永远出不来。现在保留 hasMore，自动重试两次。
      if (token !== generation.current) return
      setMoreError(true)
      if (retryRef.current < 2) {
        retryRef.current += 1
        setTimeout(() => { moreRef.current = false; void loadMore() }, 1200)
      }
    } finally {
      if (token === generation.current) {
        moreRef.current = false
        setLoadingMore(false)
      }
    }
  }

  /** 自动预填：搜完第一页后自动接着拉，最多 6 页（60 条）。
   *  不依赖滑到底才加载 —— 避免「列表只出 4/10 条就到底」这种观感。 */
  useEffect(() => {
    if (loading || loadingMore || !canPage) return
    // 一页 30 条（P 站）时只预填 2 页（60 条），一页 10 条（红果）时预填 6 页 —— 避免为了翻页白拉流量
    const limit = items.length >= 25 ? 2 : 6
    if (autoFillRef.current >= limit) return
    autoFillRef.current += 1
    const timer = setTimeout(() => { void loadMore() }, 350)
    return () => clearTimeout(timer)
  }, [loading, loadingMore, canPage, items.length])

  function open(drama: Drama) { setSelected(drama); presented.setValue(true) }

  /** 看门狗 + 秒表：搜索超过 18 秒还没回来，强制结束 loading 并报错。 */
  useEffect(() => {
    if (!loading) { setElapsed(0); return }
    const started = Date.now()
    setElapsed(0)
    // 用 setTimeout 自循环而不是 setInterval（旧版运行时没有 setInterval）
    let ticker: any = null
    const tick = () => {
      setElapsed(Math.floor((Date.now() - started) / 1000))
      if (Date.now() - started < 18000) ticker = setTimeout(tick, 500)
    }
    ticker = setTimeout(tick, 500)
    const timer = setTimeout(() => {
      generation.current += 1
      moreRef.current = false
      setLoading(false)
      setLoadingMore(false)
      setError("搜索超时：站点响应被中断（已自动换主机重试 4 次）。请稍后重试或换个关键词。")
    }, 18000)
    return () => { if (ticker) clearTimeout(ticker); clearTimeout(timer) }
  }, [loading])

  /** 自愈：如果已经判成「到底」但条数对不上（总数更多 / 只拿回满页却没总数），
   *  说明服务端或我们的判定哪一边错了 —— 不等用户发现，自动再拉一次（最多两次）。 */
  const stuckRef = useRef(0)
  useEffect(() => {
    if (loading || loadingMore || hasMore || !items.length) return
    const looksStuck = total > items.length || (total === 0 && page === 1)
    if (!looksStuck || stuckRef.current >= 2) return
    stuckRef.current += 1
    const timer = setTimeout(() => {
      console.log(`[search] 自愈重试 #${stuckRef.current}（items=${items.length} total=${total} page=${page}）`)
      moreRef.current = false
      setHasMore(true)
      void loadMore()
    }, 900)
    return () => clearTimeout(timer)
  }, [loading, loadingMore, hasMore, items.length, total, page])

  const footerText = loadingMore ? "正在加载更多…"
    : !paged ? "该站源只提供第一页结果"
    : moreError ? (canPage ? "加载失败，继续下滑重试" : "已经到底了")
    : canPage ? "继续下滑加载更多" : "已经到底了"

  return <List navigationTitle="搜索" navigationBarTitleDisplayMode="large"
    navigationDestination={{ isPresented: presented, content: selected ? <DetailPage drama={selected} sourceId={searchSource} onLibraryChanged={onLibraryChanged} /> : <VStack /> }}>
    <Section footer={<Text>{`在 ${sourceLabel} 内检索；滑到底会自动加载更多。`}</Text>}>
      <TextField title="搜索短剧" prompt="输入短剧名称" value={query} onChanged={setQuery} onSubmit={() => { void run() }} />
      <Button action={() => { void run() }} disabled={!query.trim() || loading} accessibilityLabel={loading ? "正在搜索" : "搜索短剧"}>
        <HStack spacing={8}><Image systemName="magnifyingglass" /><Text>{loading ? "正在搜索" : "搜索"}</Text></HStack>
      </Button>
    </Section>

    {loading ? <Section>
      <HStack spacing={10}>
        <ProgressView progressViewStyle="circular" tint={ACCENT} />
        <Text foregroundStyle="secondaryLabel">{`正在搜索… ${elapsed}s`}</Text>
      </HStack>
    </Section> : undefined}

    {!loading && error ? <Section footer={<Text>{error}</Text>}>
      <Button title="重试" systemImage="arrow.clockwise" action={() => { void run() }} />
    </Section> : undefined}

    {!loading && !error && searched && !items.length ? <Section>
      <HStack spacing={8}>
        <Image systemName="magnifyingglass" foregroundStyle="secondaryLabel" />
        <Text foregroundStyle="secondaryLabel">没有找到短剧，换个关键词试试。</Text>
      </HStack>
    </Section> : undefined}

    {!loading && items.length ? <Section
      header={<Text>{canPage ? `${sourceLabel} · 共 ${total || items.length} 部，已显示 ${items.length} 部` : `${sourceLabel} · ${items.length} 部`}</Text>}
      footer={<Text>{`v${BUILD_TAG} · ${searchSource} · 「${currentWord}」· 第 ${page} 页`}</Text>}>
      {items.map(item => <DramaRow key={item.id} drama={item} onOpen={open} />)}
      <VStack spacing={4} onAppear={() => { void loadMore() }}>
        <Text font="footnote" foregroundStyle="tertiaryLabel">{footerText}</Text>
      </VStack>
      {!canPage && items.length < 8 ? <HStack spacing={10}>
        {searchSource !== "hongguo" ? <Button title="在红果再搜" action={() => { void run(wordRef.current, "hongguo") }} /> : undefined}
        {searchSource !== "pornhub" ? <Button title="在 P 站再搜" action={() => { void run(wordRef.current, "pornhub") }} /> : undefined}
      </HStack> : undefined}
    </Section> : undefined}

    {!loading && !error && !items.length && recent.length ? <Section header={<Text>最近搜索</Text>}>
      {recent.map(word => <Button key={word} title={word} action={() => { setQuery(word); void run(word) }} />)}
      <Button title="清除最近搜索" tint="systemRed" action={() => { Storage.set(RECENT_KEY, []); setRecent([]) }} />
    </Section> : undefined}

    {!loading && !error && !items.length ? <Section
      header={<Text>试试这些</Text>}
      footer={<Text>{searchSource === "hongguo" ? "红果站内热播关键词" : `${sourceLabel} 的热门词`}</Text>}>
      {(searchSource === "hongguo" ? ["逆袭", "穿越", "萌宝", "豪门", "悬疑", "甜宠"] : ["asian", "cosplay", "milf", "japanese", "threesome", "pov"]).map(word => (
        <Button key={word} title={word} action={() => { setQuery(word); void run(word) }} />
      ))}
    </Section> : undefined}
  </List>
}
