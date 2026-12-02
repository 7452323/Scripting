/**
 * 字节系「强签名」全套：`x-gorgon`(强版) + `x-helios` + `x-medusa`。
 *
 * 为什么需要：红果的播放接口（`/novel/player/video_model/v1/`）只认这一套。
 * 我们以前发的 lite Gorgon（20 字节 key）能过详情/搜索，播放接口一律回 **200 空包**。
 * 实测排除过：只补 `x-argus` + `x-ladon` 也还是空包，缺的就是 helios/medusa。
 *
 * 算法来源：参考实现（drpys「红果果[短]」的纯 JS 版，经 N3urda/hongguoTV 的
 * `server/vendor/hongguo.cjs` 逐行移植）。**常量与位序一位都不能改**，
 * 错了的表现只是「接口回空包」，极难定位 —— 大常量表由脚本生成，见 `sign-strong-const.ts`。
 */
import { base64Bytes, dataOf, hexToBytes } from "./cenc"
import { sm3 } from "./sm3"
import { AESV3_SBOX_BASE64, BRANCH2_ORDERS_HEX, BRANCH2_SV, HASH_F13_TT } from "./sign-strong-const"

// ---------------------------------------------------------------- 字节工具

export function u32(v: number): number { return v >>> 0 }

function bytesOf(data: Data): Uint8Array { return new Uint8Array(data.toArrayBuffer()) }

export function utf8(text: string): Uint8Array {
  const data = Data.fromString(text)
  if (!data) throw new Error("文本编码失败")
  return bytesOf(data)
}

export function concat(parts: Uint8Array[]): Uint8Array {
  let size = 0
  for (const part of parts) size += part.length
  const out = new Uint8Array(size)
  let at = 0
  for (const part of parts) { out.set(part, at); at += part.length }
  return out
}

export function hexOf(bytes: Uint8Array): string {
  let out = ""
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0")
  return out
}

/** hex 字符串按 ASCII 取字节（helios 里把 md5 的 hex 当字符用）。 */
function asciiBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff
  return out
}

export function md5(bytes: Uint8Array): Uint8Array {
  const digest = Crypto.md5(dataOf(bytes))
  if (!digest) throw new Error("MD5 计算失败")
  return bytesOf(digest)
}

export function sha512(bytes: Uint8Array): Uint8Array {
  const digest = Crypto.sha512(dataOf(bytes))
  if (!digest) throw new Error("SHA-512 计算失败")
  return bytesOf(digest)
}

export function rol32(value: number, count: number): number {
  const n = count & 31
  const x = u32(value)
  return u32((x << n) | (x >>> (32 - n)))
}

export function ror32(value: number, count: number): number {
  const n = count & 31
  const x = u32(value)
  return u32((x >>> n) | (x << (32 - n)))
}

export function ror64(value: bigint, count: number): bigint {
  const n = BigInt(count) & 63n
  const x = BigInt.asUintN(64, value)
  return BigInt.asUintN(64, (x >> n) | (x << (64n - n)))
}

export function le32(value: number): Uint8Array {
  const out = new Uint8Array(4)
  out[0] = value & 255
  out[1] = (value >>> 8) & 255
  out[2] = (value >>> 16) & 255
  out[3] = (value >>> 24) & 255
  return out
}

export function be32(value: number): Uint8Array {
  const out = new Uint8Array(4)
  out[0] = (value >>> 24) & 255
  out[1] = (value >>> 16) & 255
  out[2] = (value >>> 8) & 255
  out[3] = value & 255
  return out
}

function rd32le(b: Uint8Array, at: number): number {
  return u32(b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24))
}

function rd32be(b: Uint8Array, at: number): number {
  return u32((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3])
}

function wr32le(b: Uint8Array, at: number, value: number): void {
  b[at] = value & 255
  b[at + 1] = (value >>> 8) & 255
  b[at + 2] = (value >>> 16) & 255
  b[at + 3] = (value >>> 24) & 255
}

function wr32be(b: Uint8Array, at: number, value: number): void {
  b[at] = (value >>> 24) & 255
  b[at + 1] = (value >>> 16) & 255
  b[at + 2] = (value >>> 8) & 255
  b[at + 3] = value & 255
}

function rdU64le(b: Uint8Array, at: number): bigint {
  let value = 0n
  for (let i = 7; i >= 0; i--) value = (value << 8n) | BigInt(b[at + i])
  return value
}

function wrU64le(b: Uint8Array, at: number, value: bigint): void {
  let rest = BigInt.asUintN(64, value)
  for (let i = 0; i < 8; i++) { b[at + i] = Number(rest & 0xffn); rest >>= 8n }
}

