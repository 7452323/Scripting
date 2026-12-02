/**
 * 站源模块管理页（对齐小果影视的「站源模块」）。
 *
 * 能力：看已装模块、启用/停用、从在线仓库安装或更新、卸载、刷新清单。
 * 与「小果影视」原版的差别：不依赖它的 appStore，直接读 moduleManager。
 */
import { Button, HStack, List, Section, Text, Toggle, VStack, useEffect, useState } from "scripting"
import { moduleManager } from "../guoapp/moduleManager"
import { presentAccountLogin } from "../guoapp/AccountLoginView"
import type { InstalledModuleInfo, ModuleIndexEntry } from "../guoapp/types"
import { ACCENT } from "../design"

export function ModulesPage() {
  const [installed, setInstalled] = useState<InstalledModuleInfo[]>(() => moduleManager.listModules())
  const [store, setStore] = useState<ModuleIndexEntry[]>([])
  const [storeLoaded, setStoreLoaded] = useState(false)
  const [busy, setBusy] = useState("")
  const [note, setNote] = useState("")

  function refresh() {
    setInstalled(moduleManager.listModules())
  }

  useEffect(() => {
    void (async () => {
      await moduleManager.init().catch(() => { })
      refresh()
    })()
  }, [])

  async function loadStore() {
    setBusy("store")
    setNote("")
    try {
      const result = await moduleManager.fetchOnlineIndex()
      setStore(result.items)
      setStoreLoaded(true)
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy("")
    }
  }

  async function install(entry: ModuleIndexEntry) {
    setBusy(entry.id)
    setNote("")
    try {
      await moduleManager.installFromStore(entry)
      await moduleManager.setEnabled(entry.id, true)
      refresh()
      setNote(`已安装 / 更新：${entry.name}`)
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy("")
    }
  }

  async function toggle(id: string, enabled: boolean) {
    try {
      await moduleManager.setEnabled(id, enabled)
      refresh()
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error))
    }
  }

  async function uninstall(id: string) {
    try {
      await moduleManager.uninstall(id)
      refresh()
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error))
    }
  }

  const installedIds = new Set(installed.map(item => item.id))

  return (
    <List navigationTitle="站源模块" navigationBarTitleDisplayMode="inline">
      {note
        ? <Section>
            <Text font="footnote" foregroundStyle="secondaryLabel" lineLimit={4}>{note}</Text>
          </Section>
        : undefined}

      <Section header={
        <HStack>
          <Text font="subheadline" foregroundStyle="secondaryLabel" frame={{ maxWidth: "infinity" }}>{`已安装 ${installed.length} 个`}</Text>
          <Button title="刷新" action={refresh} />
        </HStack>
      }>
        {installed.length === 0
          ? <Text font="footnote" foregroundStyle="secondaryLabel">还没装任何模块。第一次用某个小果源时会自动安装；也可以在下面的商店里手动装。</Text>
          : installed.map(item => (
            <VStack key={item.id} spacing={8} alignment="leading" padding={{ vertical: 8 }} frame={{ maxWidth: "infinity", alignment: "leading" }}>
              <HStack spacing={8} alignment="firstTextBaseline">
                <Text font="body" fontWeight="semibold" lineLimit={1}>{item.manifest?.name || item.id}</Text>
                <Text font="caption" foregroundStyle="tertiaryLabel">{`v${item.manifest?.version ?? "-"}`}</Text>
              </HStack>
              {item.error
                ? <Text font="caption" foregroundStyle="systemRed" lineLimit={3}>{item.error}</Text>
                : undefined}
              <HStack spacing={16} alignment="center">
                <Toggle title="启用" value={item.enabled && !item.error} onChanged={value => { void toggle(item.id, value) }} />
                <Button title="卸载" tint="systemRed" action={() => { void uninstall(item.id) }} />
                {(item.manifest?.capabilities ?? []).includes("account")
                  ? <Button title="登录" tint={ACCENT} action={() => {
                      void presentAccountLogin(item.id, item.manifest?.name ?? item.id).then(ok => {
                        setNote(ok ? `${item.manifest?.name ?? item.id} 登录成功` : `${item.manifest?.name ?? item.id} 未登录`)
                      })
                    }} />
                  : undefined}
              </HStack>
            </VStack>
          ))}
      </Section>

      <Section header={
        <HStack>
          <Text font="subheadline" foregroundStyle="secondaryLabel" frame={{ maxWidth: "infinity" }}>在线仓库</Text>
          <Button title={storeLoaded ? "刷新" : "获取清单"} action={() => { void loadStore() }} />
        </HStack>
      }>
        {busy === "store"
          ? <Text font="footnote" foregroundStyle="secondaryLabel">正在获取模块清单…</Text>
          : store.length === 0
            ? <Text font="footnote" foregroundStyle="secondaryLabel">点右上角「获取清单」，会从 guoapp-modules/index 拉最新模块列表。</Text>
            : store.map(entry => (
              <HStack key={entry.id} spacing={10} padding={{ vertical: 4 }}>
                <VStack spacing={2} alignment="leading" frame={{ maxWidth: "infinity" }}>
                  <Text font="body" fontWeight="medium">{entry.name}</Text>
                  <Text font="caption" foregroundStyle="secondaryLabel" lineLimit={1}>{entry.description || entry.id}</Text>
                </VStack>
                <Text font="caption" foregroundStyle="tertiaryLabel">{`v${entry.version ?? ""}`}</Text>
                <Button
                  title={busy === entry.id ? "…" : installedIds.has(entry.id) ? "更新" : "安装"}
                  tint={ACCENT}
                  disabled={busy !== ""}
                  action={() => { void install(entry) }}
                />
              </HStack>
            ))}
      </Section>
    </List>
  )
}
