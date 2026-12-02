/**
 * 「国家 / 地区」筛选（1.45.1）。
 *
 * 为什么要有这一层：站源的列表接口支持按**标签**筛地区（Pornhub 的 `tags[]=japanese` 实测生效，
 * 两个 tag 之间是 **AND**），但各站源的标签词不一样、而且不是每个站源都分地区。
 * 所以这里只维护「用户视角的国家」→「站源自己的筛选参数」的映射：
 *
 *   页面（顶栏 🌍 按钮） → `saveCountry(id)` → 站源的 `list()` 自己读 `countryTag()`。
 *
 * ⚠️ 选择结果**持久化**（`hongguo_country_v1`），首页 / 发现 / 搜索都读同一个值，
 *   所以切国家后再回首页、或下次打开脚本，看到的都是同一个国家。
 */
/** 一个国家选项：`tag` 是站源自己的筛选词（"" = 不筛）。 */
export type Country = { id: string; name: string; flag: string; tag: string }

const KEY = "hongguo_country_v1"

/** 全部可选项。Pornhub 实测这些标签都能出 30 条且内容对得上（`tags[]` 多值是 AND）。 */
export const COUNTRIES: Country[] = [
  { id: "", name: "全部国家", flag: "🌍", tag: "" },
  { id: "jp", name: "日本", flag: "🇯🇵", tag: "japanese" },
  { id: "cn", name: "中文", flag: "🇨🇳", tag: "中文" },
  { id: "tw", name: "台湾", flag: "🇹🇼", tag: "taiwanese" },
  { id: "kr", name: "韩国", flag: "🇰🇷", tag: "korean" },
  { id: "th", name: "泰国", flag: "🇹🇭", tag: "thai" },
  { id: "vn", name: "越南", flag: "🇻🇳", tag: "vietnamese" },
  { id: "ph", name: "菲律宾", flag: "🇵🇭", tag: "filipina" },
  { id: "in", name: "印度", flag: "🇮🇳", tag: "indian" },
  { id: "asia", name: "亚洲", flag: "🌏", tag: "asian" },
]

export function loadCountry(): string {
  const saved = Storage.get<string>(KEY)
  return COUNTRIES.some(item => item.id === saved) ? String(saved) : ""
}

export function saveCountry(id: string): void {
  Storage.set(KEY, COUNTRIES.some(item => item.id === id) ? id : "")
}

export function countryInfo(id: string = loadCountry()): Country {
  return COUNTRIES.find(item => item.id === id) ?? COUNTRIES[0]
}

/** 当前国家对应的站源标签（"" = 不筛）。 */
export function countryTag(id = loadCountry()): string {
  return countryInfo(id).tag
}

/** 顶栏按钮上的短标签：全部国家显示「全部」，其余显示旗 + 名字。 */
export function countryLabel(id: string): string {
  const info = countryInfo(id)
  return info.id ? `${info.flag} ${info.name}` : "🌍 全部"
}