export function xorBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length)
  for (let i = 0; i < a.length; i++) out[i] = a[i] ^ b[i % b.length]
  return out
}

export function base64Of(bytes: Uint8Array): string { return dataOf(bytes).toBase64String() }

function rand32(): number { return Math.floor(Math.random() * 0x100000000) }

// ---------------------------------------------------------------- protobuf

type ProtoType = "string" | "sint" | "bytes" | "message" | "float"

function varint(value: number | bigint): Uint8Array {
  let n = BigInt(value)
  const out: number[] = []
  while (n > 127n) { out.push(Number((n & 127n) | 128n)); n >>= 7n }
  out.push(Number(n))
  return new Uint8Array(out)
}

function zigzag(value: number | bigint): bigint {
  const n = BigInt(value)
  return n < 0n ? (-n) * 2n - 1n : n * 2n
}

function protoField(tag: number, value: unknown, type: ProtoType = "string"): Uint8Array {
  if (value === undefined || value === null || value === "") return new Uint8Array(0)
  if (type === "bytes" || type === "message" || type === "string") {
    const body = type === "string" ? utf8(String(value)) : (value as Uint8Array)
    return concat([varint((BigInt(tag) << 3n) | 2n), varint(body.length), body])
  }
  if (type === "float") {
    const body = new Uint8Array(4)
    new DataView(body.buffer).setFloat32(0, Number(value), true)
    return concat([varint((BigInt(tag) << 3n) | 5n), body])
  }
  const raw = type === "sint" ? zigzag(value as number) : BigInt(value as number)
  return concat([varint(BigInt(tag) << 3n), varint(raw)])
}

type ProtoInput = [number, unknown] | [number, unknown, ProtoType]

function proto(fields: ProtoInput[]): Uint8Array {
  return concat(fields.map(([tag, value, type]) => protoField(tag, value, type)))
}

// ---------------------------------------------------------------- 变体哈希（hashF13）

function getIv(iv: number, data: Uint8Array): number {
  let value = u32(iv)
  for (let i = 0; i < data.length; i++) {
    if ((i & 1) === 0) value = u32((value >>> 4) ^ value ^ (value << 6) ^ data[i])
    else value = u32(~((value >>> 7) ^ value ^ (data[i] | (value << 12))))
  }
  return value
}

function sumMd5(data: Uint8Array): number {
  let check = 0x20220420
  for (let i = 0; i < 12; i++) {
    const temp = (i & 1) === 0 ? (check >>> 3) ^ check : (check >>> 5) ^ check
    check = (i & 1) === 0 ? data[i] ^ (check << 7) : data[i] | (check << 11)
    if ((i & 1) !== 0) check = ~check
    check = u32(check ^ temp)
  }
  return u32((check | 4) ^ 0x1000000)
}

function branch2Step(kind: number, a: number, b: number, c: number, d: number, m: number, shift: number, constant: number): number {
  let f: number
  if (kind === 0) f = (b & c) | (~b & d)
  else if (kind === 1) f = (b & d) | (c & ~d)
  else if (kind === 2) f = b ^ c ^ d
  else f = c ^ (b | ~d)
  return u32(b + rol32(u32(a + f + m + constant), shift))
}

const BRANCH2_ORDERS = hexToBytes(BRANCH2_ORDERS_HEX)

function branch2Sum(message: Uint8Array, countV2: number, orders: Uint8Array, countV1: number): Uint8Array {
  const sv = Array.from(BRANCH2_SV).map(value => ror32(value, countV1))
  const start = [ror32(0x79e0f2fb, countV2), ror32(0xc8b52570, countV2), ror32(0xebc2f8cd, countV2), ror32(0x7c104d93, countV2)]
  const endCount = (countV2 + 6) & 255
  const end = [ror32(0x19be4866, endCount), ror32(0xe85986b4, endCount), ror32(0xe19b326e, endCount), ror32(0x71d1d7d4, endCount)]
  const m: number[] = []
  for (let i = 0; i < 16; i++) m.push(rd32le(message, i * 4))
  let a = start[0], b = start[1], c = start[2], d = start[3]
  const run = (kind: number, shifts: number[], offset: number) => {
    for (let i = 0; i < 16; i++) {
      const phase = i & 3
      const index = orders[offset + i]
      const msg = index === undefined ? Number.NaN : m[index]
      const shift = shifts[i]
      const constant = sv[offset + i]
      const next = phase === 0 ? branch2Step(kind, a, b, c, d, msg, shift, constant)
        : phase === 1 ? branch2Step(kind, d, a, b, c, msg, shift, constant)
          : phase === 2 ? branch2Step(kind, c, d, a, b, msg, shift, constant)
            : branch2Step(kind, b, c, d, a, msg, shift, constant)
      if (phase === 0) a = next
      else if (phase === 1) d = next
      else if (phase === 2) c = next
      else b = next
    }
  }
  run(0, [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22], 0)
  run(1, [5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20], 16)
  run(2, [4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23], 32)
  run(3, [6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21], 48)
  const ret = new Uint8Array(20)
  wr32le(ret, 0, u32((start[0] + a) ^ end[0]))
  wr32le(ret, 4, u32((start[1] + b) ^ end[1]))
  wr32le(ret, 8, u32((start[2] + c) ^ end[2]))
  wr32le(ret, 12, u32((start[3] + d) ^ end[3]))
  wr32le(ret, 16, sumMd5(ret.subarray(0, 16)))
  return ret
}

