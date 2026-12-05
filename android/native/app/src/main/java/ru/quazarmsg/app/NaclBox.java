package ru.quazarmsg.app;

import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;

/**
 * NaCl crypto_box (X25519 + XSalsa20-Poly1305) — ровно то, что делает tweetnacl на сайте
 * (web/src/crypto/message.ts), перенос эталонного TweetNaCl (public domain) на Java.
 *
 * Нужен только для ответа из уведомления: сообщение запечатывается одноразовым ключом
 * на открытые ключи собеседника и свой (формат ENC2). Секретный ключ переписки сюда не попадает.
 * Совпадение с tweetnacl побайтно проверяет NaclBoxTest на векторах из web/node_modules/tweetnacl.
 */
final class NaclBox {
    static final int KEY_BYTES = 32;
    static final int NONCE_BYTES = 24;

    private static final byte[] ZERO16 = new byte[16];
    private static final byte[] SIGMA = "expand 32-byte k".getBytes(StandardCharsets.US_ASCII);
    private static final byte[] NINE = new byte[32];
    private static final long[] D121665 = gf(0xDB41, 1);

    static {
        NINE[0] = 9;
    }

    private NaclBox() {}

    /** Источник случайности: в тестах — заданные байты. */
    interface Random {
        void next(byte[] out);
    }

    static final Random SECURE = new Random() {
        private final SecureRandom random = new SecureRandom();

        @Override
        public void next(byte[] out) {
            random.nextBytes(out);
        }
    };

    // --- ENC2 ------------------------------------------------------------------------------

    /** eph_pub[32] || nonce[24] || box — запечатано для одного открытого ключа (как sealBox на сайте). */
    static byte[] seal(byte[] plaintext, byte[] recipientPublicKey, Random random) {
        byte[] ephSecret = new byte[KEY_BYTES];
        byte[] nonce = new byte[NONCE_BYTES];
        random.next(ephSecret);
        random.next(nonce);
        byte[] ephPublic = scalarMultBase(ephSecret);
        byte[] boxed = box(plaintext, nonce, recipientPublicKey, ephSecret);
        byte[] out = new byte[32 + 24 + boxed.length];
        System.arraycopy(ephPublic, 0, out, 0, 32);
        System.arraycopy(nonce, 0, out, 32, 24);
        System.arraycopy(boxed, 0, out, 56, boxed.length);
        return out;
    }

    /** Тело ENC2 без префикса и base64: u32be(len_r) || box_r || u32be(len_s) || box_s. */
    static byte[] enc2(String text, byte[] recipientPublicKey, byte[] senderPublicKey, Random random) {
        byte[] plain = text.getBytes(StandardCharsets.UTF_8);
        byte[] forRecipient = seal(plain, recipientPublicKey, random);
        byte[] forSender = seal(plain, senderPublicKey, random);
        byte[] out = new byte[4 + forRecipient.length + 4 + forSender.length];
        writeU32(out, 0, forRecipient.length);
        System.arraycopy(forRecipient, 0, out, 4, forRecipient.length);
        writeU32(out, 4 + forRecipient.length, forSender.length);
        System.arraycopy(forSender, 0, out, 8 + forRecipient.length, forSender.length);
        return out;
    }

    private static void writeU32(byte[] out, int offset, int value) {
        out[offset] = (byte) (value >>> 24);
        out[offset + 1] = (byte) (value >>> 16);
        out[offset + 2] = (byte) (value >>> 8);
        out[offset + 3] = (byte) value;
    }

    // --- crypto_box ---------------------------------------------------------------------------

    /** nacl.box: MAC[16] || шифротекст (без нулевого префикса, как в tweetnacl-js). */
    static byte[] box(byte[] message, byte[] nonce, byte[] theirPublicKey, byte[] mySecretKey) {
        byte[] shared = scalarMult(mySecretKey, theirPublicKey);
        byte[] key = new byte[32];
        core(key, ZERO16, shared, SIGMA, true);
        return secretbox(message, nonce, key);
    }

