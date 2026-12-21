// Centralized wallet address fixtures for frontend tests.
//
// SYNTHETIC DATA POLICY (Backlog #182):
// - All values in this file are synthetic test fixtures and must never be
//   derived from, or resemble, real patient information, real credentials,
//   or production datasets.
// - Fixtures are clearly separated from production data by living under
//   `src/__tests__/fixtures/` and by using obviously fake, non-routable values.
// - Do not add real Stellar secret seeds, JWTs, API keys, or patient
//   identifiers here. If a test needs a credential-shaped value, build it
//   from parts at run time (e.g. ['test', 'token'].join('-')) or use an
//   obvious placeholder.
// - Cleanup/reset tests assert that no credentials or real identifiers
//   persist after teardown.

// Synthetic Stellar-style public addresses (test-only, never funded).
export const PATIENT_WALLET = 'GTESTPATIENT0000000000000000000000000000000000000000';
export const ISSUER_WALLET  = 'GTESTISSUER00000000000000000000000000000000000000000';

// Edge case: invalid Stellar address (too short)
export const INVALID_WALLET = 'GABC123';

// Edge case: empty string
export const EMPTY_WALLET = '';

// Synthetic JWT-shaped token for auth tests. Built from parts so no
// realistic-looking signed token literal exists in the repository.
export const SYNTHETIC_JWT = [
  'eyJhbGciOiJub25lIn0', // {"alg":"none"} — unsigned, test-only header
  'eyJzdWIiOiJ0ZXN0LXVzZXIiLCJyb2xlIjoidGVzdCJ9', // {"sub":"test-user","role":"test"}
  'synthetic-signature-not-a-real-secret',
].join('.');

// Synthetic vaccination record used by demo/reset tests.
export const SYNTHETIC_VACCINATION_RECORD = Object.freeze({
  id: 'test-vaccination-0001',
  patientWallet: PATIENT_WALLET,
  issuerWallet: ISSUER_WALLET,
  vaccineName: 'Synthetic Test Vaccine',
  lotNumber: 'TEST-LOT-0000',
  administeredAt: '1970-01-01T00:00:00.000Z',
  notes: 'Synthetic fixture — not real patient data',
});

// Marker used by cleanup tests to confirm synthetic fixtures are removed.
export const SYNTHETIC_DATA_MARKER = 'SYNTHETIC_TEST_FIXTURE';