function branch2F13(iv: number, querySm3: Uint8Array, bodyMd5: Uint8Array, tsBytes: Uint8Array, khronos: number): Uint8Array {
  const v = (iv & 13) * 86
  const ivV0 = ((v >>> 15) & 255) + ((v >>> 8) & 255)
  const n1 = [0x8980f29b, 0xeb549c7f, 0xb08726db, 0xd40cb5e6, 0xe8f559e4][ivV0]
  const countV1 = (n1 + khronos + 1) & 255
  const countV2 = u32(n1 + khronos)
  const shift = (countV2 + 5) & 7
  const seed = [0x84, 0x96, 0x77, 0x9d, 0xd4, 0x15, 0x0b, 0xf8]
  const pad = new Uint8Array(seed.map(value => ((value | (value << 8)) >> shift) & 255))
  const input = concat([querySm3, bodyMd5, tsBytes, pad, hexToBytes("a0010000")])
  return branch2Sum(input, countV2, BRANCH2_ORDERS.subarray(ivV0 << 6, (ivV0 + 1) << 6), countV1)
}

const CFG_IV_LIST = [0xc4a78580, 0xb3c0fd39, 0xc58c5686, 0xc9aa3ba7, 0xf5a7adf2, 0x963c2ed1]
const CFG_CHOSEN = [
  [101, 5, 7, 6, 3, 2, 1, 0, 5, 4, 3],
  [96, 0, 6, 7, 5, 3, 2, 1, 5, 4, 4],
  [96, 7, 6, 2, 1, 4, 0, 5, 4, 3, 5],
  [99, 3, 6, 2, 4, 5, 1, 0, 0, 7, 6],
  [96, 0, 5, 6, 7, 3, 1, 2, 5, 4, 4],
  [100, 2, 0, 3, 5, 4, 6, 7, 2, 1, 5],
]

/** 决定走哪条签名变体（0 / 1 / 2）。**branch 1 服务端不认**，请求前要抖动 `_rticket` 避开。 */
export function hashBranchOf(query: string, body: Uint8Array | null, khronos: number): number {
  const bodyMd5 = body ? md5(body) : new Uint8Array(16)
  const querySm3 = sm3(utf8(query))
  const iv = getIv(getIv(getIv(0x20230928, querySm3), bodyMd5), le32(khronos))
  const low = iv & 15
  const ivV0 = (low * 171) >> 9
  return low - ivV0 * 3
}

