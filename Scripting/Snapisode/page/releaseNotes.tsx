/**
 * 首次使用 / 版本更新提示。
 *
 * 规矩（用户定稿）：只在有实际变化的版本弹一次，**用户关掉之后才写入已读版本**；
 * 文案只用「新增 / 修复 / 优化」三类短句，从用户视角写现象，不写实现细节。
 * 技术细节进 README 的「排查记录」，永远不进这个弹窗。
 */
import { Button, Text, VStack } from "scripting"

export const RELEASE_VERSION = "1.75.0"
export const RELEASE_DATE = "2026-12-02"
export const RELEASE_KEY = "hongguo_release_notes_v1"

/** 首次使用时的用途说明。 */
export const RELEASE_PURPOSE =
  "Snapisode 是追短剧、看短片的地方：自动连播、离线缓存、国家筛选都在这儿。顶部的信号塔图标切换站源（红果 / 韩小圈 / 鬼片 / 野果 / 黄果 / Pornhub 短片），地球图标选国家，设置里能改清晰度和缓存上限。"

/** 首次使用看的「这脚本能干嘛」。 */
export const FIRST_RUN_HIGHLIGHTS: string[] = [
  "新增：顶栏的国家按钮可以按地区筛选内容，选了会记住",
  "新增：红果剧集支持 360p – 1080p 五档清晰度",
  "新增：站源切换，可在红果、韩小圈、鬼片、野果、黄果、Pornhub 短片之间换着找片",
  "优化：站源切换只保留右上角一个入口",
  "新增：野果、黄果的海报（图床加密，本地解密后显示）",
  "新增：其他站源的首页改成大轮播 + 分区横滑，与红果一致",
  "优化：默认清晰度改为 720p",
  "优化：选集切集更快，看到一半会提前准备好下一集",
  "新增：播放器自带倍速、音轨、字幕、弹幕、画中画与全屏",
  "修复：收起或关闭脚本后声音还在播放",
]

/** 老用户升级时看的「这个版本改了什么」。 */
export const RELEASE_NOTES: string[] = [
  "修复：站源多了一后有些站点切不动（改成列表页选源，不再挤在弹出菜单里）",
  "优化：设置 / 搜索 / 下载全部换成系统原生列表与控件",
  "新增：发现页榜单（黄豆的 4 个榜）",
]

export function ReleaseNotesSheet(props: { kind: "first" | "update"; onDismiss: () => void }) {
  const { kind, onDismiss } = props
  return (
    <VStack alignment="leading" spacing={16} padding={22} presentationDetents={[kind === "first" ? 380 : 300]} presentationDragIndicator="visible">
      <Text font={20} fontWeight="bold">{`${kind === "first" ? "首次使用" : "本次更新"} · v${RELEASE_VERSION}`}</Text>
      <Text font={13} foregroundStyle="secondaryLabel">{RELEASE_DATE}</Text>
      {kind === "first"
        ? <Text font={15} lineSpacing={4} foregroundStyle="secondaryLabel">{RELEASE_PURPOSE}</Text>
        : undefined}
      <VStack alignment="leading" spacing={10}>
        {(kind === "first" ? FIRST_RUN_HIGHLIGHTS : RELEASE_NOTES).map((item, index) => <Text key={String(index)} font={14} lineSpacing={4}>{`• ${item}`}</Text>)}
      </VStack>
      {/* 版本更新提示**不放按钮**：拖拽条下滑即可关闭（`onChanged(false)` 会写入已读版本）。
          首次使用才保留「开始使用」——新人不知道可以下滑。 */}
      {kind === "first"
        ? <Button title="开始使用" systemImage="arrow.right.circle.fill" buttonStyle="borderedProminent" action={onDismiss} />
        : undefined}
    </VStack>
  )
}
