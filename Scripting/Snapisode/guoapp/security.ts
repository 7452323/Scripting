/**
 * 安全校验工具：修复并加固原版 guoapp 审计中发现的 SSRF、重定向绕过、Zip 路径遍历及明文凭据问题。
 */

const IPV4_REGEX = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/

function isPrivateOrReservedIpv4(host: string): boolean {
  const m = host.match(IPV4_REGEX)
  if (!m) return false
  const octets = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])]
  if (octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) return true
  const [a, b] = octets
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT
  if (a >= 224) return true // multicast / reserved
  return false
}

export function isPrivateOrReservedHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "")
  if (!h) return true
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h === "::1" ||
    h === "::" ||
    h.startsWith("fe80:") ||
    h.startsWith("::ffff:")
  ) {
    return true
  }
  // IPv6 ULA fc00::/7：必须含冒号才是 IPv6 字面量，否则 fcdn.*、fd7.* 这类 CDN 域名会被误判内网
  if (h.includes(":") && (h.startsWith("fc") || h.startsWith("fd"))) {
    return true
  }
  if (/^\d+$/.test(h) || /^0x[0-9a-f]+$/i.test(h)) {
    return true
  }
  return isPrivateOrReservedIpv4(h)
}

export function validateExternalHttpUrl(raw: string, requireHttps = false): URL {
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  } catch {
    throw new Error("请求地址格式无效")
  }
  const scheme = parsed.protocol.toLowerCase()
  if (requireHttps ? scheme !== "https:" : scheme !== "http:" && scheme !== "https:") {
    throw new Error(requireHttps ? "仅允许 HTTPS 安全地址" : "仅允许 HTTP/HTTPS 地址")
  }
  if (parsed.username || parsed.password) {
    throw new Error("URL 不允许包含内嵌凭据")
  }
  if (!parsed.hostname || isPrivateOrReservedHost(parsed.hostname)) {
    throw new Error(`禁止访问本地或内网地址: ${parsed.hostname || raw}`)
  }
  return parsed
}

export function hostMatchesAllowlist(hostname: string, allowlist: string[]): boolean {
  const host = hostname.trim().toLowerCase()
  if (!host) return false
  for (const rawPattern of allowlist) {
    const pattern = rawPattern.trim().toLowerCase()
    if (!pattern) continue
    if (pattern.startsWith("*.")) {
      const suffix = pattern.slice(1) // ".example.com"
      if (suffix.length > 2 && host.endsWith(suffix) && host.length > suffix.length) {
        return true
      }
    } else if (host === pattern) {
      return true
    }
  }
  return false
}

export function assertModuleAllowedUrl(raw: string, allowlist: string[]): URL {
  const parsed = validateExternalHttpUrl(raw, false)
  if (!hostMatchesAllowlist(parsed.hostname, allowlist)) {
    throw new Error(`模块清单未声明访问域名: ${parsed.hostname}`)
  }
  return parsed
}

export function sanitizeFolderName(raw: string, fallback = "未命名"): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, "_")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 60)
  return cleaned || fallback
}

export function isValidModuleId(id: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)
}

export function isValidSha256Hex(hex: string): boolean {
  return /^[0-9a-f]{64}$/i.test(hex.trim())
}