function hashF13(querySm3: Uint8Array, bodyMd5: Uint8Array, tsBytes: Uint8Array, khronos: number): Uint8Array {
  const iv = getIv(getIv(getIv(0x20230928, querySm3), bodyMd5), tsBytes)
  const low = iv & 15
  const ivV0 = (low * 171) >> 9
  const branch = low - ivV0 * 3
  if (branch === 2) return branch2F13(iv, querySm3, bodyMd5, tsBytes, khronos)
  if (branch !== 0) return concat([querySm3.subarray(0, 16), bodyMd5, le32(sumMd5(concat([querySm3, bodyMd5])))])
  const ivV1 = CFG_IV_LIST[ivV0]
  const countV1 = (ivV1 + khronos + 1) & 255
  const countV2 = u32(ivV1 + khronos)
  const tt = Array.from(HASH_F13_TT).map(value => ror32(value, countV1))
  const n0 = (countV2 + 2) & 7
  const seed = [0xfa, 0x45, 0x61, 0xd7]
  const pad = new Uint8Array(seed.map(value => ((value | (value << 8)) >> n0) & 255))
  const data = concat([querySm3, bodyMd5, tsBytes, pad, hexToBytes("00000000000001a0")])
  const di: number[] = []
  for (let i = 0; i < data.length; i += 4) di.push(rd32be(data, i))
  let di0 = di[0]
  for (let i = 0; i < 112; i++) {
    const di1 = di[i + 1]
    const di14 = di[i + 14]
    const r1 = rol32(di1, 14) ^ rol32(di1, 25) ^ (di1 >>> 3)
    const r2 = rol32(di14, 13) ^ rol32(di14, 15) ^ (di14 >>> 10)
    di.push(u32(di0 + di[i + 9] + r1 + r2))
    di0 = di1
  }
  const init = [0x7aba4fc8, 0x67166507, 0x6403fa00, 0x340f512f, 984304912, 3005047866, 2874125293, 2152413264]
    .map(value => ror32(value, countV2 & 31))
  const chosen = CFG_CHOSEN[ivV0]
  const d = init.slice()
  for (let i = 0; i < chosen[0]; i++) {
    const base = ivV1 + i
    const source = di[base & 127]
    const n1 = ((d[chosen[3]] ^ d[chosen[4]]) & d[chosen[1]]) ^ d[chosen[3]]
    const n2 = rol32(d[chosen[1]], 26) ^ rol32(d[chosen[1]], 21) ^ rol32(d[chosen[1]], 7)
    const n4 = u32(source + n1 + n2 + tt[base & 63] + d[chosen[5]])
    const n5 = rol32(d[chosen[2]], 30) ^ rol32(d[chosen[2]], 19) ^ rol32(d[chosen[2]], 10)
    const n6 = (d[chosen[2]] & d[chosen[6]]) | ((d[chosen[2]] | d[chosen[6]]) & d[chosen[7]])
    const n7 = u32(n5 + n6)
    const old = d[chosen[9]]
    d.unshift(d.pop() as number)
    d[chosen[10]] = u32(n7 + n4)
    d[chosen[8]] = u32(old + n4)
  }
  const ret = new Uint8Array(32)
  for (let i = 0; i < 8; i++) wr32be(ret, i * 4, u32(d[i] + init[i]))
  const folded = xorBytes(ret.subarray(0, 16), ret.subarray(16))
  ret.set(folded, 0)
  return concat([ret.subarray(0, 16), le32(sumMd5(ret.subarray(0, 16)))])
}

// ---------------------------------------------------------------- AesV3（自定义 AES 变体）

function xtime(value: number): number { return ((value << 1) ^ ((value & 128) ? 0x1b : 0)) & 255 }

type Rows = number[][]

function asRows(bytes: Uint8Array): Rows {
  const rows: Rows = []
  for (let i = 0; i < 4; i++) rows.push(Array.from(bytes.subarray(i * 4, i * 4 + 4)))
  return rows
}

function flattenRows(rows: Rows): Uint8Array {
  const out = new Uint8Array(16)
  let at = 0
  for (const row of rows) for (const value of row) out[at++] = value
  return out
}

function aesMixRows(rows: Rows): void {
  for (let i = 0; i < 4; i++) {
    const total = rows[0][i] ^ rows[1][i] ^ rows[2][i] ^ rows[3][i]
    const first = rows[0][i]
    rows[0][i] ^= total ^ xtime(rows[0][i] ^ rows[1][i])
    rows[1][i] ^= total ^ xtime(rows[1][i] ^ rows[2][i])
    rows[2][i] ^= total ^ xtime(rows[2][i] ^ rows[3][i])
    rows[3][i] ^= total ^ xtime(rows[3][i] ^ first)
  }
}

const AESV3_CON2 = [[1, 0, 2, 3], [2, 0, 3, 1], [0, 1, 3, 2], [1, 0, 2, 3]]
const AESV3_ORDER = [
  [0, 9, 14, 11, 4, 13, 2, 7, 8, 1, 6, 15, 12, 5, 10, 3],
  [0, 9, 14, 15, 4, 13, 2, 7, 8, 1, 6, 3, 12, 5, 10, 11],
  [0, 9, 14, 7, 4, 13, 2, 11, 8, 1, 6, 3, 12, 5, 10, 15],
  [0, 9, 14, 11, 4, 13, 2, 7, 8, 1, 6, 15, 12, 5, 10, 3],
]
const AESV3_INIT = [0xca025ddc, 0x823dc546, 0xc9420583, 0xc298225f]

