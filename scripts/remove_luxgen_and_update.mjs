import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPath = path.resolve(__dirname, '../storage/database.sqlite');
const db = new DatabaseSync(dbPath);

console.log('Opening database for LUXGEN removal:', dbPath);

// 1. Update ai_prompts: Replace pmt-005
db.prepare(`
  UPDATE ai_prompts
  SET name = '智慧充電站負載平衡與電網削峰填谷調度',
      category = '綠能智慧電網',
      business_unit = '裕電俥電 (YES Energy)',
      model_target = 'Qwen 3.8 / Gemini Flash',
      system_prompt = '你是全臺智慧充電網絡運維排程專家，依據台電離尖峰電價與即時站點充電負載進行能源最佳化分配。',
      template_body = '站點代號：{{station_id}}，當前掛載車輛數：{{active_chargers}}，當前電網用電契約上限：{{power_quota}}kW，台電電價時段：{{tariff_period}}。請產出最佳充電功率分配方案，避免超約罰款並確保車主於預定離場時間內完成充能。',
      variables = 'station_id, active_chargers, power_quota, tariff_period',
      status = 'published',
      rating = 4.9,
      usage_count = 11500,
      author = '裕電智慧能源研發組',
      updated_at = '2026-11-17'
  WHERE id = 'pmt-005'
`).run();

// 2. Update ai_skills: Update skl-003
db.prepare(`
  UPDATE ai_skills
  SET business_unit = '裕日車 (NISSAN / INFINITI)',
      description = '自動解析 NISSAN 與 INFINITI 原廠技師通報 PDF，萃取表格、電路針腳定義與料號對應表為乾淨 Markdown，以利注入 RAG 索引。',
      updated_at = '2026-11-17'
  WHERE id = 'skl-003'
`).run();

// 3. Update ai_knowledge_bases: Replace kb-002
db.prepare(`
  UPDATE ai_knowledge_bases
  SET name = 'NISSAN ARIYA 與 e-POWER 純電電驅系統維修指引',
      business_unit = '裕日車',
      domain = '電能動力架構',
      doc_count = 72,
      token_size = '22M Tokens',
      embedding_model = 'bge-large-zh-v1.5 (私有)',
      chunk_strategy = '模組元件圖解混合索引',
      endpoint_url = 'http://rag.internal.yulon/api/v1/kb/nissan-ev-tech',
      security_level = '受限授權技師',
      updated_at = '2026-11-17'
  WHERE id = 'kb-002'
`).run();

// 4. Update ai_use_cases: Replace uc-004
db.prepare(`
  UPDATE ai_use_cases
  SET title = '格上 Go Smart 共享車動態定價與調度演算法',
      business_unit = '格上租車 / 裕融企業',
      business_problem = '連假與通勤尖峰時段各租賃站點車輛供需失衡，人工調度成本高且容易錯失潛在訂單。',
      ai_solution = '透過歷史用車大數據預測各時段熱區供需，動態調整里程費率並自動規劃調度員調車路線。',
      tech_stack = 'Python Optimization Engine + XGBoost + 格上車聯網 API',
      stage = '正式上線 (六都營運)',
      roi_summary = '車輛稼動率提升 14.2%，站點調度油耗與空趟成本降低 21%，年增營收約 820 萬。',
      team_lead = '周宏偉 (營運科技經理)',
      launch_date = '2026-09-15',
      doc_url = 'http://confluence.internal.yulon/display/AI/GoSmart-Pricing',
      updated_at = '2026-11-17'
  WHERE id = 'uc-004'
`).run();

// 5. Update ai_benchmarks: Update bmk-001 and bmk-003
db.prepare(`
  UPDATE ai_benchmarks
  SET business_unit = '裕日車'
  WHERE id = 'bmk-001'
`).run();

db.prepare(`
  UPDATE ai_benchmarks
  SET name = '充電樁 OCPP 錯誤診斷與遠端排除評測集',
      domain = '綠能運維',
      business_unit = '裕電俥電',
      sample_size = 1500,
      metrics = '故障根因分類正確率 (Top-1 Accuracy), 派工命中率',
      pass_score = 92.0,
      current_score = 95.4,
      status = 'passed',
      last_eval_at = '2026-11-16',
      reviewer = '陳智慧電網工程師',
      updated_at = '2026-11-17'
  WHERE id = 'bmk-003'
`).run();

// 6. Update ai_compliance: Replace cmp-003
db.prepare(`
  UPDATE ai_compliance
  SET review_code = 'CISO-2026-135',
      app_name = '格上租車數位會員身分驗證與反詐防偽審查',
      business_unit = '格上租車 / 裕融企業',
      risk_level = '中度風險 (涉及證件影像與人臉比對)',
      pii_protection = '身分證與駕照影像驗證完成後立即自伺服器端去除個人特徵值，僅留存去識別化稽核 Token',
      ip_compliance = '符合個人資料保護法與金融級數位身分認證標準',
      audit_status = '已通過簽核',
      ciso_signoff_at = '2026-10-18',
      review_cycle = '每半年覆審一次',
      updated_at = '2026-11-17'
  WHERE id = 'cmp-003'
`).run();

console.log('All LUXGEN records have been completely replaced with active Yulon Group entities.');

// Verify no LUXGEN remains
const tables = ['ai_prompts', 'ai_skills', 'ai_knowledge_bases', 'ai_use_cases', 'ai_models', 'ai_benchmarks', 'ai_compliance'];
let totalMatches = 0;
for (const t of tables) {
  const rows = db.prepare(`SELECT * FROM ${t}`).all();
  const matched = rows.filter(r => JSON.stringify(r).includes('納智捷') || JSON.stringify(r).includes('LUXGEN'));
  if (matched.length > 0) {
    console.error(`WARNING: Still found in ${t}:`, matched);
    totalMatches += matched.length;
  }
}

if (totalMatches === 0) {
  console.log('Verification PASSED: Zero occurrences of LUXGEN / 納智捷 in database.');
}

db.close();
