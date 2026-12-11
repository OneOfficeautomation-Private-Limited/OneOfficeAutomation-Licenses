# signing

The signing bridge (plan 6.3, API section 3.2), to the letter: `POST /api/signing/challenge`, `POST /api/signing/token`,
`GET /api/signing/queue`, `POST /api/signing/upload`. Challenges and tokens are kept only as SHA-256 hashes; a challenge
works once (it is used up by any answer); calls are rate-limited per address and per device; a switched-off device
gets 401 (and its tokens stop working).

- Switch: `SIGNING=off`.
- Tables: `signing_devices` (public key, fingerprint), `signing_challenges`, `signing_tokens`, `signing_queue` (terms,
  the file, SHA-256, refused uploads).
- Permissions: `signing.view`, `signing.manage`. Pages: `/signing` (queue, CSV, cancel), `/signing/devices` (add,
  switch off, CSV).
- The upload check: format `ooa-license-1`; Ed25519 signature over the Base64-decoded payload with
  `config.vendorPublicKey`; every term against the queue item (`lib/licence.mjs` `compareTerms`: an absent notes,
  install_id or features equals an empty one). Refused: 422 `signature` | `terms_differ` | `format`, logged as
  `signing.refused`. Already signed: 409.
- Listens: `request.approved` → a queue item. Sends: `licence.signed` (see register's contract).

Interface `api(S)`: `waiting()` → `[{ queue_id, request, licence, summary }]`;
`accept(queueId, fileText, { user, ip, source })` → `{ status, body }`, exactly as the upload API answers.