class AesV3 {
  private box: Uint8Array
  private con2: number[]
  private order: number[]
  private keys: number[][]

  constructor(key: Uint8Array, khronos: number) {
    const wordSize = khronos & 3
    const sbox = base64Bytes(AESV3_SBOX_BASE64)
    this.box = sbox.subarray(wordSize * 256, (wordSize + 1) * 256)
    this.con2 = AESV3_CON2[wordSize]
    this.order = AESV3_ORDER[wordSize]
    const initWord = AESV3_INIT[wordSize]
    const initial = new Uint8Array(16)
    for (let i = 0; i < 4; i++) wr32le(initial, i * 4, initWord)
    const mixed = xorBytes(initial, key)
    const expanded = concat([mixed, new Uint8Array(32)])
    let rounds = 8
    for (let i = 4; i < 12; i++) {
      const at = 4 * (i - 1)
      let a = expanded[at], b = expanded[at + 1], c = expanded[at + 2], d = expanded[at + 3]
      if ((i & 3) === 0) {
        const t = (u32(initWord >> (rounds & 24)) ^ this.box[b]) & 255
        b = this.box[c]
        c = this.box[d]
        d = this.box[a]
        a = t
      }
      rounds += 2
      expanded[at + 4] = a ^ expanded[at - 12]
      expanded[at + 5] = b ^ expanded[at - 11]
      expanded[at + 6] = c ^ expanded[at - 10]
      expanded[at + 7] = d ^ expanded[at - 9]
    }
    this.keys = []
    for (let i = 0; i < 12; i++) this.keys.push(Array.from(expanded.subarray(i * 4, i * 4 + 4)))
  }

  private add(rows: Rows, keys: number[][]): void {
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) rows[i][j] ^= keys[i][j]
  }

  private addCon(rows: Rows, keys: number[][]): void {
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) rows[i][j] ^= keys[i][this.con2[j]]
  }

  private sub(rows: Rows): void {
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) rows[i][j] = this.box[rows[i][j]]
    const old = rows.map(row => row.slice())
    for (let i = 0; i < 4; i++) rows[i] = old[this.con2[i]]
  }

  private shift(rows: Rows): void {
    const flat = flattenRows(rows)
    for (let i = 0; i < 16; i++) rows[Math.floor(i / 4)][i % 4] = flat[this.order[i]]
  }

  private shiftCon(rows: Rows): void {
    const old = rows.map(row => row.slice())
    for (let i = 0; i < 4; i++) rows[i] = this.con2.map(index => old[i][index])
  }

  private block(value: Uint8Array): Uint8Array {
    const rows = asRows(value)
    this.addCon(rows, this.keys.slice(0, 4))
    for (let i = 1; i < 3; i++) {
      this.sub(rows)
      this.shift(rows)
      if (i === 1) { this.shiftCon(rows); aesMixRows(rows) }
      this.addCon(rows, this.keys.slice(i * 4))
    }
    this.add(rows, this.keys.slice(4))
    return flattenRows(rows)
  }

  encrypt(data: Uint8Array, iv: Uint8Array): Uint8Array {
    const source = Uint8Array.from(data)
    const plain = new Uint8Array(32)
    for (let i = 0; i < 31; i++) {
      const at = i * 8
      const n0 = (source[at] >> 4) & 2
      const n1 = n0 | (source[at + 1] & 64)
      const n2 = n1 | ((source[at + 2] >> 2) & 1)
      const n3 = n2 | ((source[at + 3] << 3) & 128)
      const n4 = n3 | ((source[at + 4] >> 1) & 4)
      const n5 = n4 | ((source[at + 5] << 3) & 16)
      const n6 = n5 | ((source[at + 6] << 5) & 32)
      plain[i] = n6 | ((source[at + 7] >> 4) & 8)
    }
    plain[31] = 1
    const blocks: Uint8Array[] = []
    let previous: Uint8Array = Uint8Array.from(iv)
    for (let i = 0; i < plain.length; i += 16) {
      const value = this.block(xorBytes(plain.subarray(i, i + 16), previous))
      blocks.push(value)
      previous = value
    }
    const key = concat(blocks)
    const out = Uint8Array.from(source)
    for (let i = 0; i < 31; i++) {
      const at = i * 8
      const k = key[i]
      out[at] = (out[at] & 0xdf) | ((k << 4) & 32)
      out[at + 1] = (out[at + 1] & 0xbf) | (k & 64)
      out[at + 2] = (out[at + 2] & 0xfb) | ((k << 2) & 4)
      out[at + 3] = (out[at + 3] & 0xef) | ((k >> 3) & 16)
      out[at + 4] = (out[at + 4] & 0xf7) | ((k + k) & 8)
      out[at + 5] = (out[at + 5] & 0xfd) | ((k >> 3) & 2)
      out[at + 6] = (out[at + 6] & 0xfe) | ((k >> 5) & 1)
      out[at + 7] = (out[at + 7] & 0x7f) | ((k << 4) & 128)
    }
    return concat([key.subarray(key.length - 1), out])
  }
}

