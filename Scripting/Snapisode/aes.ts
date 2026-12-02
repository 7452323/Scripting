// AES-128 加密（ECB 原语），用于生成 CENC-AES-CTR 的密钥流。
// 纯 TS 实现：T 表 + DataView，比 crypto-js 快一个数量级。

const SBOX = new Uint8Array([
  0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
  0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
  0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
  0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
  0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
  0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
  0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
  0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
  0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
  0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
  0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
  0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
  0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
  0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
  0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
  0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
])

const RCON = new Uint8Array([0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36])

let Te0: Uint32Array | null = null
let Te1: Uint32Array | null = null
let Te2: Uint32Array | null = null
let Te3: Uint32Array | null = null

function xtime(a: number): number { return ((a << 1) ^ ((a & 0x80) ? 0x1b : 0)) & 0xff }

function ensureTables(): void {
  if (Te0) return
  const t0 = new Uint32Array(256), t1 = new Uint32Array(256), t2 = new Uint32Array(256), t3 = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    const s = SBOX[i]
    const s2 = xtime(s)
    const s3 = (s2 ^ s) & 0xff
    const w = (((s2 << 24) | (s << 16) | (s << 8) | s3) >>> 0)
    t0[i] = w
    t1[i] = ((w >>> 8) | (w << 24)) >>> 0
    t2[i] = ((w >>> 16) | (w << 16)) >>> 0
    t3[i] = ((w >>> 24) | (w << 8)) >>> 0
  }
  Te0 = t0; Te1 = t1; Te2 = t2; Te3 = t3
}

export class Aes128 {
  readonly rk: Uint32Array
  constructor(key: Uint8Array) {
    ensureTables()
    if (key.length !== 16) throw new Error("AES-128 需要 16 字节密钥")
    this.rk = expandKey(key)
  }

  /** 原地加密，长度必须是 16 的倍数。 */
  encryptInPlace(buffer: Uint8Array): void {
    const a = Te0!, b = Te1!, c = Te2!, d = Te3!
    const rk = this.rk
    const blocks = buffer.length >>> 4
    const dv = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
    for (let n = 0; n < blocks; n++) {
      const o = n << 4
      let s0 = (dv.getUint32(o, false) ^ rk[0]) >>> 0
      let s1 = (dv.getUint32(o + 4, false) ^ rk[1]) >>> 0
      let s2 = (dv.getUint32(o + 8, false) ^ rk[2]) >>> 0
      let s3 = (dv.getUint32(o + 12, false) ^ rk[3]) >>> 0
      let t0 = 0, t1 = 0, t2 = 0, t3 = 0
      for (let r = 1; r < 10; r++) {
        const k = r << 2
        t0 = (a[s0 >>> 24] ^ b[(s1 >>> 16) & 0xff] ^ c[(s2 >>> 8) & 0xff] ^ d[s3 & 0xff] ^ rk[k]) >>> 0
        t1 = (a[s1 >>> 24] ^ b[(s2 >>> 16) & 0xff] ^ c[(s3 >>> 8) & 0xff] ^ d[s0 & 0xff] ^ rk[k + 1]) >>> 0
        t2 = (a[s2 >>> 24] ^ b[(s3 >>> 16) & 0xff] ^ c[(s0 >>> 8) & 0xff] ^ d[s1 & 0xff] ^ rk[k + 2]) >>> 0
        t3 = (a[s3 >>> 24] ^ b[(s0 >>> 16) & 0xff] ^ c[(s1 >>> 8) & 0xff] ^ d[s2 & 0xff] ^ rk[k + 3]) >>> 0
        s0 = t0; s1 = t1; s2 = t2; s3 = t3
      }
      dv.setUint32(o, ((SBOX[s0 >>> 24] << 24) | (SBOX[(s1 >>> 16) & 0xff] << 16) | (SBOX[(s2 >>> 8) & 0xff] << 8) | SBOX[s3 & 0xff]) ^ rk[40], false)
      dv.setUint32(o + 4, ((SBOX[s1 >>> 24] << 24) | (SBOX[(s2 >>> 16) & 0xff] << 16) | (SBOX[(s3 >>> 8) & 0xff] << 8) | SBOX[s0 & 0xff]) ^ rk[41], false)
      dv.setUint32(o + 8, ((SBOX[s2 >>> 24] << 24) | (SBOX[(s3 >>> 16) & 0xff] << 16) | (SBOX[(s0 >>> 8) & 0xff] << 8) | SBOX[s1 & 0xff]) ^ rk[42], false)
      dv.setUint32(o + 12, ((SBOX[s3 >>> 24] << 24) | (SBOX[(s0 >>> 16) & 0xff] << 16) | (SBOX[(s1 >>> 8) & 0xff] << 8) | SBOX[s2 & 0xff]) ^ rk[43], false)
    }
  }
}

