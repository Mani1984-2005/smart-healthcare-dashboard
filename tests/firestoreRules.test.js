import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RULES_PATH = path.resolve(__dirname, '../firestore.rules');

function extractMatchBlock(source, matchHeader) {
  const idx = source.indexOf(matchHeader);
  assert.notEqual(idx, -1, `Expected rule block "${matchHeader}" in firestore.rules`);
  const braceStart = source.indexOf('{', idx + matchHeader.length);
  let depth = 0;
  for (let i = braceStart; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(braceStart + 1, i);
      }
    }
  }
  throw new Error(`Unclosed brace in block "${matchHeader}"`);
}

describe('Firestore Security Rules Policy (SEC-01)', () => {
  const rules = fs.readFileSync(RULES_PATH, 'utf8');

  it('enforces a global default-deny fallback for all unmatched paths', () => {
    const fallbackBlock = extractMatchBlock(rules, 'match /{document=**}');
    assert.match(fallbackBlock, /allow\s+read\s*,\s*write\s*:\s*if\s+false\s*;/);
  });

  it('denies all client read, create, update, and delete access on /patients/{patientId}', () => {
    const patientsBlock = extractMatchBlock(rules, 'match /patients/{patientId}');
    assert.match(patientsBlock, /allow\s+read\s*,\s*write\s*:\s*if\s+false\s*;/);
    assert.doesNotMatch(patientsBlock, /isSignedIn\s*\(/);
    assert.doesNotMatch(patientsBlock, /allow\s+(read|create|update|delete|write)\s*:\s*if\s+true/);
  });

  it('scopes /users/{userId} strictly to the authenticated owner and forbids delete', () => {
    const usersBlock = extractMatchBlock(rules, 'match /users/{userId}');
    assert.match(usersBlock, /allow\s+get\s*:\s*if\s+isSignedIn\(\)\s*&&\s*\(request\.auth\.uid\s*==\s*userId\)/);
    assert.match(usersBlock, /allow\s+create\s*:\s*if\s+isSignedIn\(\)\s*&&\s*request\.auth\.uid\s*==\s*userId/);
    assert.match(usersBlock, /allow\s+update\s*:\s*if\s+isSignedIn\(\)\s*&&\s*request\.auth\.uid\s*==\s*userId/);
    assert.match(usersBlock, /allow\s+delete\s*:\s*if\s+false\s*;/);
  });
});
