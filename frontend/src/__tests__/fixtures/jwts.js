// Centralized JWT fixtures for frontend tests.
// These are static opaque strings — frontend only passes them in headers,
// it never decodes them, so realistic-looking values are sufficient.
//
// TEST-ONLY DATA: every value below is obviously synthetic and must never
// contain real credentials, real tokens, or real patient identifiers.
// Do not copy production or staging tokens into this file.

// Happy path: a valid patient JWT (synthetic test-only value)
export const PATIENT_TOKEN = 'test-only.patient.token.not-a-real-credential';

// Happy path: a valid issuer JWT (synthetic test-only value)
export const ISSUER_TOKEN = 'test-only.issuer.token.not-a-real-credential';

// Edge case: an expired / invalid token string
export const INVALID_TOKEN = 'invalid.token.value';

// Edge case: empty string (no token)
export const EMPTY_TOKEN = '';