    static byte[] secretbox(byte[] message, byte[] nonce, byte[] key) {
        byte[] padded = new byte[32 + message.length];
        System.arraycopy(message, 0, padded, 32, message.length);
        byte[] c = new byte[padded.length];
        streamXor(c, padded, nonce, key);
        byte[] polyKey = new byte[32];
        System.arraycopy(c, 0, polyKey, 0, 32);
        byte[] mac = onetimeauth(c, 32, c.length - 32, polyKey);
        byte[] out = new byte[16 + message.length];
        System.arraycopy(mac, 0, out, 0, 16);
        System.arraycopy(c, 32, out, 16, message.length);
        return out;
    }

    // --- Salsa20 --------------------------------------------------------------------------------

    private static int rotl(int x, int c) {
        return (x << c) | (x >>> (32 - c));
    }

    private static int ld32(byte[] x, int off) {
        return (x[off] & 0xff) | (x[off + 1] & 0xff) << 8 | (x[off + 2] & 0xff) << 16 | (x[off + 3] & 0xff) << 24;
    }

    private static void st32(byte[] x, int off, int u) {
        x[off] = (byte) u;
        x[off + 1] = (byte) (u >>> 8);
        x[off + 2] = (byte) (u >>> 16);
        x[off + 3] = (byte) (u >>> 24);
    }

    /** Ядро Salsa20 (h=false) и HSalsa20 (h=true), in — 16 байт. */
    static void core(byte[] out, byte[] in, byte[] k, byte[] c, boolean h) {
        int[] w = new int[16];
        int[] x = new int[16];
        int[] y = new int[16];
        int[] t = new int[4];
        for (int i = 0; i < 4; i++) {
            x[5 * i] = ld32(c, 4 * i);
            x[1 + i] = ld32(k, 4 * i);
            x[6 + i] = ld32(in, 4 * i);
            x[11 + i] = ld32(k, 16 + 4 * i);
        }
        System.arraycopy(x, 0, y, 0, 16);
        for (int i = 0; i < 20; i++) {
            for (int j = 0; j < 4; j++) {
                for (int m = 0; m < 4; m++) t[m] = x[(5 * j + 4 * m) % 16];
                t[1] ^= rotl(t[0] + t[3], 7);
                t[2] ^= rotl(t[1] + t[0], 9);
                t[3] ^= rotl(t[2] + t[1], 13);
                t[0] ^= rotl(t[3] + t[2], 18);
                for (int m = 0; m < 4; m++) w[4 * j + (j + m) % 4] = t[m];
            }
            System.arraycopy(w, 0, x, 0, 16);
        }
        if (h) {
            for (int i = 0; i < 16; i++) x[i] += y[i];
            for (int i = 0; i < 4; i++) {
                x[5 * i] -= ld32(c, 4 * i);
                x[6 + i] -= ld32(in, 4 * i);
            }
            for (int i = 0; i < 4; i++) {
                st32(out, 4 * i, x[5 * i]);
                st32(out, 16 + 4 * i, x[6 + i]);
            }
        } else {
            for (int i = 0; i < 16; i++) st32(out, 4 * i, x[i] + y[i]);
        }
    }

    private static void salsa20Xor(byte[] c, byte[] m, byte[] n, int nOff, byte[] k) {
        byte[] z = new byte[16];
        byte[] x = new byte[64];
        System.arraycopy(n, nOff, z, 0, 8);
        int pos = 0;
        int left = m.length;
        while (left >= 64) {
            core(x, z, k, SIGMA, false);
            for (int i = 0; i < 64; i++) c[pos + i] = (byte) (m[pos + i] ^ x[i]);
            int u = 1;
            for (int i = 8; i < 16; i++) {
                u += z[i] & 0xff;
                z[i] = (byte) u;
                u >>>= 8;
            }
            left -= 64;
            pos += 64;
        }
        if (left > 0) {
            core(x, z, k, SIGMA, false);
            for (int i = 0; i < left; i++) c[pos + i] = (byte) (m[pos + i] ^ x[i]);
        }
    }

