import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { plainDashes } from '../src/dashboard/util.js';

const DASH = String.fromCharCode(0x2014);

test('AI text loses its long dashes before anyone reads it', () => {
  assert.equal(plainDashes(`ji ache ${DASH} dam 1200 taka`), 'ji ache, dam 1200 taka');
  assert.equal(plainDashes(`দাম ৳১,২০০ ${DASH} আজই অর্ডার করুন।`), 'দাম ৳১,২০০, আজই অর্ডার করুন।');
  assert.equal(plainDashes(`a ${DASH} b ${DASH} c`), 'a, b, c');
  assert.equal(plainDashes(`Thanks ${DASH}`), 'Thanks');
  assert.equal(plainDashes(`${DASH} first\n${DASH} second`), '- first\n- second');
  assert.equal(plainDashes(`price${DASH}, size`), 'price, size');
  assert.equal(plainDashes('no dash here'), 'no dash here');
});

test('no project file contains a long dash', () => {
  const files = execSync('git ls-files', { encoding: 'utf8' }).split('\n')
    .filter((f) => /\.(js|mjs|jsx|css|html|md|json|webmanifest|txt)$/i.test(f) && !/^(client\/dist|data|node_modules)\//.test(f) && f !== 'package-lock.json');
  // Written as a code or an HTML entity counts too; only the AI rule and the clean-up helper may name it.
  const NAMES_IT = new Set(['src/ai/prompt.js', 'src/ai/agent.js', 'src/dashboard/content.js', 'src/dashboard/util.js', 'test/no-em-dash.test.js']);
  const escaped = /\\u2014|&mdash;|&#8212;|&#x2014;/i;
  const found = files.filter((f) => { try { const t = readFileSync(f, 'utf8'); return t.includes(DASH) || (!NAMES_IT.has(f) && escaped.test(t)); } catch { return false; } });
  assert.deepEqual(found, [], 'use a comma, a colon or a hyphen instead');
});
