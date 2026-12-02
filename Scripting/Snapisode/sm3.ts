/** SM3（国密摘要），用于红果 x-argus。 */
function rotl(x: number, n: number): number {
  n &= 31
  return ((x << n) | (x >>> (32 - n))) >>> 0
}

function p0(x: number): number { return (x ^ rotl(x, 9) ^ rotl(x, 17)) >>> 0 }
function p1(x: number): number { return (x ^ rotl(x, 15) ^ rotl(x, 23)) >>> 0 }

const IV = [0x7380166f, 0x4914b2b9, 0x172442d7, 0xda8a0600, 0xa96f30bc, 0x163138aa, 0xe38dee4d, 0xb0fb0e4e]

export function sm3(input: Uint8Array): Uint8Array {
  const length = input.length
  const bitLength = length * 8
  const padded = new Uint8Array(Math.ceil((length + 9) / 64) * 64)
  padded.set(input)
  padded[length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(padded.length - 8, Math.floor(bitLength / 0x100000000), false)
  view.setUint32(padded.length - 4, bitLength >>> 0, false)

  const state = IV.slice()
  const w = new Uint32Array(68)
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false)
    for (let i = 16; i < 68; i++) {
      const v = w[i - 16] ^ w[i - 9] ^ rotl(w[i - 3], 15)
      w[i] = (v ^ rotl(v, 15) ^ rotl(v, 23) ^ rotl(w[i - 13], 7) ^ w[i - 6]) >>> 0
    }
    let [a, b, c, d, e, f, g, h] = state
    for (let j = 0; j < 64; j++) {
      const t = j < 16 ? 0x79cc4519 : 0x7a879d8a
      const ff = j < 16 ? (a ^ b ^ c) : ((a & b) | (a & c) | (b & c))
      const gg = j < 16 ? (e ^ f ^ g) : ((e & f) | (~e & g))
      const ss1 = rotl((rotl(a, 12) + e + rotl(t, j)) >>> 0, 7)
      const tt1 = (ff + d + (ss1 ^ rotl(a, 12)) + (w[j] ^ w[j + 4])) >>> 0
      const tt2 = (gg + h + ss1 + w[j]) >>> 0
      d = c
      c = rotl(b, 9)
      b = a
      a = tt1
      h = g
      g = rotl(f, 19)
      f = e
      e = p0(tt2)
    }
    state[0] = (state[0] ^ a) >>> 0
    state[1] = (state[1] ^ b) >>> 0
    state[2] = (state[2] ^ c) >>> 0
    state[3] = (state[3] ^ d) >>> 0
    state[4] = (state[4] ^ e) >>> 0
    state[5] = (state[5] ^ f) >>> 0
    state[6] = (state[6] ^ g) >>> 0
    state[7] = (state[7] ^ h) >>> 0
  }

  const out = new Uint8Array(32)
  const outView = new DataView(out.buffer)
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, state[i], false)
  return out
}