    /** XSalsa20: ключ потока = HSalsa20(k, n[0..16]), дальше Salsa20 с n[16..24]. */
    private static void streamXor(byte[] c, byte[] m, byte[] n, byte[] k) {
        byte[] s = new byte[32];
        byte[] n16 = new byte[16];
        System.arraycopy(n, 0, n16, 0, 16);
        core(s, n16, k, SIGMA, true);
        salsa20Xor(c, m, n, 16, s);
    }

    // --- Poly1305 -------------------------------------------------------------------------------

    private static final int[] MINUSP = {5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 252};

    private static void add1305(int[] h, int[] c) {
        int u = 0;
        for (int j = 0; j < 17; j++) {
            u += h[j] + c[j];
            h[j] = u & 255;
            u >>>= 8;
        }
    }

    static byte[] onetimeauth(byte[] m, int off, int n, byte[] k) {
        int[] r = new int[17];
        int[] h = new int[17];
        int[] c = new int[17];
        int[] g = new int[17];
        long[] x = new long[17];
        for (int j = 0; j < 16; j++) r[j] = k[j] & 0xff;
        r[3] &= 15;
        r[4] &= 252;
        r[7] &= 15;
        r[8] &= 252;
        r[11] &= 15;
        r[12] &= 252;
        r[15] &= 15;
        while (n > 0) {
            for (int j = 0; j < 17; j++) c[j] = 0;
            int j;
            for (j = 0; j < 16 && j < n; j++) c[j] = m[off + j] & 0xff;
            c[j] = 1;
            off += j;
            n -= j;
            add1305(h, c);
            for (int i = 0; i < 17; i++) {
                x[i] = 0;
                for (int jj = 0; jj < 17; jj++) {
                    x[i] += (long) h[jj] * (jj <= i ? r[i - jj] : 320 * r[i + 17 - jj]);
                }
            }
            for (int i = 0; i < 17; i++) h[i] = (int) x[i];
            long u = 0;
            for (int jj = 0; jj < 16; jj++) {
                u += h[jj] & 0xffffffffL;
                h[jj] = (int) (u & 255);
                u >>>= 8;
            }
            u += h[16] & 0xffffffffL;
            h[16] = (int) (u & 3);
            u = 5 * (u >>> 2);
            for (int jj = 0; jj < 16; jj++) {
                u += h[jj] & 0xffffffffL;
                h[jj] = (int) (u & 255);
                u >>>= 8;
            }
            u += h[16] & 0xffffffffL;
            h[16] = (int) u;
        }
        System.arraycopy(h, 0, g, 0, 17);
        add1305(h, MINUSP);
        int s = -(h[16] >>> 7);
        for (int j = 0; j < 17; j++) h[j] ^= s & (g[j] ^ h[j]);
        for (int j = 0; j < 16; j++) c[j] = k[j + 16] & 0xff;
        c[16] = 0;
        add1305(h, c);
        byte[] out = new byte[16];
        for (int j = 0; j < 16; j++) out[j] = (byte) h[j];
        return out;
    }

    // --- X25519 ---------------------------------------------------------------------------------

    private static long[] gf(long... init) {
        long[] r = new long[16];
        System.arraycopy(init, 0, r, 0, init.length);
        return r;
    }

    private static void car25519(long[] o) {
        for (int i = 0; i < 16; i++) {
            o[i] += 1L << 16;
            long c = o[i] >> 16;
            o[(i + 1) * (i < 15 ? 1 : 0)] += c - 1 + 37 * (c - 1) * (i == 15 ? 1 : 0);
            o[i] -= c << 16;
        }
    }

