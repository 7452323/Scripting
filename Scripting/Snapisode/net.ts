/**
 * 给 Promise 加硬超时（不依赖 AbortController）。
 *
 * ⚠️ 为什么每个站源都要包：Scripting 的 `fetch` 在连接被挂住时**不会自己超时**，
 * 一次卡死就会让页面永远停在「正在搜索 / 正在加载」，而且 `run()` 里的 `if (loading) return`
 * 会让用户再点也没反应 —— 这就是「一直在搜索就是不出结果」的机制。
 */
export function withDeadline<T>(task: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(new Error(`${label}超时（${Math.round(ms / 1000)} 秒无响应）`))
    }, ms)
    task.then(
      value => { if (!settled) { settled = true; clearTimeout(timer); resolve(value) } },
      error => { if (!settled) { settled = true; clearTimeout(timer); reject(error) } },
    )
  })
}
