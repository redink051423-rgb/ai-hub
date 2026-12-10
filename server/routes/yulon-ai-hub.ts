import { defineApiRoutes, type AppApiRouteContribution } from '@nocobase/app-server/router';
import type { Application } from '@nocobase/app-server/application';
import { Hono } from 'hono';
import { z } from 'zod';
import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  resolveOfficialSessionUser,
  type OfficialHubUser,
} from '../auth/official-user.js';
import {
  deliverInAppNotifications,
  findOwnerUserIds,
  findReviewerUserIds,
  runArtifactExpirySweep,
} from '../services/yulon-notifications.js';
import {
  knowledgeAccessToken,
  knowledgeToken,
} from '@nocobase/app-plugin-knowledge/server/tokens';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPath = path.resolve(__dirname, '../../storage/database.sqlite');
const envFilePath = path.resolve(__dirname, '../../.env');
const parseDocScriptPath = path.resolve(__dirname, '../../scripts/parse_document.py');
const parseTableScriptPath = path.resolve(__dirname, '../../scripts/parse_table.py');

const uiSpecFieldSchema = z.object({
  id: z.string().min(1).max(60).optional(),
  label: z.string().min(1).max(40),
  type: z.enum(['text', 'textarea', 'number', 'select', 'checkbox', 'radio', 'range', 'date']).catch('text'),
  options: z.array(z.string()).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  default: z.union([z.string(), z.number()]).optional(),
});

const uiSpecSchema = z.object({
  suggested_title: z.string().max(60).optional(),
  suggested_description: z.string().max(200).optional(),
  suggested_system_prompt: z.string().max(2000).optional(),
  layout: z.enum(['split', 'calculator', 'dashboard', 'file_analyzer', 'checklist']).catch('split'),
  accent: z.enum(['blue', 'red', 'emerald', 'indigo']).catch('red'),
  subtitle: z.string().max(120).optional(),
  submit_label: z.string().max(40).optional(),
  output_title: z.string().max(40).optional(),
  cards: z.array(z.object({ label: z.string(), unit: z.string().optional() })).optional(),
  checklist_items: z.array(z.object({ id: z.string().optional(), label: z.string(), category: z.string().optional() })).optional(),
  fields: z.array(uiSpecFieldSchema).optional(),
});

function sanitizeUiSpec(raw: unknown): z.infer<typeof uiSpecSchema> | null {
  const parsed = uiSpecSchema.safeParse(raw);
  if (!parsed.success) return null;
  const data = parsed.data;
  const cleanFields = (data.fields || []).map((f, idx) => ({
    ...f,
    id: (f.id || `field_${idx + 1}`).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48) || `field_${idx + 1}`,
    label: f.label.trim().slice(0, 24),
  }));
  return { ...data, fields: cleanFields };
}

function buildSafeFallbackSpec(
  mode: 'create' | 'iterate',
  currentSpec: Record<string, any> | null,
  uiPrompt: string,
  instruction: string,
) {
  if (mode === 'iterate' && currentSpec) {
    return currentSpec;
  }
  const combined = `${uiPrompt} ${instruction}`;
  const layout = /上傳|檔案|pdf|xlsx|excel|csv/i.test(combined)
    ? 'file_analyzer'
    : /檢核|清單|檢查|合規/.test(combined)
      ? 'checklist'
      : /儀表板|試算|滑桿|計算/.test(combined)
        ? 'dashboard'
        : 'split';
  return {
    layout,
    accent: 'red',
    submit_label: '送交 AI 分析',
    output_title: '分析結果',
    fields:
      layout === 'file_analyzer'
        ? [{ id: 'focus', label: '分析重點或問題', type: 'textarea' }]
        : [
            { id: 'subject', label: '主旨或項目名稱', type: 'text' },
            { id: 'details', label: '詳細內容說明', type: 'textarea' },
          ],
    checklist_items:
      layout === 'checklist'
        ? [
            { id: 'c1', label: '確認資料內容完整且未含機敏個資', category: '基本檢核' },
            { id: 'c2', label: '確認符合單位作業規範', category: '流程檢核' },
          ]
        : undefined,
  };
}

function getQwenApiKey(): string {
  if (process.env.QWEN_API_KEY && process.env.QWEN_API_KEY.trim()) {
    return process.env.QWEN_API_KEY.trim();
  }
  try {
    if (fs.existsSync(envFilePath)) {
      const content = fs.readFileSync(envFilePath, 'utf8');
      const match = content.match(/^\s*QWEN_API_KEY\s*=\s*(.+)\s*$/m);
      if (match && match[1]) {
        return match[1].trim().replace(/^['"]|['"]$/g, '');
      }
    }
  } catch {
    // ignore read error
  }
  return '';
}

function getQwenHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const apiKey = getQwenApiKey();
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }
  return headers;
}

function getDb() {
  return new DatabaseSync(dbPath);
}

function buildStarterArtifactHtml(params: {
  id: string;
  title: string;
  businessUnit: string;
  model: string;
  systemPrompt: string;
  uiPrompt: string;
}): string {
  const safeTitle = params.title.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const safeBu = params.businessUnit.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const safeUiPrompt = params.uiPrompt.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const escapedId = JSON.stringify(params.id);
  const escapedModel = JSON.stringify(params.model);
  const escapedSystemPrompt = JSON.stringify(params.systemPrompt);

  return `<!DOCTYPE html>
<html lang="zh-TW">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-slate-100 text-slate-800 min-h-screen p-4 md:p-6" spellcheck="false" style="font-family: 'Microsoft JhengHei', 'Noto Sans TC', sans-serif;">
  <div class="max-w-5xl mx-auto space-y-4">
    <header class="bg-white border border-slate-200 rounded-xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
      <div>
        <div class="flex items-center gap-2">
          <span class="inline-block w-2 h-2 rounded-full bg-[#D5001C]"></span>
          <h1 class="text-base font-bold text-slate-900">${safeTitle}</h1>
        </div>
        <p class="text-xs text-slate-500 mt-1">${safeBu}</p>
      </div>
    </header>

    <main class="grid grid-cols-1 lg:grid-cols-12 gap-4">
      <section class="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
        <div>
          <label class="block text-xs font-bold text-slate-700 mb-1">情境或問題輸入</label>
          <textarea id="user-input" rows="6" class="w-full text-xs border border-slate-300 rounded-lg p-2.5 focus:outline-none focus:border-[#D5001C]" placeholder="請輸入要交給 AI 處理的內容..."></textarea>
        </div>
        <div>
          <label class="block text-xs font-bold text-slate-700 mb-1">語氣與輸出風格</label>
          <select id="tone-select" class="w-full text-xs border border-slate-300 rounded-lg p-2 bg-white focus:outline-none focus:border-[#D5001C]">
            <option value="專業正式、條理分明">專業正式、條理分明</option>
            <option value="簡潔扼要、直奔結論">簡潔扼要、直奔結論</option>
            <option value="溫和同理、安撫為主">溫和同理、安撫為主</option>
          </select>
        </div>
        <button id="run-btn" type="button" class="w-full bg-[#D5001C] hover:bg-[#B00017] text-white text-xs font-bold py-2.5 px-4 rounded-lg transition-colors">
          執行 AI 生成
        </button>
        <div class="bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-[11px] text-slate-500">
          需求摘要：${safeUiPrompt || '標準左右分欄互動工具'}
        </div>
      </section>

      <section class="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-4 shadow-sm flex flex-col">
        <div class="flex items-center justify-between border-b border-slate-100 pb-2.5 mb-3">
          <span class="text-xs font-bold text-slate-800">AI 生成結果</span>
          <button id="copy-btn" type="button" class="text-[11px] bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 px-2.5 py-1 rounded-md">
            複製結果
          </button>
        </div>
        <div id="status-bar" class="hidden text-xs mb-2 px-3 py-2 rounded-lg"></div>
        <pre id="output-area" class="flex-1 min-h-[260px] whitespace-pre-wrap text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg p-3 leading-relaxed">尚未執行。請在左側輸入內容並點擊「執行 AI 生成」。</pre>
        <div id="rag-sources" class="hidden mt-3 pt-2.5 border-t border-slate-100 text-[11px] text-slate-600 space-y-1"></div>
      </section>
    </main>
  </div>

  <script>
    const ARTIFACT_ID = ${escapedId};
    const MODEL_NAME = ${escapedModel};
    const FALLBACK_SYSTEM_PROMPT = ${escapedSystemPrompt};

    const runBtn = document.getElementById('run-btn');
    const copyBtn = document.getElementById('copy-btn');
    const userInput = document.getElementById('user-input');
    const toneSelect = document.getElementById('tone-select');
    const outputArea = document.getElementById('output-area');
    const statusBar = document.getElementById('status-bar');

    function setStatus(msg, isError) {
      statusBar.textContent = msg;
      statusBar.className = isError
        ? 'text-xs mb-2 px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-700'
        : 'text-xs mb-2 px-3 py-2 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700';
      statusBar.classList.remove('hidden');
    }

    runBtn.addEventListener('click', async () => {
      const text = userInput.value.trim();
      if (!text) {
        setStatus('請先輸入內容再執行。', true);
        return;
      }
      runBtn.disabled = true;
      runBtn.textContent = '模型推論中...';
      statusBar.classList.add('hidden');
      outputArea.textContent = '正在生成回覆，請稍候...';

      try {
        const apiEndpoint = (window.location.origin && window.location.origin !== 'null')
          ? window.location.origin + '/main/api/ai-hub/chat'
          : 'http://localhost:13000/main/api/ai-hub/chat';
        const resp = await fetch(apiEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            artifactId: ARTIFACT_ID,
            model: MODEL_NAME,
            systemPrompt: FALLBACK_SYSTEM_PROMPT,
            prompt: '輸出風格：' + toneSelect.value + '\\n\\n使用者輸入：\\n' + text
          })
        });
        const json = await resp.json();
        const ragBox = document.getElementById('rag-sources');
        if (json.success && json.reply) {
          outputArea.textContent = json.reply;
          setStatus('推論完成', false);
          if (ragBox && Array.isArray(json.ragSources) && json.ragSources.length > 0) {
            ragBox.innerHTML = '<div class="font-semibold text-slate-700">引用知識庫依據：</div>' + json.ragSources.map(function(s) {
              return '<div class="text-slate-600">• ' + String(s.doc_title || '').replace(/</g, '&lt;') + '（第 ' + s.chunk_index + ' 段，相關度 ' + Math.round((s.score || 0) * 100) + '%）</div>';
            }).join('');
            ragBox.classList.remove('hidden');
          } else if (ragBox) {
            ragBox.classList.add('hidden');
          }
        } else {
          outputArea.textContent = json.detail || json.error || '呼叫失敗';
          setStatus('連線失敗：' + (json.error || '請確認內網或 VPN 狀態'), true);
        }
      } catch (err) {
        outputArea.textContent = '請求異常：' + (err.message || err);
        setStatus('發生網路錯誤', true);
      } finally {
        runBtn.disabled = false;
        runBtn.textContent = '執行 AI 生成';
      }
    });

    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(outputArea.textContent || '');
        copyBtn.textContent = '已複製';
        setTimeout(() => { copyBtn.textContent = '複製結果'; }, 1500);
      } catch {
        setStatus('瀏覽器不允許自動複製，請手動選取文字。', true);
      }
    });
  </script>
</body>
</html>`;
}

function scanSensitiveContent(text: string): string[] {
  const hits: string[] = [];
  if (/[A-Z][12]\d{8}/.test(text)) hits.push('疑似台灣身分證字號');
  if (/\b(?:\d[ -]*?){13,16}\b/.test(text) && /\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{4}/.test(text)) {
    hits.push('疑似信用卡卡號');
  }
  if (/sk-[A-Za-z0-9_-]{12,}/.test(text)) hits.push('疑似 API 金鑰明文');
  return hits;
}

function addDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function ensureArtifactsTable(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_web_artifacts (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT,
      business_unit TEXT DEFAULT '裕隆集團總部',
      model TEXT NOT NULL DEFAULT 'qwen3.8-flash-medium',
      system_prompt TEXT NOT NULL,
      ui_prompt TEXT,
      html_code TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);

  // Auto-migrate enterprise governance columns if missing
  const existingCols = new Set(
    (db.prepare('PRAGMA table_info(ai_web_artifacts)').all() as Array<{ name: string }>).map((c) => c.name),
  );
  const extraCols: Array<[string, string]> = [
    ['owner_email', "TEXT DEFAULT 'seed@yulon-group.com'"],
    ['reviewer_email', "TEXT DEFAULT ''"],
    ['review_note', "TEXT DEFAULT ''"],
    ['daily_quota', 'INTEGER DEFAULT 50'],
    ['daily_calls', 'INTEGER DEFAULT 0'],
    ['quota_date', "TEXT DEFAULT ''"],
    ['expires_at', "TEXT DEFAULT ''"],
    ['visibility', "TEXT DEFAULT 'public'"],
    ['kb_doc_ids', "TEXT DEFAULT '[]'"],
    ['ui_spec_json', "TEXT DEFAULT ''"],
  ];
  for (const [col, def] of extraCols) {
    if (!existingCols.has(col)) {
      db.exec(`ALTER TABLE ai_web_artifacts ADD COLUMN ${col} ${def}`);
    }
  }
  db.prepare("UPDATE ai_web_artifacts SET visibility = 'public' WHERE visibility IS NULL OR visibility = ''").run();
}

