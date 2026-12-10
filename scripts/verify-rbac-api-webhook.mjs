import crypto from 'node:crypto';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPath = path.resolve(__dirname, '../storage/database.sqlite');
const BASE = 'http://127.0.0.1:13000';

const results = [];
function assertCase(name, passed, detail) {
  results.push({ name, passed, detail });
  const tag = passed ? 'PASS' : 'FAIL';
  console.log(`[${tag}] ${name} -> ${detail}`);
  if (!passed) throw new Error(`Assertion failed: ${name} (${detail})`);
}

async function signUpOrSignIn(email, password, name) {
  const signUpRes = await fetch(`${BASE}/main/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE },
    body: JSON.stringify({ email, password, name }),
  });
  let cookie = signUpRes.headers.get('set-cookie') || '';
  if (!signUpRes.ok || !cookie) {
    const signInRes = await fetch(`${BASE}/main/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE },
      body: JSON.stringify({ email, password }),
    });
    cookie = signInRes.headers.get('set-cookie') || '';
    if (!signInRes.ok) {
      throw new Error(`Auth failed for ${email}: HTTP ${signInRes.status}`);
    }
  }
  // Extract cookie key=value pairs
  return cookie
    .split(/,(?=\s*[a-zA-Z0-9_.-]+=)/)
    .map((part) => part.split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
}

async function api(pathSuffix, { method = 'GET', cookie = '', apiKey = '', body = undefined } = {}) {
  const headers = { Origin: BASE };
  if (cookie) headers['Cookie'] = cookie;
  if (apiKey) headers['x-api-key'] = apiKey;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE}${pathSuffix}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, text, json };
}