function expandKey(key: Uint8Array): Uint32Array {
  const w = new Uint8Array(176)
  w.set(key.subarray(0, 16))
  for (let i = 16; i < 176; i += 4) {
    let a = w[i - 4], b = w[i - 3], c = w[i - 2], d = w[i - 1]
    if (i % 16 === 0) {
      const t = a
      a = SBOX[b] ^ RCON[i / 16 - 1]
      b = SBOX[c]; c = SBOX[d]; d = SBOX[t]
    }
    w[i] = w[i - 16] ^ a
    w[i + 1] = w[i - 15] ^ b
    w[i + 2] = w[i - 14] ^ c
    w[i + 3] = w[i - 13] ^ d
  }
  const dv = new DataView(w.buffer)
  const rk = new Uint32Array(44)
  for (let i = 0; i < 44; i++) rk[i] = dv.getUint32(i * 4, false)
  return rk
}

/**
 * AES-128/192/256 通用 CBC（黄豆用的是 **AES-256**：key = 完整 32 字节 HMAC-SHA256）。
 * 字节实现，只用于很小的 JSON 载荷，不追求速度。
 */
function scheduleKey(key: Uint8Array): { words: Uint8Array; rounds: number } {
  const nk = key.length / 4
  if (![4, 6, 8].includes(nk)) throw new Error("AES 密钥长度必须是 16/24/32 字节")
  const rounds = nk + 6
  const total = 4 * (rounds + 1)
  const w = new Uint8Array(total * 4)
  w.set(key)
  for (let i = nk; i < total; i++) {
    let t0 = w[(i - 1) * 4], t1 = w[(i - 1) * 4 + 1], t2 = w[(i - 1) * 4 + 2], t3 = w[(i - 1) * 4 + 3]
    if (i % nk === 0) {
      const tmp = t0
      t0 = SBOX[t1] ^ RCON[i / nk - 1]
      t1 = SBOX[t2]; t2 = SBOX[t3]; t3 = SBOX[tmp]
    } else if (nk > 6 && i % nk === 4) {
      t0 = SBOX[t0]; t1 = SBOX[t1]; t2 = SBOX[t2]; t3 = SBOX[t3]
    }
    w[i * 4] = w[(i - nk) * 4] ^ t0
    w[i * 4 + 1] = w[(i - nk) * 4 + 1] ^ t1
    w[i * 4 + 2] = w[(i - nk) * 4 + 2] ^ t2
    w[i * 4 + 3] = w[(i - nk) * 4 + 3] ^ t3
  }
  return { words: w, rounds }
}

function addRoundKey(state: Uint8Array, words: Uint8Array, round: number): void {
  const base = round * 16
  for (let at = 0; at < 16; at++) state[at] ^= words[base + at]
}

function subBytes(state: Uint8Array): void { for (let at = 0; at < 16; at++) state[at] = SBOX[state[at]] }
function invSubBytes(state: Uint8Array): void { for (let at = 0; at < 16; at++) state[at] = INV_SBOX[state[at]] }