export const yulonAiHubRoutes: AppApiRouteContribution<Application> = defineApiRoutes((app) => {
  const router = new Hono();

  // =========================================================================
  // 0. Official Better Auth Session & Three-Tier RBAC Identity Helper
  // =========================================================================
  async function resolveAuthUser(c: any): Promise<OfficialHubUser | null> {
    const db = getDb();
    try {
      return await resolveOfficialSessionUser(app, c, db);
    } finally {
      db.close();
    }
  }

  async function requireAuth(c: any): Promise<{ user: OfficialHubUser | null; unauthResp?: Response }> {
    const user = await resolveAuthUser(c);
    if (!user) {
      return {
        user: null,
        unauthResp: c.json({ error: '請先透過系統登入企業帳號後再執行此操作。', requireLogin: true }, 401),
      };
    }
    return { user };
  }

  router.get('/ai-hub/me', async (c) => {
    const user = await resolveAuthUser(c);
    return c.json({
      authenticated: Boolean(user),
      user,
    });
  });

  // On-demand trigger for 90-day artifact review expiry check (also runs automatically every 6h via scheduler)
  router.post('/ai-hub/governance/run-expiry-check', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    if (user.role !== 'group-admin' && user.role !== 'bu-reviewer') {
      return c.json({ error: '權限不足：僅審核主管或集團治理審核員可手動觸發覆核巡檢。' }, 403);
    }
    const body = await c.req.json().catch(() => ({}));
    const lookaheadDays = Math.max(1, Math.min(90, Number(body.lookahead_days ?? 14)));
    const db = getDb();
    try {
      const summary = await runArtifactExpirySweep(app, db, lookaheadDays);
      return c.json({ success: true, ...summary });
    } finally {
      db.close();
    }
  });

  async function getOfficialKnowledgeDocCount(userId?: number): Promise<number> {
    try {
      const accessResolver = app.container.resolve(knowledgeAccessToken);
      const knowledge = app.container.resolve(knowledgeToken);
      if (userId) {
        const reader = { userId };
        const dir = await accessResolver.forReader(reader).directory();
        if (dir.length === 0) return 0;
        const readable = await knowledge.readable(
          reader,
          dir.map((d) => ({ scope: d.scope, scopeId: d.scopeId })),
        );
        const outlines = await knowledge.outline(knowledge.connection(), readable);
        return outlines.reduce((sum, sp) => sum + sp.docs.length, 0);
      }
      const outlines = await knowledge.outline(knowledge.connection(), [{ scope: 'default', scopeId: '' }]);
      return outlines.reduce((sum, sp) => sum + sp.docs.length, 0);
    } catch {
      return 0;
    }
  }

  function listOfficialPrompts(db: DatabaseSync): any[] {
    const items: any[] = [];
    try {
      const skillRows = db
        .prepare(
          `SELECT s.id, s.slug, s.name, s.description, s.updated_at, v.content
           FROM ag_skills s
           LEFT JOIN ag_skill_versions v ON v.skill_id = s.id AND v.version = s.current_version
           ORDER BY s.updated_at DESC`,
        )
        .all() as any[];
      for (const s of skillRows) {
        items.push({
          id: `skill:${s.id}`,
          asset_code: s.slug || String(s.id),
          name: s.name || s.slug || '未命名技能',
          title: s.name || s.slug || '未命名技能',
          category: '標準技能',
          business_unit: '裕隆集團總部',
          model_target: 'qwen3.8-27b',
          system_prompt: s.content || s.description || '',
          template_body: '',
          content: s.content || s.description || '',
          status: 'production',
          updated_at: s.updated_at || '',
        });
      }
    } catch {
      // ag_skills may not be initialized yet
    }
    try {
      const localRows = db.prepare('SELECT * FROM ai_prompts ORDER BY usage_count DESC').all() as any[];
      for (const r of localRows) {
        items.push({
          ...r,
          title: r.name,
          content: [r.system_prompt, r.template_body].filter(Boolean).join('\n\n'),
        });
      }
    } catch {
      // ignore if table absent
    }
    return items;
  }

  // Summary statistics across NocoBase 3 native tables & official knowledge/agents
  router.get('/ai-hub/summary', async (c) => {
    const authUser = await resolveAuthUser(c);
    const kbCount = await getOfficialKnowledgeDocCount(authUser?.id);
    const db = getDb();
    try {
      const promptList = listOfficialPrompts(db);
      let agSkillCount = 0;
      let agModelCount = 0;
      try {
        agSkillCount = (db.prepare('SELECT count(*) as count FROM ag_skills').get() as { count: number }).count;
        agModelCount = (db.prepare('SELECT count(*) as count FROM ag_model_services').get() as { count: number }).count;
      } catch {
        // ignore if ag_* tables not initialized
      }
      const skillCount = agSkillCount + (db.prepare('SELECT count(*) as count FROM ai_skills').get() as { count: number }).count;
      const useCaseCount = (db.prepare('SELECT count(*) as count FROM ai_use_cases').get() as { count: number }).count;
      const modelCount = agModelCount + (db.prepare('SELECT count(*) as count FROM ai_models').get() as { count: number }).count;
      const benchmarkCount = (db.prepare('SELECT count(*) as count FROM ai_benchmarks').get() as { count: number }).count;
      const complianceCount = (db.prepare('SELECT count(*) as count FROM ai_compliance').get() as { count: number }).count;

      return c.json({
        data: {
          promptCount: promptList.length,
          skillCount,
          kbCount,
          useCaseCount,
          modelCount,
          benchmarkCount,
          complianceCount,
        },
      });
    } finally {
      db.close();
    }
  });

  // 1. Prompts (NocoBase 3 native ag_skills + local ai_prompts, zero legacy seed/NB2)
  router.get('/ai-hub/prompts', (c) => {
    const db = getDb();
    try {
      const data = listOfficialPrompts(db);
      return c.json({ source: 'nocobase3-live', data });
    } finally {
      db.close();
    }
  });

  // 1b. Single Prompt Lookup by ID or asset_code
  router.get('/ai-hub/prompts/:code', (c) => {
    const code = c.req.param('code');
    const db = getDb();
    try {
      const found = listOfficialPrompts(db).find(
        (r) => String(r.id) === code || String(r.asset_code || '') === code,
      );
      if (found) {
        return c.json({ source: 'nocobase3-live', data: found });
      }
      return c.json({ error: `找不到提示詞編號：${code}` }, 404);
    } finally {
      db.close();
    }
  });

  // 2. Skills
  router.get('/ai-hub/skills', (c) => {
    const db = getDb();
    try {
      const rows = db.prepare('SELECT * FROM ai_skills ORDER BY updated_at DESC').all();
      return c.json({ data: rows });
    } finally {
      db.close();
    }
  });

  // 3. Knowledge Bases
  router.get('/ai-hub/knowledge', (c) => {
    const db = getDb();
    try {
      const rows = db.prepare('SELECT * FROM ai_knowledge_bases ORDER BY doc_count DESC').all();
      return c.json({ data: rows });
    } finally {
      db.close();
    }
  });

  // 4. Use Cases
  router.get('/ai-hub/use-cases', (c) => {
    const db = getDb();
    try {
      const rows = db.prepare('SELECT * FROM ai_use_cases ORDER BY updated_at DESC').all();
      return c.json({ data: rows });
    } finally {
      db.close();
    }
  });

  // 5. Models
  router.get('/ai-hub/models', (c) => {
    const db = getDb();
    try {
      const rows = db.prepare('SELECT * FROM ai_models ORDER BY max_concurrency DESC').all();
      return c.json({ data: rows });
    } finally {
      db.close();
    }
  });

  // 6. Benchmarks
  router.get('/ai-hub/benchmarks', (c) => {
    const db = getDb();
    try {
      const rows = db.prepare('SELECT * FROM ai_benchmarks ORDER BY sample_size DESC').all();
      return c.json({ data: rows });
    } finally {
      db.close();
    }
  });

  // 7. Compliance
  router.get('/ai-hub/compliance', (c) => {
    const db = getDb();
    try {
      const rows = db.prepare('SELECT * FROM ai_compliance ORDER BY updated_at DESC').all();
      return c.json({ data: rows });
    } finally {
      db.close();
    }
  });

  // 8. Qwen 3.8 Gateway Status & Test Call Endpoint
  router.get('/ai-hub/qwen-status', (c) => {
    return c.json({
      configured: true,
      baseUrl: 'http://devAI.yulon-group.com:4000/v1',
      endpoint: 'http://devAI.yulon-group.com:4000/v1/chat/completions',
      defaultModel: 'qwen3.8-flash-medium',
      availableModels: [
        'qwen3.8-flash-medium',
        'qwen3.8-27b',
        'qwen3-coder-30b',
        'qwen3.8-flash-high',
        'qwen3-vl-8b',
        'whisper-large-v3'
      ],
      networkRequirement: '裕隆集團內部網路或公司專線/VPN',
      authScope: '集團全員內網可用',
      costPolicy: '免費 (集團總部 AI Hub 算力補貼)'
    });
  });

  router.options('/ai-hub/chat', (c) => {
    c.header('Access-Control-Allow-Origin', '*');
    c.header('Access-Control-Allow-Methods', 'POST, OPTIONS');
    c.header('Access-Control-Allow-Headers', 'Content-Type');
    return c.body(null, 204);
  });

  router.post('/ai-hub/chat', async (c) => {
    // Allow sandboxed iframes (origin: null) to call ONLY this chat proxy endpoint
    c.header('Access-Control-Allow-Origin', '*');
    const body = await c.req.json().catch(() => ({}));
    const prompt = body.prompt || body.message || '測試裕隆 Qwen 3.8 算力連線';
    let model = body.model || 'qwen3.8-27b';
    let systemPrompt = typeof body.systemPrompt === 'string' ? body.systemPrompt.trim() : '';
    const todayStr = new Date().toISOString().slice(0, 10);
    let quotaInfo: { daily_calls: number; daily_quota: number } | null = null;
    let ragSources: Array<{ doc_id: string; doc_title: string; business_unit: string; chunk_index: number; score: number }> = [];
    let boundKbDocIds: string[] = Array.isArray(body.kbDocIds) ? body.kbDocIds.map(String) : [];
    let artifactBu = '';

    if (body.artifactId) {
      const db = getDb();
      try {
        ensureArtifactsTable(db);
        const row = db
          .prepare('SELECT model, system_prompt, business_unit, kb_doc_ids, daily_quota, daily_calls, quota_date FROM ai_web_artifacts WHERE id = ?')
          .get(String(body.artifactId)) as
          | {
              model?: string;
              system_prompt?: string;
              business_unit?: string;
              kb_doc_ids?: string;
              daily_quota?: number;
              daily_calls?: number;
              quota_date?: string;
            }
          | undefined;
        if (row) {
          if (row.model) model = row.model;
          if (row.system_prompt) systemPrompt = row.system_prompt;
          artifactBu = row.business_unit || '';
          if (boundKbDocIds.length === 0 && row.kb_doc_ids) {
            try {
              const parsed = JSON.parse(row.kb_doc_ids);
              if (Array.isArray(parsed)) boundKbDocIds = parsed.map(String);
            } catch {
              // ignore malformed json
            }
          }
          const quota = Number(row.daily_quota ?? 50);
          const calls = row.quota_date === todayStr ? Number(row.daily_calls ?? 0) : 0;
          if (calls >= quota) {
            return c.json(
              {
                success: false,
                error: `已達今日算力配額上限（${calls}/${quota} 次），請明天再試或向總部申請調高配額。`,
                quotaExceeded: true,
              },
              429,
            );
          }
          quotaInfo = { daily_calls: calls + 1, daily_quota: quota };
        }
      } finally {
        db.close();
      }
    }

    // Auto-inject bound RAG knowledge base chunks (both official @nocobase/app-plugin-knowledge & legacy ai_kb_chunks)
    if (boundKbDocIds.length > 0) {
      const officialIds = boundKbDocIds.filter((x) => x.startsWith('official:')).map((x) => x.slice('official:'.length));
      const legacyIds = boundKbDocIds.filter((x) => !x.startsWith('official:'));
      const injectedBlocks: string[] = [];

      if (officialIds.length > 0) {
        try {
          const authUser = await resolveAuthUser(c);
          const knowledge = app.container.resolve(knowledgeToken);
          let readerUserId = authUser?.id;
          if (!readerUserId) {
            const dbUser = getDb();
            try {
              const adminRow = dbUser.prepare("SELECT id FROM user WHERE deleted_at IS NULL AND disabled_at IS NULL ORDER BY created_at ASC LIMIT 1").get() as { id?: string } | undefined;
              readerUserId = adminRow?.id;
            } finally {
              dbUser.close();
            }
          }
          if (readerUserId) {
            for (const docId of officialIds.slice(0, 4)) {
              try {
                const doc = await knowledge.docs.get({ userId: readerUserId }, docId);
                if (doc?.content) {
                  ragSources.push({
                    doc_id: `official:${doc.id}`,
                    doc_title: doc.title,
                    business_unit: '集團知識庫中心',
                    chunk_index: 1,
                    score: 1,
                  });
                  injectedBlocks.push(`[集團知識庫：${doc.title}]\n${doc.content.slice(0, 6000)}`);
                }
              } catch {
                // skip inaccessible or deleted doc
              }
            }
          }
        } catch {
          // ignore if knowledge service unavailable
        }
      }

      if (legacyIds.length > 0) {
        const db = getDb();
        try {
          ensureKbTables(db);
          let kbChunks: any[] = [];
          if (legacyIds.includes('*')) {
            kbChunks = artifactBu
              ? db.prepare('SELECT * FROM ai_kb_chunks WHERE business_unit = ?').all(artifactBu)
              : db.prepare('SELECT * FROM ai_kb_chunks').all();
          } else {
            const placeholders = legacyIds.map(() => '?').join(',');
            kbChunks = db
              .prepare(`SELECT * FROM ai_kb_chunks WHERE doc_id IN (${placeholders})`)
              .all(...legacyIds);
          }
          const scored = kbChunks
            .map((ch) => ({ ...ch, score: scoreChunk(String(prompt), ch.chunk_text) }))
            .filter((ch) => ch.score > 0.03)
            .sort((a, b) => b.score - a.score)
            .slice(0, 3);
          const selected = scored.length > 0 ? scored : kbChunks.slice(0, 2).map((ch) => ({ ...ch, score: 0.5 }));
          if (selected.length > 0) {
            ragSources.push(
              ...selected.map((s) => ({
                doc_id: s.doc_id,
                doc_title: s.doc_title,
                business_unit: s.business_unit,
                chunk_index: s.chunk_index,
                score: s.score,
              })),
            );
            injectedBlocks.push(
              ...selected.map((s) => `[知識庫依據：${s.doc_title} 第 ${s.chunk_index} 段]\n${s.chunk_text}`),
            );
          }
        } finally {
          db.close();
        }
      }

      if (injectedBlocks.length > 0) {
        systemPrompt =
          (systemPrompt ? `${systemPrompt}\n\n` : '') +
          `以下為本工具掛載之企業知識庫正式條文，回覆時請嚴格遵守其中金額門檻、流程紅線與聯絡方式，不可與條文矛盾：\n${injectedBlocks.join('\n\n')}`;
      }
    }

    const messages: Array<{ role: string; content: string }> = [];
    if (systemPrompt) {
      messages.push({ role: 'system', content: systemPrompt });
    }
    messages.push({ role: 'user', content: prompt });

    const callGateway = async (targetModel: string, timeoutMs: number) => {
      return fetch('http://devAI.yulon-group.com:4000/v1/chat/completions', {
        method: 'POST',
        headers: getQwenHeaders(),
        body: JSON.stringify({
          model: targetModel,
          messages,
          temperature: 0.7,
          max_tokens: 800,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    };

    try {
      let activeModel = model;
      // Use a fast 6s timeout for non-27b models so offline workers fail over quickly, and 60s for live qwen3.8-27b
      let resp: Response;
      try {
        resp = await callGateway(activeModel, activeModel === 'qwen3.8-27b' ? 60000 : 6000);
      } catch (firstErr: any) {
        if (activeModel !== 'qwen3.8-27b') {
          resp = await callGateway('qwen3.8-27b', 60000);
          activeModel = 'qwen3.8-27b';
        } else {
          throw firstErr;
        }
      }

      // If requested model worker is offline on LiteLLM (HTTP 500), auto-fallback to live qwen3.8-27b
      if (!resp.ok && resp.status >= 500 && activeModel !== 'qwen3.8-27b') {
        const retryResp = await callGateway('qwen3.8-27b', 60000);
        if (retryResp.ok) {
          resp = retryResp;
          activeModel = 'qwen3.8-27b';
        }
      }

      if (resp.ok) {
        const json: any = await resp.json();
        const reply = json?.choices?.[0]?.message?.content || '';
        if (body.artifactId && quotaInfo) {
          const db = getDb();
          try {
            db.prepare('UPDATE ai_web_artifacts SET daily_calls = ?, quota_date = ? WHERE id = ?').run(
              quotaInfo.daily_calls,
              todayStr,
              String(body.artifactId),
            );
          } finally {
            db.close();
          }
        }
        return c.json({
          success: true,
          model: activeModel,
          fallbackFrom: activeModel !== model ? model : undefined,
          quota: quotaInfo,
          ragSources,
          reply,
          data: json,
        });
      }

      return c.json({
        success: false,
        error: `HTTP ${resp.status}: ${await resp.text()}`,
        endpoint: 'http://devAI.yulon-group.com:4000/v1/chat/completions'
      });
    } catch (e: any) {
      const isTimeout = e?.name === 'TimeoutError' || /timeout|aborted/i.test(String(e?.message || ''));
      return c.json({
        success: false,
        error: isTimeout ? '模型推論逾時（超過 60 秒）' : (e.message || '連線異常'),
        detail: isTimeout
          ? '已連通裕隆內網閘道，但模型（qwen3.8-27b）本次推論耗時超過 60 秒。請縮短輸入字數後重試。'
          : '無法連線至裕隆內網算力網關 (devAI.yulon-group.com:4000)。請確認公司內網或 VPN 連線狀態。',
        endpoint: 'http://devAI.yulon-group.com:4000/v1/chat/completions',
        fallbackAvailable: true
      });
    }
  });

  // 9. Web Artifacts Studio CRUD, Official Better Auth RBAC, Private/Public Split & RAG Binding
  router.get('/ai-hub/artifacts', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    const db = getDb();
    try {
      ensureArtifactsTable(db);
      let rows: any[];
      if (user.role === 'group-admin') {
        rows = db
          .prepare("SELECT * FROM ai_web_artifacts WHERE visibility != 'private' OR owner_email = ? ORDER BY updated_at DESC")
          .all(user.email);
      } else if (user.role === 'member') {
        rows = db
          .prepare(
            "SELECT * FROM ai_web_artifacts WHERE owner_email = ? OR (status = 'published' AND ((visibility = 'bu' AND business_unit = ?) OR visibility IN ('group', 'public') OR visibility IS NULL)) ORDER BY updated_at DESC",
          )
          .all(user.email, user.bu);
      } else {
        rows = db
          .prepare(
            "SELECT * FROM ai_web_artifacts WHERE (visibility = 'private' AND owner_email = ?) OR (visibility != 'private' AND (business_unit = ? OR (status = 'published' AND visibility IN ('group', 'public')))) ORDER BY updated_at DESC",
          )
          .all(user.email, user.bu);
      }
      return c.json({ data: rows, scope: { role: user.role, bu: user.bu, email: user.email } });
    } finally {
      db.close();
    }
  });

  router.get('/ai-hub/artifacts/:id', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    const id = c.req.param('id');
    const db = getDb();
    try {
      ensureArtifactsTable(db);
      const row = db.prepare('SELECT * FROM ai_web_artifacts WHERE id = ?').get(id) as any;
      if (!row) return c.json({ error: '找不到指定的 AI 工具' }, 404);
      if (row.visibility === 'private' && row.owner_email !== user.email && user.role !== 'group-admin') {
        return c.json({ error: '此為個人私有工具，僅建立者本人可開啟。' }, 403);
      }
      if (row.visibility === 'bu') {
        const isBuMember = user.role === 'group-admin' || user.bu === row.business_unit;
        if (!isBuMember) {
          return c.json({ error: `此工具僅限「${row.business_unit}」同仁使用。` }, 403);
        }
        if (row.status !== 'published' && row.owner_email !== user.email && user.role === 'member') {
          return c.json({ error: '此工具尚未完成審核發佈。' }, 403);
        }
      }
      if (
        (row.visibility === 'group' || row.visibility === 'public' || !row.visibility) &&
        row.status !== 'published' &&
        row.owner_email !== user.email &&
        user.role !== 'group-admin' &&
        !(user.role === 'bu-reviewer' && row.business_unit === user.bu)
      ) {
        return c.json({ error: '此工具尚未完成審核發佈。' }, 403);
      }
      return c.json({ data: row });
    } finally {
      db.close();
    }
  });

  router.post('/ai-hub/artifacts', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    const body = await c.req.json().catch(() => ({}));
    const now = new Date().toISOString();
    const rawId = typeof body.id === 'string' && body.id.trim()
      ? body.id.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '-')
      : `artifact-${Date.now()}`;
    const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : '未命名 AI 工具';
    const description = typeof body.description === 'string' ? body.description.trim() : '';
    const businessUnit =
      user.role === 'group-admin'
        ? typeof body.business_unit === 'string' && body.business_unit.trim()
          ? body.business_unit.trim()
          : '裕隆集團總部'
        : user.bu;
    const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : 'qwen3.8-27b';
    const systemPrompt = typeof body.system_prompt === 'string' ? body.system_prompt : '';
    const uiPrompt = typeof body.ui_prompt === 'string' ? body.ui_prompt : '';
    const dailyQuota = Math.max(1, Math.min(500, Number(body.daily_quota ?? 50)));
    const rawVis = typeof body.visibility === 'string' ? body.visibility.trim() : 'bu';
    const requestedVisibility =
      rawVis === 'private' ? 'private' : rawVis === 'group' || rawVis === 'public' ? 'group' : 'bu';
    // General member accounts can create personal private tools or BU-scoped tools (submitted for BU review)
    const visibility = user.role === 'member' && requestedVisibility === 'group' ? 'bu' : requestedVisibility;
    const uiSpecJson =
      typeof body.ui_spec_json === 'string'
        ? body.ui_spec_json
        : body.ui_spec && typeof body.ui_spec === 'object'
          ? JSON.stringify(body.ui_spec)
          : '';
    const kbDocIdsArr = Array.isArray(body.kb_doc_ids)
      ? body.kb_doc_ids.map((x: any) => String(x).trim()).filter(Boolean)
      : [];
    const kbDocIdsJson = JSON.stringify(kbDocIdsArr);
    const htmlCode = typeof body.html_code === 'string' && body.html_code.trim()
      ? body.html_code
      : buildStarterArtifactHtml({ id: rawId, title, businessUnit, model, systemPrompt, uiPrompt });

    const db = getDb();
    try {
      ensureArtifactsTable(db);
      const existing = db.prepare('SELECT * FROM ai_web_artifacts WHERE id = ?').get(rawId) as any;
      if (existing) {
        if (existing.visibility === 'private' && existing.owner_email !== user.email && user.role !== 'group-admin') {
          return c.json({ error: '越權攔截：無法修改其他同仁的個人私有工具' }, 403);
        }
        if (user.role === 'member' && existing.owner_email !== user.email) {
          return c.json({ error: '權限不足：一般同仁僅可編輯自己建立的工具' }, 403);
        }
        if (user.role !== 'group-admin' && existing.business_unit !== user.bu) {
          return c.json({ error: `越權攔截：無法修改其他事業體（${existing.business_unit}）的工具` }, 403);
        }
      }

      const createdAt = existing?.created_at || now;
      // Private tools are immediately usable without approval; public tools follow review workflow
      const nextStatus =
        visibility === 'private'
          ? 'private_ready'
          : user.role === 'group-admin' && existing?.status === 'published'
            ? 'published'
            : 'draft';

      db.prepare(`
        INSERT OR REPLACE INTO ai_web_artifacts
        (id, title, description, business_unit, model, system_prompt, ui_prompt, html_code, status, created_at, updated_at, owner_email, reviewer_email, review_note, daily_quota, daily_calls, quota_date, expires_at, visibility, kb_doc_ids, ui_spec_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        rawId,
        title,
        description,
        businessUnit,
        model,
        systemPrompt,
        uiPrompt,
        htmlCode,
        nextStatus,
        createdAt,
        now,
        existing?.owner_email || user.email,
        existing?.reviewer_email || '',
        existing?.review_note || '',
        dailyQuota,
        existing?.daily_calls || 0,
        existing?.quota_date || '',
        existing?.expires_at || '',
        visibility,
        kbDocIdsJson,
        uiSpecJson || existing?.ui_spec_json || '',
      );

      const saved = db.prepare('SELECT * FROM ai_web_artifacts WHERE id = ?').get(rawId);
      return c.json({ data: saved });
    } finally {
      db.close();
    }
  });

  router.delete('/ai-hub/artifacts/:id', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    const id = c.req.param('id');
    const db = getDb();
    try {
      ensureArtifactsTable(db);
      const existing = db.prepare('SELECT business_unit, owner_email, visibility FROM ai_web_artifacts WHERE id = ?').get(id) as any;
      if (!existing) return c.json({ success: true, id });
      if (existing.visibility === 'private' && existing.owner_email !== user.email && user.role !== 'group-admin') {
        return c.json({ error: '越權攔截：無法刪除其他同仁的個人私有工具' }, 403);
      }
      if (user.role === 'member' && existing.owner_email !== user.email) {
        return c.json({ error: '權限不足：一般同仁僅可刪除自己的個人私有工具' }, 403);
      }
      if (user.role !== 'group-admin' && existing.business_unit !== user.bu) {
        return c.json({ error: `越權攔截：無權刪除 ${existing.business_unit} 的工具` }, 403);
      }
      db.prepare('DELETE FROM ai_web_artifacts WHERE id = ?').run(id);
      return c.json({ success: true, id });
    } finally {
      db.close();
    }
  });

  // Guardrail 3 & 4: Submit for Review (with PII / Secret scan)
  router.post('/ai-hub/artifacts/:id/submit-review', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    const id = c.req.param('id');
    const now = new Date().toISOString();
    const db = getDb();
    try {
      ensureArtifactsTable(db);
      const existing = db.prepare('SELECT * FROM ai_web_artifacts WHERE id = ?').get(id) as any;
      if (!existing) return c.json({ error: '請先儲存草稿後再提交審核' }, 404);
      if (existing.visibility === 'private') {
        return c.json({ error: '此工具目前為「個人私有」，請先切換為「僅限所屬單位」或「全集團共享」並儲存後再提交審核。' }, 400);
      }
      if (user.role === 'member' && (existing.visibility === 'group' || existing.visibility === 'public')) {
        return c.json({ error: '權限不足：一般同仁僅可送審「僅限所屬單位」工具，全集團共享請洽所屬事業體 AI 種子窗口。' }, 403);
      }
      if (user.role !== 'group-admin' && existing.business_unit !== user.bu) {
        return c.json({ error: `越權攔截：無權提交 ${existing.business_unit} 的工具` }, 403);
      }

      const sensitiveHits = scanSensitiveContent(`${existing.system_prompt || ''}\n${existing.html_code || ''}`);
      if (sensitiveHits.length > 0) {
        return c.json(
          {
            error: `敏感資料掃描未通過：偵測到「${sensitiveHits.join('、')}」，請移除機密或個資後再提交審核。`,
            sensitiveHits,
          },
          400,
        );
      }

      db.prepare('UPDATE ai_web_artifacts SET status = ?, review_note = ?, updated_at = ? WHERE id = ?').run(
        'pending_review',
        `由 ${user.email} 提交審核，等待審核窗口核准。`,
        now,
        id,
      );
      const updated = db.prepare('SELECT * FROM ai_web_artifacts WHERE id = ?').get(id);
      const reviewers = findReviewerUserIds(db, existing.business_unit);
      const notify = await deliverInAppNotifications(
        app,
        reviewers,
        `待審核工具：${existing.title}（${existing.business_unit}）`,
        `${user.display_name}（${user.email}）已提交 AI 工具「${existing.title}」申請上架市集，已通過個資與金鑰初檢，請前往 AI 工具建置中心審核。`,
      );
      void dispatchOutboundWebhooks('artifact.submitted', {
        artifact_id: id,
        title: existing.title,
        business_unit: existing.business_unit,
        submitted_by: user.email,
      });
      return c.json({ data: updated, notification: notify });
    } finally {
      db.close();
    }
  });

  // Guardrail 3: Reviewer / Group-Admin Approve or Reject (sets 90-day expiry on approval)
  router.post('/ai-hub/artifacts/:id/review', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    const id = c.req.param('id');
    const body = await c.req.json().catch(() => ({}));
    const decision = body.decision === 'reject' ? 'reject' : 'approve';
    const note = typeof body.review_note === 'string' ? body.review_note.trim() : '';
    const now = new Date().toISOString();

    if (user.role !== 'bu-reviewer' && user.role !== 'group-admin') {
      return c.json({ error: '權限不足：僅事業體審核主管或總部審核員可核准發佈。' }, 403);
    }

    const db = getDb();
    try {
      ensureArtifactsTable(db);
      const existing = db.prepare('SELECT * FROM ai_web_artifacts WHERE id = ?').get(id) as any;
      if (!existing) return c.json({ error: '找不到指定的 AI 工具' }, 404);
      if (user.role !== 'group-admin' && existing.business_unit !== user.bu) {
        return c.json({ error: `越權攔截：${user.bu} 審核主管無法核准 ${existing.business_unit} 的工具` }, 403);
      }

      if (decision === 'approve') {
        const expiresAt = addDaysIso(90);
        db.prepare(
          'UPDATE ai_web_artifacts SET status = ?, reviewer_email = ?, review_note = ?, expires_at = ?, updated_at = ? WHERE id = ?',
        ).run('published', user.email, note || '審核通過，核准正式發佈（90 天後自動覆核）。', expiresAt, now, id);
      } else {
        db.prepare(
          'UPDATE ai_web_artifacts SET status = ?, reviewer_email = ?, review_note = ?, updated_at = ? WHERE id = ?',
        ).run('rejected', user.email, note || '已退回修訂，請依規範調整提示詞或介面後重新提交。', now, id);
      }

      const updated = db.prepare('SELECT * FROM ai_web_artifacts WHERE id = ?').get(id) as any;
      const owners = findOwnerUserIds(db, existing.owner_email);
      const notify = await deliverInAppNotifications(
        app,
        owners,
        decision === 'approve'
          ? `審核通過已上架：${existing.title}`
          : `審核退回修訂：${existing.title}`,
        decision === 'approve'
          ? `您的 AI 工具「${existing.title}」已由 ${user.display_name} 核准上架至應用市集，90 天覆核到期日為 ${updated?.expires_at || ''}。`
          : `您的 AI 工具「${existing.title}」已由 ${user.display_name} 退回修訂。審核備註：${note || '請依規範調整提示詞或介面後重新提交。'}`,
      );
      void dispatchOutboundWebhooks(decision === 'approve' ? 'artifact.approved' : 'artifact.rejected', {
        artifact_id: id,
        title: existing.title,
        business_unit: existing.business_unit,
        reviewer: user.email,
        decision,
      });
      return c.json({
        data: updated,
        notification: notify,
        publishUrl: decision === 'approve' ? `/main/api/ai-hub/artifacts/${id}/render` : undefined,
      });
    } finally {
      db.close();
    }
  });

  // Legacy direct publish restricted to reviewers / group-admin
  router.post('/ai-hub/artifacts/:id/publish', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    const id = c.req.param('id');
    if (user.role !== 'bu-reviewer' && user.role !== 'group-admin') {
      return c.json({ error: '權限不足：請先點擊「提交審核」，由事業體審核主管核准後發佈。' }, 403);
    }
    const now = new Date().toISOString();
    const db = getDb();
    try {
      ensureArtifactsTable(db);
      const existing = db.prepare('SELECT * FROM ai_web_artifacts WHERE id = ?').get(id) as any;
      if (!existing) return c.json({ error: '請先儲存草稿後再發佈' }, 404);
      const expiresAt = addDaysIso(90);
      db.prepare('UPDATE ai_web_artifacts SET status = ?, reviewer_email = ?, expires_at = ?, updated_at = ? WHERE id = ?').run(
        'published',
        user.email,
        expiresAt,
        now,
        id,
      );
      const updated = db.prepare('SELECT * FROM ai_web_artifacts WHERE id = ?').get(id);
      return c.json({
        data: updated,
        publishUrl: `/main/api/ai-hub/artifacts/${id}/render`,
      });
    } finally {
      db.close();
    }
  });

  // Guardrail 1: Strict CSP + published-only (or private-owner-only) standalone render
  router.get('/ai-hub/artifacts/:id/render', async (c) => {
    const id = c.req.param('id');
    const authUser = await resolveAuthUser(c);
    const db = getDb();
    try {
      ensureArtifactsTable(db);
      const row = db
        .prepare('SELECT html_code, status, visibility, business_unit, owner_email, expires_at FROM ai_web_artifacts WHERE id = ?')
        .get(id) as
        | { html_code?: string; status?: string; visibility?: string; business_unit?: string; owner_email?: string; expires_at?: string }
        | undefined;
      if (!row || !row.html_code) {
        return c.html('<!DOCTYPE html><html lang="zh-TW"><body style="font-family:sans-serif;padding:40px;"><h2>找不到指定的 AI 工具</h2></body></html>', 404);
      }
      if (row.visibility === 'private') {
        if (!authUser || (authUser.email !== row.owner_email && authUser.role !== 'group-admin')) {
          return c.html(
            '<!DOCTYPE html><html lang="zh-TW"><body style="font-family:sans-serif;padding:40px;"><h2>此為個人私有工具</h2><p>請先登入建立者企業帳號後方可開啟使用。</p></body></html>',
            403,
          );
        }
      } else if (row.status !== 'published') {
        return c.html(
          '<!DOCTYPE html><html lang="zh-TW"><body style="font-family:sans-serif;padding:40px;"><h2>此工具尚未通過審核發佈</h2><p>目前狀態：' +
            row.status +
            '。請由事業體審核主管於 AI 工具建置中心核准後再開啟獨立網址。</p></body></html>',
          403,
        );
      } else if (row.visibility === 'bu') {
        if (!authUser || (authUser.role !== 'group-admin' && authUser.bu !== row.business_unit)) {
          return c.html(
            `<!DOCTYPE html><html lang="zh-TW"><body style="font-family:sans-serif;padding:40px;"><h2>此為所屬單位限定工具</h2><p>本工具僅開放「${row.business_unit || '所屬單位'}」同仁使用，請以所屬單位企業帳號登入。</p></body></html>`,
            403,
          );
        }
      }
      c.header(
        'Content-Security-Policy',
        "default-src 'none'; script-src 'unsafe-inline' https://cdn.tailwindcss.com; style-src 'unsafe-inline' https://cdn.tailwindcss.com; connect-src 'self' http://localhost:13000; img-src 'self' data:; frame-ancestors 'self' http://localhost:13001;",
      );
      c.header('X-Content-Type-Options', 'nosniff');
      return c.html(row.html_code);
    } finally {
      db.close();
    }
  });

  // =========================================================================
  // 9b. Route A: Universal Tool Records Store + Page-Aware AI Assist
  // =========================================================================
  function ensureToolRecordsTable(db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_tool_records (
        id TEXT PRIMARY KEY,
        artifact_id TEXT NOT NULL,
        business_unit TEXT NOT NULL,
        owner_email TEXT NOT NULL,
        owner_name TEXT DEFAULT '',
        title TEXT DEFAULT '',
        data_json TEXT NOT NULL DEFAULT '{}',
        ai_output TEXT DEFAULT '',
        status TEXT DEFAULT 'active',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ai_tool_records_artifact
        ON ai_tool_records(artifact_id, updated_at DESC);
    `);
  }

  function assertArtifactAccess(
    db: DatabaseSync,
    artifactId: string,
    user: OfficialHubUser,
  ): { ok: true; artifact: any } | { ok: false; status: 403 | 404; error: string } {
    ensureArtifactsTable(db);
    const row = db.prepare('SELECT * FROM ai_web_artifacts WHERE id = ?').get(artifactId) as any;
    if (!row) return { ok: false, status: 404, error: '找不到指定的工具' };
    if (row.visibility === 'private') {
      if (row.owner_email !== user.email && user.role !== 'group-admin') {
        return { ok: false, status: 403, error: '此為個人私有工具，僅建立者本人可存取。' };
      }
      return { ok: true, artifact: row };
    }
    if (row.visibility === 'bu') {
      const isBuMember = user.role === 'group-admin' || user.bu === row.business_unit;
      if (!isBuMember) {
        return { ok: false, status: 403, error: `此工具僅限「${row.business_unit}」同仁使用。` };
      }
      if (row.status !== 'published' && row.owner_email !== user.email && user.role === 'member') {
        return { ok: false, status: 403, error: '此工具尚未完成審核發佈。' };
      }
      return { ok: true, artifact: row };
    }
    if (
      row.status !== 'published' &&
      row.owner_email !== user.email &&
      user.role !== 'group-admin' &&
      !(user.role === 'bu-reviewer' && row.business_unit === user.bu)
    ) {
      return { ok: false, status: 403, error: '此工具尚未完成審核發佈。' };
    }
    return { ok: true, artifact: row };
  }

  router.get('/ai-hub/artifacts/:id/records', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    const id = c.req.param('id');
    const db = getDb();
    try {
      ensureToolRecordsTable(db);
      const access = assertArtifactAccess(db, id, user);
      if (!access.ok) return c.json({ error: access.error }, access.status);

      let rows: any[] = [];
      if (access.artifact.visibility === 'private') {
        rows =
          user.role === 'group-admin'
            ? db.prepare('SELECT * FROM ai_tool_records WHERE artifact_id = ? ORDER BY updated_at DESC').all(id)
            : db
                .prepare('SELECT * FROM ai_tool_records WHERE artifact_id = ? AND owner_email = ? ORDER BY updated_at DESC')
                .all(id, user.email);
      } else if (access.artifact.visibility === 'bu') {
        rows =
          user.role === 'group-admin'
            ? db.prepare('SELECT * FROM ai_tool_records WHERE artifact_id = ? ORDER BY updated_at DESC').all(id)
            : db
                .prepare('SELECT * FROM ai_tool_records WHERE artifact_id = ? AND business_unit = ? ORDER BY updated_at DESC')
                .all(id, user.bu);
      } else {
        rows =
          user.role === 'group-admin'
            ? db.prepare('SELECT * FROM ai_tool_records WHERE artifact_id = ? ORDER BY updated_at DESC').all(id)
            : db
                .prepare(
                  'SELECT * FROM ai_tool_records WHERE artifact_id = ? AND (business_unit = ? OR owner_email = ?) ORDER BY updated_at DESC',
                )
                .all(id, user.bu, user.email);
      }

      const mapped = rows.map((r) => {
        let data: Record<string, any> = {};
        try {
          data = JSON.parse(r.data_json || '{}');
        } catch {
          data = {};
        }
        return { ...r, data };
      });
      return c.json({ data: mapped });
    } finally {
      db.close();
    }
  });

  router.post('/ai-hub/artifacts/:id/records', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    const id = c.req.param('id');
    const body = await c.req.json().catch(() => ({}));
    const db = getDb();
    try {
      ensureToolRecordsTable(db);
      const access = assertArtifactAccess(db, id, user);
      if (!access.ok) return c.json({ error: access.error }, access.status);

      const now = new Date().toISOString();
      const recId = `rec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const dataObj = body.data && typeof body.data === 'object' ? body.data : {};
      const dataJson = JSON.stringify(dataObj);
      const firstVal = Object.values(dataObj).find((v) => typeof v === 'string' && v.trim()) as string | undefined;
      const title =
        typeof body.title === 'string' && body.title.trim()
          ? body.title.trim().slice(0, 80)
          : (firstVal || '未命名紀錄').slice(0, 80);
      const aiOutput = typeof body.ai_output === 'string' ? body.ai_output : '';
      const status = typeof body.status === 'string' && body.status.trim() ? body.status.trim() : 'active';

      db.prepare(`
        INSERT INTO ai_tool_records
        (id, artifact_id, business_unit, owner_email, owner_name, title, data_json, ai_output, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(recId, id, user.bu, user.email, user.display_name, title, dataJson, aiOutput, status, now, now);

      const saved = db.prepare('SELECT * FROM ai_tool_records WHERE id = ?').get(recId) as any;
      void dispatchOutboundWebhooks('record.created', {
        artifact_id: id,
        record_id: recId,
        business_unit: user.bu,
        owner_email: user.email,
        title,
        data: dataObj,
      });
      return c.json({ data: { ...saved, data: dataObj } }, 201);
    } finally {
      db.close();
    }
  });

  router.put('/ai-hub/artifacts/:id/records/:recordId', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    const id = c.req.param('id');
    const recordId = c.req.param('recordId');
    const body = await c.req.json().catch(() => ({}));
    const db = getDb();
    try {
      ensureToolRecordsTable(db);
      const access = assertArtifactAccess(db, id, user);
      if (!access.ok) return c.json({ error: access.error }, access.status);

      const existing = db
        .prepare('SELECT * FROM ai_tool_records WHERE id = ? AND artifact_id = ?')
        .get(recordId, id) as any;
      if (!existing) return c.json({ error: '找不到指定的紀錄' }, 404);

      const canEdit =
        existing.owner_email === user.email ||
        user.role === 'group-admin' ||
        (user.role === 'bu-reviewer' && existing.business_unit === user.bu);
      if (!canEdit) return c.json({ error: '權限不足：僅建立者本人或單位審核主管可修改此紀錄' }, 403);

      const now = new Date().toISOString();
      const dataObj = body.data && typeof body.data === 'object' ? body.data : undefined;
      const nextDataJson = dataObj ? JSON.stringify(dataObj) : existing.data_json;
      const nextTitle = typeof body.title === 'string' ? body.title.trim().slice(0, 80) : existing.title;
      const nextAiOutput = typeof body.ai_output === 'string' ? body.ai_output : existing.ai_output;
      const nextStatus = typeof body.status === 'string' ? body.status.trim() : existing.status;

      db.prepare(`
        UPDATE ai_tool_records
        SET title = ?, data_json = ?, ai_output = ?, status = ?, updated_at = ?
        WHERE id = ? AND artifact_id = ?
      `).run(nextTitle, nextDataJson, nextAiOutput, nextStatus, now, recordId, id);

      const updated = db.prepare('SELECT * FROM ai_tool_records WHERE id = ?').get(recordId) as any;
      let parsedData: Record<string, any> = {};
      try {
        parsedData = JSON.parse(updated.data_json || '{}');
      } catch {
        parsedData = {};
      }
      return c.json({ data: { ...updated, data: parsedData } });
    } finally {
      db.close();
    }
  });

  router.delete('/ai-hub/artifacts/:id/records/:recordId', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    const id = c.req.param('id');
    const recordId = c.req.param('recordId');
    const db = getDb();
    try {
      ensureToolRecordsTable(db);
      const access = assertArtifactAccess(db, id, user);
      if (!access.ok) return c.json({ error: access.error }, access.status);

      const existing = db
        .prepare('SELECT * FROM ai_tool_records WHERE id = ? AND artifact_id = ?')
        .get(recordId, id) as any;
      if (!existing) return c.json({ error: '找不到指定的紀錄' }, 404);

      if (existing.owner_email !== user.email && user.role !== 'group-admin') {
        return c.json({ error: '權限不足：僅建立者本人可刪除此紀錄' }, 403);
      }
      db.prepare('DELETE FROM ai_tool_records WHERE id = ? AND artifact_id = ?').run(recordId, id);
      return c.json({ success: true });
    } finally {
      db.close();
    }
  });

  router.post('/ai-hub/artifacts/:id/page-assist', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    const id = c.req.param('id');
    const body = await c.req.json().catch(() => ({}));
    const task = typeof body.task === 'string' ? body.task.trim() : '';
    if (!task) return c.json({ error: '請輸入要執行的任務說明' }, 400);

    const mode: 'analyze' | 'autofill' = body.mode === 'autofill' ? 'autofill' : 'analyze';
    const formData = body.form_data && typeof body.form_data === 'object' ? body.form_data : {};
    const selectedRecord = body.selected_record && typeof body.selected_record === 'object' ? body.selected_record : null;
    const recordCount = Number(body.record_count ?? 0);

    let artifact: any = null;
    const db = getDb();
    try {
      const access = assertArtifactAccess(db, id, user);
      if (!access.ok) return c.json({ error: access.error }, access.status);
      artifact = access.artifact;
    } finally {
      db.close();
    }

    let boundKbDocIds: string[] = [];
    try {
      const parsed = JSON.parse(artifact.kb_doc_ids || '[]');
      if (Array.isArray(parsed)) boundKbDocIds = parsed.map(String);
    } catch {
      boundKbDocIds = [];
    }

    const kbUsed: Array<{ id: string; title: string }> = [];
    const kbBlocks: string[] = [];
    const officialIds = boundKbDocIds.filter((x) => x.startsWith('official:')).map((x) => x.slice('official:'.length));
    if (officialIds.length > 0 && user.id) {
      try {
        const knowledge = app.container.resolve(knowledgeToken);
        for (const docId of officialIds.slice(0, 4)) {
          try {
            const doc = await knowledge.docs.get({ userId: user.id }, docId);
            if (doc?.content) {
              kbUsed.push({ id: `official:${doc.id}`, title: doc.title });
              kbBlocks.push(`[參考文件：${doc.title}]\n${doc.content.slice(0, 4000)}`);
            }
          } catch {
            // skip inaccessible doc
          }
        }
      } catch {
        // ignore if knowledge service unavailable
      }
    }

    let parsedSpec: any = null;
    try {
      if (artifact.ui_spec_json) parsedSpec = JSON.parse(artifact.ui_spec_json);
    } catch {
      parsedSpec = null;
    }
    const fieldDefs = Array.isArray(parsedSpec?.fields)
      ? parsedSpec.fields.map((f: any) => `${f.id}(${f.label}, ${f.type})`).join('、')
      : '';

    const contextLines = [
      `工具名稱：${artifact.title}（所屬單位：${artifact.business_unit}）`,
      artifact.description ? `工具簡介：${artifact.description}` : '',
      fieldDefs ? `畫面欄位定義：${fieldDefs}` : '',
      `目前紀錄總數：${recordCount} 筆`,
      `目前畫面表單內容：${JSON.stringify(formData).slice(0, 4000)}`,
      selectedRecord ? `目前選中紀錄：${JSON.stringify(selectedRecord).slice(0, 2000)}` : '',
      kbBlocks.length > 0 ? `掛載知識庫內容：\n${kbBlocks.join('\n\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    // Inject bound approved business table rows (if configured & whitelisted)
    let boundTableContext = '';
    if (parsedSpec?.data_source?.mode === 'table' && parsedSpec?.data_source?.table_name) {
      const dbTbl = getDb();
      try {
        ensureApprovedTablesRegistry(dbTbl);
        const tblName = String(parsedSpec.data_source.table_name).trim();
        const approved = dbTbl.prepare('SELECT * FROM ai_approved_tables WHERE table_name = ?').get(tblName) as any;
        if (approved && !isBlockedSystemTable(tblName)) {
          const cols: string[] = JSON.parse(approved.allowed_columns_json || '[]');
          const safeCols = cols.filter((col) => /^[a-zA-Z0-9_]+$/.test(col));
          if (safeCols.length > 0) {
            const selectSql = `SELECT ${safeCols.map((col) => `"${col}"`).join(', ')} FROM "${tblName}" LIMIT 10`;
            const sampleRows = dbTbl.prepare(selectSql).all();
            boundTableContext = `\n已連接業務資料表「${approved.display_name || tblName}」（前 ${sampleRows.length} 筆）：\n${JSON.stringify(sampleRows).slice(0, 3000)}`;
          }
        }
      } catch {
        // ignore if bound table inaccessible
      } finally {
        dbTbl.close();
      }
    }

    const fullContext = `${contextLines}${boundTableContext}`;

    const baseRules = artifact.system_prompt
      ? `${artifact.system_prompt}\n\n`
      : '你是裕隆集團企業助理，請以精確、專業的臺灣繁體中文協助處理當前頁面任務，禁止使用 Emoji。\n\n';

    const systemContent =
      mode === 'autofill'
        ? `${baseRules}請根據使用者目前頁面內容與掛載文件，建議可填入或補全的欄位值。只輸出一個純 JSON 物件（不要 Markdown 圍欄）：{"reply":"簡短說明建議原因","suggested_fields":{"欄位id":"建議內容"}}。欄位 id 必須來自上方「畫面欄位定義」。`
        : `${baseRules}請直接依據下方提供的「當前頁面資料與參考文件」回答或執行使用者任務，內容條理分明，避免空話。`;

    try {
      const resp = await fetch('http://devAI.yulon-group.com:4000/v1/chat/completions', {
        method: 'POST',
        headers: getQwenHeaders(),
        body: JSON.stringify({
          model: artifact.model || 'qwen3.8-27b',
          reasoning_effort: 'low',
          messages: [
            { role: 'system', content: systemContent },
            { role: 'user', content: `${fullContext}\n\n使用者任務：${task} /no_think` },
          ],
          temperature: 0.2,
          max_tokens: 1200,
        }),
        signal: AbortSignal.timeout(45000),
      });

      if (!resp.ok) {
        return c.json({ error: '模型服務暫時忙碌，請稍後再試。' }, 502);
      }
      const j = (await resp.json()) as any;
      const raw = String(j?.choices?.[0]?.message?.content || '')
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .trim();

      if (mode === 'autofill') {
        const cleaned = raw.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/i, '').trim();
        const fb = cleaned.indexOf('{');
        const lb = cleaned.lastIndexOf('}');
        if (fb >= 0 && lb > fb) {
          try {
            const parsed = JSON.parse(cleaned.slice(fb, lb + 1));
            return c.json({
              reply: String(parsed.reply || '已根據頁面內容產生欄位建議。'),
              suggested_fields: parsed.suggested_fields && typeof parsed.suggested_fields === 'object' ? parsed.suggested_fields : null,
              kb_used: kbUsed,
            });
          } catch {
            // fall through to plain text
          }
        }
      }

      return c.json({ reply: raw || '已完成分析，目前無額外建議。', suggested_fields: null, kb_used: kbUsed });
    } catch {
      return c.json({ error: '連線至模型服務逾時，請稍後再試。' }, 504);
    }
  });

  // =========================================================================
  // 9c. Mode 1 (Excel/CSV Batch Import) + Mode 2 (Approved Business Tables)
  // =========================================================================
  function isBlockedSystemTable(name: string): boolean {
    const n = String(name || '').trim().toLowerCase();
    if (!n || !/^[a-z0-9_]+$/.test(n)) return true;
    const blockedExact = new Set([
      'user',
      'account',
      'session',
      'verification',
      'apikey',
      'ai_hub_users',
      'ai_approved_tables',
    ]);
    if (blockedExact.has(n)) return true;
    return /^(ag_|role|permission|notification|sqlite_|ai_user_|ai_governance_)/.test(n);
  }

  function ensureApprovedTablesRegistry(db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_approved_tables (
        table_name TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        description TEXT DEFAULT '',
        allowed_columns_json TEXT NOT NULL DEFAULT '[]',
        access_mode TEXT NOT NULL DEFAULT 'read',
        business_unit TEXT NOT NULL DEFAULT '裕隆集團總部',
        updated_by TEXT DEFAULT '',
        updated_at TEXT NOT NULL
      )
    `);
  }

  router.post('/ai-hub/artifacts/:id/records/import', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    const id = c.req.param('id');
    const formData = await c.req.formData().catch(() => null);
    const file = formData?.get('file');
    if (!file || !(file instanceof File)) {
      return c.json({ error: '請選擇要匯入的 Excel（.xlsx）或 CSV 檔案。' }, 400);
    }

    const db = getDb();
    let tmpPath = '';
    try {
      ensureToolRecordsTable(db);
      const access = assertArtifactAccess(db, id, user);
      if (!access.ok) return c.json({ error: access.error }, access.status);

      const ext = path.extname(file.name || '').toLowerCase();
      if (!['.csv', '.xlsx', '.xlsm'].includes(ext)) {
        return c.json({ error: '目前僅支援匯入 .xlsx 或 .csv 檔案。' }, 400);
      }

      const buf = Buffer.from(await file.arrayBuffer());
      tmpPath = path.join(os.tmpdir(), `yulon-tbl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}${ext}`);
      fs.writeFileSync(tmpPath, buf);

      const { stdout } = await execFileAsync('python', [parseTableScriptPath, tmpPath], {
        timeout: 20000,
        maxBuffer: 4 * 1024 * 1024,
      });
      const parsed = JSON.parse(stdout || '{}');
      if (parsed.error) return c.json({ error: parsed.error }, 400);

      const columns: string[] = Array.isArray(parsed.columns) ? parsed.columns : [];
      const rows: Array<Record<string, string>> = Array.isArray(parsed.rows) ? parsed.rows : [];
      if (columns.length === 0) return c.json({ error: '檔案第一列未偵測到有效欄位標題。' }, 400);

      const suggestedFields = columns.slice(0, 20).map((colName, idx) => ({
        id: `col_${idx + 1}`,
        label: String(colName).trim().slice(0, 24) || `欄位 ${idx + 1}`,
        type: 'text' as const,
      }));

      const now = new Date().toISOString();
      const insertStmt = db.prepare(`
        INSERT INTO ai_tool_records
        (id, artifact_id, business_unit, owner_email, owner_name, title, data_json, ai_output, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, '', 'active', ?, ?)
      `);

      db.exec('BEGIN');
      let importedCount = 0;
      try {
        for (const r of rows) {
          const dataObj: Record<string, string> = {};
          suggestedFields.forEach((f, idx) => {
            const rawCol = columns[idx];
            dataObj[f.id] = String(r[rawCol] ?? '');
          });
          const title = (dataObj[suggestedFields[0]?.id] || `匯入資料 ${importedCount + 1}`).slice(0, 80);
          const recId = `rec-${Date.now()}-${importedCount}-${Math.random().toString(36).slice(2, 5)}`;
          insertStmt.run(recId, id, user.bu, user.email, user.display_name, title, JSON.stringify(dataObj), now, now);
          importedCount++;
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      return c.json({
        imported_count: importedCount,
        columns,
        suggested_fields: suggestedFields,
      });
    } catch (e: any) {
      return c.json({ error: e?.message || '表格匯入失敗，請確認檔案格式。' }, 500);
    } finally {
      if (tmpPath && fs.existsSync(tmpPath)) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // ignore
        }
      }
      db.close();
    }
  });

  router.get('/ai-hub/data-tables', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    const db = getDb();
    try {
      ensureApprovedTablesRegistry(db);
      const approvedRows = db
        .prepare('SELECT * FROM ai_approved_tables ORDER BY updated_at DESC')
        .all() as any[];

      const approved = approvedRows
        .filter((r) => user.role === 'group-admin' || r.business_unit === '裕隆集團總部' || r.business_unit === user.bu)
        .map((r) => ({
          table_name: r.table_name,
          display_name: r.display_name,
          description: r.description,
          allowed_columns: JSON.parse(r.allowed_columns_json || '[]'),
          access_mode: r.access_mode === 'read_write' ? 'read_write' : 'read',
          business_unit: r.business_unit,
          updated_at: r.updated_at,
        }));

      let candidate_tables: Array<{ table_name: string; columns: string[] }> = [];
      if (user.role === 'group-admin') {
        const allTables = db
          .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
          .all() as Array<{ name: string }>;
        candidate_tables = allTables
          .map((t) => t.name)
          .filter((name) => !isBlockedSystemTable(name))
          .map((name) => {
            const cols = (db.prepare(`PRAGMA table_info("${name}")`).all() as Array<{ name: string }>).map(
              (col) => col.name,
            );
            return { table_name: name, columns: cols };
          });
      }

      return c.json({ data: approved, candidate_tables });
    } finally {
      db.close();
    }
  });

  router.post('/ai-hub/data-tables', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    if (user.role !== 'group-admin') {
      return c.json({ error: '權限不足：僅集團總部管理員可設定核准業務資料表白名單。' }, 403);
    }
    const body = await c.req.json().catch(() => ({}));
    const tableName = String(body.table_name || '').trim();
    if (isBlockedSystemTable(tableName)) {
      return c.json({ error: '基於資安規範，系統核心資料表不可加入開放白名單。' }, 403);
    }

    const db = getDb();
    try {
      ensureApprovedTablesRegistry(db);
      const exists = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
        .get(tableName) as { name?: string } | undefined;
      if (!exists) return c.json({ error: `找不到資料表：${tableName}` }, 404);

      const realCols = new Set(
        (db.prepare(`PRAGMA table_info("${tableName}")`).all() as Array<{ name: string }>).map((col) => col.name),
      );
      const requestedCols: string[] = Array.isArray(body.allowed_columns)
        ? body.allowed_columns.map(String).filter((col: string) => realCols.has(col))
        : [];
      if (requestedCols.length === 0) {
        return c.json({ error: '請至少選擇一個有效的開放欄位。' }, 400);
      }

      const displayName = String(body.display_name || tableName).trim().slice(0, 60);
      const description = String(body.description || '').trim().slice(0, 200);
      const accessMode = body.access_mode === 'read_write' ? 'read_write' : 'read';
      const businessUnit = String(body.business_unit || '裕隆集團總部').trim();
      const now = new Date().toISOString();

      db.prepare(`
        INSERT OR REPLACE INTO ai_approved_tables
        (table_name, display_name, description, allowed_columns_json, access_mode, business_unit, updated_by, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        tableName,
        displayName,
        description,
        JSON.stringify(requestedCols),
        accessMode,
        businessUnit,
        user.email,
        now,
      );

      return c.json({ success: true, table_name: tableName });
    } finally {
      db.close();
    }
  });

  router.delete('/ai-hub/data-tables/:tableName', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    if (user.role !== 'group-admin') {
      return c.json({ error: '權限不足：僅集團總部管理員可移除白名單。' }, 403);
    }
    const tableName = c.req.param('tableName');
    const db = getDb();
    try {
      ensureApprovedTablesRegistry(db);
      db.prepare('DELETE FROM ai_approved_tables WHERE table_name = ?').run(tableName);
      return c.json({ success: true });
    } finally {
      db.close();
    }
  });

  router.get('/ai-hub/artifacts/:id/bound-table/rows', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    const id = c.req.param('id');
    const db = getDb();
    try {
      ensureApprovedTablesRegistry(db);
      const access = assertArtifactAccess(db, id, user);
      if (!access.ok) return c.json({ error: access.error }, access.status);

      let spec: any = null;
      try {
        spec = JSON.parse(access.artifact.ui_spec_json || '{}');
      } catch {
        spec = {};
      }
      const tblName = String(spec?.data_source?.table_name || '').trim();
      if (!tblName || isBlockedSystemTable(tblName)) {
        return c.json({ data: [], columns: [], access_mode: 'read' });
      }
      const approved = db.prepare('SELECT * FROM ai_approved_tables WHERE table_name = ?').get(tblName) as any;
      if (!approved) {
        return c.json({ error: '綁定的業務資料表尚未經管理員核准開放。' }, 403);
      }
      const cols: string[] = JSON.parse(approved.allowed_columns_json || '[]').filter((col: string) =>
        /^[a-zA-Z0-9_]+$/.test(col),
      );
      if (cols.length === 0) return c.json({ data: [], columns: [], access_mode: approved.access_mode });

      const rows = db.prepare(`SELECT ${cols.map((col) => `"${col}"`).join(', ')} FROM "${tblName}" LIMIT 100`).all();
      return c.json({
        data: rows,
        columns: cols,
        display_name: approved.display_name,
        access_mode: approved.access_mode === 'read_write' ? 'read_write' : 'read',
      });
    } finally {
      db.close();
    }
  });

  router.post('/ai-hub/artifacts/:id/bound-table/rows', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    const id = c.req.param('id');
    const body = await c.req.json().catch(() => ({}));
    const db = getDb();
    try {
      ensureApprovedTablesRegistry(db);
      const access = assertArtifactAccess(db, id, user);
      if (!access.ok) return c.json({ error: access.error }, access.status);

      let spec: any = null;
      try {
        spec = JSON.parse(access.artifact.ui_spec_json || '{}');
      } catch {
        spec = {};
      }
      const tblName = String(spec?.data_source?.table_name || '').trim();
      if (!tblName || isBlockedSystemTable(tblName)) {
        return c.json({ error: '未綁定有效的核准業務資料表。' }, 400);
      }
      const approved = db.prepare('SELECT * FROM ai_approved_tables WHERE table_name = ?').get(tblName) as any;
      if (!approved || approved.access_mode !== 'read_write') {
        return c.json({ error: '此業務資料表目前僅開放唯讀查詢，不允許寫入。' }, 403);
      }

      const allowedCols: string[] = JSON.parse(approved.allowed_columns_json || '[]').filter((col: string) =>
        /^[a-zA-Z0-9_]+$/.test(col),
      );
      const inputData = body.data && typeof body.data === 'object' ? body.data : {};
      const insertCols = allowedCols.filter((col) => inputData[col] !== undefined && col !== 'id');
      if (insertCols.length === 0) {
        return c.json({ error: '沒有可寫入的核准欄位資料。' }, 400);
      }

      const placeholders = insertCols.map(() => '?').join(', ');
      const values = insertCols.map((col) => String(inputData[col] ?? ''));
      db.prepare(
        `INSERT INTO "${tblName}" (${insertCols.map((col) => `"${col}"`).join(', ')}) VALUES (${placeholders})`,
      ).run(...values);

      return c.json({ success: true }, 201);
    } catch (e: any) {
      return c.json({ error: '寫入資料表失敗：' + (e?.message || '欄位約束不符') }, 400);
    } finally {
      db.close();
    }
  });

  // =========================================================================
  // 9d. Bidirectional Webhooks (HMAC-SHA256 Signed Outbound + Idempotent Inbound)
  // =========================================================================
  function ensureWebhookTables(db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_webhooks (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        target_url TEXT NOT NULL,
        secret TEXT NOT NULL,
        events_json TEXT NOT NULL DEFAULT '["*"]',
        enabled INTEGER DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ai_webhook_deliveries (
        id TEXT PRIMARY KEY,
        direction TEXT NOT NULL,
        webhook_id TEXT DEFAULT '',
        delivery_id TEXT DEFAULT '',
        event_type TEXT NOT NULL,
        status_code INTEGER DEFAULT 0,
        payload_json TEXT DEFAULT '',
        response_text TEXT DEFAULT '',
        created_at TEXT NOT NULL
      );
    `);
  }

  function signWebhookPayload(secret: string, timestamp: string, rawBody: string): string {
    return crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  }

  async function dispatchOutboundWebhooks(eventType: string, payload: Record<string, any>): Promise<void> {
    try {
      const db = getDb();
      let targets: any[] = [];
      try {
        ensureWebhookTables(db);
        targets = db.prepare("SELECT * FROM ai_webhooks WHERE enabled = 1 AND target_url != ''").all() as any[];
      } finally {
        db.close();
      }

    for (const wh of targets) {
      let subscribed: string[] = ['*'];
      try {
        subscribed = JSON.parse(wh.events_json || '["*"]');
      } catch {
        subscribed = ['*'];
      }
      if (!subscribed.includes('*') && !subscribed.includes(eventType)) continue;

      const deliveryId = `del-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const timestamp = String(Math.floor(Date.now() / 1000));
      const rawBody = JSON.stringify({ event: eventType, delivery_id: deliveryId, timestamp, data: payload });
      const signature = signWebhookPayload(wh.secret, timestamp, rawBody);

      let statusCode = 0;
      let respText = '';
      try {
        const res = await fetch(wh.target_url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Yulon-Event': eventType,
            'X-Yulon-Timestamp': timestamp,
            'X-Yulon-Delivery-Id': deliveryId,
            'X-Yulon-Signature': `sha256=${signature}`,
          },
          body: rawBody,
          signal: AbortSignal.timeout(8000),
        });
        statusCode = res.status;
        respText = (await res.text().catch(() => '')).slice(0, 500);
      } catch (err: any) {
        statusCode = 0;
        respText = String(err?.message || 'fetch error').slice(0, 500);
      }

      const dbLog = getDb();
      try {
        ensureWebhookTables(dbLog);
        dbLog
          .prepare(
            `INSERT INTO ai_webhook_deliveries (id, direction, webhook_id, delivery_id, event_type, status_code, payload_json, response_text, created_at)
             VALUES (?, 'outbound', ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(deliveryId, wh.id, deliveryId, eventType, statusCode, rawBody.slice(0, 4000), respText, new Date().toISOString());
      } finally {
        dbLog.close();
      }
    }
    } catch {
      // never crash main request on background webhook dispatch
    }
  }

  router.get('/ai-hub/webhooks', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    if (user.role !== 'group-admin') {
      return c.json({ error: '權限不足：僅集團總部管理員可檢視 Webhook 設定。' }, 403);
    }
    const db = getDb();
    try {
      ensureWebhookTables(db);
      const rows = db.prepare('SELECT id, name, target_url, events_json, enabled, created_at, updated_at FROM ai_webhooks ORDER BY updated_at DESC').all();
      return c.json({ data: rows });
    } finally {
      db.close();
    }
  });

  router.post('/ai-hub/webhooks', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    if (user.role !== 'group-admin') {
      return c.json({ error: '權限不足：僅集團總部管理員可設定 Webhook。' }, 403);
    }
    const body = await c.req.json().catch(() => ({}));
    const id = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : `wh-${Date.now()}`;
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : '未命名 Webhook';
    const targetUrl = typeof body.target_url === 'string' ? body.target_url.trim() : '';
    const secret =
      typeof body.secret === 'string' && body.secret.trim()
        ? body.secret.trim()
        : crypto.randomBytes(16).toString('hex');
    const events = Array.isArray(body.events) && body.events.length > 0 ? body.events.map(String) : ['*'];
    const enabled = body.enabled === false ? 0 : 1;
    const now = new Date().toISOString();

    const db = getDb();
    try {
      ensureWebhookTables(db);
      db.prepare(`
        INSERT OR REPLACE INTO ai_webhooks (id, name, target_url, secret, events_json, enabled, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, name, targetUrl, secret, JSON.stringify(events), enabled, now, now);
      return c.json({ data: { id, name, target_url: targetUrl, secret, events, enabled } }, 201);
    } finally {
      db.close();
    }
  });

  router.delete('/ai-hub/webhooks/:id', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    if (user.role !== 'group-admin') {
      return c.json({ error: '權限不足：僅集團總部管理員可刪除 Webhook。' }, 403);
    }
    const id = c.req.param('id');
    const db = getDb();
    try {
      ensureWebhookTables(db);
      db.prepare('DELETE FROM ai_webhooks WHERE id = ?').run(id);
      return c.json({ success: true });
    } finally {
      db.close();
    }
  });

  router.get('/ai-hub/webhooks/deliveries', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    if (user.role !== 'group-admin') {
      return c.json({ error: '權限不足：僅集團總部管理員可檢視派送紀錄。' }, 403);
    }
    const db = getDb();
    try {
      ensureWebhookTables(db);
      const rows = db.prepare('SELECT * FROM ai_webhook_deliveries ORDER BY created_at DESC LIMIT 50').all();
      return c.json({ data: rows });
    } finally {
      db.close();
    }
  });

  router.post('/ai-hub/webhooks/inbound/:artifactId', async (c) => {
    const artifactId = c.req.param('artifactId');
    const rawBody = await c.req.text();
    const webhookId = c.req.header('x-yulon-webhook-id') || '';
    const timestamp = c.req.header('x-yulon-timestamp') || '';
    const deliveryId = c.req.header('x-yulon-delivery-id') || `in-${Date.now()}`;
    const sigHeader = (c.req.header('x-yulon-signature') || '').replace(/^sha256=/i, '').trim();

    if (!sigHeader || !timestamp) {
      return c.json({ error: '缺少 Webhook 簽章或時間戳標頭' }, 401);
    }
    // Anti-replay: reject requests whose timestamp is outside a 5-minute window
    const tsSeconds = Number(timestamp);
    const skewSeconds = Math.abs(Math.floor(Date.now() / 1000) - tsSeconds);
    if (!Number.isFinite(tsSeconds) || skewSeconds > 300) {
      return c.json({ error: 'Webhook 時間戳已過期或無效（容許誤差 5 分鐘），請重新簽署送出。' }, 401);
    }

    const db = getDb();
    try {
      ensureArtifactsTable(db);
      ensureToolRecordsTable(db);
      ensureWebhookTables(db);

      const artifact = db.prepare('SELECT id, business_unit FROM ai_web_artifacts WHERE id = ?').get(artifactId) as any;
      if (!artifact) return c.json({ error: '找不到指定的目標工具' }, 404);

      const wh = webhookId
        ? (db.prepare('SELECT * FROM ai_webhooks WHERE id = ? AND enabled = 1').get(webhookId) as any)
        : (db.prepare('SELECT * FROM ai_webhooks WHERE enabled = 1 LIMIT 1').get() as any);
      if (!wh || !wh.secret) {
        return c.json({ error: '無效或未啟用的 Webhook 設定' }, 401);
      }

      const expectedHex = signWebhookPayload(wh.secret, timestamp, rawBody);
      const sigBuf = Buffer.from(sigHeader, 'utf8');
      const expBuf = Buffer.from(expectedHex, 'utf8');
      if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
        return c.json({ error: 'Webhook HMAC-SHA256 簽章驗證失敗' }, 401);
      }

      const dup = db
        .prepare("SELECT id FROM ai_webhook_deliveries WHERE direction = 'inbound' AND delivery_id = ?")
        .get(deliveryId);
      if (dup) {
        return c.json({ duplicate: true, delivery_id: deliveryId }, 200);
      }

      let bodyObj: Record<string, any> = {};
      try {
        bodyObj = JSON.parse(rawBody || '{}');
      } catch {
        return c.json({ error: 'Payload 必須為合法 JSON' }, 400);
      }

      const now = new Date().toISOString();
      const recId = `rec-wh-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const dataObj = bodyObj.data && typeof bodyObj.data === 'object' ? bodyObj.data : bodyObj;
      const title = String(bodyObj.title || dataObj.title || dataObj.subject || '外部系統推入紀錄').slice(0, 80);

      db.prepare(`
        INSERT INTO ai_tool_records
        (id, artifact_id, business_unit, owner_email, owner_name, title, data_json, ai_output, status, created_at, updated_at)
        VALUES (?, ?, ?, 'webhook@system', '外部系統 Webhook', ?, ?, '', 'active', ?, ?)
      `).run(recId, artifactId, artifact.business_unit, title, JSON.stringify(dataObj), now, now);

      db.prepare(`
        INSERT INTO ai_webhook_deliveries (id, direction, webhook_id, delivery_id, event_type, status_code, payload_json, response_text, created_at)
        VALUES (?, 'inbound', ?, ?, ?, 201, ?, 'ok', ?)
      `).run(`del-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, wh.id, deliveryId, String(bodyObj.event || 'inbound.record'), rawBody.slice(0, 4000), now);

      return c.json({ success: true, record_id: recId, delivery_id: deliveryId }, 201);
    } finally {
      db.close();
    }
  });

  function compileBlueprintToHtml(params: {
    id: string;
    title: string;
    businessUnit: string;
    model: string;
    systemPrompt: string;
    blueprint: {
      subtitle?: string;
      submit_label?: string;
      output_title?: string;
      fields: Array<{
        id: string;
        label: string;
        type: 'text' | 'textarea' | 'number' | 'select' | 'checkbox' | 'radio' | 'range' | 'date';
        placeholder?: string;
        options?: string[];
        min?: number;
        max?: number;
        step?: number;
        default?: string | number;
      }>;
    };
  }): string {
    const esc = (s: string) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const safeTitle = esc(params.title);
    const safeBu = esc(params.businessUnit);
    const safeSub = esc(params.blueprint.subtitle || `${params.businessUnit} 專屬 AI 互動工具`);
    const safeSubmit = esc(params.blueprint.submit_label || '執行 AI 生成');
    const safeOutTitle = esc(params.blueprint.output_title || 'AI 生成結果');
    const fields = Array.isArray(params.blueprint.fields) && params.blueprint.fields.length > 0
      ? params.blueprint.fields
      : [{ id: 'input', label: '需求內容', type: 'textarea' as const, placeholder: '請輸入內容...' }];

    const normOpts = (arr: any, fallback: string[]) => {
      if (!Array.isArray(arr) || arr.length === 0) return fallback;
      return arr.map((o) =>
        typeof o === 'string' ? o : String(o?.label || o?.name || o?.value || o?.id || ''),
      ).filter(Boolean);
    };

    const fieldsHtml = fields
      .map((f, idx) => {
        const fid = esc(f.id || `field_${idx}`);
        const flabel = esc(f.label || `欄位 ${idx + 1}`);
        const fph = esc(f.placeholder || '');
        const rawType = String(f.type || 'text').toLowerCase();
        const ftype =
          rawType.includes('checkbox') || rawType.includes('multi')
            ? 'checkbox'
            : rawType.includes('slider') || rawType.includes('range')
              ? 'range'
              : rawType.includes('radio')
                ? 'radio'
                : rawType.includes('select') || rawType.includes('dropdown')
                  ? 'select'
                  : rawType.includes('textarea') || rawType.includes('long')
                    ? 'textarea'
                    : rawType.includes('date')
                      ? 'date'
                      : rawType.includes('num') || rawType.includes('int')
                        ? 'number'
                        : 'text';
        if (ftype === 'textarea') {
          return `<div><label class="block text-xs font-bold text-slate-700 mb-1">${flabel}</label><textarea data-field-id="${fid}" data-field-label="${flabel}" data-field-type="textarea" rows="4" placeholder="${fph}" class="w-full text-xs border border-slate-300 rounded-lg p-2.5 focus:outline-none focus:border-[#D5001C]">${esc(String(f.default ?? ''))}</textarea></div>`;
        }
        if (ftype === 'select') {
          const opts = normOpts(f.options, ['標準選項']).map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join('');
          return `<div><label class="block text-xs font-bold text-slate-700 mb-1">${flabel}</label><select data-field-id="${fid}" data-field-label="${flabel}" data-field-type="select" class="w-full text-xs border border-slate-300 rounded-lg p-2 bg-white focus:outline-none focus:border-[#D5001C]">${opts}</select></div>`;
        }
        if (ftype === 'checkbox') {
          const opts = normOpts(f.options, ['項目一', '項目二'])
            .map(
              (o) =>
                `<label class="inline-flex items-center gap-1.5 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-md px-2.5 py-1.5 cursor-pointer hover:bg-slate-100"><input type="checkbox" name="${fid}" value="${esc(o)}" class="accent-[#D5001C]" /><span>${esc(o)}</span></label>`,
            )
            .join('');
          return `<div data-field-group="${fid}" data-field-label="${flabel}" data-field-type="checkbox"><div class="text-xs font-bold text-slate-700 mb-1.5">${flabel}</div><div class="flex flex-wrap gap-2">${opts}</div></div>`;
        }
        if (ftype === 'radio') {
          const opts = normOpts(f.options, ['選項一', '選項二'])
            .map(
              (o, i) =>
                `<label class="inline-flex items-center gap-1.5 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-md px-2.5 py-1.5 cursor-pointer hover:bg-slate-100"><input type="radio" name="${fid}" value="${esc(o)}" ${i === 0 ? 'checked' : ''} class="accent-[#D5001C]" /><span>${esc(o)}</span></label>`,
            )
            .join('');
          return `<div data-field-group="${fid}" data-field-label="${flabel}" data-field-type="radio"><div class="text-xs font-bold text-slate-700 mb-1.5">${flabel}</div><div class="flex flex-wrap gap-2">${opts}</div></div>`;
        }
        if (ftype === 'range') {
          const min = Number(f.min ?? 0);
          const max = Number(f.max ?? 100);
          const step = Number(f.step ?? 1);
          const def = Number(f.default ?? Math.round((min + max) / 2));
          return `<div><div class="flex items-center justify-between mb-1"><label class="text-xs font-bold text-slate-700">${flabel}</label><span id="val-${fid}" class="text-xs font-mono font-bold text-[#D5001C]">${def.toLocaleString()}</span></div><input type="range" data-field-id="${fid}" data-field-label="${flabel}" data-field-type="range" min="${min}" max="${max}" step="${step}" value="${def}" oninput="document.getElementById('val-${fid}').textContent=Number(this.value).toLocaleString()" class="w-full accent-[#D5001C]" /><div class="flex justify-between text-[10px] font-mono text-slate-400"><span>${min.toLocaleString()}</span><span>${max.toLocaleString()}</span></div></div>`;
        }
        const htmlType = ftype === 'number' ? 'number' : ftype === 'date' ? 'date' : 'text';
        return `<div><label class="block text-xs font-bold text-slate-700 mb-1">${flabel}</label><input type="${htmlType}" data-field-id="${fid}" data-field-label="${flabel}" data-field-type="${htmlType}" placeholder="${fph}" value="${esc(String(f.default ?? ''))}" class="w-full text-xs border border-slate-300 rounded-lg p-2 focus:outline-none focus:border-[#D5001C]" /></div>`;
      })
      .join('\n        ');

    return `<!DOCTYPE html>
<html lang="zh-TW">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-slate-100 text-slate-800 min-h-screen p-4 md:p-6" spellcheck="false" style="font-family: 'Microsoft JhengHei', 'Noto Sans TC', sans-serif;">
  <div class="max-w-5xl mx-auto space-y-4">
    <header class="bg-white border border-slate-200 rounded-xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
      <div>
        <div class="flex items-center gap-2">
          <span class="inline-block w-2 h-2 rounded-full bg-[#D5001C]"></span>
          <h1 class="text-base font-bold text-slate-900">${safeTitle}</h1>
        </div>
        <p class="text-xs text-slate-500 mt-1">${safeBu} | ${safeSub}</p>
      </div>
      <span class="text-[11px] font-mono bg-slate-50 border border-slate-200 text-slate-600 px-2.5 py-1 rounded-md">${esc(params.model)}</span>
    </header>

    <main class="grid grid-cols-1 lg:grid-cols-12 gap-4">
      <section class="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3.5">
        ${fieldsHtml}
        <div class="pt-2 border-t border-slate-100 space-y-1.5">
          <label class="block text-xs font-bold text-slate-700">附件分析（選填，支援 PDF / Word / Excel / CSV / TXT）</label>
          <div class="flex items-center gap-2">
            <input id="attach-file" type="file" accept=".pdf,.docx,.xlsx,.xls,.csv,.txt,.md,.json" class="text-[11px] text-slate-600 file:mr-2 file:py-1 file:px-2.5 file:rounded-md file:border file:border-slate-200 file:text-[11px] file:bg-slate-50 file:text-slate-700 hover:file:bg-slate-100 w-full" />
            <button id="clear-attach-btn" type="button" class="hidden text-[11px] text-slate-500 hover:text-rose-600 shrink-0">清除</button>
          </div>
          <div id="attach-status" class="text-[11px] text-slate-500"></div>
        </div>
        <button id="run-btn" type="button" class="w-full bg-[#D5001C] hover:bg-[#B00017] text-white text-xs font-bold py-2.5 px-4 rounded-lg transition-colors">
          ${safeSubmit}
        </button>
      </section>

      <section class="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-4 shadow-sm flex flex-col">
        <div class="flex items-center justify-between border-b border-slate-100 pb-2.5 mb-3 gap-2">
          <span class="text-xs font-bold text-slate-800">${safeOutTitle}</span>
          <div class="flex items-center gap-1.5">
            <button id="copy-btn" type="button" class="text-[11px] bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 px-2.5 py-1 rounded-md">
              一鍵複製
            </button>
            <button id="download-btn" type="button" class="text-[11px] bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 px-2.5 py-1 rounded-md">
              下載報告
            </button>
          </div>
        </div>
        <div id="status-bar" class="hidden text-xs mb-2 px-3 py-2 rounded-lg"></div>
        <div id="output-area" class="flex-1 min-h-[280px] text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg p-3.5 leading-relaxed space-y-2 overflow-y-auto">尚未執行。請填寫左側欄位或上傳附件後點擊「${safeSubmit}」。</div>
        <div id="history-bar" class="hidden mt-3 pt-2.5 border-t border-slate-100 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500"></div>
        <div id="rag-sources" class="hidden mt-3 pt-2.5 border-t border-slate-100 text-[11px] text-slate-600 space-y-1"></div>
      </section>
    </main>
  </div>

  <script>
    const ARTIFACT_ID = ${JSON.stringify(params.id)};
    const MODEL_NAME = ${JSON.stringify(params.model)};
    const FALLBACK_SYSTEM_PROMPT = ${JSON.stringify(params.systemPrompt)};

    const runBtn = document.getElementById('run-btn');
    const copyBtn = document.getElementById('copy-btn');
    const downloadBtn = document.getElementById('download-btn');
    const outputArea = document.getElementById('output-area');
    const statusBar = document.getElementById('status-bar');
    const attachInput = document.getElementById('attach-file');
    const clearAttachBtn = document.getElementById('clear-attach-btn');
    const attachStatus = document.getElementById('attach-status');
    const historyBar = document.getElementById('history-bar');

    let attachedText = '';
    let attachedFilename = '';
    let lastRawReply = '';
    const runHistory = [];

    function apiBase(path) {
      return (window.location.origin && window.location.origin !== 'null')
        ? window.location.origin + path
        : 'http://localhost:13000' + path;
    }

    function setStatus(msg, isError) {
      statusBar.textContent = msg;
      statusBar.className = isError
        ? 'text-xs mb-2 px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-700'
        : 'text-xs mb-2 px-3 py-2 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700';
      statusBar.classList.remove('hidden');
    }

    function formatReplyHtml(md) {
      const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const lines = esc(md).split('\\n');
      return lines.map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return '<div class="h-1"></div>';
        let html = trimmed.replace(/\\*\\*(.+?)\\*\\*/g, '<strong class="font-semibold text-slate-900">$1</strong>');
        if (/^#{1,3}\\s+/.test(html)) {
          return '<div class="text-sm font-bold text-slate-900 pt-1">' + html.replace(/^#{1,3}\\s+/, '') + '</div>';
        }
        if (/^[-*]\\s+/.test(html)) {
          return '<div class="pl-3">• ' + html.slice(2) + '</div>';
        }
        return '<div>' + html + '</div>';
      }).join('');
    }

    function renderHistoryBar() {
      if (!historyBar || runHistory.length === 0) return;
      historyBar.classList.remove('hidden');
      historyBar.innerHTML = '<span>本次紀錄：</span>' + runHistory.map((item, idx) =>
        '<button type="button" data-hidx="' + idx + '" class="px-2 py-0.5 rounded border border-slate-200 bg-white hover:bg-slate-50 text-slate-700">' + item.time + '</button>'
      ).join('');
      historyBar.querySelectorAll('button[data-hidx]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const item = runHistory[Number(btn.getAttribute('data-hidx'))];
          if (!item) return;
          lastRawReply = item.reply;
          outputArea.innerHTML = formatReplyHtml(item.reply);
        });
      });
    }

    if (attachInput) {
      attachInput.addEventListener('change', async () => {
        const file = attachInput.files && attachInput.files[0];
        if (!file) return;
        attachStatus.textContent = '正在解析「' + file.name + '」...';
        try {
          const fd = new FormData();
          fd.append('file', file);
          const r = await fetch(apiBase('/main/api/ai-hub/parse-upload'), { method: 'POST', body: fd });
          const j = await r.json();
          if (j.success && j.text) {
            attachedText = j.text;
            attachedFilename = file.name;
            attachStatus.textContent = '已載入「' + file.name + '」（約 ' + j.charCount + ' 字）';
            clearAttachBtn.classList.remove('hidden');
          } else {
            attachStatus.textContent = '解析失敗：' + (j.error || '不支援的格式');
          }
        } catch (err) {
          attachStatus.textContent = '上傳失敗：' + (err.message || err);
        }
      });
    }

    if (clearAttachBtn) {
      clearAttachBtn.addEventListener('click', () => {
        attachedText = '';
        attachedFilename = '';
        if (attachInput) attachInput.value = '';
        attachStatus.textContent = '';
        clearAttachBtn.classList.add('hidden');
      });
    }

    function collectFormSummary() {
      const lines = [];
      document.querySelectorAll('[data-field-id]').forEach((el) => {
        const label = el.getAttribute('data-field-label') || el.getAttribute('data-field-id');
        lines.push(label + '：' + (el.value || '（未填寫）'));
      });
      document.querySelectorAll('[data-field-group]').forEach((grp) => {
        const label = grp.getAttribute('data-field-label');
        const checked = Array.from(grp.querySelectorAll('input:checked')).map((i) => i.value);
        lines.push(label + '：' + (checked.length > 0 ? checked.join('、') : '（未勾選）'));
      });
      if (attachedText) {
        lines.push('\\n附件檔案（' + attachedFilename + '）內容：\\n' + attachedText.slice(0, 12000));
      }
      return lines.join('\\n');
    }

    runBtn.addEventListener('click', async () => {
      const summary = collectFormSummary();
      runBtn.disabled = true;
      runBtn.textContent = '模型推論中...';
      statusBar.classList.add('hidden');
      outputArea.textContent = '正在生成回覆，請稍候...';

      try {
        const resp = await fetch(apiBase('/main/api/ai-hub/chat'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            artifactId: ARTIFACT_ID,
            model: MODEL_NAME,
            systemPrompt: FALLBACK_SYSTEM_PROMPT,
            prompt: summary + '\\n/no_think'
          })
        });
        const json = await resp.json();
        const ragBox = document.getElementById('rag-sources');
        if (json.success && json.reply) {
          lastRawReply = json.reply;
          outputArea.innerHTML = formatReplyHtml(json.reply);
          runHistory.unshift({ time: new Date().toLocaleTimeString('zh-TW', { hour12: false }), reply: json.reply });
          if (runHistory.length > 5) runHistory.pop();
          renderHistoryBar();
          setStatus('推論完成', false);
          if (ragBox && Array.isArray(json.ragSources) && json.ragSources.length > 0) {
            ragBox.innerHTML = '<div class="font-semibold text-slate-700">引用知識庫依據：</div>' + json.ragSources.map(function(s) {
              return '<div class="text-slate-600">• ' + String(s.doc_title || '').replace(/</g, '&lt;') + '（第 ' + s.chunk_index + ' 段，相關度 ' + Math.round((s.score || 0) * 100) + '%）</div>';
            }).join('');
            ragBox.classList.remove('hidden');
          } else if (ragBox) {
            ragBox.classList.add('hidden');
          }
        } else {
          outputArea.textContent = json.detail || json.error || '呼叫失敗';
          setStatus('執行失敗：' + (json.error || '請稍後重試'), true);
        }
      } catch (err) {
        outputArea.textContent = '請求異常：' + (err.message || err);
        setStatus('發生網路錯誤', true);
      } finally {
        runBtn.disabled = false;
        runBtn.textContent = ${JSON.stringify(params.blueprint.submit_label || '執行 AI 生成')};
      }
    });

    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(lastRawReply || outputArea.innerText || '');
        copyBtn.textContent = '已複製';
        setTimeout(() => { copyBtn.textContent = '一鍵複製'; }, 1500);
      } catch {
        setStatus('瀏覽器不允許自動複製，請手動選取文字。', true);
      }
    });

    downloadBtn.addEventListener('click', () => {
      const content = lastRawReply || outputArea.innerText || '';
      if (!content) return;
      const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = ARTIFACT_ID + '-report.md';
      a.click();
    });
  </script>
