/* ══════════════════════════════════════════════════════════════
   mobile-sheet · shared/crypto.js
   Общий код для модуля Foundry и мобильного приложения.
   Чистый JS SHA-256 (работает и без HTTPS / crypto.subtle),
   вывод кода аккаунта и нормализация введённого кода.
   ВАЖНО: любые изменения здесь меняют коды аккаунтов — не трогать
   после того, как игроки зарегистрировались.
   ══════════════════════════════════════════════════════════════ */

const K = new Uint32Array(64);
const H0 = new Uint32Array(8);
(() => {
  const primes = [];
  for (let n = 2; primes.length < 64; n++) {
    if (primes.every(p => n % p !== 0)) primes.push(n);
  }
  const frac = x => ((x - Math.floor(x)) * 0x100000000) >>> 0;
  for (let i = 0; i < 64; i++) K[i] = frac(Math.cbrt(primes[i]));
  for (let i = 0; i < 8; i++) H0[i] = frac(Math.sqrt(primes[i]));
})();

/** SHA-256: Uint8Array → Uint8Array(32) */
export function sha256(bytes) {
  const len = bytes.length;
  const total = ((len + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(total);
  buf.set(bytes);
  buf[len] = 0x80;
  const bitLen = len * 8;
  const dv = new DataView(buf.buffer);
  dv.setUint32(total - 4, bitLen >>> 0);
  dv.setUint32(total - 8, Math.floor(bitLen / 0x100000000));

  const h = H0.slice();
  const w = new Uint32Array(64);
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15], b = w[i - 2];
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
  }
  const out = new Uint8Array(32);
  const odv = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) odv.setUint32(i * 4, h[i]);
  return out;
}

export const utf8 = s => new TextEncoder().encode(s);
export const hex = b => Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
export const sha256Hex = s => hex(sha256(utf8(s)));

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32(bytes) {
  let bits = 0, val = 0, out = "";
  for (const b of bytes) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}

export const CODE_LEN = 16;          // 16 символов base32 = 80 бит
const STRETCH_ROUNDS = 20000;

/** Логин + пароль → код аккаунта "ABCD-EFGH-IJKL-MNOP" (детерминированно). */
export function deriveAccountCode(login, password) {
  let h = sha256(utf8("mobile-sheet/acc/v1\n" + login.trim().toLowerCase() + "\n" + password));
  for (let i = 0; i < STRETCH_ROUNDS; i++) h = sha256(h);
  const raw = base32(h.subarray(0, 10)).slice(0, CODE_LEN);
  return raw.match(/.{4}/g).join("-");
}

/** Нормализует ввод: регистр, дефисы, кириллица-двойники, 0/1/8. null если код неверный. */
export function normalizeCode(input) {
  const map = { "А":"A","В":"B","Е":"E","К":"K","М":"M","Н":"H","О":"O","Р":"P","С":"C","Т":"T","У":"Y","Х":"X",
                "0":"O","1":"I","8":"B" };
  const s = String(input ?? "").toUpperCase().replace(/./g, ch => map[ch] ?? ch).replace(/[^A-Z2-7]/g, "");
  return s.length === CODE_LEN ? s : null;
}

/** Имя файла аккаунта на сервере — хеш кода (сам код нигде не хранится). */
export function accountFileId(code) {
  const n = normalizeCode(code);
  return n ? sha256Hex("mobile-sheet/file/v1\n" + n).slice(0, 40) : null;
}

/** Случайный секретный токен листа (hex). */
export function randomToken(bytes = 16) {
  const a = new Uint8Array(bytes);
  (globalThis.crypto ?? {}).getRandomValues ? crypto.getRandomValues(a)
    : a.forEach((_, i) => a[i] = Math.floor(Math.random() * 256));
  return hex(a);
}