    private static void sel25519(long[] p, long[] q, int b) {
        long c = ~((long) b - 1);
        for (int i = 0; i < 16; i++) {
            long t = c & (p[i] ^ q[i]);
            p[i] ^= t;
            q[i] ^= t;
        }
    }

    private static void pack25519(byte[] o, long[] n) {
        long[] m = new long[16];
        long[] t = n.clone();
        car25519(t);
        car25519(t);
        car25519(t);
        for (int j = 0; j < 2; j++) {
            m[0] = t[0] - 0xffed;
            for (int i = 1; i < 15; i++) {
                m[i] = t[i] - 0xffff - ((m[i - 1] >> 16) & 1);
                m[i - 1] &= 0xffff;
            }
            m[15] = t[15] - 0x7fff - ((m[14] >> 16) & 1);
            int b = (int) ((m[15] >> 16) & 1);
            m[14] &= 0xffff;
            sel25519(t, m, 1 - b);
        }
        for (int i = 0; i < 16; i++) {
            o[2 * i] = (byte) t[i];
            o[2 * i + 1] = (byte) (t[i] >> 8);
        }
    }

    private static void unpack25519(long[] o, byte[] n) {
        for (int i = 0; i < 16; i++) o[i] = (n[2 * i] & 0xff) + ((long) (n[2 * i + 1] & 0xff) << 8);
        o[15] &= 0x7fff;
    }

    private static void add(long[] o, long[] a, long[] b) {
        for (int i = 0; i < 16; i++) o[i] = a[i] + b[i];
    }

    private static void sub(long[] o, long[] a, long[] b) {
        for (int i = 0; i < 16; i++) o[i] = a[i] - b[i];
    }

    private static void mul(long[] o, long[] a, long[] b) {
        long[] t = new long[31];
        for (int i = 0; i < 16; i++) {
            for (int j = 0; j < 16; j++) t[i + j] += a[i] * b[j];
        }
        for (int i = 0; i < 15; i++) t[i] += 38 * t[i + 16];
        System.arraycopy(t, 0, o, 0, 16);
        car25519(o);
        car25519(o);
    }

    private static void inv25519(long[] o, long[] in) {
        long[] c = in.clone();
        for (int a = 253; a >= 0; a--) {
            mul(c, c, c);
            if (a != 2 && a != 4) mul(c, c, in);
        }
        System.arraycopy(c, 0, o, 0, 16);
    }

    static byte[] scalarMult(byte[] n, byte[] p) {
        byte[] z = new byte[32];
        System.arraycopy(n, 0, z, 0, 31);
        z[31] = (byte) ((n[31] & 127) | 64);
        z[0] &= (byte) 248;
        long[] x = new long[16];
        unpack25519(x, p);
        long[] a = new long[16];
        long[] b = x.clone();
        long[] c = new long[16];
        long[] d = new long[16];
        long[] e = new long[16];
        long[] f = new long[16];
        a[0] = 1;
        d[0] = 1;
        for (int i = 254; i >= 0; i--) {
            int r = ((z[i >>> 3] & 0xff) >>> (i & 7)) & 1;
            sel25519(a, b, r);
            sel25519(c, d, r);
            add(e, a, c);
            sub(a, a, c);
            add(c, b, d);
            sub(b, b, d);
            mul(d, e, e);
            mul(f, a, a);
            mul(a, c, a);
            mul(c, b, e);
            add(e, a, c);
            sub(a, a, c);
            mul(b, a, a);
            sub(c, d, f);
            mul(a, c, D121665);
            add(a, a, d);
            mul(c, c, a);
            mul(a, d, f);
            mul(d, b, x);
            mul(b, e, e);
            sel25519(a, b, r);
            sel25519(c, d, r);
        }
        inv25519(c, c);
        mul(a, a, c);
        byte[] q = new byte[32];
        pack25519(q, a);
        return q;
    }

    static byte[] scalarMultBase(byte[] n) {
        return scalarMult(n, NINE);
    }
}