function shiftRows(state: Uint8Array): void {
  const t = state.slice()
  for (let row = 1; row < 4; row++) {
    for (let col = 0; col < 4; col++) state[row + 4 * col] = t[row + 4 * ((col + row) & 3)]
  }
}

function invShiftRows(state: Uint8Array): void {
  // ⚠️ 先把原状态拷进暂存区再写回（只写 row 1..3，不拷的话 row 0 会是上一块的残留）
  INV_SHIFT_SCRATCH.set(state)
  for (let row = 1; row < 4; row++) {
    for (let col = 0; col < 4; col++) state[row + 4 * ((col + row) & 3)] = INV_SHIFT_SCRATCH[row + 4 * col]
  }
}
const INV_SHIFT_SCRATCH = new Uint8Array(16)

/** 四个乘法表：逆列混淆每字节要 4 次乘法，预算好之后就是纯查表（解密大文件的关键）。 */
let MUL_TABLES: { m9: Uint8Array; m11: Uint8Array; m13: Uint8Array; m14: Uint8Array } | null = null
function mulTables() {
  if (MUL_TABLES) return MUL_TABLES
  const m9 = new Uint8Array(256), m11 = new Uint8Array(256), m13 = new Uint8Array(256), m14 = new Uint8Array(256)
  for (let i = 0; i < 256; i++) {
    m9[i] = mul(i, 9)
    m11[i] = mul(i, 11)
    m13[i] = mul(i, 13)
    m14[i] = mul(i, 14)
  }
  MUL_TABLES = { m9, m11, m13, m14 }
  return MUL_TABLES
}

function mixColumns(state: Uint8Array): void {
  for (let col = 0; col < 4; col++) {
    const a0 = state[4 * col], a1 = state[4 * col + 1], a2 = state[4 * col + 2], a3 = state[4 * col + 3]
    state[4 * col] = mul(a0, 2) ^ mul(a1, 3) ^ a2 ^ a3
    state[4 * col + 1] = a0 ^ mul(a1, 2) ^ mul(a2, 3) ^ a3
    state[4 * col + 2] = a0 ^ a1 ^ mul(a2, 2) ^ mul(a3, 3)
    state[4 * col + 3] = mul(a0, 3) ^ a1 ^ a2 ^ mul(a3, 2)
  }
}

function invMixColumns(state: Uint8Array): void {
  const { m9, m11, m13, m14 } = mulTables()
  for (let col = 0; col < 4; col++) {
    const a0 = state[4 * col], a1 = state[4 * col + 1], a2 = state[4 * col + 2], a3 = state[4 * col + 3]
    state[4 * col] = m14[a0] ^ m11[a1] ^ m13[a2] ^ m9[a3]
    state[4 * col + 1] = m9[a0] ^ m14[a1] ^ m11[a2] ^ m13[a3]
    state[4 * col + 2] = m13[a0] ^ m9[a1] ^ m14[a2] ^ m11[a3]
    state[4 * col + 3] = m11[a0] ^ m13[a1] ^ m9[a2] ^ m14[a3]
  }
}

function encryptBlockGeneric(words: Uint8Array, rounds: number, input: Uint8Array): Uint8Array {
  const state = input.slice(0, 16)
  addRoundKey(state, words, 0)
  for (let round = 1; round < rounds; round++) {
    subBytes(state); shiftRows(state); mixColumns(state); addRoundKey(state, words, round)
  }
  subBytes(state); shiftRows(state); addRoundKey(state, words, rounds)
  return state
}

function decryptBlockGeneric(words: Uint8Array, rounds: number, input: Uint8Array): Uint8Array {
  const state = input.slice(0, 16)
  addRoundKey(state, words, rounds)
  for (let round = rounds - 1; round >= 1; round--) {
    invShiftRows(state); invSubBytes(state); addRoundKey(state, words, round); invMixColumns(state)
  }
  invShiftRows(state); invSubBytes(state); addRoundKey(state, words, 0)
  return state
}

