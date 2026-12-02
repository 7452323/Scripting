/**
 * 列表 / 网格里的内容行与卡片 —— 全部按 Pix 原生样式重写：
 * 连续圆角、半透明徽标、语义字号、左对齐、无边框。
 */
import { Button, HStack, Image, LazyVStack, Text, VStack, ZStack } from "scripting"
import type { Drama } from "../client"
import { ACCENT, COVER_RADIUS, GRID_COVER_HEIGHT, ROW_COVER_HEIGHT, ROW_COVER_WIDTH, SURFACE_SOFT, rounded } from "../design"
import { CoverImage } from "./cover"
import { MetaChip, PosterCard, Thumb } from "../ui/cards"

/** 顶部封面：底部「共 N 集」胶囊 + 可选角标。 */
export function DramaArtwork(props: {
  drama: Drama
  width?: number
  height: number
  radius?: number
  contentMode?: "fill" | "fit"
}) {
  const frame = props.width ? { width: props.width, height: props.height } : { maxWidth: "infinity" as const, height: props.height }
  const initial = (props.drama.title ?? "").trim().slice(0, 1) || "剧"
  return (
    <ZStack frame={frame} clipShape={rounded(props.radius ?? COVER_RADIUS)}>
      <CoverImage
        cover={props.drama.cover}
        encrypted={props.drama.coverEncrypted}
        proxy={props.drama.coverProxy === true}
        placeholder={initial}
        frame={frame as any}
        contentMode={props.contentMode}
      />
      {props.drama.episodeLabel
        ? <HStack frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "bottomLeading" }} padding={7}>
            <Text font="caption2" fontWeight="bold" foregroundStyle="white"
              padding={{ horizontal: 7, vertical: 3 }} background="rgba(0,0,0,0.55)" clipShape="capsule">
              {props.drama.episodeLabel}
            </Text>
          </HStack>
        : undefined}
    </ZStack>
  )
}

/** 浏览网格卡片：海报 + 标题 + 一个题材标签（集数已画在封面上）。 */
export function DramaCard(props: {
  drama: Drama
  onOpen: (drama: Drama) => void
  width?: number
  coverHeight?: number
  contentMode?: "fill" | "fit"
}) {
  const coverHeight = props.coverHeight ?? GRID_COVER_HEIGHT
  return (
    <PosterCard
      title={props.drama.title}
      subtitle={props.drama.tags[0] || "短剧"}
      cover={props.drama.cover}
      encrypted={props.drama.coverEncrypted}
      proxy={props.drama.coverProxy === true}
      badge={props.drama.episodeLabel ?? undefined}
      width={props.width}
      height={coverHeight}
      contentMode={props.contentMode}
      onTap={() => props.onOpen(props.drama)}
    />
  )
}

function meta(drama: Drama): string {
  return [drama.tags.slice(0, 2).join("·"), drama.hot].filter(Boolean).join(" · ")
}

/** 列表行：缩略图 + 标题 + 两行说明 + 箭头。 */
export function DramaRow(props: { drama: Drama; subtitle?: string; onOpen: (drama: Drama) => void }) {
  const line = props.subtitle || meta(props.drama)
  return (
    <Button action={() => props.onOpen(props.drama)} buttonStyle="plain" contentShape="rect"
      frame={{ maxWidth: "infinity" }} accessibilityLabel={`${props.drama.title}，打开详情`}>
      <HStack spacing={12} alignment="center" padding={{ vertical: 10 }} frame={{ maxWidth: "infinity" }}>
        <Thumb cover={props.drama.cover} encrypted={props.drama.coverEncrypted} proxy={props.drama.coverProxy === true}
          width={ROW_COVER_WIDTH} placeholder={(props.drama.title ?? "").slice(0, 1)} />

        <VStack spacing={5} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
          <Text font="headline" fontWeight="semibold" lineLimit={2} multilineTextAlignment="leading"
            frame={{ maxWidth: "infinity", alignment: "leading" }}>{props.drama.title}</Text>
          <Text font="footnote" foregroundStyle="secondaryLabel" lineLimit={2} multilineTextAlignment="leading"
            frame={{ maxWidth: "infinity", alignment: "leading" }}>{line || "短剧"}</Text>
          {props.drama.intro
            ? <Text font="caption" foregroundStyle="tertiaryLabel" lineLimit={2} multilineTextAlignment="leading"
                frame={{ maxWidth: "infinity", alignment: "leading" }}>{props.drama.intro}</Text>
            : undefined}
        </VStack>

        <Image systemName="chevron.right" font="caption" foregroundStyle="tertiaryLabel" frame={{ width: 14 }} />
      </HStack>
    </Button>
  )
}

