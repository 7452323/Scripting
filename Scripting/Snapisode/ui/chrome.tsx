/**
 * Pix 风格的通用外壳组件：图标按钮、区块标题、卡片、状态页、Sheet 骨架。
 * 全库只从这里取，避免每个页面各写一套内边距和圆角。
 */
import {
  Button,
  HStack,
  Image,
  ProgressView,
  Spacer,
  Text,
  VStack,
  ZStack,
  type Color,
} from "scripting"
import { ACCENT, CARD_INNER_PADDING, CARD_RADIUS, SURFACE, appInteractiveGlass, rounded } from "./theme"

/** 顶栏 / 卡片上的圆形图标按钮。`glass` 为真时用液态玻璃底，否则用系统填充。 */
export function IconButton(props: {
  systemName: string
  label: string
  tint?: Color
  size?: number
  glass?: boolean
  /** 需要推页面的按钮（比如设置）把它透传给 Button，换组件时别再丢。 */
  navigationDestination?: any
  action?: () => void
}) {
  const size = props.size ?? 34
  return (
    <Button
      action={() => props.action?.()}
      buttonStyle="plain"
      contentShape="rect"
      frame={{ width: size, height: size }}
      accessibilityLabel={props.label}
      {...(props.navigationDestination ? { navigationDestination: props.navigationDestination } : {})}
    >
      <ZStack
        frame={{ width: size, height: size }}
        background={props.glass ? undefined : "tertiarySystemFill"}
        clipShape={rounded(size / 2)}
        glassEffect={props.glass ? appInteractiveGlass({ type: "rect", cornerRadius: size / 2 }) : undefined}
      >
        <Image
          systemName={props.systemName}
          font={size >= 40 ? "title3" : "subheadline"}
          foregroundStyle={props.tint ?? "label"}
        />
      </ZStack>
    </Button>
  )
}

/** 区块标题：粗标题 + 可选的次级说明 + 右侧动作。 */
export function SectionHeader(props: { title: string; subtitle?: string; trailing?: any }) {
  return (
    <HStack spacing={12} alignment="center" frame={{ maxWidth: "infinity" }}>
      <VStack spacing={2} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
        <Text font="title3" fontWeight="bold" frame={{ maxWidth: "infinity", alignment: "leading" }}>
          {props.title}
        </Text>
        {props.subtitle
          ? <Text font="footnote" foregroundStyle="secondaryLabel" lineLimit={2} frame={{ maxWidth: "infinity", alignment: "leading" }}>
              {props.subtitle}
            </Text>
          : undefined}
      </VStack>
      {props.trailing}
    </HStack>
  )
}

/** 半透明圆角卡片：本库所有「一块内容」都用它包一层。 */
export function Card(props: { children: any; padding?: number; radius?: number; fill?: any }) {
  return (
    <VStack
      spacing={10}
      alignment="leading"
      padding={props.padding ?? CARD_INNER_PADDING}
      frame={{ maxWidth: "infinity", alignment: "leading" }}
      background={props.fill ?? SURFACE}
      clipShape={rounded(props.radius ?? CARD_RADIUS)}
    >
      {props.children}
    </VStack>
  )
}

/** 加载 / 空 / 错误三态统一入口。 */
export function StatusView(props: {
  kind: "loading" | "empty" | "error"
  title?: string
  message?: string
  systemImage?: string
  actionTitle?: string
  onAction?: () => void
  minHeight?: number
}) {
  const icon = props.systemImage
    ?? (props.kind === "loading" ? "hourglass" : props.kind === "error" ? "wifi.exclamationmark" : "sparkles")
  return (
    <ZStack
      frame={{ maxWidth: "infinity", minHeight: props.minHeight ?? 260, maxHeight: "infinity" }}
      padding={{ horizontal: 28, vertical: 32 }}
    >
      <VStack alignment="center" spacing={14}>
        {props.kind === "loading"
          ? <ProgressView progressViewStyle="circular" tint={ACCENT} />
          : <Image systemName={icon} font="largeTitle" foregroundStyle="secondaryLabel" />}
        {props.title
          ? <Text font="headline" fontWeight="semibold" multilineTextAlignment="center">{props.title}</Text>
          : undefined}
        {props.message
          ? <Text font="subheadline" foregroundStyle="secondaryLabel" multilineTextAlignment="center" lineSpacing={3}>
              {props.message}
            </Text>
          : undefined}
        {props.onAction && props.actionTitle
          ? <Button title={props.actionTitle} buttonStyle="bordered" tint={ACCENT} action={props.onAction} />
          : undefined}
      </VStack>
    </ZStack>
  )
}

/** Sheet 骨架：标题 + 关闭按钮 + 内容，统一 presentationDetents 由调用方给。 */
export function SheetScaffold(props: {
  title: string
  subtitle?: string
  onClose: () => void
  detents?: number[]
  children: any
}) {
  return (
    <VStack
      alignment="leading"
      spacing={16}
      padding={20}
      presentationDetents={props.detents ?? [340]}
      presentationDragIndicator="visible"
    >
      <HStack spacing={12} frame={{ maxWidth: "infinity" }}>
        <VStack spacing={3} alignment="leading" frame={{ maxWidth: "infinity", alignment: "leading" }}>
          <Text font="title3" fontWeight="bold">{props.title}</Text>
          {props.subtitle
            ? <Text font="footnote" foregroundStyle="secondaryLabel" lineLimit={2}>{props.subtitle}</Text>
            : undefined}
        </VStack>
        <Spacer />
        <IconButton systemName="xmark" label="关闭" size={30} action={props.onClose} />
      </HStack>
      {props.children}
    </VStack>
  )
}

/** 细分隔线（比 Divider 更轻，用在列表行之间）。 */
export function Hairline() {
  return <ZStack frame={{ maxWidth: "infinity", height: 1 }} background="separator" />
}