/** 通用 CBC 加密（key 16/24/32 字节）。 */
export function aesCbcEncrypt(key: Uint8Array, iv: Uint8Array, plain: Uint8Array): Uint8Array {
  const { words, rounds } = scheduleKey(key)
  const pad = 16 - (plain.length % 16)
  const data = new Uint8Array(plain.length + pad)
  data.set(plain, 0)
  for (let at = plain.length; at < data.length; at++) data[at] = pad
  const out = new Uint8Array(data.length)
  let previous = iv.slice(0, 16)
  for (let offset = 0; offset < data.length; offset += 16) {
    const block = data.slice(offset, offset + 16)
    for (let at = 0; at < 16; at++) block[at] ^= previous[at]
    const cipher = encryptBlockGeneric(words, rounds, block)
    out.set(cipher, offset)
    previous = Uint8Array.from(cipher)
  }
  return out
}

/** 通用 CBC 解密（key 16/24/32 字节）。 */
export function aesCbcDecrypt(key: Uint8Array, iv: Uint8Array, cipher: Uint8Array): Uint8Array {
  const { words, rounds } = scheduleKey(key)
  if (cipher.length % 16 !== 0) throw new Error("密文长度不是 16 的倍数")
  const out = new Uint8Array(cipher.length)
  let previous = iv.slice(0, 16)
  for (let offset = 0; offset < cipher.length; offset += 16) {
    const block = cipher.slice(offset, offset + 16)
    const plain = decryptBlockGeneric(words, rounds, block)
    for (let at = 0; at < 16; at++) out[offset + at] = plain[at] ^ previous[at]
    previous = Uint8Array.from(block)
  }
  return out
}

/** AES-128-CBC 加密（黄豆站源的请求体要用）。 */export function aes128CbcEncrypt(key: Uint8Array, iv: Uint8Array, plain: Uint8Array): Uint8Array {
  if (key.length !== 16) throw new Error("AES-128 需要 16 字节密钥")
  if (iv.length !== 16) throw new Error("CBC 需要 16 字节 IV")
  const pad = 16 - (plain.length % 16)
  const data = new Uint8Array(plain.length + pad)
  data.set(plain, 0)
  for (let at = plain.length; at < data.length; at++) data[at] = pad
  const aes = new Aes128(key)
  aes.encryptInPlace(data)
  let previous = iv
  for (let offset = 0; offset < data.length; offset += 16) {
    for (let at = 0; at < 16; at++) data[offset + at] ^= previous[at]
    previous = data.slice(offset, offset + 16)
  }
  return data
}

/** AES-128-CBC 解密（只用于解备用播放接口的 v2. 响应，数据量很小，用逐字节实现即可）。 */
export function aes128CbcDecrypt(key: Uint8Array, iv: Uint8Array, cipher: Uint8Array): Uint8Array {
  if (key.length !== 16) throw new Error("AES-128 需要 16 字节密钥")
  if (iv.length !== 16) throw new Error("CBC 需要 16 字节 IV")
  if (cipher.length % 16 !== 0) throw new Error("密文长度不是 16 的倍数")
  const rk = expandKey(key)
  const out = new Uint8Array(cipher.length)
  let previous = iv
  for (let offset = 0; offset < cipher.length; offset += 16) {
    const block = cipher.subarray(offset, offset + 16)
    const plain = decryptBlock(rk, block)
    for (let at = 0; at < 16; at++) out[offset + at] = plain[at] ^ previous[at]
    previous = block
  }
  return out
}

const INV_SBOX = (() => {
  const table = new Uint8Array(256)
  for (let i = 0; i < 256; i++) table[SBOX[i]] = i
  return table
})()

function mul(a: number, b: number): number {
  let result = 0
  let x = a & 0xff
  let y = b & 0xff
  for (let i = 0; i < 8; i++) {
    if (y & 1) result ^= x
    const high = x & 0x80
    x = (x << 1) & 0xff
    if (high) x ^= 0x1b
    y >>>= 1
  }
  return result & 0xff
}