async function waitHealthz() {
  for (let i = 0; i < 15; i++) {
    try {
      const h = await fetch(`${BASE}/main/api/healthz`);
      if (h.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error('Server not healthy after waiting 30s');
}

async function run() {
  await waitHealthz();

  const testEmails = [
    'admin.verify@yulon-group.com',
    'reviewer.cs@car-plus.com.tw',
    'member.cs@car-plus.com.tw',
    'member.ev@yulon-energy.com.tw',
  ];
  const pass = 'YulonTest#2026!';
  const testArtifactId = `verify-rbac-${Date.now()}`;
  const testWebhookId = `verify-wh-${Date.now()}`;
  const whSecret = 'yulon-verify-secret-2026';

  const inboundReceived = [];
  const mockServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      inboundReceived.push({ headers: req.headers, raw });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });

  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const mockPort = mockServer.address().port;
  const mockUrl = `http://127.0.0.1:${mockPort}/hook`;

  try {
    // 1. Create / sign in test accounts
    const adminCookie = await signUpOrSignIn('admin.verify@yulon-group.com', pass, 'Verify Admin');
    const revCookie = await signUpOrSignIn('reviewer.cs@car-plus.com.tw', pass, 'CarPlus Reviewer');
    const memCsCookie = await signUpOrSignIn('member.cs@car-plus.com.tw', pass, 'CarPlus Member');
    const memEvCookie = await signUpOrSignIn('member.ev@yulon-energy.com.tw', pass, 'EV Member');

    // Assign RBAC permission sets in NocoBase 3 authorization_permission_set_assignments
    const dbPrep = new DatabaseSync(dbPath);
    try {
      const admRow = dbPrep.prepare("SELECT id FROM user WHERE email = 'admin.verify@yulon-group.com'").get();
      if (admRow?.id) {
        dbPrep
          .prepare(
            "INSERT OR IGNORE INTO authorization_permission_set_assignments (id, subject_type, subject_id, permission_set_key, created_at, updated_at) VALUES (?, 'user', ?, 'group-admin', datetime('now'), datetime('now'))",
          )
          .run(`assign-adm-${Date.now()}`, admRow.id);
      }
      const revRow = dbPrep.prepare("SELECT id FROM user WHERE email = 'reviewer.cs@car-plus.com.tw'").get();
      if (revRow?.id) {
        dbPrep
          .prepare(
            "INSERT OR IGNORE INTO authorization_permission_set_assignments (id, subject_type, subject_id, permission_set_key, created_at, updated_at) VALUES (?, 'user', ?, 'bu-reviewer', datetime('now'), datetime('now'))",
          )
          .run(`assign-rev-${Date.now()}`, revRow.id);
      }
    } catch {
      // ignore if table schema differs
    } finally {
      dbPrep.close();
    }

    const meAdmin = await api('/main/api/ai-hub/me', { cookie: adminCookie });
    assertCase(
      'Auth: group-admin identity resolved',
      meAdmin.status === 200 && meAdmin.json?.user?.role === 'group-admin',
      `status=${meAdmin.status}, role=${meAdmin.json?.user?.role}`,
    );

    // 2. RBAC checks
    const memTableDeny = await api('/main/api/ai-hub/data-tables', {
      method: 'POST',
      cookie: memCsCookie,
      body: { table_name: 'ai_web_artifacts', allowed_columns: ['id'] },
    });
    assertCase('RBAC: member blocked from data-tables admin', memTableDeny.status === 403, `status=${memTableDeny.status}`);

    const memWhDeny = await api('/main/api/ai-hub/webhooks', {
      method: 'POST',
      cookie: memCsCookie,
      body: { name: 'illegal', target_url: mockUrl },
    });
    assertCase('RBAC: member blocked from webhook admin', memWhDeny.status === 403, `status=${memWhDeny.status}`);

    const createBuTool = await api('/main/api/ai-hub/artifacts', {
      method: 'POST',
      cookie: memCsCookie,
      body: {
        id: testArtifactId,
        title: '格上專用測試工具',
        business_unit: '格上租車',
        visibility: 'bu',
        ui_spec_json: JSON.stringify({
          layout: 'split',
          fields: [{ id: 'case_no', label: '案號', type: 'text' }],
        }),
      },
    });
    assertCase('RBAC: member creates BU-scoped draft', createBuTool.status === 200, `status=${createBuTool.status}`);

    const selfApproveDeny = await api(`/main/api/ai-hub/artifacts/${testArtifactId}/review`, {
      method: 'POST',
      cookie: memCsCookie,
      body: { decision: 'approve' },
    });
    assertCase('RBAC: member cannot self-approve', selfApproveDeny.status === 403, `status=${selfApproveDeny.status}`);

    const submitRes = await api(`/main/api/ai-hub/artifacts/${testArtifactId}/submit-review`, {
      method: 'POST',
      cookie: memCsCookie,
    });
    assertCase('RBAC: member submits BU tool for review', submitRes.status === 200, `status=${submitRes.status}`);

    const revApprove = await api(`/main/api/ai-hub/artifacts/${testArtifactId}/review`, {
      method: 'POST',
      cookie: revCookie,
      body: { decision: 'approve' },
    });
    assertCase('RBAC: BU reviewer approves same-BU tool', revApprove.status === 200, `status=${revApprove.status}`);

    const csPortal = await api('/main/api/ai-hub/portal-data', { cookie: memCsCookie });
    const csCanSee = (csPortal.json?.apps || []).some((a) => a.id === testArtifactId);
    assertCase('RBAC: same-BU member sees tool on portal', csCanSee, `visible=${csCanSee}`);

    const evPortal = await api('/main/api/ai-hub/portal-data', { cookie: memEvCookie });
    const evCannotSee = !(evPortal.json?.apps || []).some((a) => a.id === testArtifactId);
    assertCase('RBAC: cross-BU member hidden on portal', evCannotSee, `hidden=${evCannotSee}`);

    const evRenderDeny = await api(`/main/api/ai-hub/artifacts/${testArtifactId}/render`, { cookie: memEvCookie });
    assertCase('RBAC: cross-BU render blocked (403)', evRenderDeny.status === 403, `status=${evRenderDeny.status}`);

    const evRecDeny = await api(`/main/api/ai-hub/artifacts/${testArtifactId}/records`, { cookie: memEvCookie });
    assertCase('RBAC: cross-BU records blocked (403)', evRecDeny.status === 403, `status=${evRecDeny.status}`);

    // 3. API Key checks
    const unauthRec = await api(`/main/api/ai-hub/artifacts/${testArtifactId}/records`);
    assertCase('API: unauthenticated rejected (401)', unauthRec.status === 401, `status=${unauthRec.status}`);

    const badKeyRec = await api(`/main/api/ai-hub/artifacts/${testArtifactId}/records`, { apiKey: 'nb_invalid_key_123' });
    assertCase('API: invalid x-api-key rejected (401)', badKeyRec.status === 401, `status=${badKeyRec.status}`);

    const revKeyCreate = await api('/main/api/apiKeys', {
      method: 'POST',
      cookie: revCookie,
      body: { name: 'verify-rev-key', expiresInDays: 7, scope: null },
    });
    const evKeyCreate = await api('/main/api/apiKeys', {
      method: 'POST',
      cookie: memEvCookie,
      body: { name: 'verify-ev-key', expiresInDays: 7, scope: null },
    });
    const revApiKey = revKeyCreate.json?.data?.secret || '';
    const evApiKey = evKeyCreate.json?.data?.secret || '';
    assertCase(
      'API: issued real API Keys',
      Boolean(revApiKey && evApiKey),
      `revStatus=${revKeyCreate.status}, evStatus=${evKeyCreate.status}, rev=${Boolean(revApiKey)}, ev=${Boolean(evApiKey)}`,
    );

    const apiKeyWrite = await api(`/main/api/ai-hub/artifacts/${testArtifactId}/records`, {
      method: 'POST',
      apiKey: revApiKey,
      body: { title: 'API Key 建立測試', data: { case_no: 'API-001' } },
    });
    assertCase('API: valid x-api-key writes record (201)', apiKeyWrite.status === 201, `status=${apiKeyWrite.status}`);

    const apiKeyCrossDeny = await api(`/main/api/ai-hub/artifacts/${testArtifactId}/records`, { apiKey: evApiKey });
    assertCase('API: cross-BU x-api-key blocked (403)', apiKeyCrossDeny.status === 403, `status=${apiKeyCrossDeny.status}`);

    // 4. Bidirectional Webhook checks
    const whReg = await api('/main/api/ai-hub/webhooks', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        id: testWebhookId,
        name: 'Verify Mock Receiver',
        target_url: mockUrl,
        secret: whSecret,
        events: ['record.created'],
      },
    });
    assertCase('Webhook: admin registers outbound webhook', whReg.status === 201, `status=${whReg.status}`);

    // Trigger outbound webhook via record creation
    await api(`/main/api/ai-hub/artifacts/${testArtifactId}/records`, {
      method: 'POST',
      cookie: memCsCookie,
      body: { title: '觸發 Outbound Webhook', data: { case_no: 'WH-OUT-1' } },
    });
    await new Promise((r) => setTimeout(r, 400));
    const received = inboundReceived[0];
    let sigValid = false;
    if (received) {
      const ts = String(received.headers['x-yulon-timestamp'] || '');
      const sig = String(received.headers['x-yulon-signature'] || '').replace(/^sha256=/, '');
      const expected = crypto.createHmac('sha256', whSecret).update(`${ts}.${received.raw}`).digest('hex');
      sigValid = sig === expected;
    }
    assertCase(
      'Webhook Outbound: receiver got signed payload',
      Boolean(received && sigValid),
      `received=${inboundReceived.length}, sigValid=${sigValid}`,
    );

    // Inbound Webhook: bad signature -> 401
    const inRaw = JSON.stringify({ event: 'erp.sync', title: 'ERP 同步案', data: { case_no: 'IN-001' } });
    const inTs = String(Math.floor(Date.now() / 1000));
    const inDelId = `in-verify-${Date.now()}`;
    const badInRes = await fetch(`${BASE}/main/api/ai-hub/webhooks/inbound/${testArtifactId}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Yulon-Webhook-Id': testWebhookId,
        'X-Yulon-Timestamp': inTs,
        'X-Yulon-Delivery-Id': inDelId,
        'X-Yulon-Signature': 'sha256=deadbeef',
      },
      body: inRaw,
    });
    assertCase('Webhook Inbound: invalid signature rejected (401)', badInRes.status === 401, `status=${badInRes.status}`);

    // Inbound Webhook: valid signature -> 201
    const goodSig = crypto.createHmac('sha256', whSecret).update(`${inTs}.${inRaw}`).digest('hex');
    const goodInRes = await fetch(`${BASE}/main/api/ai-hub/webhooks/inbound/${testArtifactId}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Yulon-Webhook-Id': testWebhookId,
        'X-Yulon-Timestamp': inTs,
        'X-Yulon-Delivery-Id': inDelId,
        'X-Yulon-Signature': `sha256=${goodSig}`,
      },
      body: inRaw,
    });
    assertCase('Webhook Inbound: valid HMAC writes record (201)', goodInRes.status === 201, `status=${goodInRes.status}`);

    // Inbound Webhook: duplicate delivery_id -> 200 duplicate:true
    const dupInRes = await fetch(`${BASE}/main/api/ai-hub/webhooks/inbound/${testArtifactId}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Yulon-Webhook-Id': testWebhookId,
        'X-Yulon-Timestamp': inTs,
        'X-Yulon-Delivery-Id': inDelId,
        'X-Yulon-Signature': `sha256=${goodSig}`,
      },
      body: inRaw,
    });
    const dupJson = await dupInRes.json();
    assertCase(
      'Webhook Inbound: idempotent duplicate check (200)',
      dupInRes.status === 200 && dupJson?.duplicate === true,
      `status=${dupInRes.status}, duplicate=${dupJson?.duplicate}`,
    );

    // Anti-replay: validly signed but stale timestamp (10 minutes old) must be rejected
    const staleTs = String(Math.floor(Date.now() / 1000) - 600);
    const staleRaw = JSON.stringify({ event: 'erp.sync', title: '過期重放測試', data: { case_no: 'REPLAY-1' } });
    const staleSig = crypto.createHmac('sha256', whSecret).update(`${staleTs}.${staleRaw}`).digest('hex');
    const staleRes = await fetch(`${BASE}/main/api/ai-hub/webhooks/inbound/${testArtifactId}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Yulon-Webhook-Id': testWebhookId,
        'X-Yulon-Timestamp': staleTs,
        'X-Yulon-Delivery-Id': `in-stale-${Date.now()}`,
        'X-Yulon-Signature': `sha256=${staleSig}`,
      },
      body: staleRaw,
    });
    assertCase(
      'Webhook Inbound: stale timestamp replay rejected (401)',
      staleRes.status === 401,
      `status=${staleRes.status}`,
    );

    // API Key revocation: revoked key must stop working immediately
    const revKeyId = revKeyCreate.json?.data?.key?.id;
    const preRevoke = await api(`/main/api/ai-hub/artifacts/${testArtifactId}/records`, { apiKey: revApiKey });
    assertCase('API: key works before revocation (200)', preRevoke.status === 200, `status=${preRevoke.status}`);

    const revokeRes = await api(`/main/api/apiKeys/${revKeyId}`, { method: 'DELETE', cookie: revCookie });
    assertCase('API: owner revokes key via session (204)', revokeRes.status === 204, `status=${revokeRes.status}`);

    const postRevoke = await api(`/main/api/ai-hub/artifacts/${testArtifactId}/records`, { apiKey: revApiKey });
    assertCase('API: revoked key rejected immediately (401)', postRevoke.status === 401, `status=${postRevoke.status}`);

    console.log(`\n=== ALL ${results.length} VERIFICATION CASES PASSED ===`);
  } catch (err) {
    console.error('Verification error:', err);
    throw err;
  } finally {
    mockServer.close();
    // Cleanup all temporary test data so DB remains spotless
    const dbClean = new DatabaseSync(dbPath);
    try {
      for (const sql of [
        ['DELETE FROM ai_tool_records WHERE artifact_id = ?', testArtifactId],
        ['DELETE FROM ai_web_artifacts WHERE id = ?', testArtifactId],
        ['DELETE FROM ai_webhook_deliveries WHERE webhook_id = ?', testWebhookId],
        ['DELETE FROM ai_webhooks WHERE id = ?', testWebhookId],
      ]) {
        try {
          dbClean.prepare(sql[0]).run(sql[1]);
        } catch {}
      }
      for (const em of testEmails) {
        const u = dbClean.prepare('SELECT id FROM user WHERE email = ?').get(em);
        if (u?.id) {
          for (const q of [
            'DELETE FROM session WHERE user_id = ?',
            'DELETE FROM account WHERE user_id = ?',
            'DELETE FROM apikey WHERE reference_id = ?',
            'DELETE FROM authorization_permission_set_assignments WHERE subject_id = ?',
            'DELETE FROM user WHERE id = ?',
          ]) {
            try {
              dbClean.prepare(q).run(u.id);
            } catch {}
          }
        }
      }
      console.log('Cleanup complete.');
    } finally {
      dbClean.close();
    }
  }
}

run().catch((err) => {
  console.error('Verification failed:', err);
  process.exit(1);
});
