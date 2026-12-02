// @ts-ignore - single-file pure JS parser
import * as acorn from "./vendor/acorn"

const ASYNC_HOST_METHODS = new Set([
  "fetch",
  "fetchText",
  "fetchPlaylist",
  "sleep",
  "reserve",
  "prepareWebMedia",
  "finishMedia",
  "exclusive",
])

const EXPORTED_ENTRY_NAMES = new Set([
  "categories",
  "catalogPage",
  "search",
  "detail",
  "resolveMedia",
  "suggestions",
  "recommendations",
  "validRecommendation",
  "danmakuIds",
  "danmaku",
  "rankingPage",
  "seasons",
  "coverAddress",
  "needsExtraMetadata",
  "extraMetadata",
  "mediaAuthorization",
  "rejectMediaAuthorization",
  "account",
  "devices",
])

interface ASTNode {
  type: string
  start: number
  end: number
  [key: string]: any
}

interface Insertion {
  pos: number
  kind: "open" | "async" | "close"
  spanLen: number
  text: string
}

function isAstNode(val: unknown): val is ASTNode {
  return !!val && typeof val === "object" && typeof (val as any).type === "string"
}

function walkAst(node: ASTNode, visitor: (n: ASTNode, parents: ASTNode[]) => void, parents: ASTNode[] = []): void {
  visitor(node, parents)
  parents.push(node)
  for (const key of Object.keys(node)) {
    if (key === "type" || key === "start" || key === "end" || key === "loc") continue
    const val = node[key]
    if (Array.isArray(val)) {
      for (const item of val) {
        if (isAstNode(item)) walkAst(item, visitor, parents)
      }
    } else if (isAstNode(val)) {
      walkAst(val, visitor, parents)
    }
  }
  parents.pop()
}

function isFunctionNode(node: ASTNode): boolean {
  return (
    node.type === "FunctionDeclaration" ||
    node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression"
  )
}

function enclosingFunction(parents: ASTNode[]): ASTNode | null {
  for (let i = parents.length - 1; i >= 0; i--) {
    if (isFunctionNode(parents[i])) return parents[i]
  }
  return null
}

function isHostAsyncCall(node: ASTNode): boolean {
  if (node.type !== "CallExpression") return false
  const c = node.callee
  if (!c || c.type !== "MemberExpression" || c.computed) return false
  return (
    c.object?.type === "Identifier" &&
    c.object.name === "host" &&
    c.property?.type === "Identifier" &&
    ASYNC_HOST_METHODS.has(c.property.name)
  )
}

function memberChain(node: ASTNode): string | null {
  if (node.type === "Identifier") return node.name
  if (node.type === "MemberExpression" && !node.computed && node.property?.type === "Identifier") {
    const left = memberChain(node.object)
    return left ? `${left}.${node.property.name}` : null
  }
  return null
}

/**
 * 将 guoapp 同步 CommonJS 模块源码自动转换为支持 async/await 的等价 JS 代码。
 * 保留原始注释、正则与格式，通过精准 AST 偏移插入 `async` 与 `(await ...)`。
 */
