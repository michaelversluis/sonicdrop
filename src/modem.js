/**
 * SONICDROP DSP Engine — Zero-Dependency Acoustic Air-Gap Modem
 *
 * Architecture:
 *  - Sub-octave orthogonal MFSK (f_max < 2 * f_min -> zero 2nd-harmonic collision)
 *  - Tone spacing divides gcd(44100, 48000) = 300 Hz -> exact integer DFT orthogonality
 *    on every 44.1 kHz and 48 kHz audio interface
 *  - 6-symbol alternating sync preamble with sliding cross-correlation peak lock (+/-2ms)
 *  - Systematic Reed-Solomon over GF(256) (poly 0x11D): RS(8,4) header + RS(k+8,k) body
 *    repairs up to 4 completely destroyed bytes per 24-byte block
 *  - CRC-8 header guard + CRC-16-CCITT end-to-end payload verification
 *  - Pure JS PCM-16 WAV exporter + realistic acoustic room channel simulator
 */

export const SONICDROP_VERSION = 1;

export const PROFILES = {
  SONIC: {
    id: 'SONIC',
    name: 'SONIC',
    tagline: 'Audible Sci-Fi Dual-Tone · Fast & Room-Proof',
    freqRangeLabel: '2.04 – 4.02 kHz',
    df: 60,                 // Hz (divides 44100 & 48000)
    sync0: 2040,            // 34 * 60
    lowBase: 2100,          // 16 tones: 2100..3000 Hz
    highBase: 3060,         // 16 tones: 3060..3960 Hz
    sync1: 4020,            // 67 * 60 (< 2 * 2040 = 4080!)
    dualTone: true,         // 1 full byte (2 nibbles) per symbol
    symbolMs: 48,           // ~20.8 raw bytes/sec
    winCycles: 2,           // 2 / 60 = 33.33ms orthogonal window (7.3ms guard each side)
    rampMs: 5,              // raised-cosine edge taper
    preamblePattern: [1, 1, 1, -1, -1, 1, -1], // Barker-7 (max sidelobe <= 1/7!)
    refFreqs: [2580, 3480], // in-band quiet refs during preamble
  },
  STEALTH: {
    id: 'STEALTH',
    name: 'STEALTH',
    tagline: 'Near-Ultrasonic · Virtually Silent to Humans',
    freqRangeLabel: '16.05 – 18.53 kHz',
    df: 75,                 // Hz (divides 44100 & 48000)
    sync0: 16050,           // 214 * 75
    lowBase: 16125,         // 16 tones: 16125..17250 Hz
    highBase: 17325,        // 16 tones: 17325..18450 Hz
    sync1: 18525,           // 247 * 75
    dualTone: true,
    symbolMs: 42,           // ~23.8 raw bytes/sec
    winCycles: 2,           // 2 / 75 = 26.67ms orthogonal window (7.6ms guard each side)
    rampMs: 4.5,
    preamblePattern: [1, 1, 1, -1, -1, 1, -1],
    refFreqs: [16725, 17850],
  },
  CHORD: {
    id: 'CHORD',
    name: 'CHORD',
    tagline: 'Long-Range Single-Tone · Survives Loud Rooms',
    freqRangeLabel: '1.32 – 2.34 kHz',
    df: 60,
    sync0: 1320,            // 22 * 60
    lowBase: 1380,          // 16 tones: 1380..2280 Hz
    highBase: 1380,         // unused in single-tone mode
    sync1: 2340,            // 39 * 60 (< 2 * 1320 = 2640!)
    dualTone: false,        // 1 nibble per symbol (2 symbols = 1 byte)
    symbolMs: 48,           // ~10.4 raw bytes/sec
    winCycles: 2,           // 33.33ms window
    rampMs: 5,
    preamblePattern: [1, 1, 1, -1, -1, 1, -1],
    refFreqs: [1680, 1980],
  },
  HARMONY: {
    id: 'HARMONY',
    name: 'HARMONY',
    tagline: 'Musical Pentatonic Chime · Pleasant Office / Video Jingle',
    freqRangeLabel: '1.08 – 4.20 kHz (Pentatonic)',
    df: 60,                 // Every musical note quantized to exact multiple of 60 Hz!
    sync0: 1080,            // 18 * 60 (~C#6)
    // 16 lush Major-9th / Pentatonic notes quantized to exact 60 Hz orthogonal multiples (min gap >= 120 Hz!)
    customLowFreqs: [
      1200, 1320, 1440, 1560, 1740, 1980, 2100, 2340,
      2520, 2640, 2880, 3120, 3360, 3540, 3780, 3960,
    ],
    lowBase: 1200,
    highBase: 1200,
    sync1: 4200,            // 70 * 60 (~C8)
    dualTone: false,        // 1 musical note (1 nibble) per symbol -> gentle harp/marimba melody!
    musicalEnvelope: true,  // warm marimba decay contour
    symbolMs: 54,           // ~9.3 raw bytes/sec
    winCycles: 2,           // 33.33ms orthogonal window
    rampMs: 5,
    preamblePattern: [1, 1, 1, -1, -1, 1, -1],
    refFreqs: [1860, 3000], // exact quiet gaps between musical notes
  },
};

export const PAYLOAD_TYPES = {
  TEXT: 0,
  FILE: 1,
  PING: 2,
};

const MAX_WIRE_BODY = 10240; // Supports up to ~8 KB .env / WireGuard / SSH / SVG payloads!

const ROOM_WORDS_A = [
  'amber', 'arctic', 'cedar', 'cobalt', 'coral', 'crimson', 'delta', 'ember',
  'frost', 'granite', 'harbor', 'indigo', 'ivory', 'jade', 'lunar', 'maple',
  'neon', 'obsidian', 'olive', 'onyx', 'opal', 'prism', 'quartz', 'saffron',
  'silver', 'solar', 'sonic', 'timber', 'velvet', 'vermilion', 'zephyr', 'zinc',
];
const ROOM_WORDS_B = [
  'anchor', 'atlas', 'beacon', 'canyon', 'cipher', 'comet', 'compass', 'falcon',
  'fjord', 'glacier', 'horizon', 'keel', 'lantern', 'lynx', 'matrix', 'meteor',
  'nebula', 'orbit', 'osprey', 'peak', 'photon', 'pilot', 'pulse', 'quasar',
  'radar', 'ridge', 'rover', 'signal', 'spark', 'summit', 'vector', 'vortex',
];

export function generateRoomCode() {
  const c = typeof globalThis !== 'undefined' ? globalThis.crypto : null;
  const rnd = new Uint32Array(3);
  if (c && c.getRandomValues) {
    c.getRandomValues(rnd);
  } else {
    for (let i = 0; i < 3; i++) rnd[i] = Math.floor(Math.random() * 0xffffffff);
  }
  const w1 = ROOM_WORDS_A[rnd[0] % ROOM_WORDS_A.length];
  const w2 = ROOM_WORDS_B[rnd[1] % ROOM_WORDS_B.length];
  const num = 10 + (rnd[2] % 90);
  const w3 = ROOM_WORDS_A[(rnd[2] >> 8) % ROOM_WORDS_A.length];
  return `${w1}-${w2}-${num}-${w3}`;
}