function xmxor(data: Uint8Array, key: Uint8Array): Uint8Array {
  const encoded = new Uint8Array(data.length)
  for (let i = 0; i < data.length; i++) {
    const at = (i * 4) & 28
    const d0 = key[at]
    const d1 = key[at + 1]
    const rotated = ((data[i] << 4) | (data[i] >>> 4)) & 255
    let d2 = rotated + d0
    d2 = (~d2) ^ d1
    d2 = (((d2 & 255) << 3) | ((d2 & 255) >>> 5)) & 255
    d2 = (d2 + d1) & 255
    d2 = (d2 ^ d0) & 255
    encoded[data.length - i - 1] = (~d2) & 255
  }
  const last = encoded[encoded.length - 1] ^ encoded[encoded.length - 2]
  const first = encoded[0]
  encoded[0] = (~last + first) & 255
  encoded[1] = ((encoded[0] ^ encoded[encoded.length - 1] ^ 254) + encoded[1]) & 255
  encoded[2] = (encoded[2] + ((last - first) ^ (((encoded[1] << 3) | (encoded[1] >>> 5)) & 255) ^ 2)) & 255
  for (let i = 0; i < encoded.length - 4; i++) {
    const temp = (((encoded[i + 2] << 3) | (encoded[i + 2] >>> 5)) & 255) ^ encoded[i + 1] ^ (i + 3)
    encoded[i + 3] = (~temp + encoded[i + 3]) & 255
  }
  encoded[encoded.length - 1] ^= encoded[encoded.length - 2]
  let sum = 0
  for (let i = 0; i < encoded.length - 1; i++) sum += encoded[i + 1]
  encoded[0] = ((encoded[0] ^ encoded[1]) + sum) & 255
  return encoded
}

function keyHash(signKey: Uint8Array, random: number): { hash: Uint8Array; seed: Uint8Array } {
  const input = concat([signKey, le32(random), signKey])
  const hash = sm3(input)
  const d1 = (random >> 16) & 255
  let d2 = ((d1 << 11) | (random >>> 24)) ^ (d1 >> 5) ^ d1
  d2 = (~d2) >>> 0
  return { hash, seed: le32(d2) }
}

/** 调试/对拍用：算出 medusa 里 field13 的哈希（官方测试向量的 `hash` 就是它）。 */
export function queryBodyHash(query: string, body: Uint8Array | null, khronos: number): Uint8Array {
  return hashF13(sm3(utf8(query)), body ? md5(body) : new Uint8Array(16), le32(khronos), khronos)
}

/** 对外导出（对拍用）。 */
export { buildHelios as debugHelios, strongGorgon as debugGorgon, buildMedusa as debugMedusa }

// ---------------------------------------------------------------- medusa

const MEDUSA_SIGN_KEY = hexToBytes("8ebdfa3806ecc5cee79423e6029ed82540bc2218bb7eaef71cb691f7aa8aa2f5")
const MEDUSA_AES_KEY = hexToBytes("f1593376766ea98d34f31b057a9d5be4")
const MEDUSA_AES_IV = hexToBytes("1fe109a4125283f418de9e051a969e12")
const MEDUSA_VERSION = hexToBytes("03000000f7e85ffad7d7dc3bd62ac87057cf6118")

/** 风控上报的设备指纹（值全是硬编码的“一台真机”，不要动）。 */
function deviceProto(deviceId: string): Uint8Array {
  return proto([
    [1, 1, "sint"], [2, 2, "sint"], [3, "8662"], [4, deviceId], [5, "Ai6svO3PyrwDOUSmO6ZcResxu"], [6, "!noperm!"],
    [7, -888888, "sint"], [8, -888888, "sint"], [9, 3, "sint"], [10, -888888, "sint"], [11, "!notset!"],
    [12, "Asia/Shanghai,8"], [13, "zh_CN"], [14, 4, "sint"],
    [16, 255.24993896484375, "float"], [17, 35.58599090576172, "float"], [18, 3.467449188232422, "float"],
    [19, 3.467449188232422, "float"], [20, 255.1754913330078, "float"], [21, 42.17544174194336, "float"],
    [22, "16"], [23, 41, "sint"], [24, 36, "sint"],
    [25, 1728388016635, "sint"], [26, 1728388016635, "sint"], [27, 1728388016635, "sint"], [28, 1728388016637, "sint"],
    [29, -1, "sint"], [30, "25053RT47C"], [31, "Redmi"], [32, "25053RT47C"], [33, "25053RT47C"],
    [34, "Xiaomi"], [35, "Redmi"], [36, "Redmi"], [38, 31, "sint"],
  ])
}

