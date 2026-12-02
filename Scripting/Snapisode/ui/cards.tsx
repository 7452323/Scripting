/**
 * Pix 风格内容卡片：竖版圆角海报 + 角标 + 两行标题，配一行次要信息。
 *
 * 与 Pix 的 IllustCard 同一个观感：封面占满宽度、圆角连续、角标压在海报里，
 * 文字全部左对齐、绝不居中。
 */
import { Button, HStack, Image, Text, VStack, ZStack, type Color } from "scripting"
import { CoverImage } from "../page/cover"
import { ACCENT, COVER_RADIUS, SURFACE_SOFT, rounded } from "./theme"

/** 高 = 宽 × 1.333（短剧海报接近 3:4）。 */
export const POSTER_ASPECT = 4 / 3

export function PosterCard(props: {
  title: string
  subtitle?: string
  cover?: string
  encrypted?: boolean
  /** 走本地代理（防盗链 / 轻量混淆的图床）。 */
  proxy?: boolean
  badge?: string
  rank?: number
  width?: number
  height?: number
  aspect?: number
  contentMode?: "fill" | "fit"
  onTap?: () => void
}) {
  const aspect = props.aspect ?? POSTER_ASPECT
  const height = props.height ?? (props.width ? Math.round(props.width * aspect) : 150)
  const frame = props.width ? { width: props.width, height } : { maxWidth: "infinity" as const, height }
  const initial = (props.title ?? "").trim().slice(0, 1) || "剧"

  return (
    <Button
      action={() => props.onTap?.()}
      buttonStyle="plain"
      contentShape="rect"
      frame={{ maxWidth: "infinity" }}
      accessibilityLabel={`${props.title}，打开详情`}
    >
      <VStack spacing={7} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
        <ZStack frame={frame} clipShape={rounded(COVER_RADIUS)}>
          <CoverImage
            cover={props.cover ?? ""}
            encrypted={props.encrypted === true}
            proxy={props.proxy === true}
            placeholder={initial}
            frame={frame}
            contentMode={props.contentMode}
          />

          {props.rank && props.rank > 0 && props.rank <= 3
            ? <HStack frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "topLeading" }} padding={7}>
                <Text font="caption2" fontWeight="bold" foregroundStyle="white"
                  padding={{ horizontal: 7, vertical: 3 }} background={ACCENT} clipShape="capsule">
                  {`No.${props.rank}`}
                </Text>
              </HStack>
            : undefined}

          {props.badge
            ? <HStack frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "bottomLeading" }} padding={7}>
                <Text font="caption2" fontWeight="bold" foregroundStyle="white"
                  padding={{ horizontal: 7, vertical: 3 }} background="rgba(0,0,0,0.55)" clipShape="capsule">
                  {props.badge}
                </Text>
              </HStack>
            : undefined}
        </ZStack>

        <Text font="subheadline" fontWeight="semibold" lineLimit={2} multilineTextAlignment="leading"
          frame={{ maxWidth: "infinity", alignment: "leading", height: 38 }}>
          {props.title}
        </Text>

        {props.subtitle
          ? <Text font="caption" foregroundStyle="secondaryLabel" lineLimit={1}
              frame={{ maxWidth: "infinity", alignment: "leading" }}>
              {props.subtitle}
            </Text>
          : undefined}
      </VStack>
    </Button>
  )
}

/** 静态小胶囊标签（题材、清晰度、状态）。 */
export function MetaChip(props: { text: string; tint?: Color; filled?: boolean }) {
  return (
    <Text
      font="caption2"
      fontWeight="medium"
      foregroundStyle={props.filled ? "white" : (props.tint ?? "secondaryLabel")}
      padding={{ horizontal: 8, vertical: 3 }}
      background={props.filled ? (props.tint ?? ACCENT) : SURFACE_SOFT}
      clipShape="capsule"
      lineLimit={1}
    >
      {props.text}
    </Text>
  )
}

/** 列表行左侧的封面缩略图。 */
export function Thumb(props: { cover?: string; encrypted?: boolean; proxy?: boolean; width?: number; aspect?: number; placeholder?: string }) {
  const width = props.width ?? 84
  const height = Math.round(width * (props.aspect ?? POSTER_ASPECT))
  const frame = { width, height }
  return (
    <ZStack frame={frame} clipShape={rounded(12)}>
      <CoverImage cover={props.cover ?? ""} encrypted={props.encrypted === true} proxy={props.proxy === true}
        placeholder={props.placeholder ?? ""} frame={frame} />
    </ZStack>
  )
}

/** 行尾的极简箭头。 */
export function Chevron() {
  return <Image systemName="chevron.right" font="caption" foregroundStyle="tertiaryLabel" frame={{ width: 14 }} />
}
