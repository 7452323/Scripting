/**
 * 播放列表的数据契约 + 选集面板。
 *
 * ⚠️ 播放本身**不在这里**：
 *   · 页面播放器（下面 220pt 视频 + 选集/简介）：`page/watch.tsx`
 *   · 播放引擎（新 `VideoPlaybackController` 封装）：`playback-engine.ts`
 *   1.54 之前的 `presentPlayer`（全屏模态 AVPlayer）已经没有任何调用方，随 AVPlayer 一起删掉。
 */
import { Button, HStack, Image, List, NavigationStack, Section, Text } from "scripting"
import { ACCENT } from "./design"

export type PlaylistEntry = { vid: string; label: string }

/** 一集已经准备好的播放资源（本地解密代理地址 + 释放函数）。
 *  `headers` 只有「直链带防盗链」的站源（如 Pornhub）才给，播放引擎会原样交给 `VideoPlaybackController.open`。 */
export type Playable = { url: string; release: () => void; note: string; quality: number; headers?: Record<string, string> }

export type Playlist = {
  title: string
  /** 剧集 id（红果的 series_id）：拉原生弹幕要用它当 `business_param.book_id`。 */
  seriesId?: string
  entries: PlaylistEntry[]
  /** 起始下标（相对 entries，不是集数） */
  startIndex: number
  /**
   * 第一集。**可以直接给一个还没准备好的 Promise**：播放页会立刻推开、在视频区里转圈，
   * 拿到后再装源 —— 这就是「点播放秒进」的来源（详情页不用先等 1~2 秒的接口 + 首包）。
   */
  first: Playable | Promise<Playable>
  /** 按需准备第 index 集（下标跨越所有已加载的季） */
  resolve: (index: number) => Promise<Playable>
  /** 每切到一集回调一次（用于记录播放历史） */
  onSwitch: (index: number, playable: Playable) => void
  autoNext: boolean
  /**
   * 接着上次看：**第一集**从这里（秒）开始播。
   * ⚠️ 只对第一集生效（切集后一律从头），否则下一集的 ready 会把画面又拉回去。
   */
  startPosition?: number
  /**
   * 播放中定期回报「看到第几秒」（约 12 秒一次 + 退出时补一次），
   * 用来把进度存进播放历史 → 下次「继续播放」能接着看。
   */
  onProgress?: (index: number, seconds: number, duration: number) => void
  /**
   * 当前季播完最后一集时调用。返回下一季的条目就会被追加进播放列表；
   * 返回 null / 空数组表示没有下一季（播放器显示「已看完」）。
   */
  extend?: () => Promise<PlaylistEntry[] | null>
}

/**
 * 选集面板（播放器控件里那个「选集」按出来的系统列表）。
 *
 * ⚠️ 用**系统 List + Section**而不是自己拼 LazyVGrid：
 *  前几版用 3 列自定义胶囊，宽度被文字撑得长短不一、单行/两行混在一起（用户实报「乱七八糟、不整齐」），
 *  而且不是系统控件的观感。换成 List 后：行高、分割线、选中高亮、分组头全是系统自己的 → 一定整齐。
 *  ⚠️ 长列表必须靠 List 自己的惰性（一季 80~120 集）。
 */
export function EpisodePicker(props: { entries: PlaylistEntry[]; index: number; onPick: (index: number) => void; onClose: () => void }) {
  const groups = groupEpisodes(props.entries)
  return <NavigationStack>
    <List listStyle="insetGroup" navigationTitle="选集" navigationBarTitleDisplayMode="inline"
      toolbar={{ topBarTrailing: <Button title="完成" action={props.onClose} /> }}>
      {groups.map(group => <Section key={group.title}
        header={<Text font="subheadline" foregroundStyle="secondaryLabel">{`${group.title} · ${group.rows.length} 集`}</Text>}>
        {group.rows.map(row => <Button key={row.index} buttonStyle="plain" action={() => props.onPick(row.index)} accessibilityLabel={row.text}>
          <HStack spacing={10} frame={{ maxWidth: "infinity" }}>
            <Text font="body" fontWeight={row.index === props.index ? "semibold" : "regular"} foregroundStyle={row.index === props.index ? ACCENT : "label"}>{row.text}</Text>
            <Text font="footnote" foregroundStyle="tertiaryLabel" frame={{ maxWidth: "infinity", alignment: "leading" }}>{row.index === props.index ? "正在播放" : ""}</Text>
            {row.index === props.index ? <Image systemName="checkmark" font="subheadline" fontWeight="semibold" foregroundStyle={ACCENT} /> : undefined}
          </HStack>
        </Button>)}
      </Section>)}
    </List>
  </NavigationStack>
}

/** 把 `第2季 · 第12集` 这样的标签按季分组；单季的（`第12集`）归到一组不分季。 */
function groupEpisodes(entries: PlaylistEntry[]): { title: string; rows: { index: number; text: string }[] }[] {
  const groups: { title: string; rows: { index: number; text: string }[] }[] = []
  entries.forEach((entry, index) => {
    const matched = /^第(\d+)季 · (.+)$/.exec(entry.label)
    const title = matched ? `第 ${matched[1]} 季` : "全部剧集"
    const text = matched ? matched[2] : entry.label
    const last = groups[groups.length - 1]
    if (last && last.title === title) last.rows.push({ index, text })
    else groups.push({ title, rows: [{ index, text }] })
  })
  return groups
}
