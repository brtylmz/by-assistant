import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAuthHeaders,
  normalizeBaseUrl,
  stripHtmlToText,
} from '../src/http.js';

test('buildAuthHeaders builds Bearer PAT and Basic headers', () => {
  assert.deepEqual(buildAuthHeaders({ type: 'pat', token: 'my-secret-pat' }), {
    Authorization: 'Bearer my-secret-pat',
  });

  const basic = buildAuthHeaders({
    type: 'basic',
    username: 'berat',
    password: 'p@ss',
  });
  assert.equal(
    basic.Authorization,
    `Basic ${Buffer.from('berat:p@ss', 'utf8').toString('base64')}`,
  );

  assert.throws(() => buildAuthHeaders({ type: 'pat', token: '' }));
  assert.throws(() =>
    buildAuthHeaders({ type: 'basic', username: 'berat', password: '' }),
  );
});

test('stripHtmlToText converts Confluence storage HTML cleanly and truncates', () => {
  const html =
    '<h1>API Gateway Runbook</h1><p>Servis <strong>down</strong> &amp; timeout &lt;504&gt;</p><ul><li>Step 1</li><li>Step 2</li></ul>';
  const text = stripHtmlToText(html);
  assert.match(text, /API Gateway Runbook/);
  assert.match(text, /Servis down & timeout <504>/);
  assert.match(text, /Step 1/);

  const truncated = stripHtmlToText(`<p>${'x'.repeat(200)}</p>`, 50);
  assert.match(truncated, /kırpıldı/);
});

test('normalizeBaseUrl strips trailing slashes', () => {
  assert.equal(normalizeBaseUrl('https://jira.corp.local/// '), 'https://jira.corp.local');
});
