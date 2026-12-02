/**
 * 封面渲染的**唯一组件**。
 *
 * 为什么抽出来：封面有三种情况，以前每个用到封面的地方都得自己判断，
 * 结果「轮播」那一处忘了走解密 → 野果/黄果的轮播永远空白。
 *
 *   1. 普通图床   → `<Image imageUrl>`
 *   2. 加密图床   → 先解密落盘，再 `<Image filePath>`（野果/黄果）
 *   3. 都没有     → 剧名首字色块占位（不显示空白块）
 *
 * 加密与否由**站源标记** `encrypted` 决定（图床域名会变，靠域名猜不可靠）；
 * `covers.ts` 的域名表只做兜底。
 */
import { Image, Text, ZStack, useEffect, useState } from "scripting"
import { cachedCoverFile, displayableCover, ensureCoverFile, isEncryptedCover } from "../covers"

export function useCoverSource(raw: string, encrypted: boolean, proxy = false): { url: string; file: string } {
  const [file, setFile] = useState("")
  useEffect(() => {
    const text = displayableCover(raw)
    setFile("")
    if (!text || !(encrypted || proxy || isEncryptedCover(text))) return
    const cached = cachedCoverFile(text, encrypted, proxy)
    if (cached) { setFile(cached); return }
    let alive = true
    void ensureCoverFile(text, encrypted, proxy).then(path => { if (alive && path) setFile(path) })
    return () => { alive = false }
  }, [raw, encrypted, proxy])
  const text = displayableCover(raw)
  return { url: text && !(encrypted || proxy || isEncryptedCover(text)) ? text : "", file }
}

export function CoverImage(props: {
  cover: string
  encrypted?: boolean
  /** 走本地代理（下载→嗅探/解密→落盘）：普通但有防盗链/混淆的图床用它。 */
  proxy?: boolean
  /** 占位文字（一般是剧名首字）；不传就不显示占位 */
  placeholder?: string
  frame: { width?: number; height: number } | { maxWidth: "infinity"; height: number }
  contentMode?: "fill" | "fit"
}) {
  const { url, file } = useCoverSource(props.cover, props.encrypted === true, props.proxy === true)
  const mode = props.contentMode ?? "fill"
  return (
    <ZStack frame={props.frame} background="secondarySystemFill">
      {file
        ? <Image filePath={file} resizable aspectRatio={{ contentMode: mode }} frame={props.frame} clipped={mode !== "fit"} />
        : url
          ? <Image imageUrl={url} resizable aspectRatio={{ contentMode: mode }} frame={props.frame} clipped={mode !== "fit"} />
          : props.placeholder
            ? <Text font="title2" fontWeight="semibold" foregroundStyle="tertiaryLabel">{props.placeholder}</Text>
            : undefined}
    </ZStack>
  )
}
