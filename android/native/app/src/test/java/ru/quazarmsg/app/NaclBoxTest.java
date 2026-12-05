package ru.quazarmsg.app;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

import org.junit.Test;

/** NaclBox побайтно совпадает с tweetnacl сайта: векторы — src/test/make-nacl-vectors.cjs. */
public class NaclBoxTest {
    private static byte[] hex(String s) {
        if (s.equals("-")) return new byte[0];
        byte[] out = new byte[s.length() / 2];
        for (int i = 0; i < out.length; i++) out[i] = (byte) Integer.parseInt(s.substring(2 * i, 2 * i + 2), 16);
        return out;
    }

    private static List<String[]> vectors() throws Exception {
        List<String[]> out = new ArrayList<>();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(
            NaclBoxTest.class.getResourceAsStream("/nacl-vectors.txt"), StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                if (!line.trim().isEmpty()) out.add(line.trim().split(" "));
            }
        }
        return out;
    }

    /** «Случайные» байты по очереди из списка — как будто их выдал генератор. */
    private static NaclBox.Random fixed(byte[]... chunks) {
        return new NaclBox.Random() {
            int next = 0;

            @Override
            public void next(byte[] out) {
                byte[] chunk = chunks[next++];
                assertEquals(out.length, chunk.length);
                System.arraycopy(chunk, 0, out, 0, out.length);
            }
        };
    }

    @Test
    public void matchesTweetnacl() throws Exception {
        List<String[]> all = vectors();
        assertEquals(60, all.size());
        for (String[] v : all) {
            byte[] ephSk = hex(v[0]), nonce = hex(v[1]), recipient = hex(v[2]), msg = hex(v[3]);
            byte[] ephPk = hex(v[4]), boxed = hex(v[5]);
            assertArrayEquals("публичный ключ", ephPk, NaclBox.scalarMultBase(ephSk));
            assertArrayEquals("nacl.box, длина " + msg.length, boxed, NaclBox.box(msg, nonce, recipient, ephSk));

            byte[] sealed = NaclBox.seal(msg, recipient, fixed(ephSk, nonce));
            assertEquals(56 + boxed.length, sealed.length);
            byte[] head = new byte[32];
            System.arraycopy(sealed, 0, head, 0, 32);
            assertArrayEquals(ephPk, head);
        }
    }

    @Test
    public void enc2HasBothBoxesWithLengths() throws Exception {
        String[] a = vectors().get(1), b = vectors().get(2);
        byte[] recipient = hex(a[2]), sender = hex(b[2]);
        byte[] body = NaclBox.enc2("ок", recipient, sender, fixed(hex(a[0]), hex(a[1]), hex(b[0]), hex(b[1])));
        int one = 56 + 16 + "ок".getBytes(StandardCharsets.UTF_8).length;
        assertEquals(4 + one + 4 + one, body.length);
        assertEquals(one, ((body[0] & 0xff) << 24) | ((body[1] & 0xff) << 16) | ((body[2] & 0xff) << 8) | (body[3] & 0xff));
        assertEquals(one, body[4 + one + 3] & 0xff);
    }
}
