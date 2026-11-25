import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPath = path.resolve(__dirname, '../storage/database.sqlite');
const db = new DatabaseSync(dbPath);

console.log('Connecting to database:', dbPath);

// 1. Create tables
db.exec(`
CREATE TABLE IF NOT EXISTS ai_prompts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  business_unit TEXT NOT NULL,
  model_target TEXT NOT NULL,
  system_prompt TEXT,
  template_body TEXT NOT NULL,
  variables TEXT,
  status TEXT NOT NULL DEFAULT 'published',
  rating REAL DEFAULT 4.8,
  usage_count INTEGER DEFAULT 0,
  author TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_skills (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  input_params TEXT,
  runtime_env TEXT NOT NULL,
  auth_level TEXT NOT NULL DEFAULT 'internal',
  business_unit TEXT NOT NULL,
  team_owner TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_knowledge_bases (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  business_unit TEXT NOT NULL,
  domain TEXT NOT NULL,
  doc_count INTEGER DEFAULT 0,
  token_size TEXT,
  embedding_model TEXT NOT NULL,
  chunk_strategy TEXT NOT NULL,
  endpoint_url TEXT,
  security_level TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_use_cases (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  business_unit TEXT NOT NULL,
  business_problem TEXT NOT NULL,
  ai_solution TEXT NOT NULL,
  tech_stack TEXT NOT NULL,
  stage TEXT NOT NULL,
  roi_summary TEXT NOT NULL,
  team_lead TEXT NOT NULL,
  launch_date TEXT,
  doc_url TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_models (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  model_family TEXT NOT NULL,
  provider TEXT NOT NULL,
  host_type TEXT NOT NULL,
  endpoint_url TEXT NOT NULL,
  context_window TEXT NOT NULL,
  max_concurrency INTEGER DEFAULT 16,
  cost_per_1k_tokens TEXT,
  status TEXT NOT NULL DEFAULT 'healthy',
  auth_scope TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_benchmarks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  domain TEXT NOT NULL,
  business_unit TEXT NOT NULL,
  sample_size INTEGER NOT NULL,
  metrics TEXT NOT NULL,
  pass_score REAL NOT NULL,
  current_score REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'passed',
  last_eval_at TEXT NOT NULL,
  reviewer TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_compliance (
  id TEXT PRIMARY KEY,
  review_code TEXT NOT NULL UNIQUE,
  app_name TEXT NOT NULL,
  business_unit TEXT NOT NULL,
  risk_level TEXT NOT NULL,
  pii_protection TEXT NOT NULL,
  ip_compliance TEXT NOT NULL,
  audit_status TEXT NOT NULL,
  ciso_signoff_at TEXT,
  review_cycle TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`);

console.log('Tables created or verified.');

