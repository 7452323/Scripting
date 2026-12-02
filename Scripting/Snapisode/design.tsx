/**
 * Snapisode 设计系统（对外统一出口）。
 *
 * 1.64.0 起整体换到 Pix-Scripting 的原生样式：
 * 系统蓝强调色、连续圆角、半透明卡片、语义字号、无边框无阴影。
 * 页面只需要 import 这里的名字，不要各自写死颜色与内边距。
 */
import { Button, HStack, Image, ProgressView, Rectangle, Text, VStack, type Color } from "scripting"
import {
  ACCENT,
  CARD_RADIUS,
  COVER_RADIUS,
  GRID_SPACING,
  PAGE_BOTTOM_PADDING,
  PAGE_PADDING,
  SECTION_SPACING,
  SURFACE,
  SURFACE_SOFT,
  rounded,
} from "./ui/theme"

export {
  ACCENT,
  PAGE_PADDING,
  PAGE_BOTTOM_PADDING,
  SECTION_SPACING,
  GRID_SPACING,
  COVER_RADIUS,
  CARD_RADIUS,
  SURFACE,
  SURFACE_SOFT,
  rounded,
}
export { SectionHeader, Card, StatusView, IconButton, SheetScaffold, Hairline } from "./ui/chrome"
export { PosterCard, MetaChip, Thumb } from "./ui/cards"

/** 红果封面真实尺寸 640×914，必须按同比例，否则 fit 会留白、集数徽标跑到海报外。 */
export const COVER_ASPECT = 914 / 640
export const SHELF_CARD_WIDTH = 128
export const SHELF_COVER_HEIGHT = Math.round(SHELF_CARD_WIDTH * COVER_ASPECT)
export const GRID_COLUMNS = 3
export const GRID_ITEM_SPACING = 10
export const GRID_COVER_HEIGHT = 152
export const ROW_COVER_WIDTH = 84
export const ROW_COVER_HEIGHT = Math.round(ROW_COVER_WIDTH * COVER_ASPECT)

// 列定义按列数缓存：列数固定，但每次 render 都会调一次；新建数组会被 SwiftUI 当成「列变了」重算
const GRID_COLUMN_CACHE = new Map<number, { size: { type: "flexible" }; spacing: number }[]>()
export function gridColumns(count = GRID_COLUMNS) {
  const hit = GRID_COLUMN_CACHE.get(count)
  if (hit) return hit
  const columns = Array.from({ length: count }, (_value, index) => ({
    size: { type: "flexible" as const },
    spacing: index === count - 1 ? 0 : GRID_ITEM_SPACING,
  }))
  GRID_COLUMN_CACHE.set(count, columns)
  return columns
}

// 模块级缓存：避免每次 render 都新建背景元素（会被 SwiftUI 当成「背景变了」重绘）
const PAGE_BACKGROUND = <Rectangle fill="systemBackground" ignoresSafeArea={true} allowsHitTesting={false} />
export function PageBackground() {
  return PAGE_BACKGROUND
}

/** 兼容旧名：与 ui/chrome 的 SectionHeader 同一实现。 */
export { SectionHeader as SectionHeading } from "./ui/chrome"

/** 空 / 错误提示卡片（旧 API，保留给已有页面）。 */
export function StateCard(props: {
  title: string
  description: string
  systemImage: string
  tint?: Color
  actionTitle?: string
  action?: () => void
}) {
  return (
    <VStack
      spacing={12}
      padding={16}
      frame={{ maxWidth: "infinity", alignment: "leading" }}
      background={SURFACE}
      clipShape={rounded(CARD_RADIUS)}
    >
      <HStack spacing={10}>
        <Image systemName={props.systemImage} foregroundStyle={props.tint ?? ACCENT} frame={{ width: 22 }} />
        <Text font="headline" fontWeight="bold" frame={{ maxWidth: "infinity", alignment: "leading" }}>{props.title}</Text>
      </HStack>
      <Text font="subheadline" foregroundStyle="secondaryLabel" multilineTextAlignment="leading"
        frame={{ maxWidth: "infinity", alignment: "leading" }}>{props.description}</Text>
      {props.action && props.actionTitle
        ? <Button title={props.actionTitle} buttonStyle="bordered" tint={ACCENT} action={props.action} />
        : undefined}
    </VStack>
  )
}

export function LoadingState(props: { title: string; minHeight?: number }) {
  return (
    <VStack spacing={10} frame={{ maxWidth: "infinity", minHeight: props.minHeight ?? 260 }}>
      <ProgressView progressViewStyle="circular" tint={ACCENT} />
      <Text font="subheadline" foregroundStyle="secondaryLabel">{props.title}</Text>
    </VStack>
  )
}

export function Pagination(props: {
  page: number
  hasNext: boolean
  loading: boolean
  onPrevious: () => void
  onNext: () => void
}) {
  return (
    <HStack spacing={10} padding={{ top: 8 }} frame={{ maxWidth: "infinity", minHeight: 46 }}>
      <Button title="上一页" systemImage="chevron.left" buttonStyle="bordered"
        disabled={props.page <= 1 || props.loading} action={props.onPrevious} />
      <Text font="subheadline" fontWeight="medium" foregroundStyle="secondaryLabel"
        frame={{ maxWidth: "infinity" }} multilineTextAlignment="center">{`第 ${props.page} 页`}</Text>
      <Button title="下一页" systemImage="chevron.right" buttonStyle="bordered" tint={ACCENT}
        disabled={!props.hasNext || props.loading} action={props.onNext} />
    </HStack>
  )
}

/** 筛选胶囊。选中态只用填充色 + 字重，不要塞 ✓（会把文字挤成省略号）。 */
export function Chip(props: { title: string; selected: boolean; secondary?: boolean; disabled?: boolean; action: () => void }) {
  return (
    <Button action={props.action} disabled={props.disabled === true} buttonStyle="plain"
      contentShape="capsule" accessibilityLabel={props.selected ? `${props.title}（已选中）` : props.title}>
      <HStack
        spacing={6}
        padding={{ horizontal: 13, vertical: 8 }}
        background={props.selected ? ACCENT : props.secondary ? "secondarySystemFill" : SURFACE_SOFT}
        clipShape="capsule"
      >
        <Text
          font="subheadline"
          fontWeight={props.selected ? "semibold" : "regular"}
          foregroundStyle={props.selected ? "white" : "label"}
        >
          {props.title}
        </Text>
      </HStack>
    </Button>
  )
}

/** 静态标签胶囊（不可点）。 */
export function TagLabel(props: { text: string; highlighted?: boolean; tint?: Color }) {
  return (
    <Text
      font={props.highlighted ? "caption" : "caption2"}
      fontWeight={props.highlighted ? "semibold" : "medium"}
      foregroundStyle={props.highlighted ? "white" : "secondaryLabel"}
      padding={{ horizontal: props.highlighted ? 9 : 8, vertical: 4 }}
      background={props.highlighted ? (props.tint ?? ACCENT) : SURFACE_SOFT}
      clipShape="capsule"
    >
      {props.text}
    </Text>
  )
}