</body>
</html>`;
  }

  function parseUiPromptToBlueprint(title: string, uiPrompt: string) {
    const text = String(uiPrompt || '').trim();
    const fields: Array<any> = [];
    if (text) {
      // Split numbered or punctuated segments: 1. ... 2. ... or 、 / ； / 換行
      const segments = text
        .replace(/右側[\s\S]*$/i, '')
        .split(/(?:\r?\n|；|;|(?=\d+[\.、\)）]\s*))/)
        .map((s) => s.replace(/^\d+[\.、\)）]\s*/, '').replace(/^.*?(?:左側|左欄|表單)?(?:包含|要有|有|提供)[：:]\s*/, '').trim())
        .filter((s) => s.length >= 2);

      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        const parenMatch = seg.match(/[（(]([^）)]+)[）)]/);
        const insideParen = parenMatch ? parenMatch[1] : '';
        const cleanLabel = seg
          .replace(/[（(][^）)]*[）)]/g, '')
          .replace(/(?:文字欄位|輸入框|欄位|多選核取方塊|核取方塊|多選框|多選|單選框|單選|下拉選單|下拉|選單|滑桿|範圍|日期選擇器|日期|數字|按鈕)$/g, '')
          .trim() || `欄位 ${i + 1}`;

        const rawOpts = insideParen
          ? insideParen.split(/[、,，/｜|]/).map((x) => x.trim()).filter(Boolean)
          : [];

        if (/核取|多選|checkbox|勾選/i.test(seg)) {
          fields.push({
            id: `field_${i + 1}`,
            label: cleanLabel,
            type: 'checkbox',
            options: rawOpts.length > 0 ? rawOpts : ['選項一', '選項二', '選項三'],
          });
        } else if (/滑桿|slider|range|拉桿/i.test(seg)) {
          const nums = (insideParen || seg).match(/\d+/g)?.map(Number) || [];
          const min = nums.length >= 2 ? Math.min(nums[0], nums[1]) : 0;
          const max = nums.length >= 2 ? Math.max(nums[0], nums[1]) : 100;
          const step = max - min >= 10000 ? 1000 : max - min >= 1000 ? 100 : 1;
          fields.push({
            id: `field_${i + 1}`,
            label: cleanLabel,
            type: 'range',
            min,
            max,
            step,
            default: Math.round((min + max) / 2),
          });
        } else if (/單選|radio/i.test(seg)) {
          fields.push({
            id: `field_${i + 1}`,
            label: cleanLabel,
            type: 'radio',
            options: rawOpts.length > 0 ? rawOpts : ['標準', '急件'],
          });
        } else if (/下拉|選單|select|語氣|類型|分類/i.test(seg)) {
          fields.push({
            id: `field_${i + 1}`,
            label: cleanLabel,
            type: 'select',
            options: rawOpts.length > 0 ? rawOpts : ['專業正式', '簡潔扼要', '溫和同理'],
          });
        } else if (/日期|時間|date/i.test(seg)) {
          fields.push({ id: `field_${i + 1}`, label: cleanLabel, type: 'date' });
        } else if (/金額|預算|數量|天數|年齡|number/i.test(seg)) {
          fields.push({ id: `field_${i + 1}`, label: cleanLabel, type: 'number', placeholder: `請輸入${cleanLabel}` });
        } else if (/內容|描述|逐字稿|信件|條款|抱怨|問題|多行|textarea|備註/i.test(seg)) {
          fields.push({ id: `field_${i + 1}`, label: cleanLabel, type: 'textarea', placeholder: `請輸入${cleanLabel}...` });
        } else {
          fields.push({ id: `field_${i + 1}`, label: cleanLabel, type: 'text', placeholder: `請輸入${cleanLabel}` });
        }
      }
    }

    if (fields.length === 0) {
      fields.push({ id: 'user_input', label: '需求內容輸入', type: 'textarea', placeholder: '請輸入要交給 AI 處理的內容...' });
    }
    return {
      subtitle: `${title} 客製化互動介面`,
      submit_label: '執行 AI 生成',
      output_title: 'AI 生成建議與結果',
      fields,
    };
  }

  router.post('/ai-hub/parse-upload', async (c) => {
    try {
      const formData = await c.req.formData();
      const file = formData.get('file');
      if (!file || !(file instanceof File)) {
        return c.json({ success: false, error: '未收到上傳檔案' }, 400);
      }
      if (file.size > 10 * 1024 * 1024) {
        return c.json({ success: false, error: '檔案大小不可超過 10MB' }, 400);
      }
      const ext = path.extname(file.name).toLowerCase();
      const buf = Buffer.from(await file.arrayBuffer());
      let extracted = '';
      if (['.txt', '.md', '.csv', '.json', '.log'].includes(ext)) {
        extracted = buf.toString('utf8');
      } else if (['.pdf', '.docx', '.xlsx', '.xls'].includes(ext)) {
        const tmpPath = path.join(os.tmpdir(), `yulon-tool-${Date.now()}${ext}`);
        await fs.promises.writeFile(tmpPath, buf);
        try {
          const { stdout } = await execFileAsync('python', [parseDocScriptPath, tmpPath, ext], {
            timeout: 45000,
            maxBuffer: 20 * 1024 * 1024,
            env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
          });
          extracted = stdout;
        } finally {
          await fs.promises.unlink(tmpPath).catch(() => undefined);
        }
      } else {
        return c.json({ success: false, error: '目前支援 PDF、Word、Excel、CSV、TXT、Markdown 檔案' }, 400);
      }
      const clean = extracted.trim();
      return c.json({
        success: true,
        filename: file.name,
        charCount: clean.length,
        text: clean.slice(0, 20000),
      });
    } catch (err: any) {
      return c.json({ success: false, error: err?.message || '檔案解析失敗' }, 500);
    }
  });

  router.post('/ai-hub/artifacts/generate', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const id = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : `artifact-${Date.now()}`;
    const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : 'AI 互動工具';
    const businessUnit = typeof body.business_unit === 'string' && body.business_unit.trim() ? body.business_unit.trim() : '裕隆集團總部';
    const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : 'qwen3.8-27b';
    const systemPrompt = typeof body.system_prompt === 'string' ? body.system_prompt : '';
    const uiPrompt = typeof body.ui_prompt === 'string' ? body.ui_prompt : '';

    const blueprintSystemPrompt = [
      '只輸出純 JSON，不要任何說明或 Markdown 圍欄。格式：',
      '{"subtitle":"副標題","submit_label":"按鈕字","output_title":"結果標題","fields":[{"id":"f1","label":"欄位名","type":"text|textarea|number|select|checkbox|radio|range|date","options":["A","B"],"min":0,"max":100}]}',
    ].join('\n');

    const userMessage = `工具：${title}\n需求：${uiPrompt || '標準輸入框與語氣下拉選單'} /no_think`;

    let failReason = '';
    try {
      const callBlueprint = (targetModel: string, timeoutMs: number) =>
        fetch('http://devAI.yulon-group.com:4000/v1/chat/completions', {
          method: 'POST',
          headers: getQwenHeaders(),
          body: JSON.stringify({
            model: targetModel,
            messages: [
              { role: 'system', content: blueprintSystemPrompt },
              { role: 'user', content: userMessage },
            ],
            temperature: 0.1,
            max_tokens: 1200,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });

      let usedModel = model;
      let resp: Response;
      try {
        resp = await callBlueprint(usedModel, usedModel === 'qwen3.8-27b' ? 30000 : 5000);
      } catch (firstErr: any) {
        if (usedModel !== 'qwen3.8-27b') {
          resp = await callBlueprint('qwen3.8-27b', 30000);
          usedModel = 'qwen3.8-27b';
        } else {
          throw firstErr;
        }
      }

      if (!resp.ok && resp.status >= 500 && usedModel !== 'qwen3.8-27b') {
        const retryResp = await callBlueprint('qwen3.8-27b', 30000);
        if (retryResp.ok) {
          resp = retryResp;
          usedModel = 'qwen3.8-27b';
        }
      }

      if (resp.ok) {
        const json: any = await resp.json();
        let raw = String(json?.choices?.[0]?.message?.content || '').trim();
        raw = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
        raw = raw.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/i, '').trim();
        const firstBrace = raw.indexOf('{');
        const lastBrace = raw.lastIndexOf('}');
        if (firstBrace >= 0 && lastBrace > firstBrace) {
          const parsed = JSON.parse(raw.slice(firstBrace, lastBrace + 1));
          const fieldList = Array.isArray(parsed?.fields) ? parsed.fields : Array.isArray(parsed) ? parsed : [];
          if (fieldList.length > 0) {
            const compiledHtml = compileBlueprintToHtml({
              id,
              title,
              businessUnit,
              model: 'qwen3.8-27b',
              systemPrompt,
              blueprint: { ...parsed, fields: fieldList },
            });
            return c.json({
              success: true,
              generatedBy: `${usedModel} (JSON Blueprint Compiler)`,
              fieldCount: fieldList.length,
              html_code: compiledHtml,
              notice: `已依你的需求完成「${title}」介面生成，請於右側直接預覽並互動測試。`,
            });
          }
        }
        failReason = '模型回傳 JSON 結構不完整';
      } else {
        failReason = `閘道回傳 HTTP ${resp.status}`;
      }
    } catch (e: any) {
      failReason = e?.name === 'TimeoutError' ? '模型解析超過 30 秒，已由本地語意編譯器接手' : (e?.message || '連線異常');
    }

    // Smart deterministic Chinese natural-language blueprint compiler (always honors user's custom fields!)
    const localBlueprint = parseUiPromptToBlueprint(title, uiPrompt);
    const compiledLocalHtml = compileBlueprintToHtml({
      id,
      title,
      businessUnit,
      model: 'qwen3.8-27b',
      systemPrompt,
      blueprint: localBlueprint,
    });

    return c.json({
      success: true,
      generatedBy: 'smart-blueprint-compiler',
      fieldCount: localBlueprint.fields.length,
      html_code: compiledLocalHtml,
      notice: `已透過智慧語意藍圖編譯器依你的規劃產出 ${localBlueprint.fields.length} 個客製欄位（備註：${failReason}）。右側已可立即互動並呼叫 Qwen 3.8 推論。`,
    });
  });

  function applyLocalHtmlIteration(html: string, instruction: string): { html: string; reply: string } | null {
    const instr = instruction.trim();
    if (!html) return null;
    if (/藍|blue/i.test(instr)) {
      const next = html
        .replace(/bg-\[#D5001C\]/g, 'bg-sky-600')
        .replace(/hover:bg-\[#B00017\]/g, 'hover:bg-sky-700')
        .replace(/focus:border-\[#D5001C\]/g, 'focus:border-sky-600')
        .replace(/#D5001C/g, '#0284c7');
      if (next !== html) {
        return { html: next, reply: '已將主要按鈕與強調色調整為專業藍色系，請於右側確認預覽。' };
      }
    }
    if (/下載|匯出|txt|export/i.test(instr) && !html.includes('id="yulon-export-txt-btn"')) {
      const btnSnippet =
        `<button id="yulon-export-txt-btn" type="button" onclick="(function(){var o=document.getElementById('output-area');var t=o?o.innerText:'';var b=new Blob([t],{type:'text/plain;charset=utf-8'});var a=document.createElement('a');a.href=URL.createObjectURL(b);a.download='ai-result.txt';a.click();})()" class="mt-2 inline-flex items-center text-xs px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700">下載結果 (.txt)</button></body>`;
      if (html.includes('</body>')) {
        return {
          html: html.replace('</body>', btnSnippet),
          reply: '已於畫面底部加入「下載結果 (.txt)」按鈕。',
        };
      }
    }
    if (/字數|count|統計/i.test(instr) && !html.includes('id="yulon-char-count"')) {
      const scriptSnippet =
        `<div id="yulon-char-count" style="font-size:11px;color:#64748b;margin-top:4px;text-align:right;">已輸入 0 字</div><script>(function(){var ta=document.querySelector('textarea');var el=document.getElementById('yulon-char-count');if(ta&&el){var upd=function(){el.textContent='已輸入 '+ta.value.length+' 字';};ta.addEventListener('input',upd);upd();}})();</script></body>`;
      if (html.includes('</body>')) {
        return {
          html: html.replace('</body>', scriptSnippet),
          reply: '已為輸入區加上即時字數統計顯示。',
        };
      }
    }
    return null;
  }

  router.post('/ai-hub/artifacts/iterate', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const id = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : `artifact-${Date.now()}`;
    const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : 'AI 互動工具';
    const businessUnit =
      typeof body.business_unit === 'string' && body.business_unit.trim() ? body.business_unit.trim() : '裕隆集團總部';
    const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : 'qwen3.8-27b';
    const systemPrompt = typeof body.system_prompt === 'string' ? body.system_prompt : '';
    const instruction = typeof body.instruction === 'string' ? body.instruction.trim() : '';
    const history = Array.isArray(body.history) ? body.history.slice(-6) : [];
    let baseHtml = typeof body.current_html === 'string' ? body.current_html : '';

    if (!instruction) {
      return c.json({ success: false, error: '請輸入要修改的畫面或功能需求。' }, 400);
    }

    if (!baseHtml.trim()) {
      baseHtml = buildStarterArtifactHtml({
        id,
        title,
        businessUnit,
        model,
        systemPrompt,
        uiPrompt: instruction,
      });
    }

    const fieldMatches = Array.from(baseHtml.matchAll(/data-field-label="([^"]+)"/g)).map((m) => m[1]);
    const h1Match = baseHtml.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    const currentH1 = h1Match ? h1Match[1].replace(/<[^>]+>/g, '').trim() : title;

    const iterSystem = [
      '你是前端工具介面修改助理。請只輸出一個純 JSON 物件（不要任何說明或 Markdown 圍欄），依使用者的修改要求回傳要套用的變更：',
      '{"reply":"繁體中文簡短說明已修改項目","new_title":"","new_subtitle":"","notice_banner":"","new_submit_label":"","accent":"blue|red|emerald|unchanged","add_fields":[{"id":"f_new","label":"欄位名","type":"text|textarea|number|select","options":["選項A","選項B"],"placeholder":""}]}',
      '不需修改的字串欄位請留空 ""，不需新增欄位則 add_fields 回傳 []。禁止 Emoji。',
    ].join('\n');

    const historyText = history
      .map((m: any) => `${m.role === 'user' ? '需求' : '結果'}：${String(m.text || '').slice(0, 120)}`)
      .join('\n');

    const userMsg = [
      `目前標題：${currentH1}`,
      `目前欄位：${fieldMatches.join('、') || '一般輸入欄位'}`,
      historyText ? `近期對話：\n${historyText}` : '',
      `本次修改要求：${instruction} /no_think`,
    ]
      .filter(Boolean)
      .join('\n');

    try {
      const usedModel = model === 'qwen3.8-27b' ? model : 'qwen3.8-27b';
      const resp = await fetch('http://devAI.yulon-group.com:4000/v1/chat/completions', {
        method: 'POST',
        headers: getQwenHeaders(),
        body: JSON.stringify({
          model: usedModel,
          messages: [
            { role: 'system', content: iterSystem },
            { role: 'user', content: userMsg },
          ],
          temperature: 0.1,
          max_tokens: 700,
        }),
        signal: AbortSignal.timeout(30000),
      });

      if (resp.ok) {
        const json: any = await resp.json();
        let raw = String(json?.choices?.[0]?.message?.content || '').trim();
        raw = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
        raw = raw.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/i, '').trim();
        const fb = raw.indexOf('{');
        const lb = raw.lastIndexOf('}');
        if (fb >= 0 && lb > fb) {
          const patch = JSON.parse(raw.slice(fb, lb + 1));
          const escHtml = (s: string) =>
            String(s || '')
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;')
              .replace(/"/g, '&quot;');
          let nextHtml = baseHtml;

          if (patch.new_title && String(patch.new_title).trim() && h1Match) {
            nextHtml = nextHtml.replace(h1Match[0], `<h1 class="text-base font-bold text-slate-900">${escHtml(patch.new_title)}</h1>`);
          }
          if (patch.new_subtitle && String(patch.new_subtitle).trim()) {
            nextHtml = nextHtml.replace(
              /(<header[\s\S]*?<p[^>]*>)([\s\S]*?)(<\/p>)/i,
              `$1${escHtml(patch.new_subtitle)}$3`,
            );
          }
          if (patch.notice_banner && String(patch.notice_banner).trim()) {
            const bannerHtml = `<div id="yulon-notice-banner" class="text-xs text-slate-700 bg-sky-50 border border-sky-200 rounded-xl px-4 py-2.5">${escHtml(patch.notice_banner)}</div>`;
            if (nextHtml.includes('id="yulon-notice-banner"')) {
              nextHtml = nextHtml.replace(/<div id="yulon-notice-banner"[\s\S]*?<\/div>/, bannerHtml);
            } else {
              nextHtml = nextHtml.replace(/<\/header>/i, `</header>\n    ${bannerHtml}`);
            }
          }
          if (patch.new_submit_label && String(patch.new_submit_label).trim()) {
            nextHtml = nextHtml.replace(
              /(<button[^>]*id="run-btn"[^>]*>)([\s\S]*?)(<\/button>)/i,
              `$1${escHtml(patch.new_submit_label)}$3`,
            );
          }
          if (patch.accent === 'blue') {
            nextHtml = nextHtml
              .replace(/bg-\[#D5001C\]/g, 'bg-sky-600')
              .replace(/hover:bg-\[#B00017\]/g, 'hover:bg-sky-700')
              .replace(/#D5001C/g, '#0284c7');
          } else if (patch.accent === 'emerald') {
            nextHtml = nextHtml
              .replace(/bg-\[#D5001C\]/g, 'bg-emerald-600')
              .replace(/hover:bg-\[#B00017\]/g, 'hover:bg-emerald-700')
              .replace(/#D5001C/g, '#059669');
          } else if (patch.accent === 'red') {
            nextHtml = nextHtml
              .replace(/bg-sky-600|bg-emerald-600/g, 'bg-[#D5001C]')
              .replace(/hover:bg-sky-700|hover:bg-emerald-700/g, 'hover:bg-[#B00017]');
          }
          if (Array.isArray(patch.add_fields) && patch.add_fields.length > 0) {
            const addedHtml = patch.add_fields
              .map((f: any, idx: number) => {
                const fid = escHtml(f.id || `added_${Date.now()}_${idx}`);
                const flabel = escHtml(f.label || '補充欄位');
                const fph = escHtml(f.placeholder || '');
                const ft = String(f.type || 'text').toLowerCase();
                if (ft === 'textarea') {
                  return `<div><label class="block text-xs font-bold text-slate-700 mb-1">${flabel}</label><textarea data-field-id="${fid}" data-field-label="${flabel}" data-field-type="textarea" rows="3" placeholder="${fph}" class="w-full text-xs border border-slate-300 rounded-lg p-2.5 focus:outline-none focus:border-sky-600"></textarea></div>`;
                }
                if (ft === 'select') {
                  const opts = (Array.isArray(f.options) && f.options.length > 0 ? f.options : ['選項一', '選項二'])
                    .map((o: any) => `<option value="${escHtml(o)}">${escHtml(o)}</option>`)
                    .join('');
                  return `<div><label class="block text-xs font-bold text-slate-700 mb-1">${flabel}</label><select data-field-id="${fid}" data-field-label="${flabel}" data-field-type="select" class="w-full text-xs border border-slate-300 rounded-lg p-2 bg-white">${opts}</select></div>`;
                }
                return `<div><label class="block text-xs font-bold text-slate-700 mb-1">${flabel}</label><input type="${ft === 'number' ? 'number' : 'text'}" data-field-id="${fid}" data-field-label="${flabel}" data-field-type="${ft === 'number' ? 'number' : 'text'}" placeholder="${fph}" class="w-full text-xs border border-slate-300 rounded-lg p-2 focus:outline-none focus:border-sky-600" /></div>`;
              })
              .join('\n        ');
            if (nextHtml.includes('id="attach-file"')) {
              nextHtml = nextHtml.replace(
                /<div class="pt-2 border-t border-slate-100 space-y-1\.5">/,
                `${addedHtml}\n        <div class="pt-2 border-t border-slate-100 space-y-1.5">`,
              );
            } else if (nextHtml.includes('id="run-btn"')) {
              nextHtml = nextHtml.replace(/<button id="run-btn"/, `${addedHtml}\n        <button id="run-btn"`);
            }
          }

          // Also run local preset patch if instruction matches download/char-count
          const extraLocal = applyLocalHtmlIteration(nextHtml, instruction);
          if (extraLocal) nextHtml = extraLocal.html;

          if (nextHtml !== baseHtml) {
            return c.json({
              success: true,
              html_code: nextHtml,
              generatedBy: `${usedModel} (JSON Patch)`,
              reply: String(patch.reply || `已依你的指令「${instruction}」完成介面調整。`),
            });
          }
        }
      }
    } catch {
      // fall through to safe local patch
    }

    const localPatch = applyLocalHtmlIteration(baseHtml, instruction);
    if (localPatch) {
      return c.json({
        success: true,
        html_code: localPatch.html,
        generatedBy: 'local-patch',
        reply: localPatch.reply,
      });
    }

    return c.json({
      success: true,
      html_code: baseHtml,
      generatedBy: 'unchanged',
      reply: '內網模型目前忙碌或未回傳完整頁面，已保留您原本的畫面。建議簡化修改描述再試一次，或展開右上角「進階設定」微調程式碼。',
    });
  });

  function compileMultiLayoutHtml(params: {
    id: string;
    title: string;
    businessUnit: string;
    model: string;
    systemPrompt: string;
    spec: {
      layout?: 'dashboard' | 'calculator' | 'file_analyzer' | 'checklist' | 'wizard' | 'table' | 'split';
      accent?: 'blue' | 'red' | 'emerald' | 'indigo';
      subtitle?: string;
      submit_label?: string;
      output_title?: string;
      cards?: Array<{ label: string; unit?: string; formula?: string }>;
      checklist_items?: Array<{ id?: string; label: string; category?: string; required?: boolean }>;
      fields?: Array<{
        id: string;
        label: string;
        type: 'text' | 'textarea' | 'number' | 'select' | 'checkbox' | 'radio' | 'range' | 'date';
        options?: string[];
        min?: number;
        max?: number;
        default?: string | number;
      }>;
    };
  }): string {
    const layout = params.spec.layout || 'split';
    if (layout === 'split') {
      return compileBlueprintToHtml({
        id: params.id,
        title: params.title,
        businessUnit: params.businessUnit,
        model: params.model,
        systemPrompt: params.systemPrompt,
        blueprint: {
          subtitle: params.spec.subtitle,
          submit_label: params.spec.submit_label,
          output_title: params.spec.output_title,
          fields: params.spec.fields || [],
        },
      });
    }

    const esc = (s: string) =>
      String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    const safeTitle = esc(params.title);
    const safeBu = esc(params.businessUnit);
    const safeSub = esc(params.spec.subtitle || `${params.businessUnit} 互動式數位工具`);
    const safeSubmitLabel = esc(params.spec.submit_label || '開始分析');
    const safeOutputTitle = esc(params.spec.output_title || '分析結果');
    const accentMap = {
      blue: { bg: 'bg-sky-600 hover:bg-sky-700', text: 'text-sky-600', dot: 'bg-sky-600', ring: 'accent-sky-600' },
      red: { bg: 'bg-[#D5001C] hover:bg-[#B00017]', text: 'text-[#D5001C]', dot: 'bg-[#D5001C]', ring: 'accent-[#D5001C]' },
      emerald: { bg: 'bg-emerald-600 hover:bg-emerald-700', text: 'text-emerald-600', dot: 'bg-emerald-600', ring: 'accent-emerald-600' },
      indigo: { bg: 'bg-indigo-600 hover:bg-indigo-700', text: 'text-indigo-600', dot: 'bg-indigo-600', ring: 'accent-indigo-600' },
    };
    const ac = accentMap[params.spec.accent || 'blue'] || accentMap.blue;

    if (layout === 'file_analyzer') {
      const extraFieldsHtml = (params.spec.fields || [])
        .map((f, idx) => {
          const fid = esc(f.id || `f_${idx}`);
          const flabel = esc(f.label || `條件 ${idx + 1}`);
          if (f.type === 'select') {
            const opts = (Array.isArray(f.options) && f.options.length > 0 ? f.options : ['標準審查', '重點摘要'])
              .map((o) => `<option value="${esc(o)}">${esc(o)}</option>`)
              .join('');
            return `<div><label class="block text-xs font-semibold text-slate-700 mb-1">${flabel}</label><select data-field-label="${flabel}" class="w-full text-xs border border-slate-200 rounded-lg p-2 bg-white">${opts}</select></div>`;
          }
          return `<div><label class="block text-xs font-semibold text-slate-700 mb-1">${flabel}</label><input type="text" data-field-label="${flabel}" value="${esc(String(f.default ?? ''))}" class="w-full text-xs border border-slate-200 rounded-lg p-2" /></div>`;
        })
        .join('\n');

      return `<!DOCTYPE html>
