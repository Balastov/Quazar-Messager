// Векторы для NaclBoxTest: tweetnacl (как на сайте) — эталон. Запуск из корня репозитория:
//   node android/native/app/src/test/make-nacl-vectors.cjs > android/native/app/src/test/resources/nacl-vectors.txt
const nacl = require("../../../../../web/node_modules/tweetnacl");
const hex = (b) => Buffer.from(b).toString("hex") || "-";
// Детерминированные «случайные» байты, чтобы файл не менялся от запуска к запуску.
let seed = 0x9e3779b9;
const bytes = (n) => Uint8Array.from({ length: n }, () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 16) & 0xff);
const lengths = [0, 1, 15, 16, 17, 31, 32, 33, 63, 64, 65, 127, 128, 129, 200, 1000, 4095];
const out = [];
for (let i = 0; i < 60; i++) {
  const ephSk = bytes(32), nonce = bytes(24), recipient = nacl.box.keyPair.fromSecretKey(bytes(32));
  const msg = i === 59 ? Buffer.from("Привет! Ответ из уведомления 👋", "utf8") : bytes(lengths[i % lengths.length]);
  const ephPk = nacl.scalarMult.base(ephSk);
  const boxed = nacl.box(msg, nonce, recipient.publicKey, ephSk);
  out.push([hex(ephSk), hex(nonce), hex(recipient.publicKey), hex(msg), hex(ephPk), hex(boxed)].join(" "));
}
console.log(out.join("\n"));
