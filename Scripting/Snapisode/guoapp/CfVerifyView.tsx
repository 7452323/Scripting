import {
  Button,
  HStack,
  Navigation,
  NavigationStack,
  ProgressView,
  Text,
  VStack,
  WebView,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "scripting"

export interface CfVerifyResult {
  cookie: string
  userAgent: string
}

export interface CfVerifyViewProps {
  targetUrl: string
  title: string
  onResult: (result: CfVerifyResult | null) => void
}

function isChallengeHtml(title: string | null | undefined, html: string): boolean {
  const t = (title || "").trim()
  if (/Just a moment|请稍候|Attention Required/i.test(t)) return true
  const head = html.slice(0, 8192)
  return /cf-challenge|__cf_chl|challenge-platform|challenges\.cloudflare\.com\/turnstile|正在进行安全验证/i.test(
    head
  )
}

export function CfVerifyView({ targetUrl, title, onResult }: CfVerifyViewProps) {
  const dismiss = Navigation.useDismiss()
  const controller = useMemo(() => new WebViewController(), [])
  const finishedRef = useRef(false)
  const [statusText, setStatusText] = useState("请在下方完成安全验证，通过后将自动返回")

  const finish = (res: CfVerifyResult | null) => {
    if (finishedRef.current) return
    finishedRef.current = true
    onResult(res)
    dismiss()
  }

  useEffect(() => {
    let cancelled = false

    async function start() {
      await controller
        .addContentRuleList({
          id: "cf-verify-clean",
          rules: [
            {
              trigger: { "url-filter": ".*limbopro\\.com.*" },
              action: { type: "block" },
            },
          ],
        })
        .catch(() => {})
      if (cancelled) return
      void controller.loadURL(targetUrl).catch(() => false)

      const deadline = Date.now() + 90_000
      while (!cancelled && !finishedRef.current && Date.now() < deadline) {
        await new Promise<void>((r) => setTimeout(r, 700))
        if (cancelled || finishedRef.current) break

        const state = await controller.getState().catch(() => null)
        if (!state || state.isLoading) continue

        const currentUrl = state.url || targetUrl
        const matchedCookies = await controller.getCookies(currentUrl).catch(() => [])
        const allCookies = await controller.getAllCookies().catch(() => [])
        let rootDomain = ""
        try {
          const parts = new URL(currentUrl).hostname.toLowerCase().split(".")
          rootDomain = parts.length >= 2 ? `${parts[parts.length - 2]}.${parts[parts.length - 1]}` : parts[0]
        } catch {}
        const cookieMap = new Map<string, string>()
        for (const c of [...allCookies, ...matchedCookies]) {
          if (!c.name || c.value == null) continue
          const d = (c.domain || "").replace(/^\./, "").toLowerCase()
          if (!rootDomain || d === rootDomain || d.endsWith(`.${rootDomain}`)) {
            cookieMap.set(c.name, c.value)
          }
        }
        const hasClearance = cookieMap.has("cf_clearance") && !!cookieMap.get("cf_clearance")
        const html = (await controller.getHTML().catch(() => "")) || ""
        const stillChallenge = isChallengeHtml(state.title, html)

        if ((hasClearance || (cookieMap.size > 0 && html.length > 3000)) && !stillChallenge && html.length > 500) {
          const ua =
            (await controller.evaluateJavaScript<string>("return navigator.userAgent").catch(() => "")) ||
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148"
          const cookieStr = Array.from(cookieMap.entries())
            .map(([name, value]) => `${name}=${value}`)
            .join("; ")
          if (cookieStr) {
            setStatusText("验证已通过，正在返回…")
            finish({ cookie: cookieStr, userAgent: ua })
            return
          }
        }
      }
    }

    void start()
    return () => {
      cancelled = true
      if (!finishedRef.current) {
        finishedRef.current = true
        onResult(null)
      }
      try {
        controller.dispose()
      } catch {}
    }
  }, [])

  return (
    <NavigationStack>
      <VStack
        spacing={0}
        navigationTitle={`${title} · 安全验证`}
        navigationBarTitleDisplayMode="inline"
        toolbar={{
          cancellationAction: (
            <Button
              title="取消"
              action={() => finish(null)}
            />
          ),
          primaryAction: (
            <Button
              title="刷新"
              systemImage="arrow.clockwise"
              action={() => {
                void controller.loadURL(targetUrl).catch(() => false)
              }}
            />
          ),
        }}
      >
        <HStack spacing={8} padding={{ horizontal: 14, vertical: 8 }} background="secondarySystemBackground">
          <ProgressView />
          <Text font={12} foregroundStyle="secondaryLabel" lineLimit={2}>
            {statusText}
          </Text>
        </HStack>
        <WebView controller={controller} />
      </VStack>
    </NavigationStack>
  )
}
