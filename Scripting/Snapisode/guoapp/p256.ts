import * as crypto from "node:crypto"

// NIST P-256 curve parameters
const P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn
const A = P - 3n
const B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n
const GX = 0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n
const GY = 0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n

interface JacobianPoint {
  x: bigint
  y: bigint
  z: bigint
}

function mod(a: bigint, m = P): bigint {
  const r = a % m
  return r >= 0n ? r : r + m
}

function modInv(a: bigint, m = P): bigint {
  let t = 0n
  let newT = 1n
  let r = m
  let newR = mod(a, m)
  while (newR !== 0n) {
    const q = r / newR
    ;[t, newT] = [newT, t - q * newT]
    ;[r, newR] = [newR, r - q * newR]
  }
  if (r > 1n) throw new Error("模逆元不存在")
  return t < 0n ? t + m : t
}

function pointDouble(p: JacobianPoint): JacobianPoint {
  if (p.z === 0n || p.y === 0n) return { x: 0n, y: 1n, z: 0n }
  const xx = mod(p.x * p.x)
  const yy = mod(p.y * p.y)
  const yyyy = mod(yy * yy)
  const zz = mod(p.z * p.z)
  const s = mod(2n * (mod((p.x + yy) * (p.x + yy)) - xx - yyyy))
  const m = mod(3n * xx + A * mod(zz * zz))
  const x3 = mod(m * m - 2n * s)
  const y3 = mod(m * (s - x3) - 8n * yyyy)
  const z3 = mod(mod((p.y + p.z) * (p.y + p.z)) - yy - zz)
  return { x: x3, y: y3, z: z3 }
}

function pointAdd(p: JacobianPoint, q: JacobianPoint): JacobianPoint {
  if (p.z === 0n) return q
  if (q.z === 0n) return p
  const z1z1 = mod(p.z * p.z)
  const z2z2 = mod(q.z * q.z)
  const u1 = mod(p.x * z2z2)
  const u2 = mod(q.x * z1z1)
  const s1 = mod(p.y * q.z * z2z2)
  const s2 = mod(q.y * p.z * z1z1)
  if (u1 === u2) {
    if (s1 !== s2) return { x: 0n, y: 1n, z: 0n }
    return pointDouble(p)
  }
  const h = mod(u2 - u1)
  const i = mod(4n * h * h)
  const j = mod(h * i)
  const r = mod(2n * (s2 - s1))
  const v = mod(u1 * i)
  const x3 = mod(r * r - j - 2n * v)
  const y3 = mod(r * (v - x3) - 2n * s1 * j)
  const z3 = mod((mod((p.z + q.z) * (p.z + q.z)) - z1z1 - z2z2) * h)
  return { x: x3, y: y3, z: z3 }
}

function scalarMult(k: bigint, pt: JacobianPoint): { x: bigint; y: bigint } {
  let acc: JacobianPoint = { x: 0n, y: 1n, z: 0n }
  let addend: JacobianPoint = pt
  let s = k
  while (s > 0n) {
    if (s & 1n) acc = pointAdd(acc, addend)
    addend = pointDouble(addend)
    s >>= 1n
  }
  if (acc.z === 0n) throw new Error("ECDH 计算得到无穷远点")
  const zInv = modInv(acc.z)
  const zInv2 = mod(zInv * zInv)
  const zInv3 = mod(zInv2 * zInv)
  return { x: mod(acc.x * zInv2), y: mod(acc.y * zInv3) }
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  let v = 0n
  for (let i = 0; i < bytes.length; i++) {
    v = (v << 8n) | BigInt(bytes[i])
  }
  return v
}

function bigIntToBytes32(v: bigint): Uint8Array {
  const out = new Uint8Array(32)
  let x = v
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(x & 0xffn)
    x >>= 8n
  }
  return out
}

function isOnCurve(x: bigint, y: bigint): boolean {
  if (x <= 0n || x >= P || y <= 0n || y >= P) return false
  const lhs = mod(y * y)
  const rhs = mod(mod(mod(x * x) * x) + A * x + B)
  return lhs === rhs
}

export function ecdhP256KeyPair(): { privateKey: Uint8Array; publicKey: Uint8Array } {
  for (;;) {
    const privBytes = new Uint8Array(crypto.randomBytes(32))
    const d = bytesToBigInt(privBytes)
    if (d > 0n && d < N) {
      const pub = scalarMult(d, { x: GX, y: GY, z: 1n })
      const publicKey = new Uint8Array(65)
      publicKey[0] = 0x04
      publicKey.set(bigIntToBytes32(pub.x), 1)
      publicKey.set(bigIntToBytes32(pub.y), 33)
      return { privateKey: privBytes, publicKey }
    }
  }
}

export function ecdhP256(privateKeyBytes: Uint8Array, publicKeyBytes: Uint8Array): Uint8Array {
  if (privateKeyBytes.length !== 32) {
    throw new Error("ECDH P-256 私钥长度必须为 32 字节")
  }
  if (publicKeyBytes.length !== 65 || publicKeyBytes[0] !== 0x04) {
    throw new Error("ECDH P-256 公钥格式无效（仅支持 65 字节未压缩格式）")
  }
  const d = bytesToBigInt(privateKeyBytes)
  if (d <= 0n || d >= N) {
    throw new Error("ECDH P-256 私钥超出范围")
  }
  const qx = bytesToBigInt(publicKeyBytes.subarray(1, 33))
  const qy = bytesToBigInt(publicKeyBytes.subarray(33, 65))
  if (!isOnCurve(qx, qy)) {
    throw new Error("ECDH P-256 公钥不在曲线上")
  }
  const shared = scalarMult(d, { x: qx, y: qy, z: 1n })
  return bigIntToBytes32(shared.x)
}
