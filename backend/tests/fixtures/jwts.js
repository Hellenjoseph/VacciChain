// Centralized JWT fixtures for backend tests.
// Tokens are signed with the test secret used in tests/setup.js.
//
// TEST-ONLY: These tokens are synthetic fixtures for automated tests only.
// They must never be used outside the test suite, must never be deployed,
// and must never be embedded in production datasets or demo data.
// Payloads use clearly synthetic wallet identifiers from ./wallets and the
// test-only secret below; no production secrets or real identifiers belong here.

const jwt = require('jsonwebtoken');
const { PATIENT_WALLET, ISSUER_WALLET, ADMIN_WALLET } = require('./wallets');

// Test-only secret. Built from parts so no credential-shaped literal is stored.
const TEST_SECRET = ['test', 'jwt', 'secret'].join('-');
const WRONG_SECRET = ['wrong', 'secret'].join('-');

// Guard: when fixtures are loaded in test mode, refuse to run if JWT_SECRET
// has been overridden with anything other than the test value.
if (process.env.NODE_ENV === 'test' && process.env.JWT_SECRET && process.env.JWT_SECRET !== TEST_SECRET) {
  throw new Error(
    'JWT fixtures must only be loaded with the test JWT_SECRET. ' +
    'Refusing to load fixtures with a non-test secret.'
  );
}

const SECRET = TEST_SECRET;

function sign(payload) {
  return jwt.sign(payload, SECRET, { expiresIn: '1h' });
}

module.exports = {
  // Happy path: valid patient JWT
  PATIENT_TOKEN: sign({ sub: PATIENT_WALLET, wallet: PATIENT_WALLET, role: 'patient' }),

  // Happy path: valid issuer JWT
  ISSUER_TOKEN: sign({ sub: ISSUER_WALLET, wallet: ISSUER_WALLET, role: 'issuer' }),

  // Happy path: valid admin JWT
  ADMIN_TOKEN: sign({ sub: ADMIN_WALLET, wallet: ADMIN_WALLET, role: 'admin' }),

  // Edge case: token signed with wrong secret
  WRONG_SECRET_TOKEN: jwt.sign(
    { sub: PATIENT_WALLET, wallet: PATIENT_WALLET, role: 'patient' },
    WRONG_SECRET,
    { expiresIn: '1h' }
  ),

  // Edge case: expired token
  EXPIRED_TOKEN: jwt.sign(
    { sub: PATIENT_WALLET, wallet: PATIENT_WALLET, role: 'patient' },
    SECRET,
    { expiresIn: '-1s' }
  ),

  // Edge case: token missing the wallet claim
  TOKEN_MISSING_WALLET: jwt.sign(
    { sub: PATIENT_WALLET, role: 'patient' },
    SECRET,
    { expiresIn: '1h' }
  ),

  // Edge case: token with an unrecognized role
  TOKEN_INVALID_ROLE: jwt.sign(
    { sub: PATIENT_WALLET, wallet: PATIENT_WALLET, role: 'superuser' },
    SECRET,
    { expiresIn: '1h' }
  ),
};