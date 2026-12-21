import { Keypair, Address, nativeToScVal } from '@stellar/stellar-sdk';
import db from '../src/indexer/db.js';
import { invokeContract } from '../src/stellar/soroban.js';

const DEMO_ISSUER_SECRET = process.env.DEMO_ISSUER_SECRET;
const ADMIN_SECRET = process.env.ADMIN_SECRET;

// Demo data is strictly synthetic. These markers let the post-seed verification
// prove that only generated, clearly-fake records exist in the database.
const DEMO_ISSUER_NAME = 'VacciChain Demo Hospital (SYNTHETIC)';
const DEMO_ISSUER_LICENSE = 'DEMO-LIC-001';
const DEMO_ISSUER_REGION = 'Demo Region';
const DEMO_VACCINE_NAME = 'Demo Vax-COVID19 (SYNTHETIC)';

// Patterns that must never appear in demo/test data: real-looking secrets and
// identifiers (emails, phone numbers, national IDs, JWTs, API keys).
const FORBIDDEN_PATTERNS = [
  { name: 'email address', regex: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
  { name: 'phone number', regex: /(?:\+?\d[\d\s().-]{7,}\d)/ },
  { name: 'JWT', regex: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  { name: 'API key / secret', regex: /(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}/ },
  { name: 'private key', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'Stellar secret seed', regex: /\bS[A-Z2-7]{55}\b/ }
];

function assertNotProduction() {
  const databaseUrl = process.env.DATABASE_URL || '';
  const demoEnv = (process.env.DEMO_ENV || '').toLowerCase();

  if (demoEnv !== 'true' && demoEnv !== '1' && demoEnv !== 'demo') {
    throw new Error(
      'Refusing to run: set DEMO_ENV=true to confirm this is a disposable demo/test environment.'
    );
  }

  if (/prod/i.test(databaseUrl) || /prod/i.test(process.env.NODE_ENV || '')) {
    throw new Error('Refusing to run against a production database or environment.');
  }

  if (!databaseUrl) {
    throw new Error('Refusing to run: DATABASE_URL must point to a dedicated demo/test database.');
  }
}

function assertNoSecretsInEnv() {
  if (!DEMO_ISSUER_SECRET || !ADMIN_SECRET) {
    throw new Error('DEMO_ISSUER_SECRET and ADMIN_SECRET must be provided via environment variables.');
  }
}

function scanValueForForbiddenData(value, path, violations) {
  if (value === null || value === undefined) return;
  if (typeof value === 'string') {
    for (const { name, regex } of FORBIDDEN_PATTERNS) {
      if (regex.test(value)) {
        violations.push(`${path}: contains ${name}`);
      }
    }
    return;
  }
  if (typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      scanValueForForbiddenData(nested, `${path}.${key}`, violations);
    }
  }
}

async function verifyDemoDataIsSynthetic() {
  console.log('🔍 Verifying demo data contains no real identifiers or secrets...');
  const violations = [];

  const tables = ['vaccinations', 'users', 'audit_logs'];
  for (const table of tables) {
    const { rows } = await db.query(`SELECT * FROM ${table};`);
    rows.forEach((row, index) => {
      scanValueForForbiddenData(row, `${table}[${index}]`, violations);
    });
  }

  if (violations.length > 0) {
    throw new Error(
      `Demo data verification failed; found potentially real data:\n  - ${violations.join('\n  - ')}`
    );
  }

  console.log('✅ Demo data verification passed: only synthetic records present.');
}

async function seedDemoEnvironment() {
  console.log('🔄 Starting Demo Environment Reset...');

  assertNotProduction();
  assertNoSecretsInEnv();

  console.log('🧹 Clearing backend database...');
  await db.query('TRUNCATE TABLE vaccinations, users, audit_logs CASCADE;');

  console.log('⚙️ Interacting with Soroban contract...');
  const issuerKeypair = Keypair.fromSecret(DEMO_ISSUER_SECRET);
  const issuerPubkey = issuerKeypair.publicKey();

  try {
    console.log('Adding Demo Issuer...');

    await invokeContract(
      ADMIN_SECRET,
      'add_issuer',
      [
        new Address(issuerPubkey).toScVal(),
        nativeToScVal(DEMO_ISSUER_NAME, { type: 'string' }),
        nativeToScVal(DEMO_ISSUER_LICENSE, { type: 'string' }),
        nativeToScVal(DEMO_ISSUER_REGION, { type: 'string' })
      ]
    );
    console.log(`✅ Demo Issuer authorized: ${issuerPubkey}`);

    // Generate fresh random demo wallets so no real patient identifiers are used.
    const samplePatients = [
      Keypair.random().publicKey(),
      Keypair.random().publicKey()
    ];

    console.log('💉 Minting sample vaccination records...');
    const today = new Date().toISOString().split('T')[0];

    for (const patientPubkey of samplePatients) {
      await invokeContract(
        DEMO_ISSUER_SECRET,
        'mint_vaccination',
        [
          new Address(patientPubkey).toScVal(),
          nativeToScVal(DEMO_VACCINE_NAME, { type: 'string' }),
          nativeToScVal(today, { type: 'string' }),
          new Address(issuerPubkey).toScVal()
        ]
      );
      console.log(`✅ Minted record for demo patient: ${patientPubkey}`);
    }

    await verifyDemoDataIsSynthetic();

    console.log('🎉 Demo environment seeded successfully!');
    process.exit(0);
  } catch (error) {
    console.error('❌ Failed to seed demo environment:', error.message);
    process.exit(1);
  }
}

seedDemoEnvironment();