<html lang="zh-TW">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-slate-50 text-slate-800 min-h-screen p-5" style="font-family: 'Microsoft JhengHei', 'Noto Sans TC', sans-serif;">
  <div class="max-w-6xl mx-auto space-y-4">
    <header class="bg-white border border-slate-200 rounded-xl px-5 py-4 flex items-center justify-between gap-3">
      <div>
        <div class="flex items-center gap-2"><span class="w-2.5 h-2.5 rounded-full ${ac.dot}"></span><h1 class="text-base font-bold text-slate-900">${safeTitle}</h1></div>
        <p class="text-xs text-slate-500 mt-1">${safeBu} · ${safeSub}</p>
      </div>
      <span class="text-[11px] text-slate-500 bg-slate-100 px-2.5 py-1 rounded-full">檔案上傳解析工具</span>
    </header>
    <div class="grid grid-cols-1 lg:grid-cols-12 gap-4">
      <section class="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-4 space-y-3">
        <div>
          <label class="block text-xs font-semibold text-slate-700 mb-1.5">上傳待分析檔案（PDF / DOCX / XLSX / CSV / TXT）</label>
          <input id="file-input" type="file" accept=".pdf,.docx,.xlsx,.xls,.csv,.txt,.md" class="block w-full text-xs text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-medium file:bg-slate-100 file:text-slate-700 hover:file:bg-slate-200" />
          <div id="file-status" class="text-[11px] text-slate-500 mt-1">尚未選擇檔案，亦可於下方直接貼上文字內容。</div>
        </div>
        ${extraFieldsHtml}
        <div>
          <label class="block text-xs font-semibold text-slate-700 mb-1">檔案內容摘要或補充說明</label>
          <textarea id="doc-text" rows="8" placeholder="上傳檔案後將自動擷取文字至此，也可直接貼上內容..." class="w-full text-xs border border-slate-200 rounded-lg p-2.5 focus:outline-none"></textarea>
        </div>
        <button id="run-btn" type="button" class="w-full ${ac.bg} text-white text-xs font-medium py-2.5 rounded-lg">${safeSubmitLabel}</button>
      </section>
      <section class="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-4 flex flex-col justify-between space-y-3">
        <div class="flex items-center justify-between border-b border-slate-100 pb-2">
          <h2 class="text-xs font-bold text-slate-800">${safeOutputTitle}</h2>
          <div class="flex gap-1.5">
            <button id="copy-btn" type="button" class="text-[11px] px-2.5 py-1 rounded border border-slate-200 hover:bg-slate-50">複製結果</button>
            <button id="dl-btn" type="button" class="text-[11px] px-2.5 py-1 rounded border border-slate-200 hover:bg-slate-50">下載 .txt</button>
          </div>
        </div>
        <div id="output-box" class="flex-1 min-h-[360px] text-xs text-slate-700 bg-slate-50 border border-slate-200/80 rounded-lg p-3.5 whitespace-pre-wrap leading-relaxed">請上傳檔案或輸入內容後點擊「${safeSubmitLabel}」。</div>
      </section>
    </div>
  </div>
  <script>
    const base = (window.location.origin && window.location.origin !== 'null') ? window.location.origin : 'http://localhost:13000';
    document.getElementById('file-input').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const status = document.getElementById('file-status');
      status.textContent = '正在解析檔案「' + file.name + '」...';
      try {
        const fd = new FormData();
        fd.append('file', file);
        const r = await fetch(base + '/main/api/ai-hub/parse-upload', { method: 'POST', body: fd });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || '解析失敗');
        document.getElementById('doc-text').value = j.text || '';
        status.textContent = '已載入「' + file.name + '」（' + (j.text ? j.text.length : 0) + ' 字）';
      } catch (err) {
        status.textContent = '檔案解析失敗：' + err.message;
      }
    });
    document.getElementById('run-btn').addEventListener('click', async () => {
      const box = document.getElementById('output-box');
      const extras = [];
      document.querySelectorAll('[data-field-label]').forEach((el) => {
        if (el.value) extras.push(el.getAttribute('data-field-label') + '：' + el.value);
      });
      const content = document.getElementById('doc-text').value.trim();
      if (!content && extras.length === 0) { box.textContent = '請先上傳檔案或輸入分析內容。'; return; }
      box.textContent = '正在分析中...';
      try {
        const r = await fetch(base + '/main/api/ai-hub/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            artifactId: ${JSON.stringify(params.id)},
            model: ${JSON.stringify(params.model || 'qwen3.8-27b')},
            systemPrompt: ${JSON.stringify(params.systemPrompt || '')},
            prompt: (extras.length ? extras.join('\\n') + '\\n\\n' : '') + '待分析文件內容：\\n' + content + '\\n/no_think'
          })
        });
        const j = await r.json();
        box.textContent = j.reply || j.error || '未取得回應';
      } catch (err) {
        box.textContent = '連線異常：' + err.message;
      }
    });
    document.getElementById('copy-btn').addEventListener('click', () => {
      navigator.clipboard && navigator.clipboard.writeText(document.getElementById('output-box').textContent || '');
    });
    document.getElementById('dl-btn').addEventListener('click', () => {
      const blob = new Blob([document.getElementById('output-box').textContent || ''], { type: 'text/plain;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = ${JSON.stringify(params.title || 'analysis')} + '.txt';
      a.click();
    });
  </script>
</body>
</html>`;
    }

    if (layout === 'checklist') {
      const rawItems =
        Array.isArray(params.spec.checklist_items) && params.spec.checklist_items.length > 0
          ? params.spec.checklist_items
          : (params.spec.fields || []).length > 0
            ? (params.spec.fields || []).map((f, i) => ({ id: f.id || `chk_${i}`, label: f.label, category: '檢核項目' }))
            : [
                { id: 'c1', label: '已確認資料不含機敏個資或未去識別化資訊', category: '資料合規' },
                { id: 'c2', label: '已完成權限控管與作業程序確認', category: '流程檢核' },
                { id: 'c3', label: '已具備異常應變或人工覆核機制', category: '風險控管' },
              ];
      const itemsHtml = rawItems
        .map((it, idx) => {
          const cid = esc(it.id || `chk_${idx}`);
          const clabel = esc(it.label || `檢核項 ${idx + 1}`);
          const cat = esc(it.category || '檢核');
          return `<label class="flex items-start gap-2.5 p-2.5 rounded-lg border border-slate-200 bg-slate-50/70 hover:bg-slate-100 cursor-pointer text-xs">
            <input type="checkbox" data-chk-id="${cid}" data-chk-label="${clabel}" onchange="updateProgress()" class="mt-0.5 ${ac.ring}" />
            <div class="flex-1 min-w-0">
              <div class="font-medium text-slate-800">${clabel}</div>
              <div class="text-[10px] text-slate-500 mt-0.5">${cat}</div>
            </div>
          </label>`;
        })
        .join('\n');

      return `<!DOCTYPE html>
<html lang="zh-TW">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-slate-50 text-slate-800 min-h-screen p-5" style="font-family: 'Microsoft JhengHei', 'Noto Sans TC', sans-serif;">
  <div class="max-w-6xl mx-auto space-y-4">
    <header class="bg-white border border-slate-200 rounded-xl px-5 py-4 flex items-center justify-between gap-3">
      <div>
        <div class="flex items-center gap-2"><span class="w-2.5 h-2.5 rounded-full ${ac.dot}"></span><h1 class="text-base font-bold text-slate-900">${safeTitle}</h1></div>
        <p class="text-xs text-slate-500 mt-1">${safeBu} · ${safeSub}</p>
      </div>
      <div class="text-xs font-mono ${ac.text} bg-slate-100 px-3 py-1 rounded-full">完成度：<span id="prog-text">0 / ${rawItems.length}</span></div>
    </header>
    <div class="grid grid-cols-1 lg:grid-cols-12 gap-4">
      <section class="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-4 space-y-2.5">
        <h2 class="text-xs font-bold text-slate-800 border-b border-slate-100 pb-2">檢核項目清單</h2>
        <div class="space-y-2 max-h-[340px] overflow-y-auto pr-1">${itemsHtml}</div>
        <div>
          <label class="block text-xs font-semibold text-slate-700 mb-1">補充說明或未符合原因</label>
          <textarea id="chk-note" rows="3" placeholder="輸入本次檢核補充備註..." class="w-full text-xs border border-slate-200 rounded-lg p-2"></textarea>
        </div>
        <button id="run-btn" type="button" class="w-full ${ac.bg} text-white text-xs font-medium py-2.5 rounded-lg">${safeSubmitLabel}</button>
      </section>
      <section class="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-4 flex flex-col justify-between space-y-3">
        <div class="flex items-center justify-between border-b border-slate-100 pb-2">
          <h2 class="text-xs font-bold text-slate-800">${safeOutputTitle}</h2>
          <div class="flex gap-1.5">
            <button id="copy-btn" type="button" class="text-[11px] px-2.5 py-1 rounded border border-slate-200 hover:bg-slate-50">複製結果</button>
            <button id="dl-btn" type="button" class="text-[11px] px-2.5 py-1 rounded border border-slate-200 hover:bg-slate-50">下載 .txt</button>
          </div>
        </div>
        <div id="output-box" class="flex-1 min-h-[360px] text-xs text-slate-700 bg-slate-50 border border-slate-200/80 rounded-lg p-3.5 whitespace-pre-wrap leading-relaxed">勾選左側檢核項目後，點擊「${safeSubmitLabel}」產出結構化審查結論。</div>
      </section>
    </div>
  </div>
  <script>
    const total = ${rawItems.length};
    function updateProgress() {
      const checked = document.querySelectorAll('[data-chk-id]:checked').length;
      document.getElementById('prog-text').textContent = checked + ' / ' + total;
    }
    const base = (window.location.origin && window.location.origin !== 'null') ? window.location.origin : 'http://localhost:13000';
    document.getElementById('run-btn').addEventListener('click', async () => {
      const box = document.getElementById('output-box');
      const doneList = [];
      const todoList = [];
      document.querySelectorAll('[data-chk-id]').forEach((el) => {
        const lbl = el.getAttribute('data-chk-label') || '';
        if (el.checked) doneList.push(lbl); else todoList.push(lbl);
      });
      const note = document.getElementById('chk-note').value.trim();
      box.textContent = '正在產出檢核結論...';
      try {
        const r = await fetch(base + '/main/api/ai-hub/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            artifactId: ${JSON.stringify(params.id)},
            model: ${JSON.stringify(params.model || 'qwen3.8-27b')},
            systemPrompt: ${JSON.stringify(params.systemPrompt || '')},
            prompt: '已通過檢核：' + (doneList.join('、') || '無') + '\\n未勾選項目：' + (todoList.join('、') || '無') + '\\n補充備註：' + (note || '無') + '\\n請產出檢核摘要、風險評估與後續待辦建議。 /no_think'
          })
        });
        const j = await r.json();
        box.textContent = j.reply || j.error || '未取得回應';
      } catch (err) {
        box.textContent = '連線異常：' + err.message;
      }
    });
    document.getElementById('copy-btn').addEventListener('click', () => {
      navigator.clipboard && navigator.clipboard.writeText(document.getElementById('output-box').textContent || '');
    });
    document.getElementById('dl-btn').addEventListener('click', () => {
      const blob = new Blob([document.getElementById('output-box').textContent || ''], { type: 'text/plain;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = ${JSON.stringify(params.title || 'checklist')} + '.txt';
      a.click();
    });
  </script>
</body>
</html>`;
    }
    const fields =
      Array.isArray(params.spec.fields) && params.spec.fields.length > 0
        ? params.spec.fields
        : [
            { id: 'cases', label: '每月處理案件數', type: 'range' as const, min: 10, max: 500, default: 120 },
            { id: 'mins', label: '每案現行耗時（分鐘）', type: 'range' as const, min: 5, max: 120, default: 30 },
            { id: 'savePct', label: 'AI 輔助節省比例（%）', type: 'range' as const, min: 10, max: 90, default: 60 },
          ];
    const cards =
      Array.isArray(params.spec.cards) && params.spec.cards.length > 0
        ? params.spec.cards
        : [
            { label: '每月節省工時', unit: '小時' },
            { label: '年化節省人天', unit: '人天' },
            { label: '預估效率提升', unit: '%' },
          ];

    const inputsHtml = fields
      .map((f, idx) => {
        const fid = esc(f.id || `f_${idx}`);
        const flabel = esc(f.label || `參數 ${idx + 1}`);
        if (f.type === 'range' || f.type === 'number') {
          const min = Number(f.min ?? 0);
          const max = Number(f.max ?? 500);
          const def = Number(f.default ?? Math.round((min + max) / 2));
          return `<div><div class="flex justify-between text-xs font-semibold text-slate-700 mb-1"><span>${flabel}</span><span id="val-${fid}" class="font-mono ${ac.text}">${def}</span></div><input type="range" min="${min}" max="${max}" value="${def}" data-calc-id="${fid}" data-calc-label="${flabel}" class="w-full ${ac.ring}" oninput="document.getElementById('val-${fid}').textContent=this.value;recalcAll();" /></div>`;
        }
        if (f.type === 'select') {
          const opts = (Array.isArray(f.options) && f.options.length > 0 ? f.options : ['標準模式', '進階模式'])
            .map((o) => `<option value="${esc(o)}">${esc(o)}</option>`)
            .join('');
          return `<div><label class="block text-xs font-semibold text-slate-700 mb-1">${flabel}</label><select data-calc-id="${fid}" data-calc-label="${flabel}" onchange="recalcAll()" class="w-full text-xs border border-slate-200 rounded-lg p-2 bg-white">${opts}</select></div>`;
        }
        return `<div><label class="block text-xs font-semibold text-slate-700 mb-1">${flabel}</label><input type="text" value="${esc(String(f.default ?? ''))}" data-calc-id="${fid}" data-calc-label="${flabel}" oninput="recalcAll()" class="w-full text-xs border border-slate-200 rounded-lg p-2" /></div>`;
      })
      .join('\n          ');

    const cardsHtml = cards
      .slice(0, 3)
      .map(
        (c, i) => `
        <div class="bg-white border border-slate-200 rounded-xl p-4 flex flex-col justify-between">
          <div class="text-xs text-slate-500">${esc(c.label)}</div>
          <div class="text-2xl font-bold font-mono ${ac.text} mt-2"><span id="kpi-${i}">0</span> <span class="text-xs font-normal text-slate-500">${esc(c.unit || '')}</span></div>
        </div>`,
      )
      .join('');

    return `<!DOCTYPE html>
<html lang="zh-TW">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-slate-50 text-slate-800 min-h-screen p-5" style="font-family: 'Microsoft JhengHei', 'Noto Sans TC', sans-serif;">
  <div class="max-w-6xl mx-auto space-y-5">
    <header class="bg-white border border-slate-200 rounded-xl px-5 py-4 flex flex-wrap items-center justify-between gap-3">
      <div>
        <div class="flex items-center gap-2">
          <span class="w-2.5 h-2.5 rounded-full ${ac.dot}"></span>
          <h1 class="text-base font-bold text-slate-900">${safeTitle}</h1>
        </div>
        <p class="text-xs text-slate-500 mt-1">${safeBu} · ${safeSub}</p>
      </div>
      <span class="text-[11px] text-slate-500 bg-slate-100 px-2.5 py-1 rounded-full">${layout === 'dashboard' ? '三欄即時儀表板' : layout === 'wizard' ? '引導式作業面板' : '互動試算面板'}</span>
    </header>

    <div class="grid grid-cols-1 lg:grid-cols-3 gap-4">
      <section class="bg-white border border-slate-200 rounded-xl p-4 space-y-4">
        <h2 class="text-xs font-bold text-slate-800 border-b border-slate-100 pb-2">參數設定</h2>
        <div class="space-y-3.5">
          ${inputsHtml}
        </div>
      </section>

      <section class="lg:col-span-2 space-y-4">
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
          ${cardsHtml}
        </div>
        <div class="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
          <div class="flex items-center justify-between">
            <h2 class="text-xs font-bold text-slate-800">即時試算摘要與 AI 深度建議</h2>
            <button id="ai-analyze-btn" type="button" class="${ac.bg} text-white text-xs font-medium px-3.5 py-1.5 rounded-lg">產出管理建議</button>
          </div>
          <div id="calc-summary" class="text-xs text-slate-600 bg-slate-50 border border-slate-200/80 rounded-lg p-3 leading-relaxed"></div>
          <div id="ai-advice" class="hidden text-xs text-slate-700 bg-sky-50/60 border border-sky-200 rounded-lg p-3 leading-relaxed whitespace-pre-wrap"></div>
        </div>
      </section>
    </div>
  </div>
  <script>
    function recalcAll() {
      const nums = [];
      const lines = [];
      document.querySelectorAll('[data-calc-id]').forEach((el) => {
        const lbl = el.getAttribute('data-calc-label') || '';
        const v = el.value;
        lines.push(lbl + '：' + v);
        if (el.type === 'range' || el.type === 'number') nums.push(Number(v) || 0);
      });
      const a = nums[0] ?? 100;
      const b = nums[1] ?? 30;
      const c = nums[2] ?? 50;
      const monthlyHrs = Math.round((a * b * (Math.min(100, c) / 100)) / 60);
      const yearlyDays = Math.round((monthlyHrs * 12) / 8);
      const k0 = document.getElementById('kpi-0');
      const k1 = document.getElementById('kpi-1');
      const k2 = document.getElementById('kpi-2');
      if (k0) k0.textContent = monthlyHrs.toLocaleString();
      if (k1) k1.textContent = yearlyDays.toLocaleString();
      if (k2) k2.textContent = String(Math.min(100, c));
      const sumEl = document.getElementById('calc-summary');
      if (sumEl) sumEl.textContent = '目前參數 — ' + lines.join(' ｜ ') + '。預估每月可釋放約 ' + monthlyHrs + ' 小時作業人力（年化約 ' + yearlyDays + ' 人天）。';
    }
    recalcAll();
    document.getElementById('ai-analyze-btn').addEventListener('click', async () => {
      const box = document.getElementById('ai-advice');
      const sum = document.getElementById('calc-summary').textContent || '';
      box.classList.remove('hidden');
      box.textContent = '正在請 AI 整理評估建議...';
      try {
        const base = (window.location.origin && window.location.origin !== 'null') ? window.location.origin : 'http://localhost:13000';
        const r = await fetch(base + '/main/api/ai-hub/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            artifactId: ${JSON.stringify(params.id)},
            model: 'qwen3.8-27b',
            systemPrompt: ${JSON.stringify(params.systemPrompt || '你是裕隆集團數位轉型顧問，請以簡潔繁體中文提供執行建議，禁 Emoji。')},
            prompt: sum + '\\n請給出 3 點精簡可行的導入建議。 /no_think'
          })
        });
        const j = await r.json();
        box.textContent = j.reply || j.error || '無法取得建議';
      } catch (e) {
        box.textContent = '連線異常：' + e.message;
      }
    });
  </script>
