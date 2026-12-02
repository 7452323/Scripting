/**
 * Snapisode 设计令牌 —— 对齐 Pix-Scripting 的原生样式。
 *
 * 原则（来自 Pix-Scripting / iOS 26 观感）：
 *  1. 强调色用系统蓝，不用自定义品牌色；
 *  2. 所有卡片一律「连续圆角 + 半透明填充」，不画边框、不加阴影；
 *  3. 排版交给系统语义字号（title3/headline/subheadline/caption），不写死像素字号；
 *  4. 顶栏永远 clear + hidden，内容从栏下穿过，顶部那层雾交给系统滚动边缘效果。
 */
import type { Color } from "scripting"

/** 系统强调色（Pix 默认）。 */
export const ACCENT: Color = "systemBlue"
/** 次要强调（评分、排名徽标等仍要压住视线的地方）。 */
export const ACCENT_STRONG: Color = "systemBlue"
export const DANGER: Color = "systemRed"

export const PAGE_PADDING = 16
/** 底部留白要够，TabView 底栏才不会压住最后一行。 */
export const PAGE_BOTTOM_PADDING = 96
export const SECTION_SPACING = 24
export const GRID_SPACING = 12
export const COVER_RADIUS = 16
export const CARD_RADIUS = 20
export const CARD_INNER_PADDING = 14

/** 卡片填充（跟随深浅色）。 */
export const SURFACE = "secondarySystemBackground"
/** 更淡的分区填充（胶囊、占位块）。 */
export const SURFACE_SOFT = "tertiarySystemFill"

/** 统一连续圆角。 */
export function rounded(radius: number = COVER_RADIUS) {
  return { type: "rect" as const, cornerRadius: radius, style: "continuous" as const }
}

/**
 * 自绘玻璃材质。取不到 UIGlass（旧系统 / 非 iOS 26）时**原样返回形状**，
 * 等价于「只用圆角、不叠材质」，不会白屏也不会报错。
 */
export function appGlass(shape: any): any {
  try {
    const uiGlass = (globalThis as any).UIGlass
    if (!uiGlass || typeof uiGlass.regular !== "function") return shape
    return { glass: uiGlass.regular(), shape }
  } catch {
    return shape
  }
}

/** 可交互玻璃（按压高亮 + 弹性形变）。 */
export function appInteractiveGlass(shape: any): any {
  try {
    const uiGlass = (globalThis as any).UIGlass
    if (!uiGlass || typeof uiGlass.regular !== "function") return shape
    return { glass: uiGlass.regular().interactive(true), shape }
  } catch {
    return shape
  }
}

/**
 * 顶栏标准配置：栏本身不画材质，内容穿栏，顶部雾交给系统。
 * ⚠️ 别给导航栏补 barMaterial —— iOS 27 会把滚动内容内缩、沉浸感直接消失。
 */
export const topBarChrome: any = {
  toolbarBackground: "clear",
  toolbarBackgroundVisibility: { visibility: "hidden", bars: ["navigationBar"] },
  scrollEdgeEffectStyle: { style: "soft", edges: "top" },
}