const MEDUSA_ENV_JSON = '{"cmr":16777216,"cmr2":16777216,"un_h":1879194040,"vpn":0,"kd":0,"fkd":3672518972,"pd":-1872573247,"dyn":"","do":0,"tk":true}'

function buildMedusa(url: string, body: Uint8Array | null, khronos: number, deviceId: string, versionName: string): string {
  const query = url.includes("?") ? url.slice(url.indexOf("?") + 1) : ""
  const bodyMd5 = body ? md5(body) : new Uint8Array(16)
  const querySm3 = sm3(utf8(query))
  const ts = le32(khronos)
  const queryBodyTs = hashF13(querySm3, bodyMd5, ts, khronos)
  const nested = proto([[1, 111, "sint"], [2, 10, "sint"], [3, 694367, "sint"], [5, 586952199, "sint"]])
  const messageRand = rand32()
  const envLaunch = Math.floor(Math.random() * 21) + 100
  const envPid = Math.floor(Math.random() * 2000) + 10001
  const env = proto([
    [1, envLaunch, "sint"], [2, 146331399, "sint"], [3, 146331396, "sint"], [5, 7, "sint"],
    [6, "v04.06.04.03-bugfix"], [7, envPid, "sint"],
    [12, deviceProto(deviceId), "message"],
    [13, proto([[1, Math.floor(Date.now() / 1000), "sint"], [2, -2, "sint"], [4, 200, "sint"]]), "message"],
    [14, versionName],
  ])
  const queryHash = sm3(concat([utf8(query), bodyMd5, utf8("none")]))
  const message = proto([
    [1, hexToBytes("f7e85ffad7d7dc3bd62ac87057cf6118"), "bytes"],
    [2, 3, "sint"], [3, messageRand, "sint"], [4, "8662"], [5, deviceId], [6, "1588093228"], [7, versionName],
    [8, "v04.06.04-ml-android"], [9, 67503104, "sint"],
    [10, hexToBytes("4001000000000000"), "bytes"],
    [12, khronos, "sint"], [13, queryBodyTs, "bytes"], [14, querySm3.subarray(0, 6), "bytes"],
    [15, nested, "message"], [16, "AXYQOS6n2m60x1fVZHIrH3iol"], [17, khronos, "sint"],
    [19, queryHash, "bytes"], [20, "none"], [21, 312, "sint"], [23, env, "message"], [24, MEDUSA_ENV_JSON],
  ])
  const random = rand32()
  const { hash, seed } = keyHash(MEDUSA_SIGN_KEY, random)
  const mixed = xmxor(message, hash)
  const transformed = concat([hexToBytes("4001000000000000"), mixed]).reverse()
  for (let i = 0; i < transformed.length; i++) transformed[i] ^= seed[(~i) & 3]
  const check = ((querySm3[0] & 63) << 14) | 0x18000001 | ((queryBodyTs[0] & 63) << 8)
  const xmRand = rand32()
  const packed = concat([
    new Uint8Array([0x35]), le32(xmRand), le32(check), transformed,
    new Uint8Array([random >> 16, random >> 24]),
  ])
  const encrypted = new AesV3(MEDUSA_AES_KEY, khronos).encrypt(packed, MEDUSA_AES_IV)
  const prefix = new Uint8Array(20)
  for (let i = 0; i < 20; i += 4) wr32le(prefix, i, u32(rd32le(MEDUSA_VERSION, i) ^ khronos))
  return base64Of(concat([
    prefix, new Uint8Array([random & 255, (random >> 8) & 255, 0, 1]), encrypted,
  ]))
}

// ---------------------------------------------------------------- helios

