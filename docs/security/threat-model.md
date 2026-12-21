# VacciChain Threat Model

**Version:** 1.3  
**Date:** 2026-04-28  
**Status:** Active — must be reviewed and updated before mainnet launch  
**Scope:** Soroban smart contract, Node.js backend API, React frontend, Python analytics service, Soroban RPC / Horizon providers, backend database, CI/CD pipeline, AWS hosting environment

---

## 1. Assets

| Asset | Location | Sensitivity |
|---|---|---|
| Vaccination records (soulbound NFTs) | On-chain (Soroban contract storage) | High — medical data |
| Patient wallet addresses | On-chain + backend indexer DB | Medium — pseudonymous but linkable |
| Admin secret key (`ADMIN_SECRET_KEY`) | Backend environment / secrets manager | Critical — controls issuer list and contract upgrades |
| Issuer secret key (`ISSUER_SECRET_KEY`) | Backend environment / secrets manager | High — signs all mint/revoke transactions |
| SEP-10 server key (`SEP10_SERVER_KEY`) | Backend environment | High — signs auth challenges |
| JWT secret (`JWT_SECRET`) | Backend environment | High — forging it grants arbitrary role claims |
| Verifier API keys | Backend SQLite DB (`api_keys` table) | Medium — grants bulk verification access |
| SEP-10 nonces | In-memory nonce store | Medium — single-use; expiry limits window |
| Audit log (`audit.log`) | Backend filesystem | Medium — append-only NDJSON with hash chaining (tamper-evident); contains wallet + action history |
| Backend indexer SQLite DB | Backend filesystem | Medium — indexed on-chain events cache |
| Contract WASM / upgrade path | On-chain deployer | Critical — malicious upgrade replaces all logic |

---

## 2. Threat Actors

| Actor | Access | Motivation |
|---|---|---|
| External attacker | Public endpoints, on-chain read | Forge records, DoS, data harvest |
| Malicious patient | Valid patient JWT, own wallet | Access other patients' data, spam registration |
| Malicious issuer | Valid issuer JWT + on-chain issuer key | Mint fraudulent records, spam, extort patients |
| Compromised backend | Holds `ADMIN_SECRET_KEY`, `ISSUER_SECRET_KEY`, `JWT_SECRET` | Full system takeover |
| Rogue admin | Holds admin key | Add malicious issuers, upgrade contract to backdoor |
| Malicious verifier | Valid API key | Bulk harvest patient vaccination status |
| Supply-chain attacker | npm / pip / cargo dependency | Inject malicious code into build artifacts |
| Insider (healthcare provider) | Physical access to issuer credentials | Mint records for unvaccinated patients |
| Malicious RPC provider | Sees all submitted transactions; can withhold, reorder, or censor | Censor writes, front-run, infer patient activity |
| Cloud/AWS attacker | Misconfigured IAM, exposed metadata service, leaked CI credentials | Pivot to secrets manager, exfiltrate DB, tamper with deployments |
| CI/CD attacker | Pull request, dependency, or workflow file | Inject code into release artifacts, exfiltrate deploy secrets |
| Malicious database reader | Filesystem or backup access to SQLite DB | Harvest wallet addresses, API keys, audit history |
=======

---

## 3. Trust Boundaries

```
┌─────────────────────────────────────────────────────────────────────┐
│  UNTRUSTED (public internet)                                        │
│                                                                     │
│   Browser / Freighter wallet          Third-party verifiers         │
│         │                                      │                    │
└─────────┼──────────────────────────────────────┼────────────────────┘
          │ HTTPS                                 │ HTTPS + X-API-Key
┌─────────▼──────────────────────────────────────▼────────────────────┐
│  SEMI-TRUSTED (backend perimeter — Docker internal network)         │
│                                                                     │
│   Node.js Express API (port 4000)                                   │
│   Python FastAPI analytics (port 8001)  ──────► backend:4000        │
│                                                                     │
│   Both services hold secret keys and must be treated as high-value  │
│   targets. Compromise here = compromise of all off-chain controls.  │
└─────────────────────────────────────────────────────────────────────┘
          │ Soroban RPC / Horizon
┌─────────▼───────────────────────────────────────────────────────────┐
│  TRUSTED (Stellar network — on-chain enforcement)                   │
│                                                                     │
│   Soroban smart contract                                            │
│   • Issuer allowlist enforced at contract level                     │
│   • Patient allowlist enforced at contract level                    │
│   • Soulbound: transfer() always reverts                            │
│   • Admin two-step transfer with 24-hour expiry                     │
│                                                                     │
│   No backend path can override contract-level rules.                │
└─────────────────────────────────────────────────────────────────────┘
```

Key boundary: **on-chain vs. off-chain**. The contract is the source of truth. The backend is a convenience layer — it can be compromised without forging on-chain records, but it can mint fraudulent records if `ISSUER_SECRET_KEY` is leaked.

### 3.1 Boundary Inventory

Every trust boundary in scope is listed below with a pointer to the section that documents its assets, actors, abuse cases, mitigations, and residual risks.