export function DramaRowList(props: {
  items: Drama[]
  subtitle?: (drama: Drama) => string | undefined
  onOpen: (drama: Drama) => void
  onReachEnd?: () => void
  footerText?: string
}) {
  return (
    <LazyVStack spacing={0} frame={{ maxWidth: "infinity" }}>
      {props.items.map((drama, index) => (
        <VStack key={drama.id} spacing={0} frame={{ maxWidth: "infinity" }}>
          <DramaRow drama={drama} subtitle={props.subtitle?.(drama)} onOpen={props.onOpen} />
          {index < props.items.length - 1
            ? <ZStack frame={{ maxWidth: "infinity", height: 1 }} background="separator" />
            : undefined}
        </VStack>
      ))}
      {/* 滑到底自动加载：这个占位行必须在 LazyVStack 里面，否则首帧就会把所有页拉完。 */}
      {props.onReachEnd
        ? <VStack key={`__reach_end_${props.items.length}`} spacing={6}
            frame={{ maxWidth: "infinity", minHeight: 52 }} onAppear={props.onReachEnd}>
            <Text font="footnote" foregroundStyle="tertiaryLabel">{props.footerText ?? "继续下滑加载更多"}</Text>
          </VStack>
        : undefined}
    </LazyVStack>
  )
}

/** 榜单行：名次徽章 + 缩略图 + 标题 + 评分/热度/收藏。 */
export function RankRow(props: { drama: Drama; onOpen: (drama: Drama) => void }) {
  const top = props.drama.rank > 0 && props.drama.rank <= 3
  const line = [props.drama.favorites, props.drama.likes].filter(Boolean).join(" · ")
  return (
    <Button action={() => props.onOpen(props.drama)} buttonStyle="plain" contentShape="rect"
      frame={{ maxWidth: "infinity" }}
      accessibilityLabel={`${props.drama.rank ? `第 ${props.drama.rank} 名 ` : ""}${props.drama.title}，打开详情`}>
      <HStack spacing={12} alignment="top" padding={{ vertical: 12 }} frame={{ maxWidth: "infinity" }}>
        <ZStack frame={{ width: 26, height: ROW_COVER_HEIGHT, alignment: "center" }}>
          <Text font="caption" fontWeight="bold" foregroundStyle={top ? "white" : "secondaryLabel"}
            frame={{ width: 24, height: 24 }} background={top ? ACCENT : SURFACE_SOFT}
            clipShape={rounded(7)}>{String(props.drama.rank || "-")}</Text>
        </ZStack>

        <Thumb cover={props.drama.cover} encrypted={props.drama.coverEncrypted} proxy={props.drama.coverProxy === true}
          width={ROW_COVER_WIDTH} placeholder={(props.drama.title ?? "").slice(0, 1)} />

        <VStack spacing={6} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
          <Text font="headline" fontWeight="semibold" lineLimit={2} multilineTextAlignment="leading"
            frame={{ maxWidth: "infinity", alignment: "leading" }}>{props.drama.title}</Text>

          <HStack spacing={6} alignment="center" frame={{ maxWidth: "infinity", alignment: "leading" }}>
            {props.drama.score ? <MetaChip text={`${props.drama.score} 分`} filled tint={ACCENT} /> : undefined}
            {props.drama.hot ? <Text font="caption" fontWeight="medium" foregroundStyle={ACCENT} lineLimit={1}>{props.drama.hot}</Text> : undefined}
            {props.drama.statusTag ? <MetaChip text={props.drama.statusTag} /> : undefined}
          </HStack>

          {line
            ? <Text font="caption2" foregroundStyle="secondaryLabel" lineLimit={1}
                frame={{ maxWidth: "infinity", alignment: "leading" }}>{line}</Text>
            : undefined}
          {props.drama.intro
            ? <Text font="caption" foregroundStyle="tertiaryLabel" lineLimit={2} multilineTextAlignment="leading"
                frame={{ maxWidth: "infinity", alignment: "leading" }}>{props.drama.intro}</Text>
            : undefined}
          {props.drama.tags.length
            ? <Text font="caption2" foregroundStyle="tertiaryLabel" lineLimit={1}
                frame={{ maxWidth: "infinity", alignment: "leading" }}>{props.drama.tags.slice(0, 4).join(" · ")}</Text>
            : undefined}
        </VStack>
      </HStack>
    </Button>
  )
}

export function RankRowList(props: { items: Drama[]; onOpen: (drama: Drama) => void }) {
  return (
    <LazyVStack spacing={0} frame={{ maxWidth: "infinity" }}>
      {props.items.map((drama, index) => (
        <VStack key={drama.id} spacing={0} frame={{ maxWidth: "infinity" }}>
          <RankRow drama={drama} onOpen={props.onOpen} />
          {index < props.items.length - 1
            ? <ZStack frame={{ maxWidth: "infinity", height: 1 }} background="separator" />
            : undefined}
        </VStack>
      ))}
    </LazyVStack>
  )
}