function buildHelios(khronos: number): string {
  const random = rand32()
  const digest = md5(concat([le32(random), utf8("8662")]))
  const ascii = asciiBytes(hexOf(digest))
  const words: bigint[] = []
  for (let i = 0; i < 4; i++) words.push(rdU64le(ascii, i * 8))
  const table: bigint[] = [words[0]]
  let b0 = words[0]
  let b8 = words[1]
  words.splice(0, 2)
  for (let i = 0; i < 34; i++) {
    let x8 = BigInt.asUintN(64, ror64(b8, 8) + b0)
    x8 = BigInt.asUintN(64, x8 ^ BigInt(i))
    words.push(x8)
    x8 = BigInt.asUintN(64, x8 ^ ror64(b0, 61))
    table.push(x8)
    b0 = x8
    b8 = words.shift() as bigint
  }
  const text = utf8(`${khronos}-1588093228-8662`)
  const size = Math.ceil((text.length + 1) / 16) * 16
  const pad = new Uint8Array(size).fill(16 - (text.length % 16))
  pad.set(text, 0)
  const outputs: Uint8Array[] = [le32(random)]
  for (let at = 0; at < pad.length; at += 16) {
    let a = rdU64le(pad, at)
    let b = rdU64le(pad, at + 8)
    for (let i = 0; i < 34; i++) {
      b = BigInt.asUintN(64, table[i] ^ BigInt.asUintN(64, a + ror64(b, 8)))
      a = BigInt.asUintN(64, b ^ ror64(a, 61))
    }
    const block = new Uint8Array(16)
    wrU64le(block, 0, a)
    wrU64le(block, 8, b)
    outputs.push(block)
  }
  return base64Of(concat(outputs))
}

// ---------------------------------------------------------------- 强版 x-gorgon

function reverseBits(value: number): number {
  let result = 0
  for (let i = 0; i < 8; i++) result = (result << 1) | ((value >> i) & 1)
  return result
}

/** ⚠️ 这不是教科书 RC4：KSA 只做 `s[i] = s[j]`（不交换），照抄即可。 */
function rc4Gorgon(data: number[], key: number[]): number[] {
  const s: number[] = []
  for (let i = 0; i < 256; i++) s.push(i)
  let j = 0
  for (let i = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255
    s[i] = s[j]
  }
  let i = 0
  j = 0
  const out: number[] = []
  for (const value of data) {
    i += 1
    const x = s[i]
    j += x
    const y = s[j & 255]
    s[i] = y
    out.push(value ^ s[(y + y) & 255])
  }
  return out
}

function strongGorgon(query: string, body: Uint8Array | null, timestamp: number, random: number): string {
  const input = concat([
    md5(utf8(query)).subarray(0, 4),
    body ? md5(body).subarray(0, 4) : new Uint8Array(4),
    new Uint8Array(4),
    le32(67503104),
    be32(timestamp),
  ])
  const key = [0x4a, 0x40, 0x16, (random >> 8) & 255, 0x47, 0x6c, 0x01, random & 255]
  const out = rc4Gorgon(Array.from(input), key)
  for (let i = 0; i < out.length; i++) {
    const mixed = ((out[i] >> 4) | (out[i] << 4)) & 255
    const next = i + 1 < out.length ? out[i + 1] : out[0]
    out[i] = (~(reverseBits((next ^ mixed) & 255) ^ 20)) & 255
  }
  return hexOf(concat([
    hexToBytes("8404"),
    new Uint8Array([random & 255, (random >> 8) & 255, 0x40, 0x01]),
    new Uint8Array(out),
  ]))
}

// ---------------------------------------------------------------- 对外接口

export type StrongIdentity = { deviceId: string; versionName: string }

/** 生成播放接口需要的全套强签名头。`url` 必须与实际请求地址**逐字节一致**。 */
export function strongHeaders(url: string, body: Uint8Array, khronos: number, ticket: number, identity: StrongIdentity): Record<string, string> {
  const query = url.includes("?") ? url.slice(url.indexOf("?") + 1) : ""
  const random = Math.floor(Math.random() * 65536)
  return {
    "x-ss-req-ticket": String(ticket),
    "x-tt-request-tag": "t=0;n=0",
    "sdk-version": "2",
    "passport-sdk-version": "50561",
    "x-xs-from-web": "0",
    "x-vc-bdturing-sdk-version": "3.7.2.cn",
    "x-ss-stub": hexOf(md5(body)).toUpperCase(),
    "x-gorgon": strongGorgon(query, body, khronos, random),
    "x-khronos": String(khronos),
    "x-ladon": base64Of(be32(khronos)),
    "x-argus": base64Of(le32(khronos)),
    "x-helios": buildHelios(khronos),
    "x-medusa": buildMedusa(url, body, khronos, identity.deviceId, identity.versionName),
    "x-tt-dt": "",
  }
}