| # | Boundary | Trust level | Primary assets at risk | Detailed analysis |
|---|---|---|---|---|
| TB-1 | Browser / Freighter wallet ↔ Frontend | Untrusted client | JWT, wallet signatures, patient identity | §4.3, §4.8 |
| TB-2 | Frontend / verifiers ↔ Backend API | Semi-trusted perimeter | `JWT_SECRET`, `ISSUER_SECRET_KEY`, `ADMIN_SECRET_KEY`, verifier API keys | §4.2, §4.8 |
| TB-3 | Backend ↔ Soroban RPC / Horizon provider | Third-party dependency | Transaction integrity, availability, metadata leakage | §4.8 |
| TB-4 | Backend / RPC ↔ Soroban contract | On-chain enforcement | Vaccination records, issuer allowlist, admin authority | §4.1, §4.5 |
| TB-5 | Analytics service ↔ Backend API | Semi-trusted perimeter | Bulk verification data, issuer activity | §4.4, §4.8 |
| TB-6 | Backend ↔ Database (SQLite + audit log) | Trusted storage | API keys, indexer cache, audit trail | §4.8 |
| TB-7 | Repository ↔ CI/CD pipeline | Build-time trust | Release artifacts, deploy credentials, signing keys | §4.8 |
| TB-8 | CI/CD ↔ AWS hosting environment | Cloud control plane | Secrets manager entries, IAM roles, network exposure | §4.8 |

---

## 4. STRIDE Analysis

### 4.1 Soroban Smart Contract

| ID | STRIDE | Threat | Mitigation | Residual Risk |
|---|---|---|---|---|
| C-S1 | Spoofing | Attacker impersonates an authorized issuer to call `mint_vaccination` | `issuer.require_auth()` in `mint.rs`; issuer must sign the invocation with their private key | Low — requires key compromise |
| C-S2 | Spoofing | Attacker impersonates admin to call `add_issuer` or `upgrade` | `admin.require_auth()` on every admin function | Low — requires admin key compromise |
| C-T1 | Tampering | Attacker modifies a vaccination record after minting | Records stored in persistent contract storage; no update path exists — only `revoke_vaccination` (marks revoked, never deletes) | None |
| C-T2 | Tampering | Malicious contract upgrade replaces all logic | `upgrade()` requires admin auth + emits `upgraded` event; two-step admin transfer limits key handoff risk | Medium — admin key compromise enables this |
| C-T3 | Tampering | Revocation scope ambiguity — verifiers disagree on whether revocation affects a single record, the whole wallet, or the issuer's permission | Revocation is defined as **record-scoped and irreversible**: `revoke_vaccination` marks exactly one record revoked (never deletes, never cascades to other records or to the wallet), emits `VaccinationRevoked` with the record id, and `verify_vaccination` returns per-record status. Issuer permission is revoked only via the separate `remove_issuer` path. Contract and API specs must state this scope explicitly | Medium — until specs are formalized, integrators may over-interpret revocation |
| C-T4 | Tampering | Duplicate-record detection bypassed via formatting variants (case, whitespace, unicode normalization, vaccine-name aliases) or concurrent mint calls | Duplicate key definition (patient wallet + normalized vaccine code + dose number) must be documented and normalized identically in API and contract; contract-level uniqueness check is authoritative and atomic within a single invocation | Medium — normalization rules not yet formalized across layers |
| C-T5 | Tampering | Invalid issuer lifecycle transition (e.g., re-adding a removed issuer, handoff to a non-admin) leaves stale or escalated permissions | Issuer state machine (active → removed → re-added) and admin handoff transitions must be explicitly enumerated; disallowed transitions revert; repeated operations have defined idempotent-or-error semantics and emit events | Medium — state machine tests pending |
| C-R1 | Repudiation | Issuer denies minting a record | All mint/revoke/issuer-add/admin actions emit on-chain events (`VaccinationMinted`, `VaccinationRevoked`, `IssuerAdded`, etc.) | Low |
| C-R2 | Repudiation | Admin denies initiating a key rotation or recovery | Recovery/rotation proposals, acceptances, cancellations, and expiries must emit events and be recorded in the audit log | Medium — recovery flow not yet implemented |
| C-I1 | Information Disclosure | Patient vaccination history exposed to anyone | `verify_vaccination` is intentionally public (by design — verifiers need it); wallet addresses are pseudonymous | Medium — acceptable by design; patients should be aware |
| C-D1 | Denial of Service | Spam `register_patient` or `batch_verify` to exhaust contract storage / compute | `batch_verify` capped at 100 wallets; per-patient record limit (50) enforced in `mint.rs` | Low |
| C-D2 | Denial of Service | Attacker fills issuer list to degrade `get_all_issuers` pagination | Only admin can add issuers | Low |
| C-E1 | Elevation of Privilege | Non-admin calls `add_issuer` or `upgrade` | `admin.require_auth()` enforced; Soroban auth model rejects mismatched signers | None |
| C-E2 | Elevation of Privilege | Soulbound bypass — transfer NFT to another wallet | `transfer()` always returns `SoulboundToken` (error 15); no alternative transfer path. Full operation-by-operation enforcement matrix in §4.5 | Low — see §4.5 for residual integration paths |
| C-E3 | Elevation of Privilege | Double-initialization to replace admin | `AlreadyInitialized` check on `initialize()` | None |
| C-D3 | Denial of Service | Oversized vaccine names, metadata, issuer lists, or patient histories exhaust Soroban CPU/memory/ledger-entry limits | Every public argument and stored collection has a documented maximum enforced before any write; boundary tests cover zero, max, and max+1 (§4.7) | Low |

### 4.2 Backend API (Node.js / Express)