export function transformSyncModuleToAsync(code: string): string {
  let ast: ASTNode
  try {
    ast = acorn.parse(code, {
      ecmaVersion: 2022,
      sourceType: "script",
      allowReturnOutsideFunction: true,
    }) as unknown as ASTNode
  } catch {
    return code
  }

  const funcNodes = new Set<ASTNode>()
  const nameToFuncs = new Map<string, Set<ASTNode>>()
  const asyncFuncs = new Set<ASTNode>()
  const callEdges = new Map<ASTNode, Set<ASTNode>>() // calleeFunc -> callerFuncs
  const callToTargetName = new Map<ASTNode, string>()
  const funcToHostParent = new Map<ASTNode, ASTNode>() // for { methodName() {} }

  const registerName = (name: string, fn: ASTNode) => {
    let set = nameToFuncs.get(name)
    if (!set) {
      set = new Set()
      nameToFuncs.set(name, set)
    }
    set.add(fn)
  }

  const exportedVarNames = new Set<string>()

  walkAst(ast, (node, parents) => {
    if (isFunctionNode(node)) {
      funcNodes.add(node)
      if (node.async) asyncFuncs.add(node)
      const parent = parents[parents.length - 1]
      if (node.id?.type === "Identifier") {
        registerName(node.id.name, node)
      }
      if (parent?.type === "VariableDeclarator" && parent.id?.type === "Identifier") {
        registerName(parent.id.name, node)
      }
      if (parent?.type === "AssignmentExpression" && parent.right === node) {
        const chain = memberChain(parent.left)
        if (chain) {
          registerName(chain, node)
          const propName = chain.split(".").pop() || ""
          if (
            (chain.startsWith("module.exports.") || chain.startsWith("exports.")) &&
            EXPORTED_ENTRY_NAMES.has(propName)
          ) {
            asyncFuncs.add(node)
          }
        }
      }
      if (parent?.type === "Property" && parent.value === node) {
        if (parent.method || parent.kind === "init") {
          funcToHostParent.set(node, parent)
          if (parent.key?.type === "Identifier") {
            registerName(parent.key.name, node)
            const obj = parents[parents.length - 2]
            const assign = parents[parents.length - 3]
            const assignChain =
              obj?.type === "ObjectExpression" &&
              assign?.type === "AssignmentExpression" &&
              assign.right === obj
                ? memberChain(assign.left)
                : null
            if (
              (assignChain === "module.exports" || assignChain === "exports") &&
              EXPORTED_ENTRY_NAMES.has(parent.key.name)
            ) {
              asyncFuncs.add(node)
            }
          }
        }
      }
    }

    // 处理 module.exports = { categories: fnName, catalogPage } 这类只传标识符的导出
    if (node.type === "AssignmentExpression" && node.right?.type === "ObjectExpression") {
      const chain = memberChain(node.left)
      if (chain === "module.exports" || chain === "exports") {
        for (const prop of node.right.properties || []) {
          if (
            prop?.type === "Property" &&
            prop.key?.type === "Identifier" &&
            EXPORTED_ENTRY_NAMES.has(prop.key.name) &&
            prop.value?.type === "Identifier"
          ) {
            exportedVarNames.add(prop.value.name)
          }
        }
      }
    }

    if (node.type === "CallExpression") {
      const caller = enclosingFunction(parents)
      if (isHostAsyncCall(node)) {
        if (caller) asyncFuncs.add(caller)
      } else {
        const chain = memberChain(node.callee)
        if (chain) {
          callToTargetName.set(node, chain)
        }
      }
    }
  })

  for (const name of exportedVarNames) {
    const fns = nameToFuncs.get(name)
    if (fns) {
      for (const fn of fns) asyncFuncs.add(fn)
    }
  }

  // Build reverse call graph
  for (const [callNode, targetName] of callToTargetName.entries()) {
    const targets = nameToFuncs.get(targetName)
    if (!targets) continue
    // Find enclosing function via span containment
    let bestCaller: ASTNode | null = null
    for (const fn of funcNodes) {
      if (fn.start <= callNode.start && fn.end >= callNode.end) {
        if (!bestCaller || fn.start > bestCaller.start) {
          bestCaller = fn
        }
      }
    }
    if (bestCaller) {
      for (const targetFn of targets) {
        let callers = callEdges.get(targetFn)
        if (!callers) {
          callers = new Set()
          callEdges.set(targetFn, callers)
        }
        callers.add(bestCaller)
      }
    }
  }

  // Propagate asyncity backwards through call graph
  const queue = Array.from(asyncFuncs)
  while (queue.length > 0) {
    const fn = queue.shift()!
    const callers = callEdges.get(fn)
    if (!callers) continue
    for (const caller of callers) {
      if (!asyncFuncs.has(caller)) {
        asyncFuncs.add(caller)
        queue.push(caller)
      }
    }
  }

  const insertions: Insertion[] = []

  // Mark functions as async
  for (const fn of asyncFuncs) {
    if (fn.async) continue
    const prop = funcToHostParent.get(fn)
    if (prop && prop.method) {
      insertions.push({
        pos: prop.start,
        kind: "async",
        spanLen: prop.end - prop.start,
        text: "async ",
      })
    } else if (prop && !prop.method) {
      insertions.push({
        pos: fn.start,
        kind: "async",
        spanLen: fn.end - fn.start,
        text: "async ",
      })
    } else {
      insertions.push({
        pos: fn.start,
        kind: "async",
        spanLen: fn.end - fn.start,
        text: "async ",
      })
    }
  }

  // Await calls to host async methods and async functions (only when inside an async function or top-level wrapper)
  walkAst(ast, (node, parents) => {
    if (node.type !== "CallExpression") return
    const parent = parents[parents.length - 1]
    if (parent?.type === "AwaitExpression") return

    let shouldAwait = isHostAsyncCall(node)
    if (!shouldAwait) {
      const targetName = callToTargetName.get(node)
      if (targetName) {
        const targets = nameToFuncs.get(targetName)
        if (targets) {
          for (const t of targets) {
            if (asyncFuncs.has(t)) {
              shouldAwait = true
              break
            }
          }
        }
      }
    }
    if (!shouldAwait) return

    const caller = enclosingFunction(parents)
    if (caller && !asyncFuncs.has(caller)) return

    const spanLen = node.end - node.start
    insertions.push({ pos: node.start, kind: "open", spanLen, text: "(await " })
    insertions.push({ pos: node.end, kind: "close", spanLen, text: ")" })
  })

  if (insertions.length === 0) return code

  // Sort descending by position; at same position, apply in reverse order of desired appearance
  // Desired appearance at pos: open (outer->inner), async, close (inner->outer)
  const kindOrder: Record<Insertion["kind"], number> = { open: 0, async: 1, close: 2 }
  insertions.sort((a, b) => {
    if (a.pos !== b.pos) return b.pos - a.pos
    if (a.kind !== b.kind) return kindOrder[b.kind] - kindOrder[a.kind]
    if (a.kind === "open") return a.spanLen - b.spanLen
    if (a.kind === "close") return b.spanLen - a.spanLen
    return 0
  })

  let out = code
  for (const ins of insertions) {
    out = out.slice(0, ins.pos) + ins.text + out.slice(ins.pos)
  }
  return out
}