function decryptBlock(rk: Uint32Array, input: Uint8Array): Uint8Array {
  const s = new Uint8Array(16)
  // 初始 AddRoundKey(10)
  for (let at = 0; at < 16; at++) s[at] = input[at] ^ ((rk[40 + (at >> 2)] >>> (24 - (at & 3) * 8)) & 0xff)
  for (let round = 9; round >= 1; round--) {
    // InvShiftRows
    const t = s.slice()
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 4; col++) s[row + 4 * ((col + row) & 3)] = t[row + 4 * col]
    }
    // InvSubBytes
    for (let at = 0; at < 16; at++) s[at] = INV_SBOX[s[at]]
    // AddRoundKey
    for (let at = 0; at < 16; at++) s[at] ^= (rk[round * 4 + (at >> 2)] >>> (24 - (at & 3) * 8)) & 0xff
    // InvMixColumns
    for (let col = 0; col < 4; col++) {
      const a0 = s[4 * col], a1 = s[4 * col + 1], a2 = s[4 * col + 2], a3 = s[4 * col + 3]
      s[4 * col] = mul(a0, 14) ^ mul(a1, 11) ^ mul(a2, 13) ^ mul(a3, 9)
      s[4 * col + 1] = mul(a0, 9) ^ mul(a1, 14) ^ mul(a2, 11) ^ mul(a3, 13)
      s[4 * col + 2] = mul(a0, 13) ^ mul(a1, 9) ^ mul(a2, 14) ^ mul(a3, 11)
      s[4 * col + 3] = mul(a0, 11) ^ mul(a1, 13) ^ mul(a2, 9) ^ mul(a3, 14)
    }
  }
  // 最后一轮：InvShiftRows + InvSubBytes + AddRoundKey(0)
  const t = s.slice()
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) s[row + 4 * ((col + row) & 3)] = t[row + 4 * col]
  }
  for (let at = 0; at < 16; at++) s[at] = INV_SBOX[s[at]] ^ ((rk[at >> 2] >>> (24 - (at & 3) * 8)) & 0xff)
  return s
}

/**
 * CENC-AES-CTR：counter block = 8 字节 IV || 64 位大端块序号（从 startBlock 起）。
 * 把 `data`（密文）原地异或成明文；`skip` 表示从该 sample 内第 skip 字节开始。
 */
export function aesCtrXor(aes: Aes128, iv: Uint8Array, data: Uint8Array, skip: number, startBlock: number): void {
  const len = data.length
  if (len === 0) return
  if (iv.length !== 8 && iv.length !== 16) throw new Error(`不支持的 IV 长度：${iv.length}`)
  const firstBlock = startBlock + (skip >>> 4)
  const blocks = ((skip & 15) + len + 15) >>> 4
  const ks = new Uint8Array(blocks << 4)
  const dv = new DataView(ks.buffer)
  for (let i = 0; i < blocks; i++) {
    const o = i << 4
    const block = firstBlock + i
    ks.set(iv, o)
    if (iv.length === 8) {
      // 8 字节 IV：计数器是块内低 64 位（ISO 23001-7 'cenc' 默认）
      dv.setUint32(o + 8, Math.floor(block / 4294967296), false)
      dv.setUint32(o + 12, block >>> 0, false)
    } else {
      // 16 字节 IV：计数器是整个 128 位块，按大端递增
      addCounter128(ks, o, block)
    }
  }
  aes.encryptInPlace(ks)
  const pad = skip & 15
  for (let i = 0; i < len; i++) data[i] ^= ks[pad + i]
}

/** 把块号加到 16 字节大端计数器上（从最低位向高位传播进位）。 */
function addCounter128(ks: Uint8Array, offset: number, block: number): void {
  let value = block
  for (let i = offset + 15; i >= offset; i--) {
    const add = value % 256
    value = Math.floor(value / 256)
    const sum = ks[i] + add
    ks[i] = sum & 0xff
    value += sum >> 8
    if (value === 0) break
  }
}