</body>
</html>`;
  }

  // Free-form SSE streaming generator & stateful iterator (5 layouts + Qwen 3.8 streaming)
  router.post('/ai-hub/artifacts/generate-stream', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const id = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : `artifact-${Date.now()}`;
    const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : 'AI 互動工具';
    const businessUnit =
      typeof body.business_unit === 'string' && body.business_unit.trim() ? body.business_unit.trim() : '裕隆集團總部';
    const systemPrompt = typeof body.system_prompt === 'string' ? body.system_prompt : '';
    const uiPrompt = typeof body.ui_prompt === 'string' ? body.ui_prompt.trim() : '';
    const instruction = typeof body.instruction === 'string' ? body.instruction.trim() : '';
    const currentHtml = typeof body.current_html === 'string' ? body.current_html : '';
    let currentSpec: Record<string, any> | null = null;
    if (body.current_spec && typeof body.current_spec === 'object') {
      currentSpec = body.current_spec;
    } else if (typeof body.current_spec === 'string' && body.current_spec.trim()) {
      try {
        currentSpec = JSON.parse(body.current_spec);
      } catch {
        currentSpec = null;
      }
    }
    const chatHistory: Array<{ role: string; text: string }> = Array.isArray(body.chat_history)
      ? body.chat_history.slice(-4)
      : [];
    const mode: 'create' | 'iterate' =
      body.mode === 'iterate' && (currentSpec !== null || currentHtml.trim() !== '') ? 'iterate' : 'create';

    const encoder = new TextEncoder();
    const sse = (obj: Record<string, any>) => encoder.encode(`data: ${JSON.stringify(obj)}\n\n`);

    const systemGuide = [
      '你是企業前端介面架構師。請只輸出一個純 JSON 物件（不要說明或 Markdown 圍欄），依需求挑選最適合的版型：',
      '- layout: "split"（左表單右 AI 分析）| "calculator"（互動試算面板）| "dashboard"（三欄儀表板）| "file_analyzer"（檔案上傳解析工具）| "checklist"（多條件檢核清單）',
      '- accent: "blue" | "red" | "emerald" | "indigo"',
      '格式：{"suggested_title":"建議工具名稱","suggested_description":"一句話簡介","suggested_system_prompt":"給 AI 的角色與輸出規則","layout":"split|calculator|dashboard|file_analyzer|checklist","accent":"blue|red|emerald|indigo","subtitle":"副標題","submit_label":"按鈕文字","output_title":"結果標題","cards":[{"label":"指標名","unit":"單位"}],"checklist_items":[{"id":"c1","label":"檢核項目","category":"分類"}],"fields":[{"id":"f1","label":"欄位名","type":"range|number|text|textarea|select|checkbox|radio|date","options":["A","B"],"min":0,"max":100,"default":50}]}',
      '繁體中文，禁 Emoji。若為修改模式，必須保留上一版規格中未要求更動的欄位與項目，只做局部增刪或調整。',
    ].join('\n');

    const historyText = chatHistory.length
      ? '\n近期對話紀錄：\n' + chatHistory.map((m) => `${m.role === 'user' ? '使用者' : '助理'}：${m.text}`).join('\n')
      : '';

    const userMsg =
      mode === 'iterate'
        ? `工具名稱：${title}（${businessUnit}）${
            currentSpec ? `\n目前介面規格 JSON：\n${JSON.stringify(currentSpec)}` : ''
          }${historyText}\n本次修改要求：${instruction}\n請在保留既有欄位的基礎上局部調整，並輸出更新後的完整規格 JSON。 /no_think`
        : `工具名稱：${title}（${businessUnit}）\n需求描述：${uiPrompt || instruction || '標準 AI 互動工具'} /no_think`;

    const stream = new ReadableStream({
      async start(controller) {
        const t0 = Date.now();
        controller.enqueue(sse({ type: 'start', model: 'qwen3.8-27b', mode }));
        try {
          const resp = await fetch('http://devAI.yulon-group.com:4000/v1/chat/completions', {
            method: 'POST',
            headers: getQwenHeaders(),
            body: JSON.stringify({
              model: 'qwen3.8-27b',
              reasoning_effort: 'low',
              stream: true,
              messages: [
                { role: 'system', content: systemGuide },
                { role: 'user', content: userMsg },
              ],
              temperature: 0.15,
              max_tokens: 1400,
            }),
            signal: AbortSignal.timeout(60000),
          });

          if (!resp.ok || !resp.body) {
            controller.enqueue(sse({ type: 'error', error: `內網模型回傳 HTTP ${resp.status}` }));
            controller.close();
            return;
          }

          const reader = resp.body.getReader();
          const decoder = new TextDecoder();
          let buf = '';
          let fullRaw = '';
          let lastEmit = 0;

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const lines = buf.split('\n');
            buf = lines.pop() || '';
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed.startsWith('data:')) continue;
              const payload = trimmed.slice(5).trim();
              if (payload === '[DONE]') continue;
              try {
                const parsed = JSON.parse(payload);
                const choiceDelta = parsed?.choices?.[0]?.delta;
                const delta = choiceDelta?.content;
                const reasoningDelta = choiceDelta?.reasoning_content;
                if (typeof delta === 'string' && delta.length > 0) {
                  fullRaw += delta;
                }
                if ((typeof delta === 'string' && delta.length > 0) || (typeof reasoningDelta === 'string' && reasoningDelta.length > 0)) {
                  const now = Date.now();
                  if (now - lastEmit >= 250) {
                    lastEmit = now;
                    controller.enqueue(
                      sse({
                        type: 'chunk',
                        chars: fullRaw.length,
                        elapsedSec: ((now - t0) / 1000).toFixed(1),
                      }),
                    );
                  }
                }
              } catch {
                // ignore partial SSE JSON
              }
            }
          }

          let cleaned = fullRaw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
          cleaned = cleaned.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/i, '').trim();
          const fb = cleaned.indexOf('{');
          const lb = cleaned.lastIndexOf('}');
          let spec: ReturnType<typeof sanitizeUiSpec> = null;
          if (fb >= 0 && lb > fb) {
            try {
              spec = sanitizeUiSpec(JSON.parse(cleaned.slice(fb, lb + 1)));
            } catch {
              spec = null;
            }
          }

          const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
          if (spec) {
            const effectiveTitle =
              title === '新建立的 AI 工具' && typeof spec.suggested_title === 'string' && spec.suggested_title.trim()
                ? spec.suggested_title.trim()
                : title;
            const effectiveSystemPrompt =
              systemPrompt ||
              (typeof spec.suggested_system_prompt === 'string' ? spec.suggested_system_prompt.trim() : '');
            const compiled = compileMultiLayoutHtml({
              id,
              title: effectiveTitle,
              businessUnit,
              model: 'qwen3.8-27b',
              systemPrompt: effectiveSystemPrompt,
              spec,
            });
            controller.enqueue(
              sse({
                type: 'done',
                html_code: compiled,
                ui_spec: spec,
                suggested_title: spec.suggested_title || '',
                suggested_description: spec.suggested_description || '',
                suggested_system_prompt: spec.suggested_system_prompt || '',
                model: 'qwen3.8-27b',
                layout: spec.layout || 'split',
                elapsedSec,
                chars: compiled.length,
              }),
            );
          } else {
            const fallbackSpec = buildSafeFallbackSpec(mode, currentSpec, uiPrompt, instruction);
            const compiled = compileMultiLayoutHtml({
              id,
              title,
              businessUnit,
              model: 'qwen3.8-27b',
              systemPrompt,
              spec: fallbackSpec as any,
            });
            controller.enqueue(
              sse({
                type: 'done',
                html_code: compiled,
                ui_spec: fallbackSpec,
                warning:
                  mode === 'iterate' && currentSpec
                    ? '模型回應逾時，已保留您原本的欄位結構；您可再試一次或切換至「編輯欄位與版型」手動微調。'
                    : '模型連線忙碌，已先建立基礎表單結構，您可直接於右側「編輯欄位與版型」快速調整。',
                model: 'smart-layout-compiler',
                layout: fallbackSpec.layout || 'split',
                elapsedSec,
                chars: compiled.length,
              }),
            );
          }
        } catch {
          const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
          const fallbackSpec = buildSafeFallbackSpec(mode, currentSpec, uiPrompt, instruction);
          const compiled = compileMultiLayoutHtml({
            id,
            title,
            businessUnit,
            model: 'qwen3.8-27b',
            systemPrompt,
            spec: fallbackSpec as any,
          });
          controller.enqueue(
            sse({
              type: 'done',
              html_code: compiled,
              ui_spec: fallbackSpec,
              warning:
                mode === 'iterate' && currentSpec
                  ? '模型回應逾時，已保留您原本的欄位結構；您可再試一次或切換至「編輯欄位與版型」手動微調。'
                  : '模型連線忙碌，已先建立基礎表單結構，您可直接於右側「編輯欄位與版型」快速調整。',
              model: 'smart-layout-compiler',
              layout: fallbackSpec.layout || 'split',
              elapsedSec,
              chars: compiled.length,
            }),
          );
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      },
    });
  });

  // =========================================================================
  // 10. Enterprise MCP / OpenAPI Action Gateway (Bridging Copilot/Gemini <-> NocoBase 2)
  // =========================================================================
  const NB2_API_BASE = process.env.NB2_API_BASE || 'http://localhost:13001/api';
  let cachedNb2Token = '';

  async function getNb2Token(forceRefresh = false): Promise<string> {
    if (cachedNb2Token && !forceRefresh) return cachedNb2Token;
    const res = await fetch(`${NB2_API_BASE}/auth:signIn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Authenticator': 'basic' },
      body: JSON.stringify({
        account: process.env.NB2_ADMIN_EMAIL || 'admin@nocobase.com',
        password: process.env.NB2_ADMIN_PASSWORD || 'admin123',
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`無法登入 NocoBase 2 (${res.status})`);
    const json: any = await res.json();
    cachedNb2Token = json?.data?.token || '';
    if (!cachedNb2Token) throw new Error('NocoBase 2 未回傳存取憑證');
    return cachedNb2Token;
  }

  async function nb2Request(pathSuffix: string, options: RequestInit = {}) {
    let token = await getNb2Token(false);
    let res = await fetch(`${NB2_API_BASE}${pathSuffix}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        ...(options.headers || {}),
      },
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 401) {
      token = await getNb2Token(true);
      res = await fetch(`${NB2_API_BASE}${pathSuffix}`, {
        ...options,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          ...(options.headers || {}),
        },
        signal: AbortSignal.timeout(8000),
      });
    }
    const json: any = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, json };
  }

  async function executeActionWorkOrder(
    input: {
      bu_code: string;
      request_text: string;
      amount?: number;
      extra_fields?: Record<string, any> | string;
      source_channel?: string;
    },
    userCtx: { email: string; role: string; bu: string },
  ) {
    const trace: Array<{ step: string; status: 'ok' | 'blocked' | 'warn'; detail: string }> = [];
    const targetBu = String(input.bu_code || '').trim();
    const reqText = String(input.request_text || '').trim();
    const amount = Number(input.amount || 0);
    const sourceChannel = String(input.source_channel || 'M365 Copilot');

    // Step 1: OAuth / User Identity Pass-through RBAC Guard (Anti Confused-Deputy)
    const isAdmin = userCtx.role === 'group-admin';
    if (!isAdmin && userCtx.bu !== targetBu) {
      trace.push({
        step: '1. 使用者身分透傳與越權攔截',
        status: 'blocked',
        detail: `拒絕存取：發起員工 ${userCtx.email}（歸屬 ${userCtx.bu} / 角色 ${userCtx.role}）無權呼叫事業體 ${targetBu} 之 Action。`,
      });
      return {
        ok: false,
        httpStatus: 403,
        error: `越權攔截：員工 ${userCtx.email}（${userCtx.bu}）不可存取 ${targetBu} 資源`,
        trace,
      };
    }
    trace.push({
      step: '1. 使用者身分透傳與越權攔截',
      status: 'ok',
      detail: `身分驗證通過：${userCtx.email}（角色：${userCtx.role}，歸屬：${userCtx.bu}）`,
    });

    // Step 2: Live read subsidiary Config Table from NocoBase 2
    const cfgRes = await nb2Request('/yulon_bu_config:list?paginate=false');
    const allConfigs: any[] = cfgRes.json?.data || [];
    const buConfig = allConfigs.find((c) => c.bu_code === targetBu);
    if (!buConfig) {
      trace.push({
        step: '2. 讀取 NocoBase 2 參數設定表',
        status: 'blocked',
        detail: `在 NocoBase 2 yulon_bu_config 找不到事業體代碼：${targetBu}`,
      });
      return { ok: false, httpStatus: 404, error: `找不到事業體參數設定：${targetBu}`, trace };
    }
    const threshold = Number(buConfig.approval_threshold || 0);
    const needsApproval = amount > threshold;
    const approvalStatus = needsApproval
      ? `需主管審批（金額 ${amount.toLocaleString()} 超過門檻 ${threshold.toLocaleString()}）`
      : `自動核准（金額 ${amount.toLocaleString()} 於門檻 ${threshold.toLocaleString()} 內）`;

    trace.push({
      step: '2. 讀取 NocoBase 2 參數設定表',
      status: 'ok',
      detail: `已動態載入 ${buConfig.bu_name}（部門 ${buConfig.dept_code}，審批門檻 ${threshold.toLocaleString()}，通知 ${buConfig.notify_email}）`,
    });

    // Step 3: Call Qwen 3.8 with subsidiary's dynamic AI Prompt
    const extraStr =
      typeof input.extra_fields === 'string'
        ? input.extra_fields
        : JSON.stringify(input.extra_fields || {});

    let aiReply = '';
    let usedModel = buConfig.default_model || 'qwen3.8-27b';
    try {
      const callLlm = (m: string) =>
        fetch('http://devAI.yulon-group.com:4000/v1/chat/completions', {
          method: 'POST',
          headers: getQwenHeaders(),
          body: JSON.stringify({
            model: m,
            messages: [
              { role: 'system', content: buConfig.ai_prompt || '你是集團專業業務助理，請以繁體中文回覆。' },
              {
                role: 'user',
                content: `事業體：${buConfig.bu_name}\n申請金額：${amount}\n審批判定：${approvalStatus}\n差異化擴充欄位：${extraStr}\n需求說明：\n${reqText}`,
              },
            ],
            temperature: 0.5,
          }),
          signal: AbortSignal.timeout(20000),
        });

      let resp = await callLlm(usedModel);
      if (!resp.ok && resp.status >= 500 && usedModel !== 'qwen3.8-27b') {
        const retry = await callLlm('qwen3.8-27b');
        if (retry.ok) {
          resp = retry;
          usedModel = 'qwen3.8-27b';
        }
      }
      if (resp.ok) {
        const j: any = await resp.json();
        aiReply = String(j?.choices?.[0]?.message?.content || '').trim();
        trace.push({
          step: '3. 呼叫集團算力推論',
          status: 'ok',
          detail: `模型 ${usedModel} 依 ${buConfig.bu_name} 專屬 Prompt 完成建議產出`,
        });
      } else {
        aiReply = `（模型閘道回傳 HTTP ${resp.status}，已依參數規則完成工單建檔）`;
        trace.push({
          step: '3. 呼叫集團算力推論',
          status: 'warn',
          detail: `模型回傳 HTTP ${resp.status}，已改採規則引擎模式繼續寫入工單`,
        });
      }
    } catch (e: any) {
      aiReply = `（無法連通內網模型閘道，已依參數規則完成工單建檔）`;
      trace.push({
        step: '3. 呼叫集團算力推論',
        status: 'warn',
        detail: `模型連線異常（${e.message || 'timeout'}），已降級為純規則寫入`,
      });
    }

    // Step 4: Write Work Order back to NocoBase 2 Action Layer
    const ticketNo = `WO-${targetBu.toUpperCase()}-${Date.now().toString().slice(-6)}`;
    const writeRes = await nb2Request('/yulon_ai_work_orders:create', {
      method: 'POST',
      body: JSON.stringify({
        ticket_no: ticketNo,
        bu_code: targetBu,
        bu_name: buConfig.bu_name,
        source_channel: sourceChannel,
        requester_email: userCtx.email,
        requester_role: userCtx.role,
        amount,
        approval_status: approvalStatus,
        notify_target: buConfig.notify_email,
        request_text: reqText,
        ai_response: aiReply,
        extra_fields: extraStr,
      }),
    });

    if (!writeRes.ok) {
      trace.push({
        step: '4. 寫入 NocoBase 2 執行底座',
        status: 'blocked',
        detail: `寫入失敗 (HTTP ${writeRes.status})`,
      });
      return { ok: false, httpStatus: 502, error: '寫入 NocoBase 2 工單失敗', trace };
    }

    trace.push({
      step: '4. 寫入 NocoBase 2 執行底座',
      status: 'ok',
      detail: `已正式寫入 NocoBase 2 yulon_ai_work_orders（工單編號：${ticketNo}）`,
    });

    return {
      ok: true,
      httpStatus: 200,
      ticket: writeRes.json?.data,
      configUsed: {
        bu_code: buConfig.bu_code,
        bu_name: buConfig.bu_name,
        dept_code: buConfig.dept_code,
        approval_threshold: threshold,
        notify_email: buConfig.notify_email,
      },
      modelUsed: usedModel,
      trace,
    };
  }

  const MCP_TOOLS_MANIFEST = [
    {
      name: 'get_bu_config',
      description: '從 NocoBase 2 子公司參數設定表即時讀取指定事業體的審批門檻、通知對象、部門代碼與專屬 AI Prompt。',
      inputSchema: {
        type: 'object',
        properties: {
          bu_code: {
            type: 'string',
            enum: ['carplus', 'yulon-energy', 'tac'],
            description: '事業體代碼（carplus 格上租車、yulon-energy 裕電俥電、tac 裕融企業）',
          },
        },
        required: ['bu_code'],
      },
    },
    {
      name: 'get_standard_prompt',
      description: '依固定資產編號（asset_code）從 NocoBase 2 集團標準提示詞庫即時拉取最新核准之提示詞指令與適用模型。',
      inputSchema: {
        type: 'object',
        properties: {
          asset_code: {
            type: 'string',
            description: '提示詞固定資產編號（例如 pmt-001）',
          },
        },
        required: ['asset_code'],
      },
    },
    {
      name: 'execute_ai_work_order',
      description: '代表已驗證員工身分執行跨系統 AI 工單派發：檢查權限、讀取 NocoBase 2 子公司參數表、呼叫集團 Qwen 模型產出建議並寫入 NocoBase 2 工單底座。',
      inputSchema: {
        type: 'object',
        properties: {
          bu_code: { type: 'string', enum: ['carplus', 'yulon-energy', 'tac'] },
          request_text: { type: 'string', description: '業務需求或事件描述' },
          amount: { type: 'number', description: '申請或估價金額（將與子公司審批門檻自動比對）' },
          extra_fields: { type: 'object', description: '子公司差異化擴充欄位（如車牌、站點代碼、徵審案號）' },
          source_channel: { type: 'string', description: '呼叫來源（M365 Copilot / Gemini Enterprise / MCP Client）' },
        },
        required: ['bu_code', 'request_text'],
      },
    },
  ];

  // OpenAPI 3.1 Spec for M365 Copilot & Google Gemini Enterprise registration (Official API Key Auth)
  router.get('/gateway/openapi.json', (c) => {
    return c.json({
      openapi: '3.1.0',
      info: {
        title: 'Yulon Group NocoBase Action Layer Gateway',
        version: '1.1.0',
        description:
          '裕隆集團統一對外 Action Gateway：供 M365 Copilot Declarative Agent 與 Google Gemini Enterprise Extensions 註冊使用，採官方 API 密鑰（x-api-key）驗證身分與所屬事業體權限，動態讀取參數規範並寫入工單。',
      },
      servers: [{ url: 'http://localhost:13000/main/api' }],
      components: {
        securitySchemes: {
          ApiKeyAuth: {
            type: 'apiKey',
            in: 'header',
            name: 'x-api-key',
            description: '於系統設定核發之官方 API 密鑰，系統將自動對應至該帳號之事業體與角色權限。',
          },
        },
      },
      security: [{ ApiKeyAuth: [] }],
      paths: {
        '/ai-hub/prompts/{code}': {
          get: {
            operationId: 'getStandardPrompt',
            summary: '依固定資產編號即時拉取集團標準提示詞',
            parameters: [
              {
                name: 'code',
                in: 'path',
                required: true,
                schema: { type: 'string' },
                description: '提示詞固定資產編號（例如 pmt-001）',
              },
            ],
            responses: {
              '200': { description: '回傳最新核准之提示詞與適用模型' },
              '404': { description: '找不到指定提示詞編號' },
            },
          },
        },
        '/gateway/actions/work-order': {
          post: {
            operationId: 'executeAiWorkOrder',
            summary: '依官方 API 密鑰身分與子公司參數表執行 AI 工單建立與審批判定',
            security: [{ ApiKeyAuth: [] }],
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: MCP_TOOLS_MANIFEST[2].inputSchema,
                },
              },
            },
            responses: {
              '200': { description: '工單建立成功並回傳 4 步驟執行軌跡' },
              '401': { description: '缺少有效之官方 API 密鑰或系統登入工作階段' },
              '403': { description: '跨事業體越權存取已攔截' },
            },
          },
        },
      },
    });
  });

  router.get('/gateway/mcp/tools', (c) => {
    return c.json({
      protocol: 'MCP-JSON-RPC-2.0',
      auth: { type: 'apiKey', header: 'x-api-key' },
      endpoint: '/main/api/gateway/mcp',
      tools: MCP_TOOLS_MANIFEST,
    });
  });

  // Standard MCP JSON-RPC 2.0 endpoint (enforces official Better Auth Session or API Key on tools/call)
  router.post('/gateway/mcp', async (c) => {
    const rpc: any = await c.req.json().catch(() => ({}));
    const id = rpc.id ?? null;
    const method = rpc.method;

    if (method === 'initialize') {
      return c.json({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          serverInfo: { name: 'yulon-nocobase-mcp-gateway', version: '1.1.0' },
          capabilities: { tools: {} },
        },
      });
    }

    if (method === 'tools/list') {
      return c.json({ jsonrpc: '2.0', id, result: { tools: MCP_TOOLS_MANIFEST } });
    }

    if (method === 'tools/call') {
      const authUser = await resolveAuthUser(c);
      if (!authUser) {
        return c.json(
          {
            jsonrpc: '2.0',
            id,
            error: {
              code: -32001,
              message: '未驗證存取：請於 HTTP 標頭攜帶有效之官方 API 密鑰（x-api-key）或登入工作階段。',
            },
          },
          401,
        );
      }

      const userCtx = {
        email: authUser.email,
        role: authUser.role === 'group-admin' ? 'group-admin' : 'bu-user',
        bu: authUser.bu_code,
      };
      const toolName = rpc.params?.name;
      const args = rpc.params?.arguments || {};

      if (toolName === 'get_bu_config') {
        const targetBu = String(args.bu_code || '');
        if (userCtx.role !== 'group-admin' && userCtx.bu !== targetBu) {
          return c.json({
            jsonrpc: '2.0',
            id,
            error: { code: -32003, message: `越權攔截：${userCtx.email} 不可讀取 ${targetBu} 參數表` },
          }, 403);
        }
        const cfgRes = await nb2Request('/yulon_bu_config:list?paginate=false');
        const found = (cfgRes.json?.data || []).find((x: any) => x.bu_code === targetBu);
        return c.json({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: JSON.stringify(found || null, null, 2) }] },
        });
      }

      if (toolName === 'get_standard_prompt') {
        const assetCode = String(args.asset_code || '').trim();
        if (!assetCode) {
          return c.json({ jsonrpc: '2.0', id, error: { code: -32602, message: '請提供 asset_code（例如 pmt-001）' } }, 400);
        }
        const pRes = await nb2Request('/yulon_ai_prompts:list?paginate=false');
        const found = (pRes.json?.data || []).find(
          (x: any) => String(x.asset_code || '') === assetCode || String(x.id) === assetCode,
        );
        if (!found) {
          return c.json({ jsonrpc: '2.0', id, error: { code: -32004, message: `找不到提示詞編號：${assetCode}` } }, 404);
        }
        return c.json({
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  {
                    asset_code: found.asset_code,
                    name: found.name,
                    business_unit: found.business_unit,
                    model_target: found.model_target,
                    system_prompt: found.system_prompt,
                    template_body: found.template_body,
                    variables: found.variables,
                    status: found.status,
                  },
                  null,
                  2,
                ),
              },
            ],
          },
        });
      }

      if (toolName === 'execute_ai_work_order') {
        const result = await executeActionWorkOrder(args, userCtx);
        if (!result.ok) {
          return c.json({
            jsonrpc: '2.0',
            id,
            error: { code: result.httpStatus === 403 ? -32003 : -32000, message: result.error, data: result },
          }, result.httpStatus as any);
        }
        return c.json({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] },
        });
      }

      return c.json({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool: ${toolName}` } }, 404);
    }

    return c.json({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method: ${method}` } }, 400);
  });

  // REST Action Endpoint (OpenAPI 3.1 target — enforces official Better Auth session or x-api-key)
  router.post('/gateway/actions/work-order', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    const body = await c.req.json().catch(() => ({}));
    const userCtx = {
      email: user.email,
      role: user.role === 'group-admin' ? 'group-admin' : 'bu-user',
      bu: user.bu_code,
    };
    const result = await executeActionWorkOrder(body, userCtx);
    return c.json({ ...result, auth_method: user.auth_method || 'session' }, result.httpStatus as any);
  });

  // Live mirrors of NocoBase 2 Config Table & Work Orders for the Demo Console
  router.get('/gateway/nb2-configs', async (c) => {
    try {
      const res = await nb2Request('/yulon_bu_config:list?paginate=false');
      return c.json({ data: res.json?.data || [] });
    } catch (e: any) {
      return c.json({ error: e.message, data: [] }, 502);
    }
  });

  router.get('/gateway/nb2-work-orders', async (c) => {
    try {
      const res = await nb2Request('/yulon_ai_work_orders:list?pageSize=15&sort[]=-id');
      return c.json({ data: res.json?.data || [] });
    } catch (e: any) {
      return c.json({ error: e.message, data: [] }, 502);
    }
  });

  // 11. Yulon Group AI App Marketplace Portal (Embedded as NocoBase 2 Homepage)
  function ensureFavoritesTable(db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_user_favorites (
        user_key TEXT PRIMARY KEY,
        app_ids TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL
      )
    `);
  }

  function resolveAuthorDisplay(db: DatabaseSync, ownerEmail?: string, businessUnit?: string): string {
    const email = String(ownerEmail || '').trim().toLowerCase();
    if (!email) return '集團 AI 治理團隊';
    try {
      const row = db
        .prepare('SELECT name, username FROM user WHERE lower(email) = ? AND deleted_at IS NULL LIMIT 1')
        .get(email) as { name?: string; username?: string } | undefined;
      if (row && (row.name || row.username)) {
        return String(row.name || row.username);
      }
    } catch {
      // ignore if user table unavailable
    }
    const knownMap: Record<string, string> = {
      'seed.digital@yulon-group.com': '數位發展處 種子團隊',
      'seed.infosec@yulon-group.com': '資訊暨資安處 種子團隊',
      'seed.hr@yulon-group.com': '人資處 種子團隊',
      'seed.cs@car-plus.com.tw': '張專員',
      'seed.ops@yulon-energy.com.tw': '吳工程師',
      'seed.risk@tac.com.tw': '王襄理',
      'reviewer.cs@car-plus.com.tw': '林經理',
      'member.cs@car-plus.com.tw': '黃專員',
      'admin@yulon-group.com': '陳總監',
      'seed@yulon-group.com': businessUnit ? `${businessUnit} 種子團隊` : '集團 AI 種子團隊',
    };
    return knownMap[email] || email.split('@')[0];
  }

  router.get('/ai-hub/marketplace/favorites', async (c) => {
    const authUser = await resolveAuthUser(c);
    const userKey = authUser?.email?.toLowerCase() || '__default__';
    const db = getDb();
    try {
      ensureFavoritesTable(db);
      const row = db.prepare('SELECT app_ids FROM ai_user_favorites WHERE user_key = ?').get(userKey) as
        | { app_ids?: string }
        | undefined;
      let ids: string[] = [];
      if (row?.app_ids) {
        try {
          const parsed = JSON.parse(row.app_ids);
          if (Array.isArray(parsed)) ids = parsed.map(String).slice(0, 6);
        } catch {
          ids = [];
        }
      }
      return c.json({ data: ids, userKey: authUser ? authUser.email : null });
    } finally {
      db.close();
    }
  });

  router.put('/ai-hub/marketplace/favorites', async (c) => {
    const authUser = await resolveAuthUser(c);
    const userKey = authUser?.email?.toLowerCase() || '__default__';
    const body = await c.req.json().catch(() => ({}));
    const rawIds = Array.isArray(body.app_ids) ? body.app_ids : [];
    const cleaned = Array.from(new Set(rawIds.map((x: any) => String(x || '').trim()).filter(Boolean))).slice(0, 6);
    const now = new Date().toISOString();
    const db = getDb();
    try {
      ensureFavoritesTable(db);
      db.prepare('INSERT OR REPLACE INTO ai_user_favorites (user_key, app_ids, updated_at) VALUES (?, ?, ?)').run(
        userKey,
        JSON.stringify(cleaned),
        now,
      );
      return c.json({ success: true, data: cleaned });
    } finally {
      db.close();
    }
  });

  function ensureKpiPrefsTable(db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_user_kpi_prefs (
        user_key TEXT PRIMARY KEY,
        kpi_ids TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
  }

  function classifyPortalGroup(bu: string): string {
    if (bu === '數位發展處' || bu === '資訊暨資安處' || bu === '人資處') return bu;
    if (bu === '裕隆集團總部') return '公用';
    return '跨事業體';
  }

  function resolveIconTone(id: string, group: string): { iconKey: string; colorTone: string } {
    if (id.includes('knowledge')) return { iconKey: 'book', colorTone: 'indigo' };
    if (id.includes('gateway')) return { iconKey: 'server', colorTone: 'slate' };
    if (id.includes('asset-hub')) return { iconKey: 'layers', colorTone: 'blue' };
    if (group === '數位發展處') return { iconKey: 'sparkles', colorTone: 'sky' };
    if (group === '資訊暨資安處') return { iconKey: 'shield', colorTone: 'rose' };
    if (group === '人資處') return { iconKey: 'users', colorTone: 'emerald' };
    if (group === '跨事業體') return { iconKey: 'building', colorTone: 'amber' };
    return { iconKey: 'bot', colorTone: 'blue' };
  }

  router.get('/ai-hub/portal-data', async (c) => {
    const authUser = await resolveAuthUser(c);
    const kbCount = await getOfficialKnowledgeDocCount(authUser?.id);
    const db = getDb();
    try {
      ensureArtifactsTable(db);
      ensureFavoritesTable(db);
      ensureKpiPrefsTable(db);

      const allPublishedArtifacts = db
        .prepare("SELECT id, title, description, business_unit, model, owner_email, visibility, updated_at FROM ai_web_artifacts WHERE status = 'published' AND (visibility IS NULL OR visibility != 'private') ORDER BY updated_at DESC")
        .all() as any[];
      const publishedArtifacts = allPublishedArtifacts.filter((a) => {
        if (a.visibility === 'bu') {
          return Boolean(authUser && (authUser.role === 'group-admin' || authUser.bu === a.business_unit));
        }
        return true;
      });
      const privateArtifacts = authUser
        ? (db
            .prepare("SELECT id, title, description, business_unit, model, owner_email, updated_at FROM ai_web_artifacts WHERE visibility = 'private' AND owner_email = ? ORDER BY updated_at DESC")
            .all(authUser.email) as any[])
        : [];
      const pendingReviewCount = (
        db.prepare("SELECT count(*) as c FROM ai_web_artifacts WHERE status = 'pending_review'").get() as { c: number }
      ).c;
      const expiringSoonCount = (
        db
          .prepare(
            "SELECT count(*) as c FROM ai_web_artifacts WHERE status = 'published' AND (visibility IS NULL OR visibility = 'public') AND expires_at IS NOT NULL AND expires_at != '' AND expires_at <= ?",
          )
          .get(addDaysIso(14)) as { c: number }
      ).c;

      const promptCount = listOfficialPrompts(db).length;
      let agSkillCount = 0;
      let agModelCount = 0;
      try {
        agSkillCount = (db.prepare('SELECT count(*) as c FROM ag_skills').get() as { c: number }).c;
        agModelCount = (db.prepare('SELECT count(*) as c FROM ag_model_services').get() as { c: number }).c;
      } catch {
        // ignore if ag_* tables not initialized
      }
      const skillCount = agSkillCount + (db.prepare('SELECT count(*) as c FROM ai_skills').get() as { c: number }).c;
      const modelCount = agModelCount + (db.prepare('SELECT count(*) as c FROM ai_models').get() as { c: number }).c;

      const userKey = authUser?.email?.toLowerCase() || '__default__';
      const favRow = db.prepare('SELECT app_ids FROM ai_user_favorites WHERE user_key = ?').get(userKey) as
        | { app_ids?: string }
        | undefined;
      let favorites: string[] = [];
      if (favRow?.app_ids) {
        try {
          const parsed = JSON.parse(favRow.app_ids);
          if (Array.isArray(parsed)) favorites = parsed.map(String).slice(0, 6);
        } catch {
          favorites = [];
        }
      }

      const defaultKpiIds = [
        'kpi-published-apps',
        'kpi-pending-review',
        'kpi-expiring-soon',
        'kpi-kb-docs',
        'kpi-hq-digital',
        'kpi-hq-infosec',
      ];
      const kpiRow = db.prepare('SELECT kpi_ids FROM ai_user_kpi_prefs WHERE user_key = ?').get(userKey) as
        | { kpi_ids?: string }
        | undefined;
      let kpiIds: string[] = defaultKpiIds;
      if (kpiRow?.kpi_ids) {
        try {
          const parsed = JSON.parse(kpiRow.kpi_ids);
          if (Array.isArray(parsed) && parsed.length > 0) kpiIds = parsed.map(String).slice(0, 6);
        } catch {
          kpiIds = defaultKpiIds;
        }
      }

      const apps = [
        ...publishedArtifacts.map((a) => {
          const bu = a.business_unit || '裕隆集團總部';
          const group = classifyPortalGroup(bu);
          const { iconKey, colorTone } = resolveIconTone(a.id, group);
          return {
            id: a.id,
            title: a.title,
            bu,
            group,
            visibility: a.visibility === 'bu' ? 'bu' : 'group',
            author: resolveAuthorDisplay(db, a.owner_email, bu),
            desc: a.description || '部門共用互動工具。',
            url: `/tools/${encodeURIComponent(a.id)}`,
            external: false,
            iconKey,
            colorTone,
          };
        }),
        {
          id: 'ai-studio-builder',
          title: 'AI 工具建置中心',
          bu: '裕隆集團總部',
          group: '公用',
          author: '集團 AI 治理團隊',
          desc: '以自然語言描述需求並建置部門工具，支援個人私有與單位分享。',
          url: '/ai-studio',
          external: false,
          iconKey: 'sparkles',
          colorTone: 'red',
        },
        {
          id: 'group-ai-knowledge-rag',
          title: '集團知識庫中心',
          bu: '裕隆集團總部',
          group: '公用',
          author: '集團 AI 治理團隊',
          desc: '檢索各單位規章與作業手冊，提供附來源依據之問答。',
          url: '/ai-knowledge',
          external: false,
          iconKey: 'book',
          colorTone: 'slate',
        },
      ];

      const privateApps = privateArtifacts.map((a) => {
        const bu = a.business_unit || '裕隆集團總部';
        return {
          id: a.id,
          title: a.title,
          bu,
          group: '我的私有',
          visibility: 'private',
          author: resolveAuthorDisplay(db, a.owner_email, bu),
          desc: a.description || '個人專用工具，僅建立者本人可開啟。',
          url: `/tools/${encodeURIComponent(a.id)}`,
          external: false,
          iconKey: 'lock',
          colorTone: 'slate',
        };
      });

      const nowTime = new Date().toLocaleTimeString('zh-TW', { hour12: false });
      const nowStamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
      const digitalCount = apps.filter((a) => a.group === '數位發展處').length;
      const infosecCount = apps.filter((a) => a.group === '資訊暨資安處').length;
      const hrCount = apps.filter((a) => a.group === '人資處').length;
      const crossCount = apps.filter((a) => a.group === '跨事業體').length;

      const kpis = [
        {
          id: 'kpi-published-apps',
          title: '已發佈共享應用',
          value: String(apps.length),
          unit: '項',
          delta: '',
          tone: 'slate',
          subtitle: '目前權限內可開啟工具',
          updatedAt: nowStamp,
        },
        {
          id: 'kpi-pending-review',
          title: '待審核工具案件',
          value: String(pendingReviewCount),
          unit: '件',
          delta: '',
          tone: pendingReviewCount > 0 ? 'amber' : 'slate',
          subtitle: '等待主管核准之公開申請',
          updatedAt: nowStamp,
        },
        {
          id: 'kpi-expiring-soon',
          title: '近期到期覆核',
          value: String(expiringSoonCount),
          unit: '件',
          delta: '',
          tone: expiringSoonCount > 0 ? 'rose' : 'slate',
          subtitle: '14 天內須完成週期覆核',
          updatedAt: nowStamp,
        },
        {
          id: 'kpi-kb-docs',
          title: '知識庫文件',
          value: String(kbCount),
          unit: '份',
          delta: '',
          tone: 'slate',
          subtitle: '集團知識庫中心可用文件',
          updatedAt: nowStamp,
        },
        {
          id: 'kpi-hq-digital',
          title: '數位發展處工具',
          value: String(digitalCount),
          unit: '項',
          delta: '',
          tone: 'slate',
          subtitle: '提案評估與流程自動化',
          updatedAt: nowStamp,
        },
        {
          id: 'kpi-hq-infosec',
          title: '資訊暨資安處工具',
          value: String(infosecCount),
          unit: '項',
          delta: '',
          tone: 'slate',
          subtitle: '架構審查與風險分級',
          updatedAt: nowStamp,
        },
        {
          id: 'kpi-hq-hr',
          title: '人資處工具',
          value: String(hrCount),
          unit: '項',
          delta: '',
          tone: 'slate',
          subtitle: '招募與人才管理支援',
          updatedAt: nowStamp,
        },
        {
          id: 'kpi-cross-bu',
          title: '跨事業體應用',
          value: String(crossCount),
          unit: '項',
          delta: '',
          tone: 'slate',
          subtitle: '各事業體共享工具',
          updatedAt: nowStamp,
        },
        {
          id: 'kpi-prompts',
          title: '標準技能與指令',
          value: String(promptCount),
          unit: '則',
          delta: '',
          tone: 'slate',
          subtitle: '可匯入之標準化範本',
          updatedAt: nowStamp,
        },
        {
          id: 'kpi-skills',
          title: '企業技能庫',
          value: String(skillCount),
          unit: '項',
          delta: '',
          tone: 'slate',
          subtitle: '已註冊能力模組',
          updatedAt: nowStamp,
        },
        {
          id: 'kpi-private-tools',
          title: '個人私有工具',
          value: String(privateApps.length),
          unit: '項',
          delta: '',
          tone: 'slate',
          subtitle: '僅建立者本人可見',
          updatedAt: nowStamp,
        },
        {
          id: 'kpi-models',
          title: '可用模型服務',
          value: String(modelCount),
          unit: '個',
          delta: '',
          tone: 'slate',
          subtitle: '已啟用之推論端點',
          updatedAt: nowStamp,
        },
      ];

      const validAppIds = new Set([...apps.map((a) => a.id), ...privateApps.map((a) => a.id)]);
      const cleanFavorites = favorites.filter((id) => validAppIds.has(id));

      return c.json({
        apps,
        privateApps,
        kpis,
        favorites: cleanFavorites,
        kpiIds,
        defaultKpiIds,
        fetchedAt: nowTime,
        user: authUser,
      });
    } finally {
      db.close();
    }
  });

  router.put('/ai-hub/portal/kpi-prefs', async (c) => {
    const authUser = await resolveAuthUser(c);
    const userKey = authUser?.email?.toLowerCase() || '__default__';
    const body = await c.req.json().catch(() => ({}));
    const rawIds = Array.isArray(body.kpi_ids) ? body.kpi_ids : [];
    const cleaned = Array.from(new Set(rawIds.map((x: any) => String(x || '').trim()).filter(Boolean))).slice(0, 6);
    const now = new Date().toISOString();
    const db = getDb();
    try {
      ensureKpiPrefsTable(db);
      db.prepare('INSERT OR REPLACE INTO ai_user_kpi_prefs (user_key, kpi_ids, updated_at) VALUES (?, ?, ?)').run(
        userKey,
        JSON.stringify(cleaned),
        now,
      );
      return c.json({ success: true, data: cleaned });
    } finally {
      db.close();
    }
  });

  router.get('/ai-hub/marketplace/render', async (c) => {
    const authUser = await resolveAuthUser(c);
    const db = getDb();
    let publishedArtifacts: any[] = [];
    let privateArtifacts: any[] = [];
    let savedFavorites: string[] = [];
    let authorMap: Record<string, string> = {};
    let promptCount = 0;
    let skillCount = 0;
    let kbCount = 0;
    let pendingReviewCount = 0;
    let expiringSoonCount = 0;
    try {
      ensureArtifactsTable(db);
      ensureFavoritesTable(db);
      publishedArtifacts = db
        .prepare("SELECT id, title, description, business_unit, model, owner_email, daily_quota, daily_calls, expires_at FROM ai_web_artifacts WHERE status = 'published' AND (visibility IS NULL OR visibility = 'public') ORDER BY updated_at DESC")
        .all();
      pendingReviewCount = (
        db.prepare("SELECT count(*) as c FROM ai_web_artifacts WHERE status = 'pending_review'").get() as { c: number }
      ).c;
      expiringSoonCount = (
        db
          .prepare(
            "SELECT count(*) as c FROM ai_web_artifacts WHERE status = 'published' AND (visibility IS NULL OR visibility = 'public') AND expires_at IS NOT NULL AND expires_at != '' AND expires_at <= ?",
          )
          .get(addDaysIso(14)) as { c: number }
      ).c;
      if (authUser) {
        privateArtifacts = db
          .prepare("SELECT id, title, description, business_unit, model, owner_email FROM ai_web_artifacts WHERE visibility = 'private' AND owner_email = ? ORDER BY updated_at DESC")
          .all(authUser.email);
      }
      for (const a of [...publishedArtifacts, ...privateArtifacts]) {
        authorMap[a.id] = resolveAuthorDisplay(db, a.owner_email, a.business_unit);
      }
      const favKey = authUser?.email?.toLowerCase() || '__default__';
      const favRow = db.prepare('SELECT app_ids FROM ai_user_favorites WHERE user_key = ?').get(favKey) as
        | { app_ids?: string }
        | undefined;
      if (favRow?.app_ids) {
        try {
          const parsed = JSON.parse(favRow.app_ids);
          if (Array.isArray(parsed)) savedFavorites = parsed.map(String).slice(0, 6);
        } catch {
          savedFavorites = [];
        }
      }
      promptCount = listOfficialPrompts(db).length;
      skillCount = (db.prepare('SELECT count(*) as c FROM ai_skills').get() as { c: number }).c;
      kbCount = await getOfficialKnowledgeDocCount(authUser?.id);
    } finally {
      db.close();
    }

    let nb2WorkOrders = 0;
    let nb2Configs: any[] = [];
    try {
      const [ordRes, cfgRes] = await Promise.all([
        nb2Request('/yulon_ai_work_orders:list?pageSize=50'),
        nb2Request('/yulon_bu_config:list?paginate=false'),
      ]);
      nb2WorkOrders = (ordRes.json?.data || []).length;
      nb2Configs = cfgRes.json?.data || [];
    } catch {
      // keep fallback
    }

    const apps = [
      ...publishedArtifacts.map((a) => ({
        id: a.id,
        title: a.title,
        bu: a.business_unit || '裕隆集團總部',
        author: authorMap[a.id] || '集團 AI 種子團隊',
        desc: a.description || '已通過審核發佈之部門專屬 AI 互動工具。',
        url: `http://localhost:13000/main/api/ai-hub/artifacts/${encodeURIComponent(a.id)}/render`,
      })),
      {
        id: 'group-ai-knowledge-rag',
        title: '集團知識庫中心',
        bu: '裕隆集團總部',
        author: '集團 AI 治理團隊',
        desc: '集中檢索各事業體標準規範與作業手冊，提供附來源依據之精準問答。',
        url: 'http://localhost:13000/main/ai-knowledge',
      },
      {
        id: 'mcp-copilot-gateway',
        title: '企業 AI 整合閘道',
        bu: '裕隆集團總部',
        author: '集團 AI 治理團隊',
        desc: '整合 M365 Copilot 與 Google Gemini Enterprise，依員工權限安全派發跨部門工單。',
        url: 'http://localhost:13000/main/ai-gateway',
      },
      {
        id: 'group-ai-asset-hub',
        title: '集團 AI 資產全景',
        bu: '裕隆集團總部',
        author: '集團 AI 治理團隊',
        desc: '跨事業體檢索標準提示詞、共用技能、知識庫與合規審查進度。',
        url: 'http://localhost:13000/main/ai-hub',
      },
    ];

    const configSummaryText = nb2Configs
      .map((x) => `${x.bu_name}：部門 ${x.dept_code}、審批門檻 ${x.approval_threshold}、通知 ${x.notify_email}`)
      .join('\\n');

    const advisorSystemPrompt =
      '你是裕隆集團 AI 應用市集的專屬助理「裕隆 AI 資產顧問」，請全程以簡潔專業的繁體中文回答，禁止使用任何 Emoji。\\n' +
      `目前市集已發佈 ${apps.length} 個可用 AI 應用（含 ${apps.map((a) => a.title).join('、')}）。\\n` +
      `目前各事業體參數規範如下：\\n${configSummaryText || '格上租車門檻 30000、裕電俥電門檻 50000、裕融企業門檻 100000'}`;

    const totalAssets = promptCount + skillCount + kbCount;

    const html = `<!DOCTYPE html>
<html lang="zh-TW">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>裕隆集團 AI 應用市集</title>
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-slate-50 text-slate-800 px-5 py-6" spellcheck="false" style="font-family: 'Microsoft JhengHei', 'Noto Sans TC', sans-serif;">
  <div class="max-w-7xl mx-auto space-y-6">
    <!-- Clean Executive Header (Single Brand Red Primary Action) -->
    <div class="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-4">
      <div>
        <h1 class="text-xl font-bold text-slate-900 tracking-tight">裕隆集團總管理處 AI Hub</h1>
        <p class="text-xs text-slate-500 mt-1">聚焦數位發展處、資訊暨資安處、人資處與跨事業體共享應用，統一治理並即開即用。</p>
      </div>
      <a href="http://localhost:13000/main/ai-studio" target="_blank" rel="noreferrer" class="bg-[#D5001C] hover:bg-[#B00017] text-white text-xs font-semibold px-4 py-2 rounded-lg transition-colors">
        + 建立 AI 工具
      </a>
    </div>

    <!-- Live Governance KPI Strip -->
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-4">
      <div class="bg-white rounded-xl px-4 py-3.5 border border-slate-200/80">
        <div class="text-[11px] text-slate-500">已發佈共享應用</div>
        <div class="text-2xl font-bold font-mono text-slate-900 mt-1">${apps.length}</div>
      </div>
      <div class="bg-white rounded-xl px-4 py-3.5 border border-slate-200/80">
        <div class="text-[11px] text-slate-500">待審核工具案件</div>
        <div class="text-2xl font-bold font-mono text-slate-900 mt-1">${pendingReviewCount}</div>
      </div>
      <div class="bg-white rounded-xl px-4 py-3.5 border border-slate-200/80">
        <div class="text-[11px] text-slate-500">14 天內到期覆核</div>
        <div class="text-2xl font-bold font-mono text-slate-900 mt-1">${expiringSoonCount}</div>
      </div>
      <div class="bg-white rounded-xl px-4 py-3.5 border border-slate-200/80">
        <div class="text-[11px] text-slate-500">已掛載知識文件</div>
        <div class="text-2xl font-bold font-mono text-slate-900 mt-1">${kbCount}</div>
      </div>
    </div>

    <!-- Personal Favorites 6-Slot Shortcut Strip -->
    <section class="bg-white border border-slate-200/80 rounded-xl p-4 space-y-3">
      <div class="flex items-center justify-between">
        <div>
          <h2 class="text-xs font-bold text-slate-900">我的最愛</h2>
          <p class="text-[11px] text-slate-500">釘選最多 6 個常用工具，開啟首頁即可直達。</p>
        </div>
        <button id="edit-fav-btn" type="button" class="text-xs text-slate-600 hover:text-slate-900 border border-slate-200 hover:bg-slate-50 px-3 py-1 rounded-md transition-colors">
          編輯捷徑
        </button>
      </div>
      <div id="favorites-grid" class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2.5"></div>
    </section>

    <!-- Main Split: Left 8 Cols App Cards + Right 4 Cols AI Advisor -->
    <div class="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <div class="lg:col-span-8 space-y-4">
        <!-- Clean 4-Tab Scope + Unit Dropdown + Search + View Toggle -->
        <div class="space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-1.5" id="bu-filters">
              <button data-bu="all" class="bu-btn bg-slate-900 text-white text-xs px-3 py-1.5 rounded-md font-medium">全部</button>
              <button data-bu="__hq__" class="bu-btn bg-white text-slate-600 hover:bg-slate-100 text-xs px-3 py-1.5 rounded-md">總管理處</button>
              <button data-bu="__cross__" class="bu-btn bg-white text-slate-600 hover:bg-slate-100 text-xs px-3 py-1.5 rounded-md">跨事業體</button>
              <button data-bu="__private__" class="bu-btn bg-white text-slate-600 hover:bg-slate-100 text-xs px-3 py-1.5 rounded-md">我的私有（${privateArtifacts.length}）</button>
              <select id="bu-select" class="text-xs border border-slate-200 bg-white text-slate-700 rounded-md px-2.5 py-1.5 focus:outline-none focus:border-slate-400">
                <option value="">依單位篩選...</option>
                <option value="數位發展處">數位發展處</option>
                <option value="資訊暨資安處">資訊暨資安處</option>
                <option value="人資處">人資處</option>
                <option value="裕隆集團總部">集團共用</option>
                <option value="格上租車">格上租車</option>
                <option value="裕電俥電">裕電俥電</option>
                <option value="裕融企業">裕融企業</option>
                <option value="裕日車">裕日車</option>
              </select>
            </div>
            <div class="flex items-center gap-2">
              <input id="search-input" type="text" placeholder="搜尋應用或作者..." class="text-xs border border-slate-200 bg-white rounded-md px-3 py-1.5 w-40 focus:outline-none focus:border-slate-400" />
              <div class="inline-flex rounded-md border border-slate-200 bg-white p-0.5 text-[11px]" role="group" aria-label="檢視切換">
                <button id="view-card-btn" type="button" class="px-2.5 py-1 rounded bg-slate-900 text-white font-medium">卡片</button>
                <button id="view-list-btn" type="button" class="px-2.5 py-1 rounded text-slate-600 hover:text-slate-900">列表</button>
              </div>
            </div>
          </div>
          <div id="dept-banner" class="hidden text-xs text-slate-600 bg-slate-100/80 rounded-lg px-3.5 py-2"></div>
        </div>

        <div id="cards-grid" class="grid grid-cols-1 md:grid-cols-2 gap-4"></div>
      </div>

      <!-- Right 4 Cols: Clean AI Advisor -->
      <div class="lg:col-span-4 bg-white border border-slate-200/80 rounded-xl overflow-hidden flex flex-col h-[520px]">
        <div class="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
          <div class="text-xs font-bold text-slate-900">總管理處 AI 助理</div>
          <span class="text-[11px] text-emerald-700 flex items-center gap-1"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block"></span>線上服務</span>
        </div>

        <div id="chat-log" class="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50/50 text-xs">
          <div class="text-slate-700 leading-relaxed">
            你可以直接詢問目前市集有哪些工具、比較各單位審批門檻，或請我協助草擬部門指令。
          </div>
          <div class="space-y-1.5 pt-1">
            <button type="button" class="quick-q w-full text-left text-[11px] bg-white hover:bg-slate-100 border border-slate-200/80 rounded-lg px-3 py-2 text-slate-700">盤點數位發展處、資訊暨資安處、人資處現有共享工具</button>
            <button type="button" class="quick-q w-full text-left text-[11px] bg-white hover:bg-slate-100 border border-slate-200/80 rounded-lg px-3 py-2 text-slate-700">比較各事業體工單審批門檻與權限規範</button>
            <button type="button" class="quick-q w-full text-left text-[11px] bg-white hover:bg-slate-100 border border-slate-200/80 rounded-lg px-3 py-2 text-slate-700">協助草擬一份人資面談評核表提示詞</button>
          </div>
        </div>

        <div class="p-3 bg-white border-t border-slate-100 flex gap-2">
          <input id="chat-input" type="text" placeholder="輸入問題..." class="flex-1 text-xs border border-slate-200 rounded-lg px-3 py-2 focus:outline-none focus:border-slate-400" />
          <button id="chat-send" type="button" class="bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium px-3.5 py-2 rounded-lg shrink-0">送出</button>
        </div>
      </div>
    </div>
  </div>

  <!-- Favorites Picker Modal -->
  <div id="fav-modal" class="hidden fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
    <div class="bg-white rounded-xl border border-slate-200 shadow-lg w-full max-w-lg overflow-hidden">
      <div class="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
        <div>
          <h3 class="text-sm font-bold text-slate-900">編輯我的最愛</h3>
          <p class="text-[11px] text-slate-500 mt-0.5">從清單勾選最多 6 個常用應用作為首頁捷徑。</p>
        </div>
        <span id="fav-count-label" class="text-xs font-mono text-slate-600">0 / 6</span>
      </div>
      <div id="fav-picker-list" class="p-4 max-h-80 overflow-y-auto space-y-2"></div>
      <div class="px-5 py-3 border-t border-slate-100 flex items-center justify-end gap-2 bg-slate-50/70">
        <button id="fav-cancel-btn" type="button" class="text-xs text-slate-600 hover:text-slate-900 px-3 py-1.5 rounded-md border border-slate-200 bg-white">取消</button>
        <button id="fav-save-btn" type="button" class="text-xs text-white font-medium px-4 py-1.5 rounded-md bg-slate-900 hover:bg-slate-800">儲存捷徑</button>
      </div>
    </div>
  </div>

  <script>
    const APPS = ${JSON.stringify(apps)};
    const PRIVATE_APPS = ${JSON.stringify(
      privateArtifacts.map((a) => ({
        id: a.id,
        title: a.title,
        bu: `${a.business_unit || '個人'}・個人私有`,
        author: authorMap[a.id] || '本人',
        desc: a.description || '個人專用 AI 工具，免審核即可直接使用。',
        url: `http://localhost:13000/main/api/ai-hub/artifacts/${encodeURIComponent(a.id)}/render`,
      })),
    )};
    const ALL_SELECTABLE = [...APPS, ...PRIVATE_APPS];
    const SERVER_FAVORITES = ${JSON.stringify(savedFavorites)};
    const IS_LOGGED_IN = ${JSON.stringify(Boolean(authUser))};
    const ADVISOR_PROMPT = ${JSON.stringify(advisorSystemPrompt)};
    const FAV_STORAGE_KEY = 'yulon_ai_hub_favorites_v1';
    const VIEW_STORAGE_KEY = 'yulon_ai_hub_view_v1';

    let currentBu = 'all';
    let viewMode = (function() {
      try { return localStorage.getItem(VIEW_STORAGE_KEY) === 'list' ? 'list' : 'card'; } catch { return 'card'; }
    })();
    let favoriteIds = (function() {
      if (Array.isArray(SERVER_FAVORITES) && SERVER_FAVORITES.length > 0) return SERVER_FAVORITES.slice(0, 6);
      try {
        const local = JSON.parse(localStorage.getItem(FAV_STORAGE_KEY) || '[]');
        if (Array.isArray(local)) return local.slice(0, 6);
      } catch {}
      return [];
    })();
    let draftFavIds = [];

    function escHtml(s) {
      return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function renderFavorites() {
      const container = document.getElementById('favorites-grid');
      const byId = new Map(ALL_SELECTABLE.map(a => [a.id, a]));
      const validIds = favoriteIds.filter(id => byId.has(id)).slice(0, 6);
      const slots = [];
      for (let i = 0; i < 6; i++) {
        const id = validIds[i];
        if (id) {
          const app = byId.get(id);
          slots.push(\`
            <a href="\${app.url}" target="_blank" rel="noreferrer" class="group bg-slate-50/70 hover:bg-slate-100 border border-slate-200/80 rounded-lg px-3 py-2.5 flex flex-col justify-between min-h-[64px] transition-colors">
              <div class="text-xs font-semibold text-slate-900 truncate group-hover:text-[#D5001C]">\${escHtml(app.title)}</div>
              <div class="text-[10px] text-slate-500 truncate mt-1">\${escHtml(app.bu)}</div>
            </a>
          \`);
        } else {
          slots.push(\`
            <button type="button" onclick="openFavModal()" class="border border-dashed border-slate-200 hover:border-slate-400 rounded-lg px-3 py-2.5 text-[11px] text-slate-400 hover:text-slate-600 flex items-center justify-center min-h-[64px] transition-colors">
              + 加入應用
            </button>
          \`);
        }
      }
      container.innerHTML = slots.join('');
    }

    function renderFavPicker() {
      document.getElementById('fav-count-label').textContent = draftFavIds.length + ' / 6';
      const listEl = document.getElementById('fav-picker-list');
      listEl.innerHTML = ALL_SELECTABLE.map(app => {
        const checked = draftFavIds.includes(app.id);
        const disabled = !checked && draftFavIds.length >= 6;
        return \`
          <label class="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border cursor-pointer \${checked ? 'border-slate-900 bg-slate-50' : 'border-slate-200 hover:bg-slate-50/60'} \${disabled ? 'opacity-50 cursor-not-allowed' : ''}">
            <div class="flex items-center gap-2.5 min-w-0">
              <input type="checkbox" class="fav-checkbox accent-slate-900" value="\${escHtml(app.id)}" \${checked ? 'checked' : ''} \${disabled ? 'disabled' : ''} />
              <div class="min-w-0">
                <div class="text-xs font-semibold text-slate-900 truncate">\${escHtml(app.title)}</div>
                <div class="text-[11px] text-slate-500 truncate">\${escHtml(app.bu)} · 作者：\${escHtml(app.author)}</div>
              </div>
            </div>
          </label>
        \`;
      }).join('');
      listEl.querySelectorAll('.fav-checkbox').forEach(cb => {
        cb.addEventListener('change', () => {
          const val = cb.value;
          if (cb.checked) {
            if (draftFavIds.length < 6 && !draftFavIds.includes(val)) draftFavIds.push(val);
          } else {
            draftFavIds = draftFavIds.filter(x => x !== val);
          }
          renderFavPicker();
        });
      });
    }

    function openFavModal() {
      draftFavIds = [...favoriteIds];
      renderFavPicker();
      document.getElementById('fav-modal').classList.remove('hidden');
    }
    window.openFavModal = openFavModal;

    function closeFavModal() {
      document.getElementById('fav-modal').classList.add('hidden');
    }

    document.getElementById('edit-fav-btn').addEventListener('click', openFavModal);
    document.getElementById('fav-cancel-btn').addEventListener('click', closeFavModal);
    document.getElementById('fav-save-btn').addEventListener('click', async () => {
      favoriteIds = draftFavIds.slice(0, 6);
      try { localStorage.setItem(FAV_STORAGE_KEY, JSON.stringify(favoriteIds)); } catch {}
      renderFavorites();
      closeFavModal();
      try {
        await fetch('http://localhost:13000/main/api/ai-hub/marketplace/favorites', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ app_ids: favoriteIds }),
        });
      } catch {}
    });

    function updateViewButtons() {
      const cBtn = document.getElementById('view-card-btn');
      const lBtn = document.getElementById('view-list-btn');
      if (viewMode === 'card') {
        cBtn.className = 'px-2.5 py-1 rounded bg-slate-900 text-white font-medium';
        lBtn.className = 'px-2.5 py-1 rounded text-slate-600 hover:text-slate-900';
      } else {
        lBtn.className = 'px-2.5 py-1 rounded bg-slate-900 text-white font-medium';
        cBtn.className = 'px-2.5 py-1 rounded text-slate-600 hover:text-slate-900';
      }
    }

    function renderItems(items, actionLabel) {
      const grid = document.getElementById('cards-grid');
      if (viewMode === 'list') {
        grid.className = 'flex flex-col gap-2';
        grid.innerHTML = items.map(a => \`
          <div class="bg-white border border-slate-200/80 hover:border-slate-300 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 transition-colors">
            <div class="min-w-0 flex-1 space-y-0.5">
              <div class="flex flex-wrap items-center gap-2">
                <h2 class="text-sm font-bold text-slate-900">\${escHtml(a.title)}</h2>
                <span class="text-[11px] text-slate-500">\${escHtml(a.bu)}</span>
                <span class="text-[11px] text-slate-400">作者：\${escHtml(a.author)}</span>
              </div>
              <p class="text-xs text-slate-600 truncate">\${escHtml(a.desc)}</p>
            </div>
            <a href="\${a.url}" target="_blank" rel="noreferrer" class="bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium px-3.5 py-1.5 rounded-md shrink-0 transition-colors">
              \${actionLabel}
            </a>
          </div>
        \`).join('');
        return;
      }

      grid.className = 'grid grid-cols-1 md:grid-cols-2 gap-4';
      grid.innerHTML = items.map(a => \`
        <div class="bg-white border border-slate-200/80 hover:border-slate-300 rounded-xl p-4 flex flex-col justify-between transition-colors">
          <div class="space-y-2">
            <div class="text-[11px] text-slate-500">\${escHtml(a.bu)}</div>
            <h2 class="text-sm font-bold text-slate-900">\${escHtml(a.title)}</h2>
            <p class="text-xs text-slate-600 leading-relaxed">\${escHtml(a.desc)}</p>
          </div>
          <div class="pt-4 mt-3 border-t border-slate-100 flex items-center justify-between gap-2">
            <span class="text-[11px] text-slate-500">作者：\${escHtml(a.author)}</span>
            <a href="\${a.url}" target="_blank" rel="noreferrer" class="bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium px-3.5 py-1.5 rounded-md transition-colors">
              \${actionLabel}
            </a>
          </div>
        </div>
      \`).join('');
    }

    const HQ_BUS = ['數位發展處', '資訊暨資安處', '人資處'];
    const DEPT_SUMMARIES = {
      '__hq__': '總管理處試點專區：涵蓋數位發展處、資訊暨資安處與人資處日常工作流工具。',
      '數位發展處': '數位發展處 Hub：專注集團 AI 提案評估、專案價值驗證與跨事業體數位轉型工具建置。',
      '資訊暨資安處': '資訊暨資安處 Hub：專注系統架構審查、資安風險分級、個資合規檢核與維運自動化。',
      '人資處': '人資處 Hub：專注招募職缺優化、結構化面試評核、人才培訓與規章制度問答。',
    };

    function renderCards() {
      const q = (document.getElementById('search-input').value || '').trim().toLowerCase();
      const grid = document.getElementById('cards-grid');
      const bannerEl = document.getElementById('dept-banner');
      if (bannerEl) {
        if (DEPT_SUMMARIES[currentBu]) {
          bannerEl.textContent = DEPT_SUMMARIES[currentBu];
          bannerEl.classList.remove('hidden');
        } else {
          bannerEl.classList.add('hidden');
        }
      }
      if (currentBu === '__private__') {
        if (!IS_LOGGED_IN) {
          grid.className = 'grid grid-cols-1 md:grid-cols-2 gap-4';
          grid.innerHTML = '<div class="col-span-2 bg-white border border-slate-200 rounded-xl p-6 text-center space-y-2"><div class="text-xs font-semibold text-slate-800">登入企業帳號以檢視個人私有工具</div><div class="text-[11px] text-slate-500">個人私有工具僅建立者本人可見，不公開於集團市集。</div><a href="http://localhost:13000/main/ai-studio?embed=1" target="_blank" rel="noreferrer" class="inline-block mt-2 bg-slate-900 hover:bg-slate-800 text-white text-xs px-3.5 py-1.5 rounded-md">前往登入與建立</a></div>';
          return;
        }
        const filteredPriv = PRIVATE_APPS.filter(a => !q || a.title.toLowerCase().includes(q) || a.desc.toLowerCase().includes(q) || a.author.toLowerCase().includes(q));
        if (filteredPriv.length === 0) {
          grid.className = 'grid grid-cols-1 md:grid-cols-2 gap-4';
          grid.innerHTML = '<div class="col-span-2 text-xs text-slate-400 py-8 text-center">尚無個人私有工具，可點右上角「+ 建立 AI 工具」建立個人專用工具。</div>';
          return;
        }
        renderItems(filteredPriv, '開啟私有工具');
        return;
      }

      const filtered = APPS.filter(a => {
        const matchBu =
          currentBu === 'all'
            ? true
            : currentBu === '__hq__'
              ? HQ_BUS.includes(a.bu)
              : currentBu === '__cross__'
                ? !HQ_BUS.includes(a.bu)
                : a.bu === currentBu;
        const matchQ = !q || a.title.toLowerCase().includes(q) || a.desc.toLowerCase().includes(q) || a.bu.toLowerCase().includes(q) || a.author.toLowerCase().includes(q);
        return matchBu && matchQ;
      });

      if (filtered.length === 0) {
        grid.className = 'grid grid-cols-1 md:grid-cols-2 gap-4';
        grid.innerHTML = '<div class="col-span-2 text-xs text-slate-400 py-8 text-center">此事業體目前尚無對應應用</div>';
        return;
      }
      renderItems(filtered, '開啟工具');
    }

    document.getElementById('view-card-btn').addEventListener('click', () => {
      viewMode = 'card';
      try { localStorage.setItem(VIEW_STORAGE_KEY, 'card'); } catch {}
      updateViewButtons();
      renderCards();
    });
    document.getElementById('view-list-btn').addEventListener('click', () => {
      viewMode = 'list';
      try { localStorage.setItem(VIEW_STORAGE_KEY, 'list'); } catch {}
      updateViewButtons();
      renderCards();
    });

    const buSelectEl = document.getElementById('bu-select');
    document.querySelectorAll('.bu-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        currentBu = btn.getAttribute('data-bu') || 'all';
        if (buSelectEl) buSelectEl.value = '';
        document.querySelectorAll('.bu-btn').forEach(b => {
          b.className = 'bu-btn bg-white text-slate-600 hover:bg-slate-100 text-xs px-3 py-1.5 rounded-md';
        });
        btn.className = 'bu-btn bg-slate-900 text-white text-xs px-3 py-1.5 rounded-md font-medium';
        renderCards();
      });
    });
    if (buSelectEl) {
      buSelectEl.addEventListener('change', () => {
        const val = buSelectEl.value;
        currentBu = val || 'all';
        document.querySelectorAll('.bu-btn').forEach(b => {
          b.className = (!val && b.getAttribute('data-bu') === 'all')
            ? 'bu-btn bg-slate-900 text-white text-xs px-3 py-1.5 rounded-md font-medium'
            : 'bu-btn bg-white text-slate-600 hover:bg-slate-100 text-xs px-3 py-1.5 rounded-md';
        });
        renderCards();
      });
    }
    document.getElementById('search-input').addEventListener('input', renderCards);
    updateViewButtons();
    renderFavorites();
    renderCards();

    const chatLog = document.getElementById('chat-log');
    const chatInput = document.getElementById('chat-input');
    const chatSend = document.getElementById('chat-send');

    function appendMsg(text, isUser) {
      const div = document.createElement('div');
      div.className = isUser
        ? 'bg-slate-900 text-white rounded-lg p-2.5 ml-6 whitespace-pre-wrap leading-relaxed'
        : 'bg-white border border-slate-200 text-slate-800 rounded-lg p-2.5 mr-4 whitespace-pre-wrap leading-relaxed';
      div.textContent = text;
      chatLog.appendChild(div);
      chatLog.scrollTop = chatLog.scrollHeight;
      return div;
    }

    async function sendChat(text) {
      const q = (text || chatInput.value || '').trim();
      if (!q) return;
      chatInput.value = '';
      appendMsg(q, true);
      const pending = appendMsg('裕隆 AI 資產顧問思考中...', false);
      chatSend.disabled = true;

      try {
        const res = await fetch('http://localhost:13000/main/api/ai-hub/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: 'qwen3.8-27b',
            systemPrompt: ADVISOR_PROMPT,
            prompt: q
          })
        });
        const j = await res.json();
        pending.textContent = j.success && j.reply ? j.reply : (j.detail || j.error || '呼叫失敗');
      } catch (e) {
        pending.textContent = '連線異常：' + (e.message || e);
      } finally {
        chatSend.disabled = false;
      }
    }

    chatSend.addEventListener('click', () => sendChat());
    chatInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendChat(); });
    document.querySelectorAll('.quick-q').forEach(btn => {
      btn.addEventListener('click', () => sendChat(btn.textContent));
    });
  </script>
</body>
</html>`;

    c.header('X-Content-Type-Options', 'nosniff');
    return c.html(html);
  });

  // 12. Context-Aware AI Employee Quick-Trigger Bar (Mounted inside NocoBase 2 Business Table Pages)
  router.get('/ai-hub/ai-employee-bar', async (c) => {
    const empKey = c.req.query('employee') || 'yulon-advisor';
    const collection = c.req.query('collection') || 'yulon_bu_config';

    const PRESETS: Record<string, { name: string; role: string; system: string; quick: string[] }> = {
      'yulon-prompt-auditor': {
        name: '提示詞品管與合規顧問',
        role: '專責「1. 集團標準提示詞庫」品質與個資紅線檢核',
        system: '你是裕隆集團提示詞品管與合規顧問，全程使用繁體中文且不使用 Emoji。請依據提供的資料表紀錄，具體指出提示詞變數缺漏、幻覺風險或合規改善建議。',
        quick: [
          '審查目前所有提示詞的完整性與潛在幻覺風險',
          '列出調用次數最高的前 3 筆提示詞並提出優化建議',
          '檢查現有提示詞是否可能觸及個資或法遵紅線',
        ],
      },
      'yulon-roi-analyst': {
        name: '集團 AI 效益與評測分析師',
        role: '專責「4. AI 專案案例與 ROI」高階呈報摘要',
        system: '你是裕隆集團 AI 效益與評測分析師，全程使用繁體中文且不使用 Emoji。請依據提供的專案案例資料，輸出具備量化指標與商業價值的長官簡報摘要。',
        quick: [
          '彙整各事業體 AI 專案的 ROI 成果（適合向上呈報）',
          '找出推進進度最快與最具複製價值的 2 個標竿案例',
          '依現有案例整理下一季集團 AI 推廣優先順序建議',
        ],
      },
      'yulon-advisor': {
        name: '裕隆 AI 資產顧問',
        role: '專責「8. 子公司參數設定表」跨公司規則比對',
        system: '你是裕隆集團 AI 資產顧問，全程使用繁體中文且不使用 Emoji。請依據提供的子公司參數設定表，精準比對各公司審批門檻、通知窗口、部門代碼與專屬 Prompt 差異。',
        quick: [
          '以表格比對格上、裕電、裕融的審批門檻與通知對象',
          '檢查各公司專屬 AI Prompt 是否有語氣或紅線遺漏',
          '建議新加入事業體（如裕日車）的標準參數設定範本',
        ],
      },
      'yulon-ticket-analyst': {
        name: '工單摘要與回覆助理',
        role: '專責「9. AI 執行工單底座」異常盤點與回覆草擬',
        system: '你是裕隆集團工單摘要與回覆助理，全程使用繁體中文且不使用 Emoji。請依據提供的工單執行紀錄，摘要超標待審批工單、分析來源入口分布並起草正式對外回覆。',
        quick: [
          '盤點所有「需主管審批」的超標工單並列出通知對象',
          '依最新一筆工單內容，起草一份可直接寄給客戶的正式回覆',
          '統計目前各呼叫來源（Copilot / Gemini / MCP）的工單分布',
        ],
      },
    };

    const cfg = PRESETS[empKey] || PRESETS['yulon-advisor'];
    let rows: any[] = [];
    try {
      const r = await nb2Request(`/${encodeURIComponent(collection)}:list?pageSize=20&sort[]=-id`);
      rows = r.json?.data || [];
    } catch {
      rows = [];
    }

    const compactContext = JSON.stringify(rows).slice(0, 6000);
    const fullSystem = `${cfg.system}\n\n以下是目前 NocoBase 2 資料表「${collection}」的即時資料（共 ${rows.length} 筆）：\n${compactContext}`;

    const html = `<!DOCTYPE html>
<html lang="zh-TW">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-white text-slate-800 px-3 py-2" spellcheck="false" style="font-family: 'Microsoft JhengHei', 'Noto Sans TC', sans-serif;">
  <div class="space-y-2">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-2">
        <span class="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block"></span>
        <span class="text-xs font-bold text-slate-900">${cfg.name}</span>
        <span class="text-[11px] text-slate-400">已連動本表 ${rows.length} 筆資料</span>
      </div>
      <div class="flex flex-wrap gap-1.5">
        ${cfg.quick
          .map(
            (q) =>
              `<button type="button" class="quick-btn text-[11px] bg-slate-50 hover:bg-slate-100 text-slate-700 px-2.5 py-1 rounded-md transition-colors">${q}</button>`,
          )
          .join('')}
      </div>
    </div>

    <div class="flex gap-2">
      <input id="q-input" type="text" placeholder="請「${cfg.name}」依下方資料進行摘要、比對或草擬回覆..." class="flex-1 text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 focus:outline-none focus:bg-white focus:border-slate-400" />
      <button id="q-send" type="button" class="bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium px-3.5 py-1.5 rounded-lg shrink-0">分析</button>
    </div>

    <div id="ans-box" class="hidden bg-slate-50 border border-slate-200/80 rounded-lg p-2.5 text-xs text-slate-800 whitespace-pre-wrap leading-relaxed max-h-[140px] overflow-y-auto"></div>
  </div>

  <script>
    const SYS = ${JSON.stringify(fullSystem)};
    const input = document.getElementById('q-input');
    const sendBtn = document.getElementById('q-send');
    const ansBox = document.getElementById('ans-box');

    async function ask(text) {
      const q = (text || input.value || '').trim();
      if (!q) return;
      input.value = q;
      ansBox.classList.remove('hidden');
      ansBox.textContent = 'AI 員工正在讀取本表即時資料並進行推論，請稍候...';
      sendBtn.disabled = true;
      try {
        const r = await fetch('http://localhost:13000/main/api/ai-hub/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: 'qwen3.8-27b', systemPrompt: SYS, prompt: q })
        });
        const j = await r.json();
        ansBox.textContent = j.success && j.reply ? j.reply : (j.detail || j.error || '呼叫失敗');
      } catch (e) {
        ansBox.textContent = '連線異常：' + (e.message || e);
      } finally {
        sendBtn.disabled = false;
      }
    }

    sendBtn.addEventListener('click', () => ask());
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') ask(); });
    document.querySelectorAll('.quick-btn').forEach(b => b.addEventListener('click', () => ask(b.textContent)));
  </script>
</body>
</html>`;

    c.header('X-Content-Type-Options', 'nosniff');
    return c.html(html);
  });

  // =========================================================================
  // 13. Enterprise Knowledge Base & Document Chunking / Hybrid RAG Engine
  // =========================================================================
  function ensureKbTables(db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_kb_documents (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        business_unit TEXT NOT NULL DEFAULT '裕隆集團總部',
        category TEXT DEFAULT '部門 SOP',
        content TEXT NOT NULL,
        chunk_count INTEGER DEFAULT 0,
        owner_email TEXT DEFAULT 'admin@yulon-group.com',
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ai_kb_chunks (
        id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL,
        business_unit TEXT NOT NULL,
        doc_title TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        chunk_text TEXT NOT NULL
      );
    `);
  }

  function splitTextIntoChunks(text: string, maxLen = 260): string[] {
    const paragraphs = text
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
    const chunks: string[] = [];
    for (const p of paragraphs) {
      if (p.length <= maxLen) {
        chunks.push(p);
      } else {
        for (let i = 0; i < p.length; i += maxLen - 40) {
          chunks.push(p.slice(i, i + maxLen));
        }
      }
    }
    return chunks.length > 0 ? chunks : [text.trim().slice(0, maxLen)];
  }

  function scoreChunk(query: string, chunkText: string): number {
    const q = query.toLowerCase().trim();
    const t = chunkText.toLowerCase();
    if (!q) return 0;
    let score = 0;
    // Word / token matches
    const tokens = q.split(/[\s,，。、？！?!/()（）:：]+/).filter((w) => w.length >= 2);
    for (const tok of tokens) {
      if (t.includes(tok)) score += 3.0;
    }
    // CJK bigram overlap for Chinese semantic recall
    const cleanQ = q.replace(/[\s,，。、？！?!/()（）:：]/g, '');
    let bigramHits = 0;
    let totalBigrams = 0;
    for (let i = 0; i < cleanQ.length - 1; i++) {
      const bg = cleanQ.slice(i, i + 2);
      totalBigrams++;
      if (t.includes(bg)) bigramHits++;
    }
    if (totalBigrams > 0) {
      score += (bigramHits / totalBigrams) * 10.0;
    }
    return Number(Math.min(0.99, score / 10).toFixed(2));
  }

  router.get('/kb/documents', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;

    const officialDocs: Array<{
      id: string;
      title: string;
      business_unit: string;
      category: string;
      chunk_count: number;
      source: 'official';
    }> = [];

    try {
      const accessResolver = app.container.resolve(knowledgeAccessToken);
      const knowledge = app.container.resolve(knowledgeToken);
      const reader = { userId: user.id };
      const dir = await accessResolver.forReader(reader).directory();
      if (dir.length > 0) {
        const readable = await knowledge.readable(
          reader,
          dir.map((d) => ({ scope: d.scope, scopeId: d.scopeId })),
        );
        const outlines = await knowledge.outline(knowledge.connection(), readable);
        for (const sp of outlines) {
          const dirItem = dir.find((d) => d.scope === sp.space.scope && d.scopeId === sp.space.scopeId);
          const spaceTitle = dirItem?.title || '集團知識庫中心';
          for (const doc of sp.docs) {
            officialDocs.push({
              id: `official:${doc.id}`,
              title: doc.title,
              business_unit: spaceTitle,
              category: '集團知識庫',
              chunk_count: 1,
              source: 'official',
            });
          }
        }
      }
    } catch {
      // ignore if official knowledge service not ready
    }

    return c.json({
      data: officialDocs,
      scope: { role: user.role, bu: user.bu, canManage: user.role !== 'member' },
    });
  });

  router.post('/kb/upload', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    if (user.role === 'member') {
      return c.json({ error: '權限不足：一般同仁僅可查詢與問答，維護知識庫請洽所屬事業體 AI 種子窗口。' }, 403);
    }
    const body = await c.req.json().catch(() => ({}));
    const title = String(body.title || '').trim() || `未命名文件-${Date.now()}.md`;
    const content = String(body.content || '').trim();
    const category = String(body.category || '部門 SOP').trim();
    const businessUnit = user.role === 'group-admin' ? String(body.business_unit || '裕隆集團總部').trim() : user.bu;

    if (!content) return c.json({ error: '文件內容不可為空' }, 400);

    const sensitiveHits = scanSensitiveContent(content);
    if (sensitiveHits.length > 0) {
      return c.json(
        { error: `知識庫入庫攔截：偵測到「${sensitiveHits.join('、')}」，請先去識別化後再上傳。`, sensitiveHits },
        400,
      );
    }

    const id = `kb-${Date.now()}`;
    const now = new Date().toISOString();
    const chunks = splitTextIntoChunks(content, 260);
    const db = getDb();
    try {
      ensureKbTables(db);
      db.prepare(
        'INSERT INTO ai_kb_documents (id, title, business_unit, category, content, chunk_count, owner_email, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(id, title, businessUnit, category, content, chunks.length, user.email, now);
      chunks.forEach((ch, idx) => {
        db.prepare(
          'INSERT INTO ai_kb_chunks (id, doc_id, business_unit, doc_title, chunk_index, chunk_text) VALUES (?, ?, ?, ?, ?, ?)',
        ).run(`${id}-c${idx + 1}`, id, businessUnit, title, idx + 1, ch);
      });
      return c.json({ success: true, data: { id, title, business_unit: businessUnit, category, chunk_count: chunks.length } });
    } finally {
      db.close();
    }
  });

  // Upload PDF / DOCX / XLSX / TXT / MD / CSV and parse automatically
  router.post('/kb/upload-file', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    if (user.role === 'member') {
      return c.json({ error: '權限不足：一般同仁僅可查詢與問答，上傳知識文件請洽所屬事業體 AI 種子窗口。' }, 403);
    }

    const formData = await c.req.formData().catch(() => null);
    if (!formData) return c.json({ error: '無法讀取上傳表單資料' }, 400);
    const file = formData.get('file');
    if (!file || typeof file === 'string') {
      return c.json({ error: '請選取要上傳的檔案（支援 PDF、Word、Excel、Markdown、純文字）' }, 400);
    }

    const originalName = (file as File).name || `document-${Date.now()}`;
    const ext = path.extname(originalName).toLowerCase();
    const allowedExts = new Set(['.pdf', '.docx', '.xlsx', '.xlsm', '.txt', '.md', '.csv']);
    if (!allowedExts.has(ext)) {
      return c.json({ error: `不支援的檔案格式（${ext || '無副檔名'}），僅支援 PDF、DOCX、XLSX、TXT、MD、CSV。` }, 400);
    }

    const arrayBuf = await (file as File).arrayBuffer();
    if (arrayBuf.byteLength > 10 * 1024 * 1024) {
      return c.json({ error: '單一檔案上限為 10 MB，請拆分後再上傳。' }, 400);
    }

    const tmpPath = path.join(os.tmpdir(), `yulon-kb-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`);
    let extractedText = '';
    let pageCount = 1;
    try {
      fs.writeFileSync(tmpPath, Buffer.from(arrayBuf));
      const { stdout } = await execFileAsync('python', [parseDocScriptPath, tmpPath, ext], {
        timeout: 45000,
        maxBuffer: 20 * 1024 * 1024,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      });
      const parsed = JSON.parse(stdout.trim());
      if (!parsed.ok || !parsed.text) {
        return c.json({ error: parsed.error || '檔案解析失敗' }, 400);
      }
      extractedText = String(parsed.text).trim();
      pageCount = Number(parsed.pages || 1);
    } catch (err: any) {
      const msg = err?.stdout ? (() => { try { return JSON.parse(err.stdout).error; } catch { return ''; } })() : '';
      return c.json({ error: msg || `檔案解析失敗：${err?.message || err}` }, 400);
    } finally {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
    }

    const sensitiveHits = scanSensitiveContent(extractedText);
    if (sensitiveHits.length > 0) {
      return c.json(
        { error: `知識庫入庫攔截：檔案內偵測到「${sensitiveHits.join('、')}」，請先去識別化後再上傳。`, sensitiveHits },
        400,
      );
    }

    const title = String(formData.get('title') || '').trim() || originalName;
    const category = String(formData.get('category') || '部門 SOP').trim();
    const businessUnit =
      user.role === 'group-admin'
        ? String(formData.get('business_unit') || '裕隆集團總部').trim()
        : user.bu;

    const id = `kb-${Date.now()}`;
    const now = new Date().toISOString();
    const chunks = splitTextIntoChunks(extractedText, 260);
    const db = getDb();
    try {
      ensureKbTables(db);
      db.prepare(
        'INSERT INTO ai_kb_documents (id, title, business_unit, category, content, chunk_count, owner_email, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(id, title, businessUnit, category, extractedText, chunks.length, user.email, now);
      chunks.forEach((ch, idx) => {
        db.prepare(
          'INSERT INTO ai_kb_chunks (id, doc_id, business_unit, doc_title, chunk_index, chunk_text) VALUES (?, ?, ?, ?, ?, ?)',
        ).run(`${id}-c${idx + 1}`, id, businessUnit, title, idx + 1, ch);
      });
      return c.json({
        success: true,
        data: {
          id,
          title,
          business_unit: businessUnit,
          category,
          chunk_count: chunks.length,
          pages: pageCount,
          char_count: extractedText.length,
        },
      });
    } finally {
      db.close();
    }
  });

  router.delete('/kb/documents/:id', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    if (user.role === 'member') {
      return c.json({ error: '權限不足：一般同仁無權刪除知識庫文件。' }, 403);
    }
    const id = c.req.param('id');
    const db = getDb();
    try {
      ensureKbTables(db);
      const doc = db.prepare('SELECT business_unit FROM ai_kb_documents WHERE id = ?').get(id) as any;
      if (doc && user.role !== 'group-admin' && doc.business_unit !== user.bu) {
        return c.json({ error: `越權攔截：無法刪除 ${doc.business_unit} 之知識庫文件` }, 403);
      }
      db.prepare('DELETE FROM ai_kb_chunks WHERE doc_id = ?').run(id);
      db.prepare('DELETE FROM ai_kb_documents WHERE id = ?').run(id);
      return c.json({ success: true, id });
    } finally {
      db.close();
    }
  });

  router.post('/kb/search', async (c) => {
    const { user, unauthResp } = await requireAuth(c);
    if (!user) return unauthResp!;
    const body = await c.req.json().catch(() => ({}));
    const query = String(body.query || '').trim();
    const topK = Math.max(1, Math.min(8, Number(body.top_k || 3)));
    const askLlm = body.ask_llm !== false;

    if (!query) return c.json({ error: '請輸入檢索問題' }, 400);

    const db = getDb();
    let candidates: any[] = [];
    try {
      ensureKbTables(db);
      candidates =
        user.role === 'group-admin'
          ? db.prepare('SELECT * FROM ai_kb_chunks').all()
          : db.prepare("SELECT * FROM ai_kb_chunks WHERE business_unit = ? OR business_unit = '裕隆集團總部'").all(user.bu);
    } finally {
      db.close();
    }

    const scored = candidates
      .map((ch) => ({
        ...ch,
        score: scoreChunk(query, ch.chunk_text),
      }))
      .filter((ch) => ch.score > 0.05)
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);

    let answer = '';
    if (askLlm) {
      if (scored.length === 0) {
        answer = `在您目前權限範圍（${user.role === 'group-admin' ? '全集團' : user.bu}）的知識庫中，找不到與「${query}」相關的規範切片。`;
      } else {
        const contextText = scored
          .map((s) => `[來源: ${s.doc_title} #切片${s.chunk_index} | ${s.business_unit}]\n${s.chunk_text}`)
          .join('\n\n');
        try {
          const resp = await fetch('http://devAI.yulon-group.com:4000/v1/chat/completions', {
            method: 'POST',
            headers: getQwenHeaders(),
            body: JSON.stringify({
              model: 'qwen3.8-27b',
              messages: [
                {
                  role: 'system',
                  content:
                    '你是裕隆集團企業知識庫問答助理。請嚴格依據提供的知識切片以繁體中文回答，不可編造切片中沒有的規範，並在結論處標註引用來源（例如 [來源: 檔名 #切片X]）。禁止使用 Emoji。',
                },
                { role: 'user', content: `檢索命中切片：\n${contextText}\n\n使用者問題：${query}` },
              ],
              temperature: 0.2,
            }),
            signal: AbortSignal.timeout(20000),
          });
          if (resp.ok) {
            const j: any = await resp.json();
            answer = String(j?.choices?.[0]?.message?.content || '').trim();
          } else {
            answer = `（模型閘道 HTTP ${resp.status}，請先參考左側命中的原始知識切片）`;
          }
        } catch {
          answer = '（無法連通內網模型閘道，請參考左側命中的原始知識切片）';
        }
      }
    }

    return c.json({
      success: true,
      scope: { role: user.role, bu: user.bu },
      hits: scored,
      answer,
    });
  });

  return router;
});
