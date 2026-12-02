/**
 * 极简调试日志：写到 **App Group 的 Documents**，所以命令行（脚本运行时）
 * 也能读到同一份文件 —— 用来定位「App 里卡在正在搜索」这类只能靠现场还原的问题。
 *
 * 位置：`FileManager.appGroupDocumentsDirectory/snapisode-debug.log`
 * 只在关键节点写，失败一律吞掉（日志不能影响功能）。
 */
const LOG_NAME = "snapisode-debug.log"

export function debugLogPath(): string {
  return `${FileManager.appGroupDocumentsDirectory}/${LOG_NAME}`
}

export function dbg(scope: string, message: string): void {
  try {
    const time = new Date()
    const pad = (n: number) => String(n).padStart(2, "0")
    const stamp = `${pad(time.getHours())}:${pad(time.getMinutes())}:${pad(time.getSeconds())}.${String(time.getMilliseconds()).padStart(3, "0")}`
    FileManager.appendTextSync(debugLogPath(), `${stamp} [${scope}] ${message}\n`)
  } catch {
    /* 日志失败不影响功能 */
  }
}

/** 新一次搜索开始时打一条分隔线，方便看「这次」到底走到哪。 */
export function dbgStart(scope: string, message: string): void {
  dbg(scope, `──── ${message}`)
}
