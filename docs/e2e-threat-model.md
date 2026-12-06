# E2E Threat Model — Quazar

## Goal

Protect **message content** in direct chats from the server and passive network observers.
This is not a full Signal Protocol deployment.

## Assets

- Message plaintext (direct chats)
- Identity seed / private key material on the device
- Password-protected key backup ciphertext

## Adversaries

| Adversary | In scope? | Mitigations |
|-----------|-----------|-------------|
| Honest-but-curious server | Yes | ENC1/ENC2 ciphertext only; backup is AES-GCM ciphertext |
| Network eavesdropper | Yes | TLS (deploy requirement) + E2E payload |
| Server pubkey MITM | Partially | TOFU + safety numbers; key-change block only for keys the user verified (see 3) |
| XSS / malicious extension | Partially | Seed in IndexedDB (not localStorage string); CSP recommended. **Not fully solved** — XSS can still abuse crypto APIs in-page |
| Lost device | Partially | Encrypted backup + rotate; no remote wipe yet |
| Metadata observer | No | Server sees who talks to whom, when, sizes |
| Group E2E | No | Groups are explicitly plaintext |

## Guarantees (after phases 1–4)

1. Direct messages are encrypted client-side (`ENC2`: recipient + sender boxes; legacy `ENC1` still decrypts) when peer key exists.
2. No silent plaintext fallback for direct chats.
3. Peer key change is visible. Since 2026-12-06 (WhatsApp model, the owner's decision): if the user never verified the old key, the new one is accepted automatically (`rekeyed`) — sending is not blocked. Since 2026-12-06 the chat shows no notice for this (the status is in «⋯ → Проверка шифрования»). If the old key was verified (safety number / QR), sending is blocked until the user confirms the new key (`changed`). Consequence: a server that swaps the key of an unverified contact is detected only by users who compare safety numbers.
4. Users can verify fingerprints out-of-band.
5. Password-protected backup can restore keys on a new browser profile.
6. Key rotation requires fresh confirmation: a one-time phone/Yandex proof for phone-verified accounts, or the legacy password/Yandex proof for unverified accounts. Forced public-key replacement uses the same check. Direct partners are notified.

## Non-guarantees

- Notification filtering may expose recipient IDs of explicit mentions as metadata. Direct-message plaintext is never included in server-generated Web Push payloads.

- E2E does **not** fully protect against XSS on the Quazar origin.
- Groups are **not** end-to-end encrypted.
- Forward secrecy is limited to ephemeral sender keys per message; no Double Ratchet.
- Old keys come back by themselves (2026-12-06, `web/src/crypto/keyArchive.ts`, table `key_archives`): a device that holds the current account key and older account keys uploads the older ones sealed with `nacl.box` from the account key to itself (`KAR1:` + base64(nonce + box)). Only a holder of the current account secret can open or forge such a package; the server stores it but can neither read it nor plant its own keys. Any device that gets the current key (pairing, passkey, recovery password) then imports the old keys and reads the old history. Trade-off: whoever later obtains the current account secret also gets the older keys — the same as with pairing, which already transfers archived keys.
- Linked devices can receive the current identity and eligible archived identities through an explicitly approved encrypted pairing. See [DEVICE-PAIRING.md](DEVICE-PAIRING.md). Revoking a session blocks future server access; it does not erase already downloaded messages or private keys.

## Operational requirements

- Set a strong `JWT_SECRET`.
- Set `CORS_ORIGINS` to explicit frontend origins in production (not `*`).
- Terminate TLS in front of API and web.
- Prefer a Content-Security-Policy on the web app host that blocks inline scripts and unknown origins.
