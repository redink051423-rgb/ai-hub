import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPath = path.resolve(__dirname, '../storage/database.sqlite');
const db = new DatabaseSync(dbPath);

console.log('Updating Qwen 3.8 endpoint in database:', dbPath);

db.prepare(`
  UPDATE ai_models
  SET endpoint_url = 'http://devAI.yulon-group.com:4000/v1/chat/completions',
      name = 'Yulon-Qwen-3.8-Cluster (qwen3.8-flash-medium)',
      model_family = 'Qwen 3.8 (27B / Flash / Coder)',
      provider = '裕隆集團 AI 算力中心',
      host_type = '內部私有伺服器 (NVIDIA H100)',
      context_window = '32k tokens',
      max_concurrency = 64,
      cost_per_1k_tokens = '免費 (集團內網補貼)',
      status = 'healthy (已連線)',
      auth_scope = '集團全員內網可用',
      updated_at = '2026-11-18'
  WHERE id = 'mdl-001'
`).run();

const row = db.prepare(`SELECT * FROM ai_models WHERE id = 'mdl-001'`).get();
console.log('Updated mdl-001 row:', row);

db.close();
