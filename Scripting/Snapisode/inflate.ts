/**
 * 最小 DEFLATE/gzip 解压（RFC 1951 + 1952）。
 * 为什么需要：黄豆接口的响应是 `AES-CBC → gzip`，而 Scripting 的 `Data.decompressed`
 * 只支持 lzfse/lz4/lzma/zlib，**没有 gzip**，所以这里自带一个纯 JS inflate。
 */

type Bits = { data: Uint8Array; pos: number; bit: number }

function readBit(state: Bits): number {
  const byte = state.data[state.pos] ?? 0
  const value = (byte >>> state.bit) & 1
  state.bit++
  if (state.bit === 8) { state.bit = 0; state.pos++ }
  return value
}

function readBits(state: Bits, count: number): number {
  let value = 0
  for (let at = 0; at < count; at++) value |= readBit(state) << at
  return value
}

type Huffman = { counts: number[]; symbols: number[] }

function buildHuffman(lengths: number[]): Huffman {
  const counts = new Array(16).fill(0)
  for (const length of lengths) counts[length]++
  counts[0] = 0
  const offsets = new Array(16).fill(0)
  for (let at = 1; at < 16; at++) offsets[at] = offsets[at - 1] + counts[at - 1]
  const symbols = new Array(lengths.length).fill(0)
  for (let symbol = 0; symbol < lengths.length; symbol++) {
    if (lengths[symbol]) symbols[offsets[lengths[symbol]]++] = symbol
  }
  return { counts, symbols }
}

function decodeSymbol(state: Bits, huffman: Huffman): number {
  let code = 0, first = 0, index = 0
  for (let length = 1; length < 16; length++) {
    code |= readBit(state)
    const count = huffman.counts[length]
    if (code - first < count) return huffman.symbols[index + (code - first)]
    index += count
    first = (first + count) << 1
    code <<= 1
  }
  throw new Error("DEFLATE 编码无效")
}

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258]
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0]
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577]
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13]
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]

function inflateBlockData(state: Bits, output: number[], fixed: boolean, dynamic?: { literal: Huffman; distance: Huffman }): void {
  const literal = fixed ? FIXED_LITERAL : dynamic!.literal
  const distance = fixed ? FIXED_DISTANCE : dynamic!.distance
  for (;;) {
    const symbol = decodeSymbol(state, literal)
    if (symbol < 256) { output.push(symbol); continue }
    if (symbol === 256) return
    const lengthIndex = symbol - 257
    const length = LENGTH_BASE[lengthIndex] + readBits(state, LENGTH_EXTRA[lengthIndex])
    const distSymbol = decodeSymbol(state, distance)
    const dist = DIST_BASE[distSymbol] + readBits(state, DIST_EXTRA[distSymbol])
    const start = output.length - dist
    for (let at = 0; at < length; at++) output.push(output[start + at])
  }
}

let FIXED_LITERAL: Huffman
let FIXED_DISTANCE: Huffman
function ensureFixed(): void {
  if (FIXED_LITERAL) return
  const literalLengths: number[] = []
  for (let at = 0; at < 288; at++) literalLengths.push(at < 144 ? 8 : at < 256 ? 9 : at < 280 ? 7 : 8)
  FIXED_LITERAL = buildHuffman(literalLengths)
  FIXED_DISTANCE = buildHuffman(new Array(30).fill(5))
}

/** 解压 raw DEFLATE（gzip 头已去掉）。 */
export function inflateRaw(data: Uint8Array, startPos = 0): Uint8Array {
  ensureFixed()
  const state: Bits = { data, pos: startPos, bit: 0 }
  const output: number[] = []
  let last = 0
  while (!last) {
    last = readBit(state)
    const type = readBits(state, 2)
    if (type === 0) {
      state.bit = 0
      state.pos++
      const length = (data[state.pos] | (data[state.pos + 1] << 8)) >>> 0
      state.pos += 4
      for (let at = 0; at < length; at++) output.push(data[state.pos + at])
      state.pos += length
    } else if (type === 1) {
      inflateBlockData(state, output, true)
    } else if (type === 2) {
      const hlit = readBits(state, 5) + 257
      const hdist = readBits(state, 5) + 1
      const hclen = readBits(state, 4) + 4
      const codeLengths = new Array(19).fill(0)
      for (let at = 0; at < hclen; at++) codeLengths[CODE_LENGTH_ORDER[at]] = readBits(state, 3)
      const codeHuffman = buildHuffman(codeLengths)
      const lengths: number[] = []
      while (lengths.length < hlit + hdist) {
        const symbol = decodeSymbol(state, codeHuffman)
        if (symbol < 16) { lengths.push(symbol); continue }
        if (symbol === 16) {
          const previous = lengths[lengths.length - 1]
          const repeat = 3 + readBits(state, 2)
          for (let at = 0; at < repeat; at++) lengths.push(previous)
        } else if (symbol === 17) {
          const repeat = 3 + readBits(state, 3)
          for (let at = 0; at < repeat; at++) lengths.push(0)
        } else {
          const repeat = 11 + readBits(state, 7)
          for (let at = 0; at < repeat; at++) lengths.push(0)
        }
      }
      const literal = buildHuffman(lengths.slice(0, hlit))
      const distance = buildHuffman(lengths.slice(hlit))
      inflateBlockData(state, output, false, { literal, distance })
    } else {
      throw new Error("DEFLATE 块类型无效")
    }
  }
  return new Uint8Array(output)
}

/** 解 gzip（自动跳过 header 与可选字段）。 */
export function gunzipBytes(data: Uint8Array): Uint8Array {
  if (data.length < 18 || data[0] !== 0x1f || data[1] !== 0x8b) throw new Error("不是 gzip 数据")
  const flags = data[3]
  let pos = 10
  if (flags & 0x04) { const extra = data[pos] | (data[pos + 1] << 8); pos += 2 + extra }
  if (flags & 0x08) { while (data[pos] !== 0) pos++; pos++ }
  if (flags & 0x10) { while (data[pos] !== 0) pos++; pos++ }
  if (flags & 0x02) pos += 2
  return inflateRaw(data, pos)
}