// 2. Clear and Seed Prompts
db.prepare('DELETE FROM ai_prompts').run();
const insertPrompt = db.prepare(`
INSERT INTO ai_prompts (id, name, category, business_unit, model_target, system_prompt, template_body, variables, status, rating, usage_count, author, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const prompts = [
  [
    'pmt-001',
    '經銷端中古車車況定價話術生成',
    '行銷與銷售',
    '裕融企業 / 格上租車',
    'Qwen 3.8 / Gemini Flash',
    '你是一位資深中古車估價與售後服務主管，熟悉行將拍賣體系與車輛殘值折舊標準。',
    '請根據輸入之車輛參數（年份: {{year}}、廠牌車型: {{model}}、里程數: {{mileage}}、碰撞紀錄: {{accident_history}}、預估殘值: {{estimated_value}}），生成三套給前端業務同仁的溝通話術，分別強調保固價值、分期利率優惠與產險配套。',
    'year, model, mileage, accident_history, estimated_value',
    'published',
    4.9,
    1420,
    '裕融金融創新組',
    '2026-11-15'
  ],
  [
    'pmt-002',
    '三義廠生產線設備異常維修 SOP 檢索',
    '智慧製造',
    '裕隆汽車 (製造端)',
    'Qwen 3.8 (地端私有)',
    '你是三義工廠自動化塗裝與衝壓產線設備工程主管，回答必須嚴格參照內部工單規範，杜絕幻覺。',
    '機台代碼：{{machine_id}}，警報代碼：{{alarm_code}}，異常徵狀描寫：{{symptom}}。請輸出：(1) 可能機械或電氣根因 (2) 緊急停機排查步驟 (3) 安全防護注意要點 (4) 備品料號指針。',
    'machine_id, alarm_code, symptom',
    'published',
    4.8,
    3890,
    '三義智慧製造推動處',
    '2026-11-10'
  ],
  [
    'pmt-003',
    '車主手冊問答防禦性 Prompt (避免法規越界)',
    '客服售後',
    '裕日車 (NISSAN / INFINITI)',
    'Gemini Pro / Claude Sonnet',
    '你代表裕日汽車官方智能客服助理。對於非原廠改裝、保固失效邊界、煞車或主動安全系統故障，必須遵守集團法律顧問與原廠規範。',
    '車主提問：{{user_query}}，車型：{{vehicle_type}}，年式：{{vehicle_year}}。請以禮貌且專業語氣回覆，若涉及重大安全與保固疑慮，明確導引至就近服務廠預約檢查。',
    'user_query, vehicle_type, vehicle_year',
    'published',
    4.9,
    8920,
    '裕日車數位顧客體驗部',
    '2026-11-12'
  ],
  [
    'pmt-004',
    '集團永續發展與 ESG 碳排計算報告轉譯',
    '企業治理',
    '集團總部 / 台元紡織',
    'Qwen 3.8 / GPT-4o',
    '你是一位企業永續發展資深審計師，專精 ISO 14064 溫室氣體盤查與供應鏈範疇三碳足跡。',
    '請解析本月各廠區回報電力度數 {{kwh_data}} 與燃油公升數 {{fuel_data}}，依臺灣電力排碳係數換算為公噸二氧化碳當量，並產出符合永續報告書格式之重點摘要。',
    'kwh_data, fuel_data',
    'published',
    4.7,
    650,
    '集團 ESG 永續辦公室',
    '2026-11-08'
  ],
  [
    'pmt-005',
    '智慧充電站負載平衡與電網削峰填谷調度',
    '綠能智慧電網',
    '裕電俥電 (YES Energy)',
    'Qwen 3.8 / Gemini Flash',
    '你是全臺智慧充電網絡運維排程專家，依據台電離尖峰電價與即時站點充電負載進行能源最佳化分配。',
    '站點代號：{{station_id}}，當前掛載車輛數：{{active_chargers}}，當前電網用電契約上限：{{power_quota}}kW，台電電價時段：{{tariff_period}}。請產出最佳充電功率分配方案，避免超約罰款並確保車主於預定離場時間內完成充能。',
    'station_id, active_chargers, power_quota, tariff_period',
    'published',
    4.9,
    11500,
    '裕電智慧能源研發組',
    '2026-11-17'
  ]
];

for (const p of prompts) {
  insertPrompt.run(...p);
}
console.log('Prompts seeded:', prompts.length);

// 3. Clear and Seed Skills
db.prepare('DELETE FROM ai_skills').run();
const insertSkill = db.prepare(`
INSERT INTO ai_skills (id, name, code, category, description, input_params, runtime_env, auth_level, business_unit, team_owner, status, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const skills = [
  [
    'skl-001',
    '集團 PPT 規範簡報自動渲染引擎',
    'yulon-ppt-template',
    '文件生成',
    '遵循裕隆集團 AI 生態圈視覺規範，將長文報告或數據結構一鍵渲染為高解析 16:9 商務投影片，包含高階架構圖與流程甘特圖。',
    'markdown_content, theme_variant, include_charts',
    'Node.js / PptxGenJS',
    'internal',
    '集團總部 AI Hub',
    'AI Hub 設計規範小組',
    'active',
    '2026-11-14'
  ],
  [
    'skl-002',
    '地端 Qwen 3.8 內部算力協同中繼器',
    'yulon-qwen',
    '算力調度',
    '橋接裕隆集團內網部署之 Qwen 3.8 算力叢集，提供超大規模純文本翻譯、產線日誌大量抽取與長文總結，節省公網 API Token 費用。',
    'prompt, temperature, max_tokens, stream',
    'Python FastAPI Sidecar',
    'internal',
    '集團總部 AI Hub',
    '算力基礎架構組',
    'active',
    '2026-11-16'
  ],
  [
    'skl-003',
    '汽車保修技術通報 PDF 轉結構化 MD',
    'pdftomd-auto',
    '資料解析',
    '自動解析 NISSAN 與 INFINITI 原廠技師通報 PDF，萃取表格、電路針腳定義與料號對應表為乾淨 Markdown，以利注入 RAG 索引。',
    'pdf_url, extract_tables, preserve_dpi',
    'Python (Marker / Pandoc)',
    'restricted',
    '裕日車 (NISSAN / INFINITI)',
    '售後技術支援部',
    'active',
    '2026-11-05'
  ],
  [
    'skl-004',
    '分期合約條款風險法務比對審查器',
    'contract-risk-reviewer',
    '風險合規',
    '比對汽車分期付款、租賃契約與民法消保法標準定型化契約，高亮揭露利率計算方式、違約條款與保證人責任瑕疵。',
    'contract_text, clause_type, standard_version',
    'TypeScript / LangChain',
    'confidential',
    '裕融企業 (TAC)',
    '法務風險管理處',
    'active',
    '2026-11-11'
  ],
  [
    'skl-005',
    '充電營運站點即時告警分析與派工',
    'yes-energy-dispatch',
    '維運自動化',
    '接收全臺 YES 裕電充電樁 OCPP 協議通訊錯誤碼，判斷為電網跳脫、通訊中斷或槍線硬體故障，自動生成派工工單。',
    'station_id, error_code, meter_readings',
    'Node.js / Microservices',
    'internal',
    '裕電俥電 (YES Energy)',
    '智慧電網運維部',
    'active',
    '2026-11-17'
  ]
];

for (const s of skills) {
  insertSkill.run(...s);
}
console.log('Skills seeded:', skills.length);

// 4. Clear and Seed Knowledge Bases
db.prepare('DELETE FROM ai_knowledge_bases').run();
const insertKB = db.prepare(`
INSERT INTO ai_knowledge_bases (id, name, business_unit, domain, doc_count, token_size, embedding_model, chunk_strategy, endpoint_url, security_level, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const kbs = [
  [
    'kb-001',
    'NISSAN 全車系在售車主使用手冊庫',
    '裕日車',
    '售後保養維修',
    128,
    '32M Tokens',
    'text-embedding-3-large',
    '章節段落階層切片 (512 tokens / 50 overlap)',
    'http://rag.internal.yulon/api/v1/kb/nissan-manuals',
    '集團內部公開',
    '2026-11-12'
  ],
  [
    'kb-002',
    'NISSAN ARIYA 與 e-POWER 純電電驅系統維修指引',
    '裕日車',
    '電能動力架構',
    72,
    '22M Tokens',
    'bge-large-zh-v1.5 (私有)',
    '模組元件圖解混合索引',
    'http://rag.internal.yulon/api/v1/kb/nissan-ev-tech',
    '受限授權技師',
    '2026-11-17'
  ],
  [
    'kb-003',
    '汽車分期與租賃法規定型化契約庫',
    '裕融企業',
    '金融消保法規',
    215,
    '45M Tokens',
    'bge-m3 (多語言/法律專用)',
    '條款標題語意切片',
    'http://rag.internal.yulon/api/v1/kb/tac-legal-contracts',
    '高度機密',
    '2026-11-09'
  ],
  [
    'kb-004',
    '三義汽車製造裝配工藝標準作業程序 (SOP)',
    '裕隆汽車',
    '生產工藝製造',
    450,
    '88M Tokens',
    'bge-large-zh-v1.5',
    '工藝步驟代碼精準切片',
    'http://rag.internal.yulon/api/v1/kb/sanyi-mfg-sop',
    '廠區內部授權',
    '2026-11-03'
  ],
  [
    'kb-005',
    '全臺充電樁通訊協議與維護手冊',
    '裕電俥電',
    '綠能充電樁基礎設施',
    82,
    '12M Tokens',
    'text-embedding-3-small',
    'OCPP 協定欄位切片',
    'http://rag.internal.yulon/api/v1/kb/yes-energy-spec',
    '集團內部公開',
    '2026-11-14'
  ]
];

for (const k of kbs) {
  insertKB.run(...k);
}
console.log('Knowledge bases seeded:', kbs.length);

// 5. Clear and Seed Use Cases
db.prepare('DELETE FROM ai_use_cases').run();
const insertUseCase = db.prepare(`
INSERT INTO ai_use_cases (id, title, business_unit, business_problem, ai_solution, tech_stack, stage, roi_summary, team_lead, launch_date, doc_url, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const usecases = [
  [
    'uc-001',
    '智慧客服工單自動分類與初審應答',
    '裕日車 / 裕融企業',
    '每月超 4 萬通客服諮詢，人工分類轉派平均耗時 35 分鐘，高峰期進線溢出率達 18%。',
    '以 Qwen 3.8 + RAG 知識庫先期判讀客戶意圖，高頻簡易問題自動秒級回覆，複雜個案附帶推薦處置方案派發各專員。',
    'NocoBase + Qwen 3.8 + pgvector + LINE Bot API',
    '正式上線 (全面運作)',
    '人工覆核工時減少 62%，首次解決率提升至 78%，年節省外包成本約 450 萬新台幣。',
    '林志強 (客服副理)',
    '2026-08-15',
    'http://confluence.internal.yulon/display/AI/CS-Automation',
    '2026-11-10'
  ],
  [
    'uc-002',
    '三義廠衝壓表面瑕疵影像識別與專家審核系統',
    '裕隆汽車 (製造端)',
    '車門鈑金衝壓微小毛刺與凹痕倚賴人工肉眼燈檢，容易產生疲勞漏檢，影響後續烤漆良率。',
    '高精工業相機結合微調 YOLOv11 與視覺大模型複核，實時框選瑕疵並分類微凹、擦傷與橘皮，即時連動產線 PLC 警報。',
    'YOLOv11 + vLLM 私有模型 + OPC-UA 產線通訊',
    '正式上線 (日產線)',
    '檢驗漏檢率降至 0.03% 以下，單班次節省 2 位目檢員配置，塗裝重工成本降低 32%。',
    '陳建銘 (品管主任)',
    '2026-05-20',
    'http://confluence.internal.yulon/display/AI/Vision-Inspection',
    '2026-11-01'
  ],
  [
    'uc-003',
    '中古車審批授信風控 Agent 輔助審查',
    '裕融企業 (TAC)',
    '二手機車與中古車融資徵審件數激增，徵信員需比對多個徵信資料庫與戶籍收入證明，案件審查耗時 2-4 小時。',
    '打造風控 Agent 自動抽取存摺流水、勞保紀錄與聯合徵信中心聯徵報告，自動計算負債比與違約機率評分，生成預審建議。',
    'Python Agentic Workflow + OCR + 裕融核心徵信系統 API',
    '試點推廣 (北區)',
    '案件平均審核時間縮減至 25 分鐘內，自動准駁覆蓋率達 35%，初期風險逾放比無上升。',
    '張雅玲 (風控經理)',
    '2026-09-30',
    'http://confluence.internal.yulon/display/AI/TAC-Risk-Agent',
    '2026-11-15'
  ],
  [
    'uc-004',
    '格上 Go Smart 共享車動態定價與調度演算法',
    '格上租車 / 裕融企業',
    '連假與通勤尖峰時段各租賃站點車輛供需失衡，人工調度成本高且容易錯失潛在訂單。',
    '透過歷史用車大數據預測各時段熱區供需，動態調整里程費率並自動規劃調度員調車路線。',
    'Python Optimization Engine + XGBoost + 格上車聯網 API',
    '正式上線 (六都營運)',
    '車輛稼動率提升 14.2%，站點調度油耗與空趟成本降低 21%，年增營收約 820 萬。',
    '周宏偉 (營運科技經理)',
    '2026-09-15',
    'http://confluence.internal.yulon/display/AI/GoSmart-Pricing',
    '2026-11-17'
  ],
  [
    'uc-005',
    '集團經銷展間銷售話術與動態競爭力分析生成',
    '裕日車 (NISSAN)',
    '面對新競品油電與電車頻繁降價促銷，第一線銷售代表不易迅速掌握對標車型優缺點比對。',
    '匯整各品牌規格數據，透過 AI Hub 每日爬取市場促銷方案，為銷售員生成「1 分鐘競品防禦與優勢對照卡」。',
    'NocoBase 前端 + Gemini API + 內部價格數據庫',
    '正式上線 (全國 85 家展間)',
    '展間銷售員日活躍調用率達 74%，來店試乘至下訂轉化率微幅提升 1.8 個百分點。',
    '郭佩君 (營銷企劃主任)',
    '2026-07-01',
    'http://confluence.internal.yulon/display/AI/Showroom-Copilot',
    '2026-11-08'
  ]
];

for (const u of usecases) {
  insertUseCase.run(...u);
}
console.log('Use cases seeded:', usecases.length);

// 6. Clear and Seed Models
db.prepare('DELETE FROM ai_models').run();
const insertModel = db.prepare(`
INSERT INTO ai_models (id, name, model_family, provider, host_type, endpoint_url, context_window, max_concurrency, cost_per_1k_tokens, status, auth_scope, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const models = [
  [
    'mdl-001',
    'Yulon-Qwen-3.8-Cluster-01',
    'Qwen 3.8 Instruct',
    '裕隆 AI Hub 算力中心',
    '內部私有雲 (NVIDIA H100)',
    'http://llm-gateway.internal.yulon/v1/chat/completions',
    '32k tokens',
    64,
    '免費 (集團內網補貼)',
    'healthy',
    '集團全員可用',
    '2026-11-17'
  ],
  [
    'mdl-002',
    'Gemini 1.5 Pro (Enterprise Enterprise)',
    'Gemini Pro',
    'Google Cloud (Vertex AI)',
    '公有雲企業託管',
    'https://asia-east1-aiplatform.googleapis.com/...',
    '2000k tokens',
    32,
    '$0.00125 / 1K Tokens',
    'healthy',
    '需部門簽核授權',
    '2026-11-15'
  ],
  [
    'mdl-003',
    'Claude 3.5 Sonnet (AWS Bedrock)',
    'Claude 3.5',
    'AWS Bedrock (Tokyo)',
    '公有雲企業託管',
    'https://bedrock-runtime.ap-northeast-1.amazonaws.com/...',
    '200k tokens',
    20,
    '$0.00300 / 1K Tokens',
    'healthy',
    '需專案預算代碼',
    '2026-11-16'
  ],
  [
    'mdl-004',
    'Sanyi-Vision-YOLO-Defect-v3',
    'YOLOv11 Customized',
    '三義廠邊緣運算節點',
    '廠區邊緣伺服器 (RTX 4090)',
    'http://10.20.10.88:8080/detect',
    'N/A (即時圖像)',
    8,
    '免費 (廠區專用)',
    'healthy',
    '限三義製造廠網路',
    '2026-11-10'
  ],
  [
    'mdl-005',
    'BGE-Large-ZH-Embedding-Internal',
    'BAAI BGE',
    '裕隆 AI Hub 向量服務',
    '內部私有雲',
    'http://embed.internal.yulon/v1/embeddings',
    '512 tokens',
    128,
    '免費 (集團內網補貼)',
    'healthy',
    '集團全員可用',
    '2026-11-17'
  ]
];

for (const m of models) {
  insertModel.run(...m);
}
console.log('Models seeded:', models.length);

// 7. Clear and Seed Benchmarks
db.prepare('DELETE FROM ai_benchmarks').run();
const insertBench = db.prepare(`
INSERT INTO ai_benchmarks (id, name, domain, business_unit, sample_size, metrics, pass_score, current_score, status, last_eval_at, reviewer, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const benchmarks = [
  [
    'bmk-001',
    '臺灣汽車售後維修法規與保固問答標準集',
    '售後法規',
    '裕日車',
    500,
    '精準度 (Accuracy), 幻覺率 (Hallucination Rate), 拒答率',
    85.0,
    91.4,
    'passed',
    '2026-11-12',
    '林法務顧問',
    '2026-11-12'
  ],
  [
    'bmk-002',
    '中古車貸款合約關鍵條款抽取正確率',
    '金融合約',
    '裕融企業',
    350,
    'F1-Score, 數值抽取精確度 (Precision)',
    95.0,
    97.2,
    'passed',
    '2026-11-08',
    '張風控經理',
    '2026-11-08'
  ],
  [
    'bmk-003',
    '充電樁 OCPP 錯誤診斷與遠端排除評測集',
    '綠能運維',
    '裕電俥電',
    1500,
    '故障根因分類正確率 (Top-1 Accuracy), 派工命中率',
    92.0,
    95.4,
    'passed',
    '2026-11-16',
    '陳智慧電網工程師',
    '2026-11-17'
  ],
  [
    'bmk-004',
    '衝壓車身表面瑕疵光學分類測試集 (Golden Set)',
    '製造品管',
    '裕隆汽車',
    2500,
    '召回率 (Recall), 漏檢率 (Miss Rate)',
    99.5,
    99.7,
    'passed',
    '2026-10-28',
    '陳品管主任',
    '2026-10-28'
  ]
];

for (const b of benchmarks) {
  insertBench.run(...b);
}
console.log('Benchmarks seeded:', benchmarks.length);

// 8. Clear and Seed Compliance
db.prepare('DELETE FROM ai_compliance').run();
const insertComp = db.prepare(`
INSERT INTO ai_compliance (id, review_code, app_name, business_unit, risk_level, pii_protection, ip_compliance, audit_status, ciso_signoff_at, review_cycle, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const compliances = [
  [
    'cmp-001',
    'CISO-2026-089',
    '智能售後客服工單自動回覆系統',
    '裕日車',
    '中度風險 (涉及車牌、車主姓名)',
    '傳入 LLM 前自動遮蔽身分證、電話及車牌號碼，僅保留工單流水號',
    '無開源協議衝突，使用原廠經銷手冊授權語料',
    '已通過簽核',
    '2026-08-10',
    '每半年覆審一次',
    '2026-11-10'
  ],
  [
    'cmp-002',
    'CISO-2026-114',
    '二手機車融資風控自動初審 Agent',
    '裕融企業',
    '高度風險 (涉及個人財務聯徵信用)',
    '全流程於裕融私有封閉雲執行，金鑰採硬體加密機 (HSM) 保管，嚴禁連線公網',
    '純私有算力，自建模型權重，資料零落地公有雲',
    '已通過簽核',
    '2026-09-25',
    '每季覆審一次',
    '2026-11-15'
  ],
  [
    'cmp-003',
    'CISO-2026-135',
    '格上租車數位會員身分驗證與反詐防偽審查',
    '格上租車 / 裕融企業',
    '中度風險 (涉及證件影像與人臉比對)',
    '身分證與駕照影像驗證完成後立即自伺服器端去除個人特徵值，僅留存去識別化稽核 Token',
    '符合個人資料保護法與金融級數位身分認證標準',
    '已通過簽核',
    '2026-10-18',
    '每半年覆審一次',
    '2026-11-17'
  ],
  [
    'cmp-004',
    'CISO-2026-150',
    '三義廠供應商送件報價 OCR 抽取實驗',
    '裕隆汽車採購部',
    '中度風險 (涉及供應商商業機密與單價)',
    '採地端 Qwen 3.8 處理，禁止上傳公網 API，連線限制指定內部 IP',
    '採購合約包含保密條款，符合供應鏈資安規範',
    '初審通過 (試行監控中)',
    '2026-11-02',
    '試行 3 個月後覆審',
    '2026-11-16'
  ]
];

for (const c of compliances) {
  insertComp.run(...c);
}
console.log('Compliance records seeded:', compliances.length);

db.close();
console.log('All 7 Yulon AI Hub tables and seed datasets successfully created!');
