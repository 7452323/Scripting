/**
 * Cloudflare 人机验证会话（从「小果影视」移植的完整版）。
 *
 * 与之前那个 no-op 精简版的区别：检测到挑战时会**弹原生 WebView** 让用户过 Turnstile，
 * 拿到 `cf_clearance` + UA 后存进 Storage（2 小时有效，遇 403 立即失效重验）。
 * 会话按主域归并（`a.example.com` 与 `b.example.com` 共用 `example.com` 的会话）。
 */
import { Navigation, type Headers } from "scripting"
import { CfVerifyView, type CfVerifyResult } from "./CfVerifyView"

export interface CfSession {
  cookie: string
  userAgent: string
  updatedAt: number
}

/** 用 Snapisode 自己的键，别和「小果影视」脚本互相污染。 */
const CF_SESSIONS_KEY = "snapisode.cf.sessions.v1"
const CF_SESSION_TTL_MS = 2 * 60 * 60 * 1000

const inFlightChallenges = new Map<string, Promise<CfSession | null>>()

function normalizeSessionDomain(hostname: string): string {
  const h = hostname.trim().toLowerCase()
  const parts = h.split(".")
  if (parts.length >= 2) return `${parts[parts.length - 2]}.${parts[parts.length - 1]}`
  return h
}

function loadSessionMap(): Record<string, CfSession> {
  const raw = Storage.get<Record<string, CfSession>>(CF_SESSIONS_KEY)
  if (!raw || typeof raw !== "object") return {}
  return raw
}

function saveSessionMap(map: Record<string, CfSession>): void {
  Storage.set(CF_SESSIONS_KEY, map)
}

export function getCfSession(hostname: string): CfSession | null {
  const map = loadSessionMap()
  const domain = normalizeSessionDomain(hostname)
  const entry = map[hostname.toLowerCase()] || map[domain]
  if (!entry || !entry.cookie) return null
  if (Date.now() - (entry.updatedAt || 0) > CF_SESSION_TTL_MS) return null
  return entry
}

export function saveCfSession(hostname: string, session: CfSession): void {
  const map = loadSessionMap()
  map[normalizeSessionDomain(hostname)] = session
  saveSessionMap(map)
}

export function clearCfSession(hostname: string): void {
  const map = loadSessionMap()
  const lower = hostname.toLowerCase()
  const domain = normalizeSessionDomain(lower)
  let changed = false
  if (map[lower]) {
    delete map[lower]
    changed = true
  }
  if (map[domain]) {
    delete map[domain]
    changed = true
  }
  if (changed) saveSessionMap(map)
}

export function isCloudflareChallenge(
  status: number,
  headers: Record<string, string[]> | Headers,
  bodyText: string,
): boolean {
  let cfMitigated = ""
  if (typeof (headers as Headers).get === "function") {
    cfMitigated = ((headers as Headers).get("cf-mitigated") || "").toLowerCase()
  } else {
    const rec = headers as Record<string, string[]>
    cfMitigated = (rec["cf-mitigated"]?.[0] || "").toLowerCase()
  }
  if (cfMitigated === "challenge") return true
  if (status !== 403 && status !== 503 && status !== 429) return false
  const head = bodyText.slice(0, 8192)
  return /Just a moment|请稍候|正在进行安全验证|cf-challenge|__cf_chl|challenge-platform|challenges\.cloudflare\.com\/turnstile/i.test(head)
}

export async function solveCloudflareChallenge(targetUrl: string, siteTitle: string): Promise<CfSession | null> {
  let hostname = ""
  try {
    hostname = new URL(targetUrl).hostname.toLowerCase()
  } catch {
    return null
  }
  const domain = normalizeSessionDomain(hostname)
  const existing = inFlightChallenges.get(domain)
  if (existing) return existing

  const task = (async (): Promise<CfSession | null> => {
    let result: CfVerifyResult | null = null
    await Navigation.present({
      element: (
        <CfVerifyView
          targetUrl={targetUrl}
          title={siteTitle || domain}
          onResult={(res) => {
            result = res
          }}
        />
      ),
    }).catch(() => {})
    if (!result) return null
    const verified = result as CfVerifyResult
    const session: CfSession = {
      cookie: verified.cookie,
      userAgent: verified.userAgent,
      updatedAt: Date.now(),
    }
    saveCfSession(hostname, session)
    return session
  })().finally(() => {
    inFlightChallenges.delete(domain)
  })

  inFlightChallenges.set(domain, task)
  return task
}