const RS_BLOCK_DATA_MAX = 24;
const RS_BODY_PARITY = 8;   // repairs up to 4 completely destroyed bytes per block
const RS_HEADER_DATA = 4;
const RS_HEADER_PARITY = 4; // repairs up to 2 destroyed bytes in the 4-byte header

// ============================================================================
// GF(256) ARITHMETIC & REED-SOLOMON CODEC (Primitive Poly 0x11D)
// ============================================================================

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(function initGF256() {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function gfDiv(a, b) {
  if (b === 0) throw new Error('GF(256) division by zero');
  if (a === 0) return 0;
  return GF_EXP[(GF_LOG[a] + 255 - GF_LOG[b]) % 255];
}

function gfPolyMul(p, q) {
  const out = new Uint8Array(p.length + q.length - 1);
  for (let i = 0; i < p.length; i++) {
    if (p[i] === 0) continue;
    for (let j = 0; j < q.length; j++) {
      out[i + j] ^= gfMul(p[i], q[j]);
    }
  }
  return out;
}

const RS_GEN_CACHE = new Map();
function rsGeneratorPoly(nsym) {
  if (RS_GEN_CACHE.has(nsym)) return RS_GEN_CACHE.get(nsym);
  let g = new Uint8Array([1]);
  for (let i = 0; i < nsym; i++) {
    g = gfPolyMul(g, new Uint8Array([1, GF_EXP[i]]));
  }
  RS_GEN_CACHE.set(nsym, g);
  return g;
}

export function rsEncode(data, nsym) {
  const gen = rsGeneratorPoly(nsym);
  const out = new Uint8Array(data.length + nsym);
  out.set(data, 0);
  for (let i = 0; i < data.length; i++) {
    const coef = out[i];
    if (coef !== 0) {
      for (let j = 1; j < gen.length; j++) {
        out[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  out.set(data, 0);
  return out;
}

export function rsDecode(codeword, nsym) {
  const n = codeword.length;
  const k = n - nsym;
  if (k <= 0 || n > 255) return { ok: false, data: null, repaired: 0 };

  const msg = new Uint8Array(codeword);
  const synd = new Uint8Array(nsym);
  let hasError = false;
  for (let i = 0; i < nsym; i++) {
    let s = 0;
    const root = GF_EXP[i];
    for (let j = 0; j < n; j++) {
      s = gfMul(s, root) ^ msg[j];
    }
    synd[i] = s;
    if (s !== 0) hasError = true;
  }

  if (!hasError) {
    return { ok: true, data: msg.slice(0, k), repaired: 0 };
  }

  // Berlekamp-Massey for error locator polynomial Lambda(x)
  let C = new Uint8Array([1]);
  let B = new Uint8Array([1]);
  let L = 0;
  let m = 1;
  let b = 1;

  for (let step = 0; step < nsym; step++) {
    let d = synd[step];
    for (let i = 1; i <= L; i++) {
      d ^= gfMul(C[i], synd[step - i]);
    }
    if (d === 0) {
      m++;
    } else {
      const T = C.slice();
      const coef = gfDiv(d, b);
      const nextC = new Uint8Array(Math.max(C.length, B.length + m));
      nextC.set(C);
      for (let i = 0; i < B.length; i++) {
        nextC[i + m] ^= gfMul(coef, B[i]);
      }
      C = nextC;
      if (2 * L <= step) {
        L = step + 1 - L;
        B = T;
        b = d;
        m = 1;
      } else {
        m++;
      }
    }
  }

  if (L === 0 || L > (nsym >> 1)) {
    return { ok: false, data: msg.slice(0, k), repaired: 0 };
  }

  // Chien search: find indices pos where Lambda(X_j^-1) === 0
  const errPos = [];
  for (let pos = 0; pos < n; pos++) {
    const power = n - 1 - pos;
    const xInv = GF_EXP[(255 - power) % 255];
    let sum = C[0];
    let xPow = xInv;
    for (let i = 1; i < C.length; i++) {
      sum ^= gfMul(C[i], xPow);
      xPow = gfMul(xPow, xInv);
    }
    if (sum === 0) {
      errPos.push(pos);
    }
  }

  if (errPos.length !== L) {
    return { ok: false, data: msg.slice(0, k), repaired: 0 };
  }

  // Error evaluator Omega(x) = (S(x) * Lambda(x)) mod x^nsym
  const omega = new Uint8Array(nsym);
  for (let i = 0; i < nsym; i++) {
    let acc = 0;
    for (let j = 0; j < C.length && j <= i; j++) {
      acc ^= gfMul(C[j], synd[i - j]);
    }
    omega[i] = acc;
  }

  // Forney algorithm (fcr = 0 => e_j = X_j * Omega(X_j^-1) / Lambda'(X_j^-1))
  for (let idx = 0; idx < errPos.length; idx++) {
    const pos = errPos[idx];
    const power = n - 1 - pos;
    const Xj = GF_EXP[power % 255];
    const xInv = GF_EXP[(255 - power) % 255];

    let num = 0;
    let xPow = 1;
    for (let i = 0; i < nsym; i++) {
      num ^= gfMul(omega[i], xPow);
      xPow = gfMul(xPow, xInv);
    }

    // Formal derivative Lambda'(x) in GF(2^8): odd terms i=1,3,5... evaluate at x^(i-1)
    let den = 0;
    const xInvSq = gfMul(xInv, xInv);
    let xEvenPow = 1;
    for (let i = 1; i < C.length; i += 2) {
      den ^= gfMul(C[i], xEvenPow);
      xEvenPow = gfMul(xEvenPow, xInvSq);
    }

    if (den === 0) {
      return { ok: false, data: msg.slice(0, k), repaired: 0 };
    }

    const errMag = gfMul(Xj, gfDiv(num, den));
    msg[pos] ^= errMag;
  }

  // Re-verify all syndromes are strictly zero
  for (let i = 0; i < nsym; i++) {
    let s = 0;
    const root = GF_EXP[i];
    for (let j = 0; j < n; j++) {
      s = gfMul(s, root) ^ msg[j];
    }
    if (s !== 0) {
      return { ok: false, data: msg.slice(0, k), repaired: 0 };
    }
  }

  return { ok: true, data: msg.slice(0, k), repaired: errPos.length };
}

// ============================================================================
// CRC-8 & CRC-16-CCITT
// ============================================================================

export function crc8(bytes) {
  let crc = 0x00;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let b = 0; b < 8; b++) {
      crc = (crc & 0x80) ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
  }
  return crc;
}

export function crc16(bytes) {
  let crc = 0xffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i] << 8;
    for (let b = 0; b < 8; b++) {
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

// ============================================================================
// PACKET FRAMING (Text / Binary File + Optional Deflate + RS Blocks + CRC-16)
// ============================================================================

async function tryDeflateRaw(bytes) {
  if (typeof CompressionStream === 'undefined' || bytes.length < 36) return null;
  try {
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const chunks = [];
    const reader = cs.readable.getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    const total = chunks.reduce((s, c) => s + c.length, 0);
    if (total >= bytes.length - 4) return null; // only compress if genuinely smaller
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  } catch {
    return null;
  }
}

async function tryInflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream not available');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const chunks = [];
  const reader = ds.readable.getReader();
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

export function packFilePayload(filename, mime, fileBytes) {
  const te = new TextEncoder();
  const nameBytes = te.encode(filename.slice(0, 120));
  const mimeBytes = te.encode((mime || 'application/octet-stream').slice(0, 80));
  const out = new Uint8Array(2 + nameBytes.length + mimeBytes.length + fileBytes.length);
  out[0] = nameBytes.length;
  out[1] = mimeBytes.length;
  out.set(nameBytes, 2);
  out.set(mimeBytes, 2 + nameBytes.length);
  out.set(fileBytes, 2 + nameBytes.length + mimeBytes.length);
  return out;
}

export function unpackFilePayload(rawBytes) {
  if (rawBytes.length < 2) return null;
  const nameLen = rawBytes[0];
  const mimeLen = rawBytes[1];
  if (2 + nameLen + mimeLen > rawBytes.length) return null;
  const td = new TextDecoder();
  const filename = td.decode(rawBytes.slice(2, 2 + nameLen));
  const mime = td.decode(rawBytes.slice(2 + nameLen, 2 + nameLen + mimeLen));
  const data = rawBytes.slice(2 + nameLen + mimeLen);
  return { filename, mime, data };
}

// ============================================================================
// WEBCRYPTO AES-256-GCM + PBKDF2-SHA256 (100k iter, 128b salt, 96b IV, 128b tag)
// ============================================================================

const CRYPTO_SALT_LEN = 16;
const CRYPTO_IV_LEN = 12;
const CRYPTO_PBKDF2_ITERS = 100000;

function getSubtleCrypto() {
  const c = typeof globalThis !== 'undefined' ? globalThis.crypto : null;
  if (!c || !c.subtle) {
    throw new Error('AES-256-GCM requires WebCrypto (https:// or http://localhost)');
  }
  return { cryptoObj: c, subtle: c.subtle };
}

async function deriveAesKey(passphrase, salt, usage) {
  const { subtle } = getSubtleCrypto();
  const baseKey = await subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations: CRYPTO_PBKDF2_ITERS,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage]
  );
}

export async function encryptAesGcm(plaintextBytes, passphrase, aadByte) {
  const { cryptoObj, subtle } = getSubtleCrypto();
  const salt = cryptoObj.getRandomValues(new Uint8Array(CRYPTO_SALT_LEN));
  const iv = cryptoObj.getRandomValues(new Uint8Array(CRYPTO_IV_LEN));
  const key = await deriveAesKey(passphrase, salt, 'encrypt');
  const aad = new Uint8Array([aadByte & 0xff]);
  const cipherBuf = await subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
    key,
    plaintextBytes
  );
  const cipher = new Uint8Array(cipherBuf);
  const out = new Uint8Array(CRYPTO_SALT_LEN + CRYPTO_IV_LEN + cipher.length);
  out.set(salt, 0);
  out.set(iv, CRYPTO_SALT_LEN);
  out.set(cipher, CRYPTO_SALT_LEN + CRYPTO_IV_LEN);
  return out;
}

export async function decryptAesGcm(encryptedBytes, passphrase, aadByte) {
  if (!passphrase) throw new Error('Passphrase required');
  if (encryptedBytes.length < CRYPTO_SALT_LEN + CRYPTO_IV_LEN + 16) {
    throw new Error('Ciphertext truncated');
  }
  const { subtle } = getSubtleCrypto();
  const salt = encryptedBytes.subarray(0, CRYPTO_SALT_LEN);
  const iv = encryptedBytes.subarray(CRYPTO_SALT_LEN, CRYPTO_SALT_LEN + CRYPTO_IV_LEN);
  const cipher = encryptedBytes.subarray(CRYPTO_SALT_LEN + CRYPTO_IV_LEN);
  const key = await deriveAesKey(passphrase, salt, 'decrypt');
  const aad = new Uint8Array([aadByte & 0xff]);
  const plainBuf = await subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
    key,
    cipher
  );
  return new Uint8Array(plainBuf);
}

export async function unlockEncryptedPacket(pkt, passphrase) {
  if (!pkt || !pkt.encrypted || !pkt.ciphertext) {
    throw new Error('Packet is not encrypted');
  }
  let plain = await decryptAesGcm(pkt.ciphertext, passphrase, pkt.flagsByte);
  if (pkt.compressed) {
    plain = await tryInflateRaw(plain);
  }
  let text = null;
  let file = null;
  if (pkt.type === PAYLOAD_TYPES.FILE) {
    file = unpackFilePayload(plain);
  } else {
    text = new TextDecoder('utf-8', { fatal: false }).decode(plain);
  }
  return {
    ...pkt,
    locked: false,
    decrypted: true,
    text,
    file,
    bytes: plain,
  };
}

export async function buildFrame({ type = PAYLOAD_TYPES.TEXT, payloadBytes, compress = true, passphrase = '' }) {
  let body = payloadBytes instanceof Uint8Array ? payloadBytes : new Uint8Array(payloadBytes);
  let compressed = false;
  const encrypted = Boolean(passphrase && passphrase.length > 0);

  if (compress) {
    const deflated = await tryDeflateRaw(body);
    if (deflated) {
      body = deflated;
      compressed = true;
    }
  }

  // flags: bits 0-1 = payloadType, bit 2 = compressed, bit 3 = AES-256-GCM encrypted, bits 4-7 = version (1)
  const flags =
    (SONICDROP_VERSION << 4) |
    (encrypted ? 0x08 : 0x00) |
    (compressed ? 0x04 : 0x00) |
    (type & 0x03);

  if (encrypted) {
    body = await encryptAesGcm(body, passphrase, flags);
  }

  // Append CRC-16 of wire body (ciphertext if encrypted, else plaintext/deflate)
  const crcVal = crc16(body);
  const bodyWithCrc = new Uint8Array(body.length + 2);
  bodyWithCrc.set(body, 0);
  bodyWithCrc[body.length] = (crcVal >> 8) & 0xff;
  bodyWithCrc[body.length + 1] = crcVal & 0xff;

  if (bodyWithCrc.length > MAX_WIRE_BODY) {
    throw new Error(`Payload too large (${bodyWithCrc.length} bytes, max ${MAX_WIRE_BODY} bytes)`);
  }

  // Build 4-byte header: [flags, lenHi, lenLo, crc8]
  const headerRaw = new Uint8Array([
    flags,
    (bodyWithCrc.length >> 8) & 0xff,
    bodyWithCrc.length & 0xff,
    0,
  ]);
  headerRaw[3] = crc8(headerRaw.subarray(0, 3));
  const headerEncoded = rsEncode(headerRaw, RS_HEADER_PARITY); // 8 bytes

  // RS-encode bodyWithCrc in blocks of up to RS_BLOCK_DATA_MAX bytes
  const encodedBlocks = [];
  for (let off = 0; off < bodyWithCrc.length; off += RS_BLOCK_DATA_MAX) {
    const chunk = bodyWithCrc.subarray(off, Math.min(off + RS_BLOCK_DATA_MAX, bodyWithCrc.length));
    encodedBlocks.push(rsEncode(chunk, RS_BODY_PARITY));
  }

  const totalWireBytes = headerEncoded.length + encodedBlocks.reduce((s, b) => s + b.length, 0);
  const wire = new Uint8Array(totalWireBytes);
  wire.set(headerEncoded, 0);
  let pos = headerEncoded.length;
  for (const b of encodedBlocks) {
    wire.set(b, pos);
    pos += b.length;
  }

  return {
    wire,
    compressed,
    encrypted,
    rawLength: payloadBytes.length,
    bodyLength: bodyWithCrc.length,
    totalWireBytes,
    blockCount: encodedBlocks.length,
  };
}

export function computeWireLengthForBody(bodyWithCrcLen) {
  const numBlocks = Math.ceil(bodyWithCrcLen / RS_BLOCK_DATA_MAX);
  return (RS_HEADER_DATA + RS_HEADER_PARITY) + bodyWithCrcLen + numBlocks * RS_BODY_PARITY;
}

// ============================================================================
// MFSK AUDIO MODULATOR (Phase-Continuous / Raised-Cosine Tapered Tone Synthesis)
// ============================================================================

export function estimateTransmissionStats(wireByteCount, profileId = 'SONIC') {
  const p = PROFILES[profileId] || PROFILES.SONIC;
  const dataSymbols = p.dualTone ? wireByteCount : wireByteCount * 2;
  const totalSymbols = p.preamblePattern.length + dataSymbols;
  const durationSec = (totalSymbols * p.symbolMs) / 1000;
  const rawBps = (wireByteCount * 8) / durationSec;
  return {
    profile: p,
    dataSymbols,
    totalSymbols,
    durationSec,
    rawBps,
  };
}

export function modulateFrame(wireBytes, profileId = 'SONIC', sampleRate = 48000, leadSilenceSec = 0.08, tailSilenceSec = 0.12) {
  const p = PROFILES[profileId] || PROFILES.SONIC;
  const symSamples = Math.round((p.symbolMs / 1000) * sampleRate);
  const rampSamples = Math.max(8, Math.round((p.rampMs / 1000) * sampleRate));
  const leadSamples = Math.round(leadSilenceSec * sampleRate);
  const tailSamples = Math.round(tailSilenceSec * sampleRate);

  // Build symbol list: Barker-7 preamble followed by data symbols
  const symbols = [];
  for (let i = 0; i < p.preamblePattern.length; i++) {
    symbols.push([p.preamblePattern[i] > 0 ? p.sync0 : p.sync1]);
  }

  const lowFreqFor = (nibble) => (p.customLowFreqs ? p.customLowFreqs[nibble] : p.lowBase + nibble * p.df);

  if (p.dualTone) {
    for (let i = 0; i < wireBytes.length; i++) {
      const byte = wireBytes[i];
      const lo = byte & 0x0f;
      const hi = (byte >> 4) & 0x0f;
      symbols.push([lowFreqFor(lo), p.highBase + hi * p.df]);
    }
  } else {
    for (let i = 0; i < wireBytes.length; i++) {
      const byte = wireBytes[i];
      const hi = (byte >> 4) & 0x0f;
      const lo = byte & 0x0f;
      symbols.push([lowFreqFor(hi)]);
      symbols.push([lowFreqFor(lo)]);
    }
  }

  const totalSamples = leadSamples + symbols.length * symSamples + tailSamples;
  const pcm = new Float32Array(totalSamples);
  const twoPiOverSr = (2 * Math.PI) / sampleRate;

  // Precompute raised-cosine Tukey window (or warm marimba decay for HARMONY!)
  const env = new Float32Array(symSamples);
  for (let n = 0; n < symSamples; n++) {
    let e = 1.0;
    if (n < rampSamples) {
      e = 0.5 * (1 - Math.cos((Math.PI * n) / rampSamples));
    } else if (n >= symSamples - rampSamples) {
      e = 0.5 * (1 - Math.cos((Math.PI * (symSamples - 1 - n)) / rampSamples));
    }
    if (p.musicalEnvelope) {
      // Gentle warm chime contour (~1.0 -> 0.65 across symbol, stays strong across central Goertzel window!)
      const frac = n / symSamples;
      e *= 0.65 + 0.35 * Math.exp(-frac * 1.4);
    }
    env[n] = e;
  }

  const amplitude = p.dualTone ? 0.42 : 0.78;
  for (let s = 0; s < symbols.length; s++) {
    const freqs = symbols[s];
    const baseOffset = leadSamples + s * symSamples;
    const toneScale = freqs.length === 1 ? 0.78 : amplitude;
    for (let fIdx = 0; fIdx < freqs.length; fIdx++) {
      const w = freqs[fIdx] * twoPiOverSr;
      // Deterministic phase offset per tone reduces peak-to-average ratio
      const phi0 = fIdx * 1.04719755;
      for (let n = 0; n < symSamples; n++) {
        pcm[baseOffset + n] += Math.sin(w * n + phi0) * env[n] * toneScale;
      }
    }
  }

  return {
    pcm,
    sampleRate,
    profile: p,
    symSamples,
    symbolCount: symbols.length,
    durationSec: totalSamples / sampleRate,
  };
}

// ============================================================================
// GOERTZEL DFT & STREAMING DEMODULATOR STATE MACHINE
// ============================================================================

function goertzelPowerRing(ring, ringMask, startIdx, N, freq, sampleRate) {
  const w = (2 * Math.PI * freq) / sampleRate;
  const coeff = 2 * Math.cos(w);
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < N; i++) {
    s0 = ring[(startIdx + i) & ringMask] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
  return power > 0 ? power / (N * N) : 0;
}

export class SonicDemodulator {
  constructor(profileId = 'SONIC', sampleRate = 48000, callbacks = {}) {
    this.sampleRate = sampleRate;
    this.callbacks = callbacks;
    this.setProfile(profileId);
  }

  setProfile(profileId) {
    this.profile = PROFILES[profileId] || PROFILES.SONIC;
    const p = this.profile;

    this.symSamples = Math.round((p.symbolMs / 1000) * this.sampleRate);
    // Exact integer orthogonality window: winCycles * sampleRate / df
    this.winSamples = Math.round((p.winCycles * this.sampleRate) / p.df);
    if (this.winSamples > this.symSamples) {
      this.winSamples = this.symSamples;
    }
    this.guardOffset = Math.floor((this.symSamples - this.winSamples) / 2);

    // Sync detection uses a 1-cycle window (~16.67ms or 13.33ms) evaluated every ~4ms hop
    this.syncWinSamples = Math.round(this.sampleRate / p.df);
    this.hopSamples = Math.max(64, Math.round(this.sampleRate * 0.004));
    this.hopsPerSym = this.symSamples / this.hopSamples;

    // Power-of-2 ring buffer storing at least ~2.5 seconds of pre-emphasized audio
    let ringSize = 131072;
    while (ringSize < this.sampleRate * 2.5) ringSize <<= 1;
    this.ring = new Float32Array(ringSize);
    this.ringMask = ringSize - 1;

    // Precompute frequency tables for fast tone-matrix telemetry
    this.lowFreqs = [];
    this.highFreqs = [];
    for (let i = 0; i < 16; i++) {
      this.lowFreqs.push(p.customLowFreqs ? p.customLowFreqs[i] : p.lowBase + i * p.df);
      this.highFreqs.push(p.highBase + i * p.df);
    }

    // Build ideal Barker-7 correlation template over hop history (max sidelobe <= 1/7!)
    const pat = p.preamblePattern;
    this.preambleHops = Math.round(pat.length * this.hopsPerSym);
    this.template = new Float32Array(this.preambleHops);
    this.templateNorm = 0;
    for (let h = 0; h < this.preambleHops; h++) {
      const symPos = (h + 0.5) / this.hopsPerSym;
      const symIdx = Math.min(pat.length - 1, Math.floor(symPos));
      const frac = symPos - symIdx;
      // Ignore transition edges (first/last 18% of each symbol) for razor-sharp timing peak
      if (frac < 0.18 || frac > 0.82) {
        this.template[h] = 0;
      } else {
        this.template[h] = pat[symIdx];
        this.templateNorm += 1;
      }
    }

    this.reset();
  }

  reset() {
    this.ring.fill(0);
    this.totalSamples = 0;
    this.prevRaw = 0;
    this.nextHopSample = this.syncWinSamples;

    this.hopCap = Math.max(256, this.preambleHops + 64);
    this.hopPol = new Float32Array(this.hopCap);
    this.hopSnr = new Float32Array(this.hopCap);
    this.hopEnergy = new Float32Array(this.hopCap);
    this.hopSampleEnd = new Float64Array(this.hopCap);
    this.hopCount = 0;

    this.state = 'LISTENING'; // LISTENING | PEAK_TRACK | HEADER | BODY
    this.bestCorr = 0;
    this.bestEndSample = 0;
    this.peakTrackDeadline = 0;

    this.nextSymStart = 0;
    this.pendingNibbles = [];
    this.headerBytes = [];
    this.bodyBytes = [];
    this.expectedBodyWithCrcLen = 0;
    this.expectedWireBodyLen = 0;
    this.headerInfo = null;
    this.repairedTotal = 0;
    this.snrSamples = [];
    this.lockTimeMs = 0;
    this.lastDecodedBlockCount = 0;
    this.decodedBodyChunks = [];
  }

  pushSamples(chunk) {
    // 1st-order pre-emphasis filter crushes <1kHz room rumble & HVAC noise
    const preEmph = 0.90;
    for (let i = 0; i < chunk.length; i++) {
      const raw = chunk[i];
      const filtered = raw - preEmph * this.prevRaw;
      this.prevRaw = raw;
      this.ring[this.totalSamples & this.ringMask] = filtered;
      this.totalSamples++;
    }

    // Drive state machine
    if (this.state === 'LISTENING' || this.state === 'PEAK_TRACK') {
      this._processSyncHops();
    }
    if (this.state === 'HEADER' || this.state === 'BODY') {
      this._processDataSymbols();
    }
  }

  _processSyncHops() {
    const p = this.profile;
    while (this.totalSamples >= this.nextHopSample && (this.state === 'LISTENING' || this.state === 'PEAK_TRACK')) {
      const endS = this.nextHopSample;
      const startS = endS - this.syncWinSamples;

      const e0 = goertzelPowerRing(this.ring, this.ringMask, startS, this.syncWinSamples, p.sync0, this.sampleRate);
      const e1 = goertzelPowerRing(this.ring, this.ringMask, startS, this.syncWinSamples, p.sync1, this.sampleRate);
      const er0 = goertzelPowerRing(this.ring, this.ringMask, startS, this.syncWinSamples, p.refFreqs[0], this.sampleRate);
      const er1 = goertzelPowerRing(this.ring, this.ringMask, startS, this.syncWinSamples, p.refFreqs[1], this.sampleRate);
      const eRef = 0.5 * (er0 + er1);

      const totalSync = e0 + e1;
      // Compute broadband energy in window so out-of-band tones (from another profile!) can never spoof a preamble lock
      let winSq = 0;
      for (let k = 0; k < this.syncWinSamples; k += 4) {
        const s = this.ring[(startS + k) & this.ringMask];
        winSq += s * s;
      }
      const winEnergy = (winSq / (this.syncWinSamples / 4)) * 0.25;
      const inBandFloor = Math.max(eRef * 1.5, winEnergy * 0.12);
      const pol = totalSync > 1e-11 ? (e0 - e1) / (totalSync + inBandFloor + 1e-11) : 0;
      const snr = totalSync / (inBandFloor + 1e-10);

      const idx = this.hopCount % this.hopCap;
      this.hopPol[idx] = pol;
      this.hopSnr[idx] = snr;
      this.hopEnergy[idx] = totalSync;
      this.hopSampleEnd[idx] = endS;
      this.hopCount++;

      // Emit idle sync telemetry periodically
      if (this.callbacks.onSyncTelemetry && (this.hopCount & 3) === 0) {
        this.callbacks.onSyncTelemetry({ e0, e1, eRef, pol, state: this.state });
      }

      if (this.hopCount >= this.preambleHops) {
        // Cross-correlate recent hop polarity against ideal alternating preamble
        let corrSum = 0;
        let activeEnergy = 0;
        let snrGood = 0;
        const baseHop = this.hopCount - this.preambleHops;
        for (let h = 0; h < this.preambleHops; h++) {
          const tVal = this.template[h];
          if (tVal === 0) continue;
          const slot = (baseHop + h) % this.hopCap;
          corrSum += this.hopPol[slot] * tVal;
          activeEnergy += this.hopEnergy[slot];
          if (this.hopSnr[slot] > 2.2) snrGood++;
        }
        const corr = corrSum / this.templateNorm;
        const avgEnergy = activeEnergy / this.templateNorm;
        const snrFrac = snrGood / this.templateNorm;

        // Strong Barker-7 preamble peak? (sidelobes are <= 0.14, true peak is > 0.70!)
        if (corr > 0.55 && snrFrac > 0.65 && avgEnergy > 1e-9) {
          if (this.state === 'LISTENING') {
            this.state = 'PEAK_TRACK';
            this.bestCorr = corr;
            this.bestEndSample = endS - Math.floor(this.syncWinSamples * 0.5);
            this.peakTrackDeadline = endS + Math.round(this.symSamples * 0.85);
          } else if (corr > this.bestCorr) {
            this.bestCorr = corr;
            this.bestEndSample = endS - Math.floor(this.syncWinSamples * 0.5);
          }
        }

        if (this.state === 'PEAK_TRACK' && endS >= this.peakTrackDeadline) {
          this._lockOntoFrame(this.bestEndSample, this.bestCorr);
          return;
        }
      }

      this.nextHopSample += this.hopSamples;
    }
  }

  _lockOntoFrame(preambleEndSample, lockCorr) {
    this.state = 'HEADER';
    // Refine symbol 0 start: our template spans preambleHops ending at the centered window of the last hop,
    // which sits half a hop before the actual symbol boundary. Shift forward by ~0.5 * syncWinSamples?
    // Wait: let's compute exact alignment!
    // Each hop h samples [endS - syncWin, endS], whose center is endS - syncWin/2.
    // The template covers [0 .. preambleHops-1] symmetric around the middle of the preamble,
    // so when the template aligns with the preamble, the LAST hop's center sits at the END of the preamble!
    // Wait: h = 0 center is at start of preamble + 0.5*hop, h = preambleHops-1 center is at end of preamble - 0.5*hop.
    // So preamble end == bestEndSample + 0.5 * hopSamples!
    this.nextSymStart = Math.round(preambleEndSample + this.hopSamples * 0.5);
    this.pendingNibbles = [];
    this.headerBytes = [];
    this.bodyBytes = [];
    this.decodedBodyChunks = [];
    this.lastDecodedBlockCount = 0;
    this.repairedTotal = 0;
    this.snrSamples = [];
    this.lockTimeMs = Date.now();

    if (this.callbacks.onLock) {
      this.callbacks.onLock({ corr: lockCorr, profile: this.profile.id });
    }
  }

  _decodeOneSymbol(symStart) {
    const p = this.profile;
    const winStart = symStart + this.guardOffset;

    let bestLow = 0;
    let bestLowP = -1;
    let secondLowP = 1e-12;
    const lowPowers = new Float32Array(16);

    for (let i = 0; i < 16; i++) {
      const pw = goertzelPowerRing(this.ring, this.ringMask, winStart, this.winSamples, this.lowFreqs[i], this.sampleRate);
      lowPowers[i] = pw;
      if (pw > bestLowP) {
        secondLowP = bestLowP > 0 ? bestLowP : secondLowP;
        bestLowP = pw;
        bestLow = i;
      } else if (pw > secondLowP) {
        secondLowP = pw;
      }
    }

    if (p.dualTone) {
      let bestHigh = 0;
      let bestHighP = -1;
      let secondHighP = 1e-12;
      const highPowers = new Float32Array(16);

      for (let i = 0; i < 16; i++) {
        const pw = goertzelPowerRing(this.ring, this.ringMask, winStart, this.winSamples, this.highFreqs[i], this.sampleRate);
        highPowers[i] = pw;
        if (pw > bestHighP) {
          secondHighP = bestHighP > 0 ? bestHighP : secondHighP;
          bestHighP = pw;
          bestHigh = i;
        } else if (pw > secondHighP) {
          secondHighP = pw;
        }
      }

      const snrDb = 10 * Math.log10(Math.min(bestLowP / (secondLowP + 1e-12), bestHighP / (secondHighP + 1e-12)) + 1e-6);
      this.snrSamples.push(Math.max(0, Math.min(40, snrDb)));

      if (this.callbacks.onSymbol) {
        this.callbacks.onSymbol({ low: bestLow, high: bestHigh, lowPowers, highPowers, snrDb });
      }
      return [(bestHigh << 4) | bestLow];
    } else {
      const snrDb = 10 * Math.log10(bestLowP / (secondLowP + 1e-12) + 1e-6);
      this.snrSamples.push(Math.max(0, Math.min(40, snrDb)));
      if (this.callbacks.onSymbol) {
        this.callbacks.onSymbol({ low: bestLow, high: -1, lowPowers, highPowers: null, snrDb });
      }
      this.pendingNibbles.push(bestLow);
      if (this.pendingNibbles.length === 2) {
        const byte = (this.pendingNibbles[0] << 4) | this.pendingNibbles[1];
        this.pendingNibbles.length = 0;
        return [byte];
      }
      return [];
    }
  }

  _processDataSymbols() {
    while (this.totalSamples >= this.nextSymStart + this.symSamples && (this.state === 'HEADER' || this.state === 'BODY')) {
      const bytes = this._decodeOneSymbol(this.nextSymStart);
      this.nextSymStart += this.symSamples;

      for (let i = 0; i < bytes.length; i++) {
        const b = bytes[i];
        if (this.state === 'HEADER') {
          this.headerBytes.push(b);
          if (this.headerBytes.length === RS_HEADER_DATA + RS_HEADER_PARITY) {
            this._finishHeader();
          }
        } else if (this.state === 'BODY') {
          this.bodyBytes.push(b);
          this._checkStreamingBlocks();
          if (this.bodyBytes.length >= this.expectedWireBodyLen) {
            this._finishBody();
            return;
          }
        }
      }
    }
  }

  _finishHeader() {
    const res = rsDecode(new Uint8Array(this.headerBytes), RS_HEADER_PARITY);
    if (!res.ok) {
      this._abortFrame('Header ECC failed');
      return;
    }
    const h = res.data;
    const flagsByte = h[0];
    const version = (flagsByte >> 4) & 0x0f;
    const encrypted = !!(flagsByte & 0x08);
    const compressed = !!(flagsByte & 0x04);
    const type = flagsByte & 0x03;
    const bodyWithCrcLen = (h[1] << 8) | h[2];
    const expectedCrc8 = h[3];

    if (version !== SONICDROP_VERSION || bodyWithCrcLen < 3 || bodyWithCrcLen > MAX_WIRE_BODY || crc8(h.subarray(0, 3)) !== expectedCrc8) {
      this._abortFrame('Invalid header checksum');
      return;
    }

    this.repairedTotal += res.repaired;
    this.headerInfo = { version, flagsByte, encrypted, compressed, type, bodyWithCrcLen, headerRepaired: res.repaired };
    this.expectedBodyWithCrcLen = bodyWithCrcLen;
    const numBlocks = Math.ceil(bodyWithCrcLen / RS_BLOCK_DATA_MAX);
    this.expectedWireBodyLen = bodyWithCrcLen + numBlocks * RS_BODY_PARITY;
    this.state = 'BODY';

    if (this.callbacks.onHeader) {
      const remSymbols = this.profile.dualTone ? this.expectedWireBodyLen : this.expectedWireBodyLen * 2;
      this.callbacks.onHeader({
        ...this.headerInfo,
        wireBodyLen: this.expectedWireBodyLen,
        etaSec: (remSymbols * this.profile.symbolMs) / 1000,
      });
    }
  }

  _checkStreamingBlocks() {
    // Decode any newly completed RS blocks immediately for live preview & ECC telemetry
    let cursor = 0;
    let remainingData = this.expectedBodyWithCrcLen;
    let blockIdx = 0;

    while (remainingData > 0) {
      const dataLen = Math.min(RS_BLOCK_DATA_MAX, remainingData);
      const wireLen = dataLen + RS_BODY_PARITY;
      if (cursor + wireLen > this.bodyBytes.length) break;

      if (blockIdx >= this.lastDecodedBlockCount) {
        const block = new Uint8Array(this.bodyBytes.slice(cursor, cursor + wireLen));
        const res = rsDecode(block, RS_BODY_PARITY);
        this.decodedBodyChunks.push({ ok: res.ok, data: res.data, repaired: res.repaired });
        if (res.ok) this.repairedTotal += res.repaired;
        this.lastDecodedBlockCount++;
      }

      cursor += wireLen;
      remainingData -= dataLen;
      blockIdx++;
    }

    if (this.callbacks.onProgress) {
      let previewText = '';
      if (this.headerInfo && this.headerInfo.encrypted) {
        previewText = `🔒 AES-256-GCM ciphertext streaming (${this.bodyBytes.length}/${this.expectedWireBodyLen} B)...`;
      } else if (this.headerInfo && !this.headerInfo.compressed && this.headerInfo.type === PAYLOAD_TYPES.TEXT && this.decodedBodyChunks.length > 0) {
        const flat = this._concatDecodedChunks();
        const safeLen = Math.min(flat.length, Math.max(0, this.expectedBodyWithCrcLen - 2));
        try {
          previewText = new TextDecoder('utf-8', { fatal: false }).decode(flat.subarray(0, safeLen));
        } catch {}
      }
      this.callbacks.onProgress({
        receivedWire: this.bodyBytes.length,
        totalWire: this.expectedWireBodyLen,
        progress: Math.min(1, this.bodyBytes.length / this.expectedWireBodyLen),
        repairedBytes: this.repairedTotal,
        previewText,
      });
    }
  }

  _concatDecodedChunks() {
    const total = this.decodedBodyChunks.reduce((s, c) => s + (c.data ? c.data.length : 0), 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of this.decodedBodyChunks) {
      if (c.data) {
        out.set(c.data, off);
        off += c.data.length;
      }
    }
    return out;
  }

  _finishBody() {
    this._checkStreamingBlocks();
    const allOk = this.decodedBodyChunks.every((c) => c.ok);
    const fullWithCrc = this._concatDecodedChunks();
    const info = this.headerInfo;
    const repairedBytes = this.repairedTotal;
    const avgSnrDb = this.snrSamples.length
      ? this.snrSamples.reduce((a, b) => a + b, 0) / this.snrSamples.length
      : 0;
    const durationMs = Math.max(1, Date.now() - this.lockTimeMs);
    const profileId = this.profile.id;

    // Reset state machine immediately so we're ready for next transmission
    this._resumeListening();

    if (fullWithCrc.length < 2) {
      if (this.callbacks.onError) this.callbacks.onError('Truncated frame');
      return;
    }

    const payloadRaw = fullWithCrc.subarray(0, fullWithCrc.length - 2);
    const rxCrc = (fullWithCrc[fullWithCrc.length - 2] << 8) | fullWithCrc[fullWithCrc.length - 1];
    const calcCrc = crc16(payloadRaw);
    const crcOk = allOk && rxCrc === calcCrc;

    const finalize = async () => {
      const basePkt = {
        ok: crcOk,
        crcOk,
        type: info.type,
        flagsByte: info.flagsByte,
        encrypted: info.encrypted,
        compressed: info.compressed,
        locked: false,
        decrypted: false,
        ciphertext: info.encrypted ? new Uint8Array(payloadRaw) : null,
        text: null,
        file: null,
        bytes: payloadRaw,
        wireBytes: this.expectedWireBodyLen + RS_HEADER_DATA + RS_HEADER_PARITY,
        repairedBytes,
        avgSnrDb,
        durationMs,
        profile: profileId,
      };

      if (info.encrypted) {
        if (!crcOk) {
          if (this.callbacks.onPacket) this.callbacks.onPacket({ ...basePkt, ok: false, locked: true });
          return;
        }
        const rxPass = typeof this.callbacks.getPassphrase === 'function' ? this.callbacks.getPassphrase() : '';
        if (rxPass) {
          try {
            const unlocked = await unlockEncryptedPacket(basePkt, rxPass);
            if (this.callbacks.onPacket) this.callbacks.onPacket(unlocked);
            return;
          } catch {
            // Wrong preset passphrase — preserve ciphertext as a locked vault so user can retry!
          }
        }
        if (this.callbacks.onPacket) {
          this.callbacks.onPacket({ ...basePkt, ok: true, locked: true });
        }
        return;
      }

      let decodedBytes = payloadRaw;
      let decompOk = true;
      if (info.compressed && crcOk) {
        try {
          decodedBytes = await tryInflateRaw(payloadRaw);
        } catch {
          decompOk = false;
        }
      }

      let text = null;
      let file = null;
      if (info.type === PAYLOAD_TYPES.FILE) {
        file = unpackFilePayload(decodedBytes);
      } else {
        text = new TextDecoder('utf-8', { fatal: false }).decode(decodedBytes);
      }

      if (this.callbacks.onPacket) {
        this.callbacks.onPacket({
          ...basePkt,
          ok: crcOk && decompOk,
          text,
          file,
          bytes: decodedBytes,
        });
      }
    };

    finalize();
  }

  _abortFrame(reason) {
    if (this.callbacks.onAbort) this.callbacks.onAbort(reason);
    this._resumeListening();
  }

  _resumeListening() {
    this.state = 'LISTENING';
    this.bestCorr = 0;
    this.nextHopSample = Math.max(this.syncWinSamples, this.totalSamples);
    this.hopCount = 0;
    this.pendingNibbles = [];
    this.headerBytes = [];
    this.bodyBytes = [];
    this.decodedBodyChunks = [];
  }
}

// ============================================================================
// AUTO-BAND MULTI-PROFILE DEMODULATOR (Listens to SONIC+STEALTH+CHORD+HARMONY!)
// ============================================================================

export class MultiBandDemodulator {
  constructor(sampleRate = 48000, callbacks = {}, profileIds = Object.keys(PROFILES)) {
    this.sampleRate = sampleRate;
    this.callbacks = callbacks;
    this.profileIds = profileIds;
    this.activeLockId = null;
    this.levelAccum = 0;
    this.levelSamples = 0;
    this.levelPeak = 0;

    this.demods = new Map();
    for (const id of profileIds) {
      const demod = new SonicDemodulator(id, sampleRate, {
        getPassphrase: callbacks.getPassphrase,
        onSyncTelemetry: (data) => {
          if (this.activeLockId === null || this.activeLockId === id) {
            if (callbacks.onSyncTelemetry) callbacks.onSyncTelemetry({ ...data, profile: id });
          }
        },
        onLock: (data) => {
          if (this.activeLockId && this.activeLockId !== id) return;
          if (callbacks.onLock) callbacks.onLock(data);
        },
        onHeader: (data) => {
          if (this.activeLockId && this.activeLockId !== id) return;
          this.activeLockId = id;
          if (callbacks.onAutoProfile) callbacks.onAutoProfile(id);
          if (callbacks.onHeader) callbacks.onHeader(data);
        },
        onSymbol: (data) => {
          if (this.activeLockId === id && callbacks.onSymbol) callbacks.onSymbol(data);
        },
        onProgress: (data) => {
          if (this.activeLockId === id && callbacks.onProgress) callbacks.onProgress(data);
        },
        onAbort: (reason) => {
          if (this.activeLockId === id) {
            this.activeLockId = null;
            this._resetOthers(id);
            if (callbacks.onAbort) callbacks.onAbort(reason);
          }
        },
        onPacket: (pkt) => {
          if (this.activeLockId === id) {
            this.activeLockId = null;
            this._resetOthers(id);
            if (callbacks.onPacket) callbacks.onPacket(pkt);
          }
        },
        onError: (err) => {
          if (this.activeLockId === id) {
            this.activeLockId = null;
            this._resetOthers(id);
            if (callbacks.onError) callbacks.onError(err);
          }
        },
      });
      this.demods.set(id, demod);
    }
  }

  _resetOthers(excludeId) {
    for (const [id, d] of this.demods.entries()) {
      if (id !== excludeId) d.reset();
    }
  }

  reset() {
    this.activeLockId = null;
    for (const d of this.demods.values()) d.reset();
  }

  pushSamples(chunk) {
    // Track live mic calibration level (dBFS + clipping)
    if (this.callbacks.onAudioLevel) {
      for (let i = 0; i < chunk.length; i++) {
        const v = chunk[i];
        const av = Math.abs(v);
        this.levelAccum += v * v;
        if (av > this.levelPeak) this.levelPeak = av;
      }
      this.levelSamples += chunk.length;
      if (this.levelSamples >= Math.round(this.sampleRate * 0.06)) {
        const rms = Math.sqrt(this.levelAccum / this.levelSamples);
        const dbfs = 20 * Math.log10(Math.max(1e-6, rms));
        const status = this.levelPeak >= 0.96 ? 'CLIPPING' : dbfs < -48 ? 'QUIET' : 'OPTIMAL';
        this.callbacks.onAudioLevel({ rms, peak: this.levelPeak, dbfs, status });
        this.levelAccum = 0;
        this.levelSamples = 0;
        this.levelPeak = 0;
      }
    }

    if (this.activeLockId) {
      const locked = this.demods.get(this.activeLockId);
      if (locked) locked.pushSamples(chunk);
      return;
    }

    for (const d of this.demods.values()) {
      d.pushSamples(chunk);
      if (this.activeLockId) break; // One band just locked — stop feeding others immediately!
    }
  }
}

// ============================================================================
// PCM-16 WAV ENCODER (Share SonicDrop audio over X, YouTube, WhatsApp!)
// ============================================================================

export function encodeWav(pcmFloat32, sampleRate = 48000) {
  const numSamples = pcmFloat32.length;
  const dataSize = numSamples * 2;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);

  const writeStr = (off, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, pcmFloat32[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }
  return new Uint8Array(buf);
}

// ============================================================================
// REALISTIC ACOUSTIC ROOM CHANNEL SIMULATOR (For Offline / Single-Device Tests)
// ============================================================================

export function simulateAcousticChannel(pcm, sampleRate, options = {}) {
  const {
    noiseLevel = 0.04,       // AWGN room noise RMS
    echoDelayMs = 11,        // short room wall reflection
    echoGain = 0.18,         // reflection amplitude
    attenuation = 0.65,      // air path loss
    burstCount = 0,          // random claps/coughs that wipe out entire symbols
    burstDurationMs = 35,
    leadJitterMs = 23,       // random silence offset
    targetSampleRate = sampleRate,
    seed = 1337,
  } = options;

  // Deterministic PRNG (Mulberry32) so tests are reproducible
  let a = seed >>> 0;
  const rand = () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const randGauss = () => {
    const u = Math.max(1e-7, rand());
    const v = rand();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };

  const leadPad = Math.round((leadJitterMs / 1000) * sampleRate);
  const echoLag = Math.max(1, Math.round((echoDelayMs / 1000) * sampleRate));
  const raw = new Float32Array(leadPad + pcm.length + echoLag + Math.round(sampleRate * 0.05));

  for (let i = 0; i < pcm.length; i++) {
    raw[leadPad + i] += pcm[i] * attenuation;
    raw[leadPad + i + echoLag] += pcm[i] * attenuation * echoGain;
  }

  // Add realistic pink-ish + white room noise
  let lp = 0;
  for (let i = 0; i < raw.length; i++) {
    const w = randGauss();
    lp = 0.96 * lp + 0.04 * w; // low-freq room rumble
    raw[i] += noiseLevel * (0.65 * w + 1.8 * lp);
  }

  // Inject harsh broadband impulse bursts (claps / desk knocks) inside the data region
  if (burstCount > 0 && pcm.length > sampleRate * 0.5) {
    const burstLen = Math.round((burstDurationMs / 1000) * sampleRate);
    const dataStart = leadPad + Math.round(sampleRate * 0.45);
    const dataSpan = Math.max(burstLen, pcm.length - Math.round(sampleRate * 0.6));
    for (let b = 0; b < burstCount; b++) {
      const pos = dataStart + Math.floor(((b + 0.35) / burstCount) * dataSpan);
      for (let j = 0; j < burstLen && pos + j < raw.length; j++) {
        // Completely obliterate audio during the burst
        raw[pos + j] = randGauss() * 1.6;
      }
    }
  }

  // Optional linear resampling to simulate 48kHz MacBook -> 44.1kHz iPhone transfer
  if (targetSampleRate === sampleRate) {
    return raw;
  }
  const ratio = sampleRate / targetSampleRate;
  const outLen = Math.floor(raw.length / ratio);
  const resampled = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const src = i * ratio;
    const i0 = Math.floor(src);
    const i1 = Math.min(raw.length - 1, i0 + 1);
    const frac = src - i0;
    resampled[i] = raw[i0] * (1 - frac) + raw[i1] * frac;
  }
  return resampled;
}
