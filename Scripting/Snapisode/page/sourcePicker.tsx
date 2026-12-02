/**
 * 切换站源 —— **原生 List 版**（1.75.0）。
 *
 * 之前用 `Dialog.actionSheet` 列站点，现在有 23 个源（红果 1 + 网页 5 + 小果 17），
 * actionSheet 在 iOS 上会变成一长串、后面几项点不到，表现就是「切换后没反应」。
 * 改成推一个 List 页面：分组、可滚动、当前项打勾。
 */
import { Button, HStack, Image, List, Section, Text, useMemo, type Color } from "scripting"
import { ACCENT } from "../design"
import { readySources, type SourceId } from "../sources"

export function SourcePickerPage({ current, onPick }: { current: SourceId; onPick: (id: SourceId) => void }) {
  const groups = useMemo(() => {
    const all = readySources()
    const hongguo = all.filter(item => item.id === "hongguo")
    const guoapp = all.filter(item => item.id.startsWith("gq_"))
    const other = all.filter(item => item.id !== "hongguo" && !item.id.startsWith("gq_"))
    return [
      { key: "hongguo", title: "红果", items: hongguo },
      { key: "other", title: "网页站源", items: other },
      { key: "guoapp", title: `小果源 · ${guoapp.length}`, items: guoapp },
    ].filter(group => group.items.length > 0)
  }, [])

  return (
    <List navigationTitle="切换站源" navigationBarTitleDisplayMode="inline">
      {groups.map(group => (
        <Section key={group.key} header={<Text>{group.title}</Text>}>
          {group.items.map(item => (
            <Button key={item.id} action={() => onPick(item.id)}>
              <HStack spacing={10} frame={{ maxWidth: "infinity" }}>
                <Image systemName="circle.fill" font="caption2" foregroundStyle={item.tint as Color} />
                <Text foregroundStyle="label" frame={{ maxWidth: "infinity", alignment: "leading" }}>{item.name}</Text>
                {item.id === current
                  ? <Image systemName="checkmark" foregroundStyle={ACCENT} />
                  : <Image systemName="chevron.right" font="caption" foregroundStyle="tertiaryLabel" />}
              </HStack>
            </Button>
          ))}
        </Section>
      ))}
    </List>
  )
}