| ID | STRIDE | Threat | Mitigation | Residual Risk |
|---|---|---|---|---|
| B-S1 | Spoofing | Attacker replays a captured SEP-10 signed transaction to obtain a JWT | Nonces are single-use (`nonceStore.consume`); challenges expire after 5 minutes (tx `setTimeout(300)`) | Low |
| B-S2 | Spoofing | Attacker forges a JWT to claim `issuer` role | JWTs signed with `JWT_SECRET` (HS256); `authMiddleware` validates `sub`, `role`, `wallet`, `exp` claims | Low — depends on `JWT_SECRET` secrecy |
| B-S3 | Spoofing | Attacker submits a crafted SEP-10 transaction with a fake server signature | `verifyChallenge` checks server signature against `SEP10_SERVER_KEY` before accepting | Low |
| B-T1 | Tampering | Attacker injects malicious wallet address into `/vaccination/issue` body | `wallet.js` middleware validates Stellar public key format (starts with `G`, 56 chars); Soroban contract re-validates | Low |
| B-T2 | Tampering | Attacker tampers with audit log to hide actions | Audit log is append-only NDJSON; no delete endpoint exists | Medium — filesystem access enables tampering; use write-once storage in production |
| B-R1 | Repudiation | Issuer denies calling `/vaccination/issue` | `auditLog.js` middleware records every mutating request with wallet, role, endpoint, timestamp, and response status | Low |
| B-I1 | Information Disclosure | Secret keys leaked via error responses or logs | `config.js` validates env vars at startup; logger uses structured JSON (no raw error stack to client); request/error log serializers redact sensitive headers (`Authorization`, `X-API-Key`, cookies) and payload fields (`secret`, `secretKey`, `signedTx`, `jwt`, `apiKey`), and health endpoints omit internal detail (issue #58) | Low — redaction covered by automated tests asserting representative secrets never appear in emitted log records |
| B-I2 | Information Disclosure | CORS misconfiguration exposes API to arbitrary origins | CORS configured in `app.js`; verify allowed origins are restricted in production | Medium — confirm production CORS allowlist |
| B-D1 | Denial of Service | Flood `/auth/sep10` to exhaust Horizon account sequence numbers | Rate limiters on auth, public verification, onboarding, and batch verification use a trusted client identity resolver: `req.ip` is only trusted when the request comes from a configured trusted proxy (`TRUSTED_PROXIES` / Express `trust proxy`), otherwise the socket address is used. Responses include documented `Retry-After` and `RateLimit-*` headers (issue #55) | Low — spoofed `X-Forwarded-For` from untrusted peers is ignored; covered by tests |
| B-D2 | Denial of Service | Oversized request body crashes the parser | `body-limit` middleware enforced (tested in `body-limit.test.js`) | Low |
| B-D4 | Denial of Service | Unbounded record histories or batch inputs exhaust memory, CPU, or response bandwidth | Public record responses are paginated/truncated to a documented maximum; batch requests are capped at a documented maximum size and rejected above it; boundary behavior tested at, below, and above each limit | Low |
| B-D3 | Denial of Service | Soroban RPC unavailability blocks all minting | `withRetry` in `soroban.js` retries with exponential backoff up to `SOROBAN_RPC_MAX_RETRIES` | Medium — no circuit breaker; prolonged RPC outage blocks all writes |
| B-D4 | Denial of Service | Distributed deployment bypasses per-IP limits because each instance counts independently | Per-instance in-memory counters; document that multi-instance deployments must front the API with a shared limiter (e.g., nginx `limit_req` or Redis-backed store) | Medium — single-instance limits only; see OR-10 |
| B-T3 | Tampering | Corrupt or inaccessible indexer DB silently replaced with an empty database, hiding data loss | Startup and readiness checks validate schema version, required tables, and DB accessibility; corruption raises an actionable operator alert and fails fast instead of initializing an empty replacement (issue #63) | Low |
| B-T4 | Tampering | Ambiguous or offset-bearing vaccination dates shift across time zones, misrepresenting record dates | API schema documents date-only (`YYYY-MM-DD`, interpreted as UTC calendar date) versus timestamp (RFC 3339 with explicit offset, normalized to UTC) fields and rejects ambiguous values (issue #64) | Low |
| B-E1 | Elevation of Privilege | Patient JWT used to call issuer-only `/vaccination/issue` | `issuerMiddleware` checks `req.user.role === 'issuer'` after `authMiddleware` | Low |
| B-E2 | Elevation of Privilege | Verifier API key used to call authenticated patient/issuer routes | Verifier routes use `verifierApiKey` middleware, not JWT; separate middleware chains | Low |
| B-E3 | Elevation of Privilege | `ADMIN_SECRET_KEY` used for `register_patient` on behalf of patient | `register_patient` calls `patient.require_auth()` on-chain — backend cannot satisfy this with admin key alone. **Frontend must build an unsigned tx and have the patient sign via Freighter before mainnet.** | **High — must fix before mainnet** |

### 4.3 Frontend (React / Freighter)

| ID | STRIDE | Threat | Mitigation | Residual Risk |
|---|---|---|---|---|
| F-S1 | Spoofing | Phishing site mimics VacciChain to steal wallet signatures | Freighter shows the domain before signing; users must verify the URL | Medium — user education required |
| F-S2 | Spoofing | XSS injects script to exfiltrate JWT from localStorage | JWTs should be stored in `httpOnly` cookies, not localStorage; review current storage mechanism | **High — verify JWT storage before mainnet** |
| F-T1 | Tampering | Attacker intercepts API responses to display false vaccination status | HTTPS in transit; on-chain verification is the authoritative source — `VerifyPage` calls `/verify/:wallet` which reads from contract | Low |
| F-I1 | Information Disclosure | Patient's wallet address exposed in browser history via URL params | Verify page uses wallet address in URL — acceptable for public verification; no private data in URL | Low |
| F-D1 | Denial of Service | Freighter extension unavailable blocks all wallet operations | `FreighterBanner` component warns users when extension is not detected | Low |
| F-E1 | Elevation of Privilege | Frontend bypasses issuer check to call mint endpoint | Backend `issuerMiddleware` enforces role server-side; frontend check is UI-only | None |

### 4.4 Python Analytics Service

| ID | STRIDE | Threat | Mitigation | Residual Risk |
|---|---|---|---|---|
| A-S1 | Spoofing | Unauthenticated caller accesses analytics endpoints | `/analytics/*` endpoints currently have no auth; `_bearer` variable is defined but not applied as a dependency in routes | **High — add auth before production** |
| A-T1 | Tampering | Attacker sends crafted event data to skew analytics | Analytics reads from backend `/events` endpoint (read-only); no write path into analytics | Low |
| A-I1 | Information Disclosure | Bulk harvest of issuer activity and anomaly data | No rate limiting on analytics endpoints; no auth (see A-S1) | High — blocked by fixing A-S1 |
| A-D1 | Denial of Service | Flood `/batch/verify` with 100-wallet requests to amplify load on backend | Batch capped at 100 wallets per request (documented limit; oversized batches rejected); no rate limit on the analytics service itself | Medium — add rate limiting |
| A-E1 | Elevation of Privilege | Analytics service calls backend with elevated privileges | Analytics only calls public `/verify/:wallet` and `/events`; no JWT or admin key used | Low |

### 4.5 Soulbound Enforcement Matrix (issue #75)

The soulbound guarantee is that **no public entry point can change the owner of an existing vaccination token**. The table below enumerates every public operation that could plausibly alter ownership, directly or through an integration path, and records the enforcement and the negative test that proves it.

| Operation | Ownership effect if unguarded | Enforcement | Negative test (must fail, no storage mutation, no event) |
|---|---|---|---|
| `transfer(from, to, token_id)` | Reassigns token to `to` | Always reverts with `SoulboundToken` (error 15) before any storage read/write | `test_transfer_reverts_soulbound` — asserts error 15, owner unchanged, no `Transfer` event |
| `transfer_from(spender, from, to, token_id)` | Reassigns token via allowance | Not implemented; any invocation fails with `UnknownFunction`/unsupported entry point | `test_transfer_from_unsupported` — asserts invocation fails, owner unchanged, no events |
| `approve` / `set_approval_for_all` | Grants a third party the right to move the token | Not implemented; no allowance storage key exists | `test_approve_unsupported` — asserts failure, no allowance entry created, no `Approval` event |
| `allowance(owner, spender)` | Leaks or implies transferability | Not implemented; returns nothing / unsupported | `test_allowance_unsupported` — asserts no allowance is ever non-zero |
| `clawback(from, token_id)` | Moves or destroys a token held by a patient | Not implemented; revocation is the only lifecycle action and it never changes `owner` | `test_clawback_unsupported` — asserts failure, owner unchanged, no events |
| `burn(token_id)` | Destroys token, enabling re-mint to a different wallet | Not implemented; `revoke_vaccination` only flips `revoked = true` and retains `owner` | `test_burn_unsupported` and `test_revoke_keeps_owner` — owner unchanged, record still present |
| `mint_vaccination` (re-mint to a new wallet for an existing record) | Duplicate/alternate ownership of the same vaccination | Requires `issuer.require_auth()`; per-patient record cap (50) enforced; duplicate record id rejected | `test_mint_duplicate_rejected` — asserts failure, original owner unchanged, no second `VaccinationMinted` event |
| `revoke_vaccination` then re-mint | Reassigns a revoked record to another wallet | Revoked records are terminal for that record id; re-mint with the same id fails | `test_remint_after_revoke_rejected` — asserts failure, storage unchanged, no events |
| `upgrade(new_wasm)` | Replaces logic with a transferable implementation | `admin.require_auth()`; emits `upgraded`; two-step admin transfer with 24h expiry | `test_upgrade_requires_admin` — non-admin call fails, WASM hash unchanged, no `upgraded` event |
| `set_admin` / `accept_admin` / `transfer_admin` | Rogue admin installs a transfer-enabling implementation | `admin.require_auth()`; pending admin must accept; 24h expiry | `test_admin_transfer_requires_auth`, `test_admin_transfer_expires` — unauthorized calls fail, admin unchanged |
| `add_issuer` / `remove_issuer` | Malicious issuer mints to arbitrary wallets | `admin.require_auth()`; emits `IssuerAdded`/`IssuerRemoved` | `test_add_issuer_requires_admin` — non-admin fails, issuer list unchanged, no event |
| `register_patient` | Registers a wallet the caller does not control | `patient.require_auth()` on-chain | `test_register_patient_requires_patient_auth` — admin-signed call fails, no patient entry created |
| `verify_vaccination` / `batch_verify` | Read-only; must never mutate | Pure read functions; no storage writes | `test_verify_is_read_only` — storage snapshot identical before/after, no events emitted |
| `initialize` (re-init to reset state) | Replaces admin/issuer state | `AlreadyInitialized` check | `test_double_initialize_rejected` — second call fails, admin unchanged |

**Integration paths reviewed:** backend `/vaccination/issue` and `/vaccination/revoke` (issuer-signed only), backend indexer (read-only event replay), Python analytics (read-only `/verify` and `/events`), and frontend Freighter flows (patient-signed `register_patient` only). No off-chain path can invoke a transfer-like operation because none exists on-chain.

**Test invariant:** every negative test above asserts three things — (1) the call fails with the expected error, (2) a storage snapshot taken before and after is byte-identical, and (3) no event is emitted (or, where an event is expected, it is not a misleading ownership event such as `Transfer`/`Approval`).

### 4.6 Privacy Field Classification (issue #76)

On-chain contract state is immutable and publicly readable, so every field is classified before storage. Policy: **no personally identifying information (PII) and no unnecessary clinical detail may be written on-chain.**

| Field | Where stored | Classification | Justification |
|---|---|---|---|
| `owner` (patient wallet `G...`) | On-chain | Pseudonymous identifier — allowed | Required for soulbound ownership; linkable but not directly identifying |
| `record_id` | On-chain | Non-sensitive — allowed | Opaque identifier |
| `vaccine_name` | On-chain | Clinical — allowed, bounded | Needed for verification; must be a standardized code/name, not free-text notes |
| `date_administered` | On-chain | Clinical — allowed | Required for validity checks |
| `issuer` (issuer wallet) | On-chain | Pseudonymous identifier — allowed | Needed for provenance |
| `revoked` / `revoked_at` | On-chain | Non-sensitive — allowed | Lifecycle state |
| Patient name, date of birth, address, phone, email | **Never on-chain** | PII — prohibited | Must live off-chain (if at all) under separate consent and retention policy |
| Free-text clinical notes, adverse-event details, diagnoses | **Never on-chain** | Sensitive clinical — prohibited | Not required for verification; store off-chain only |
| Document/ID numbers, insurance identifiers | **Never on-chain** | PII — prohibited | Not required for verification |

**Residual linkability risks (documented, accepted with mitigations):**
- Wallet addresses are persistent pseudonyms; correlating a wallet across issuers reveals a vaccination history. Mitigation: patients may use distinct wallets per context; verification endpoints return only the minimum fields.
- `date_administered` plus issuer identity can narrow a patient's location/time window. Mitigation: dates are day-granularity only; no timestamps.
- Public `verify_vaccination` enables enumeration of a known wallet's status. Mitigation: rate limiting on backend verification routes; on-chain reads are inherently public and this is accepted by design.
- Event logs (`VaccinationMinted`, etc.) duplicate on-chain fields and are permanently retained. Mitigation: events carry only the same minimized fields listed above.

Privacy review sign-off is required before mainnet (see §6).

### 4.7 Input and Collection Bound Policy (issue #77)

Every public argument and stored collection has a documented maximum, enforced **before** any storage write, to prevent oversized inputs from exceeding Soroban CPU/memory/ledger-entry limits (DoS mitigation, C-D3).

| Input / collection | Maximum | Enforcement point | Boundary tests |
|---|---|---|---|
| `vaccine_name` length | 64 bytes | `mint.rs` validation | zero, 64, 65 |
| record metadata / notes length | 256 bytes | `mint.rs` validation | zero, 256, 257 |
| `batch_verify` wallet count | 100 | `batch_verify` guard | zero, 100, 101 |
| Records per patient | 50 | `mint.rs` per-patient cap | 0, 50, 51 |
| Issuer list size | 100 | `add_issuer` guard | 0, 100, 101 |
| Patient history page size | 50 | pagination guard | 0, 50, 51 |
| Wallet address length | exactly 56 chars, `G` prefix | shared validator | malformed, valid, over-length |

Boundary tests assert that zero and maximum-valid inputs succeed, and one-over-limit inputs fail with a validation error **without mutating storage or emitting events**.

### 4.8 Extended Boundary Analysis (issue #185)

The sections above cover the contract, backend, frontend, and analytics service in STRIDE detail. This section completes the system-wide review by documenting the remaining boundaries — browser wallets, RPC providers, database, CI, and AWS — using the same structure: **assets, actors, abuse cases, mitigations, residual risks**.

#### 4.8.1 Browser Wallet Boundary (TB-1)

**Assets:** patient/issuer private keys (never leave the extension), signed transaction envelopes, SEP-10 challenge signatures, session JWT, wallet address.

**Actors:** external attacker (phishing, XSS), malicious browser extension, malicious patient, compromised dependency in the frontend bundle.

**Abuse cases:**
- Phishing domain requests a signature on a transaction the user believes is a login.
- XSS in the frontend reads a JWT from `localStorage` and exfiltrates it.
- Malicious npm dependency in the frontend bundle intercepts `signTransaction` results.
- Attacker tricks a patient into signing `register_patient` for a wallet they do not control.

**Mitigations:** Freighter displays the requesting domain and transaction details before signing; SEP-10 challenges are domain-bound and expire after 5 minutes; backend enforces role checks server-side (F-E1); CSP and dependency review on the frontend bundle; JWT storage review tracked as OR-3.

**Residual risks:** user approval fatigue on signature prompts; extension compromise is outside our control; frontend supply-chain risk is only partially mitigated by lockfiles and review (see §4.8.6).

#### 4.8.2 API Boundary (TB-2)

**Assets:** `JWT_SECRET`, `ISSUER_SECRET_KEY`, `ADMIN_SECRET_KEY`, `SEP10_SERVER_KEY`, verifier API keys, patient wallet addresses, audit log.

**Actors:** external attacker, malicious patient, malicious issuer, malicious verifier, compromised backend process.

**Abuse cases:**
- Forged JWT granting `issuer` role (B-S2).
- Replay of a captured SEP-10 signed transaction (B-S1).
- Bulk harvesting of vaccination status via verifier API keys.
- Credential stuffing against `/auth/sep10` to exhaust Horizon sequence numbers (B-D1).
- Error responses or logs leaking secret material (B-I1).

**Mitigations:** HS256 JWTs with validated claims; single-use nonces with 5-minute expiry; server-signature verification on challenges; role-separated middleware chains (`authMiddleware`, `issuerMiddleware`, `verifierApiKey`); trusted-proxy-aware rate limiting with `Retry-After` headers; structured logging with redaction of sensitive headers and payload fields; body-size limits; CORS allowlist (OR-7).

**Residual risks:** per-instance rate limiting (OR-13); redaction is allowlist-based and must be extended for new endpoints (OR-14); `JWT_SECRET` compromise remains a full off-chain takeover until rotated.

#### 4.8.3 RPC / Horizon Provider Boundary (TB-3)

**Assets:** submitted transaction envelopes, transaction results, account sequence numbers, event streams used by the indexer, timing/activity metadata.

**Actors:** malicious or compromised RPC provider, network attacker, external attacker abusing provider quotas.

**Abuse cases:**
- Provider censors or withholds `mint_vaccination` / `revoke_vaccination` submissions, blocking writes.
- Provider reorders or delays submissions to influence event ordering observed by the indexer.
- Provider logs correlate patient wallet addresses with issuer activity (metadata leakage).
- Provider returns stale or fabricated simulation results, causing the backend to submit failing transactions.
- Provider outage blocks all writes (B-D3).

**Mitigations:** `withRetry` with exponential backoff in `soroban.js`; transaction results are verified against the contract's authoritative state rather than trusting provider responses; indexer replays events from ledger data and validates against contract reads; provider endpoints are configurable so a secondary provider can be swapped in; no secret keys are ever sent to the provider (only signed envelopes).

**Residual risks:** no circuit breaker or automatic provider failover (OR-8); a provider can still observe which wallets transact and when — this is inherent to public ledger submission and accepted; provider-side censorship cannot be prevented, only detected via failed submission monitoring.

#### 4.8.4 Contract Boundary (TB-4)

Covered in detail in §4.1 and the soulbound enforcement matrix in §4.5. Summary of boundary-specific residual risks: admin key compromise enables malicious upgrade (C-T2, OR-4); soulbound guarantees depend on the absence of transfer entry points and must be re-verified on every upgrade (OR-11); revocation scope and duplicate-detection normalization must be formalized across contract and API (C-T3, C-T4).

#### 4.8.5 Analytics Service Boundary (TB-5)

**Assets:** aggregated issuer activity, anomaly data, backend `/events` and `/verify/:wallet` responses, service availability.

**Actors:** unauthenticated external caller, malicious verifier, external attacker.

**Abuse cases:**
- Unauthenticated access to `/analytics/*` endpoints (A-S1).
- Bulk harvest of issuer activity and anomaly data (A-I1).
- Amplification of load on the backend via `/batch/verify` (A-D1).

**Mitigations:** analytics is read-only against backend public endpoints and holds no JWT or admin key (A-E1); batch requests capped at 100 wallets; service runs on the internal Docker network only.

**Residual risks:** authentication is not yet wired (OR-2) and there is no rate limiting on the service itself (OR-6); until both are fixed the service must not be exposed outside the internal network.

#### 4.8.6 Database Boundary (TB-6)

**Assets:** `api_keys` table (verifier API keys), indexer cache of on-chain events, `audit.log` (append-only NDJSON with hash chaining), SQLite database file and backups.

**Actors:** compromised backend process, insider with filesystem access, attacker with backup access, accidental operator error.

**Abuse cases:**
- Reading `api_keys` to harvest verifier credentials.
- Deleting or truncating `audit.log` to hide issuer actions (B-T2).
- Replacing the indexer DB with an empty file, silently hiding data loss (B-T3).
- Exfiltrating a backup containing wallet addresses and audit history.
- SQL injection through unparameterized queries in new endpoints.

**Mitigations:** API keys are stored server-side and never returned by list endpoints; audit log is append-only with hash chaining so tampering is detectable; startup and readiness checks validate schema version, required tables, and DB accessibility and fail fast on corruption (B-T3); all queries use parameterized statements; database file permissions restricted to the service user; backups encrypted at rest in the AWS environment (§4.8.7).

**Residual risks:** hash chaining detects tampering but not wholesale replacement of the file (OR-5); filesystem access by the service process means a compromised backend can still write to the DB; backup retention and restore procedures require documented testing.

#### 4.8.7 CI/CD Boundary (TB-7)

**Assets:** source repository, build artifacts (backend image, contract WASM, frontend bundle), deploy credentials, signing keys used in release, test fixtures.

**Actors:** supply-chain attacker (malicious npm/pip/cargo package), attacker with PR or workflow-file write access, compromised maintainer account.

**Abuse cases:**
- Malicious dependency executes during `npm install` / `pip install` and exfiltrates CI secrets.
- Attacker opens a PR that modifies a workflow file to print secrets or publish a backdoored artifact.
- Compromised maintainer account pushes directly to the release branch.
- Contract WASM built from an unpinned revision differs from the audited artifact.
- Secrets committed to the repository or printed in CI logs.

**Mitigations:** dependency lockfiles with pinned versions; branch protection and required review on the default branch; workflow files require review like any other change; CI secrets scoped to the minimum required job and never exposed to pull requests from forks; contract WASM hash recorded and compared against the audited revision (OR-10); secret scanning on push; log redaction in CI output.

**Residual risks:** transitive dependency compromise remains possible despite lockfiles; a maintainer account compromise can bypass review if branch protection is misconfigured; build reproducibility of the contract WASM is not yet verified end-to-end.

#### 4.8.8 AWS Hosting Boundary (TB-8)

**Assets:** secrets manager entries (`ADMIN_SECRET_KEY`, `ISSUER_SECRET_KEY`, `JWT_SECRET`, `SEP10_SERVER_KEY`), IAM roles and policies, EC2/ECS task definitions, security groups, load balancer configuration, CloudWatch logs, S3 backups, instance metadata service.

**Actors:** external attacker, attacker with a compromised workload identity, insider with console access, misconfigured automation.

**Abuse cases:**
- Over-permissive IAM role allows a compromised backend task to read all secrets.
- SSRF from the backend reaches the instance metadata service and steals task credentials.
- Security group or load balancer misconfiguration exposes the analytics service or database port to the internet.
- CloudTrail/CloudWatch logs not retained long enough to investigate an incident.
- Unencrypted S3 backup of the SQLite DB exposes wallet addresses and audit history.

**Mitigations:** secrets stored in AWS Secrets Manager and injected at runtime, never baked into images; per-service IAM roles with least privilege; IMDSv2 enforced to block SSRF credential theft; security groups restrict backend and analytics to the internal network and only the load balancer is public; TLS terminated at the load balancer; S3 backups encrypted with SSE and access restricted to the backup role; CloudTrail enabled with retention aligned to the audit policy; `TRUSTED_PROXIES` configured to match the load balancer topology (OR-13).

**Residual risks:** a compromised backend task can still read the secrets its role is permitted to access — least privilege limits but does not eliminate this; console-level insider access is governed by IAM and MFA but not technically prevented; cloud misconfiguration drift requires periodic review.

---

## 5. Open Risks (Prioritized)

| ID | Risk | Severity | Owner | Action Required Before Mainnet |
|---|---|---|---|---|
| OR-1 | `register_patient` uses `ADMIN_SECRET_KEY` as placeholder — patient auth not satisfied on-chain | **Critical** | Backend + Frontend | Build unsigned tx in backend, return to frontend for Freighter signing |
| OR-2 | Analytics endpoints have no authentication (`_bearer` defined but not wired) | **High** | Python service | Apply `HTTPBearer` dependency to all analytics routes |
| OR-3 | JWT storage in frontend — if stored in localStorage, vulnerable to XSS | **High** | Frontend | Move to `httpOnly` cookie or confirm current storage is safe |
| OR-4 | Admin key is a single point of failure; compromise enables malicious issuer addition and contract upgrade | **High** | DevOps | Store in hardware wallet or cloud HSM; monitor `iss_add` and `upgraded` events |
| OR-5 | Audit log on local filesystem — writable by process; hash chaining detects tampering but not wholesale replacement | **Medium** | Backend / Infra | Ship to append-only log sink (e.g., Loki, CloudWatch Logs); document and test rotation, retention, integrity verification, and failure handling |
| OR-6 | No rate limiting on Python analytics service | **Medium** | Python service | Add `slowapi` or nginx rate limiting in front of the service |
| OR-7 | CORS allowlist not verified for production — may be open | **Medium** | Backend | Restrict `Access-Control-Allow-Origin` to known frontend domain |
| OR-8 | Soroban RPC outage has no circuit breaker — prolonged outage blocks all writes with no user feedback | **Low** | Backend | Add circuit breaker or health-check endpoint |
| OR-9 | `nonceStore` is in-memory — restarting the backend invalidates all in-flight SEP-10 challenges | **Low** | Backend | Acceptable for single-instance; use Redis-backed store for multi-instance deployments |
| OR-10 | Independent security audit (authorization, storage, lifecycle, upgrade, privacy) not yet complete; scope, pinned revision, WASM hash, and findings must be recorded | **Critical** | Security | Complete audit (issue #73); fix and independently verify all critical/high findings before mainnet approval |
| OR-11 | Soulbound enforcement relies on absence of transfer/approve/clawback/burn entry points — a future upgrade could reintroduce them | **High** | Contracts | Keep §4.5 negative tests in CI; audit any upgrade that adds token operations |
| OR-12 | Residual wallet linkability across issuers (see §4.6) | **Medium** | Architecture | Privacy review sign-off; document patient guidance on wallet separation |
| OR-13 | Rate limits are per-instance and keyed on trusted client identity; behind an untrusted or misconfigured proxy, limits may be bypassed or over-applied | **Medium** | Backend / Infra | Configure `TRUSTED_PROXIES` to match the deployment topology; add shared limiter for multi-instance deployments |
| OR-14 | Log redaction is deny-by-allowlist on known fields — new endpoints may log unredacted payloads | **Medium** | Backend | Extend redaction tests when adding endpoints; review serializers in code review |
| OR-15 | Date/timezone normalization rejects ambiguous input — legacy records with offset-bearing dates may need migration | **Low** | Backend | Backfill historical records to UTC; document accepted formats in API schema |
| OR-16 | RPC provider is a single point of trust for submission and event observation — censorship, reordering, or metadata correlation | **Medium** | Backend / Infra | Configure a secondary RPC provider with failover; monitor submission failures; document provider trust assumptions |
| OR-17 | CI/CD pipeline can be subverted via dependency compromise, workflow-file edits, or maintainer account takeover | **High** | DevOps / Security | Enforce branch protection and required review on workflow files; scope CI secrets per job; verify contract WASM hash against audited revision |
| OR-18 | AWS IAM or security-group misconfiguration could expose secrets, the analytics service, or the database | **High** | DevOps | Least-privilege per-service roles, IMDSv2 enforced, internal-only security groups, encrypted backups, CloudTrail retention verified |
| OR-19 | Database backups and `api_keys` table are high-value targets for exfiltration | **Medium** | Backend / Infra | Encrypt backups at rest, restrict backup role, rotate verifier API keys on suspected exposure |

### 5.1 High-Risk Findings Register (issue #185)

Every finding rated **Critical** or **High** in §4 and §5 must have a named owner, a due date, and a tracked remediation issue. This register is the authoritative list; it is reviewed at each threat-model revision.

| Finding | Boundary | Severity | Owner | Due date | Tracked remediation issue |
|---|---|---|---|---|---|
| OR-1 — `register_patient` uses `ADMIN_SECRET_KEY` placeholder; patient auth not satisfied on-chain | Contract / Backend / Frontend | Critical | Backend + Frontend leads | 2026-05-15 | #186 |
| OR-10 — Independent security audit not complete; scope, pinned revision, WASM hash, and findings unrecorded | Contract | Critical | Security lead | 2026-05-22 | #73 |
| OR-2 — Analytics endpoints have no authentication | Analytics (TB-5) | High | Python service owner | 2026-05-08 | #187 |
| OR-3 — JWT storage in frontend may be `localStorage` (XSS-exposed) | Browser wallet (TB-1) | High | Frontend lead | 2026-05-08 | #188 |
| OR-4 — Admin key is a single point of failure; no HSM or event monitoring | Contract / AWS (TB-4, TB-8) | High | DevOps lead | 2026-05-15 | #189 |
| OR-11 — Soulbound enforcement depends on absence of transfer entry points; future upgrades could reintroduce them | Contract (TB-4) | High | Contracts lead | 2026-05-15 | #190 |
| OR-17 — CI/CD pipeline subversion via dependency, workflow-file, or maintainer compromise | CI/CD (TB-7) | High | DevOps / Security leads | 2026-05-15 | #191 |
| OR-18 — AWS IAM or security-group misconfiguration could expose secrets, analytics, or database | AWS (TB-8) | High | DevOps lead | 2026-05-15 | #192 |
| A-S1 / A-I1 — Unauthenticated analytics access enables bulk harvest of issuer activity | Analytics (TB-5) | High | Python service owner | 2026-05-08 | #187 |
| B-E3 — `ADMIN_SECRET_KEY` used for `register_patient` on behalf of patient | Backend API (TB-2) | High | Backend lead | 2026-05-15 | #186 |
| F-S2 — XSS could exfiltrate JWT if stored in `localStorage` | Browser wallet (TB-1) | High | Frontend lead | 2026-05-08 | #188 |

Due dates are targets for remediation to be merged and verified; any finding not closed by its due date must be escalated at the next security review and recorded in §7.

---

## 6. Mainnet Launch Checklist

- [ ] OR-1: `register_patient` flow uses patient-signed transaction (not admin key)
- [ ] OR-2: Analytics routes protected with JWT or API key auth
- [ ] OR-3: JWT stored in `httpOnly` cookie, not localStorage
- [ ] OR-4: Admin key in HSM or hardware wallet; event monitoring configured
- [ ] OR-5: Audit log shipped to tamper-evident sink; rotation, retention, integrity verification, and failure handling documented and tested
- [ ] OR-6: Rate limiting on analytics service
- [ ] OR-7: CORS restricted to production frontend domain
- [ ] OR-10: Independent audit complete; scope, pinned source revision, WASM hash, and findings recorded; critical/high findings fixed and independently verified
- [ ] OR-11: Soulbound enforcement matrix (§4.5) negative tests green in CI
- [ ] OR-12: Privacy review approves minimized on-chain schema (§4.6) and residual linkability risks documented
- [ ] Input/collection bounds (§4.7) enforced with boundary tests passing
- [ ] OR-13: Trusted proxy configuration verified; shared rate limiter in place for multi-instance deployment
- [ ] OR-14: Log redaction tests cover all request/error serializers
- [ ] OR-16: Secondary RPC provider configured with failover; provider trust assumptions documented
- [ ] OR-17: CI/CD hardening complete — branch protection, workflow-file review, per-job secret scoping, WASM hash verification
- [ ] OR-18: AWS least-privilege IAM, IMDSv2, internal-only security groups, encrypted backups, and CloudTrail retention verified
- [ ] OR-19: Database backups encrypted and backup role restricted; verifier API key rotation procedure documented
- [ ] All high-risk findings in §5.1 closed or explicitly accepted with sign-off
- [ ] Database integrity checks enabled at startup and readiness; operator alerting wired for corruption
- [ ] Date/timezone normalization documented in API schema and historical records backfilled to UTC
- [ ] All secret keys rotated from testnet values
- [ ] `STELLAR_NETWORK` set to `mainnet` with correct `STELLAR_NETWORK_PASSPHRASE`
- [ ] Threat model reviewed and signed off by security reviewer

---

## 7. Review History

| Date | Version | Author | Notes |
|---|---|---|---|
| 2026-04-28 | 1.0 | — | Initial full threat model (issue #112) |
| 2026-04-28 | 1.1 | — | Added soulbound enforcement matrix (§4.5, #75), privacy field classification (§4.6, #76), input/collection bounds (§4.7, #77), audit risk OR-10 (#73) |
| 2026-04-28 | 1.1 | — | Added trusted-proxy rate limiting, log redaction, DB integrity checks, and date/timezone normalization (issues #55, #58, #63, #64) |
| 2026-04-28 | 1.2 | — | Added revocation scope, duplicate detection, issuer lifecycle, and admin recovery/rotation threats (issues #79–#82) |
| 2026-04-28 | 1.3 | — | System-wide threat-model review (issue #185): added boundary inventory (§3.1), extended boundary analysis for browser wallets, APIs, RPC providers, contract, analytics, database, CI, and AWS (§4.8), new open risks OR-16–OR-19, and high-risk findings register with owners, due dates, and remediation issues (§5.1) |
