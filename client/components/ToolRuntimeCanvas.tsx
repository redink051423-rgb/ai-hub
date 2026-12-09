import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type ReactElement } from 'react';
import {
  BotIcon,
  DownloadIcon,
  SaveIcon,
  SendIcon,
  SparklesIcon,
  Trash2Icon,
  UploadIcon,
} from 'lucide-react';
import { Button } from '#components/ui/button';
import { Input } from '#components/ui/input';

export interface SpecField {
  id: string;
  label: string;
  type: 'text' | 'textarea' | 'number' | 'select' | 'checkbox' | 'radio' | 'range' | 'date';
  options?: string[];
  min?: number;
  max?: number;
  default?: string | number;
}

export interface ChecklistItem {
  id?: string;
  label: string;
  category?: string;
}

export interface UiSpec {
  layout?: 'split' | 'calculator' | 'dashboard' | 'file_analyzer' | 'checklist' | 'wizard' | 'table';
  subtitle?: string;
  submit_label?: string;
  output_title?: string;
  cards?: Array<{ label: string; unit?: string }>;
  checklist_items?: ChecklistItem[];
  fields?: SpecField[];
  record_config?: {
    list_columns?: string[];
    enable_status?: boolean;
    status_options?: string[];
  };
  data_source?: {
    mode: 'records' | 'table';
    table_name?: string;
    table_display_name?: string;
    access_mode?: 'read' | 'read_write';
  };
}

export interface ToolRecord {
  id: string;
  title: string;
  owner_email: string;
  owner_name: string;
  business_unit: string;
  data: Record<string, any>;
  ai_output: string;
  status: string;
  created_at: string;
  updated_at: string;
}

interface AssistMessage {
  role: 'user' | 'assistant';
  text: string;
  suggestedFields?: Record<string, any> | null;
}

export function parseKbCount(raw: string | string[] | undefined): number {
  if (Array.isArray(raw)) return raw.length;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.length : 0;
    } catch {
      return 0;
    }
  }
  return 0;
}

export function parseUiSpec(raw?: string): UiSpec | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      ((Array.isArray(parsed.fields) && parsed.fields.length > 0) ||
        (Array.isArray(parsed.checklist_items) && parsed.checklist_items.length > 0) ||
        parsed.layout === 'file_analyzer')
    ) {
      return parsed as UiSpec;
    }
    return null;
  } catch {
    return null;
  }
}

export function ToolRuntimeCanvas({
  toolId,
  toolTitle,
  spec,
  kbCount,
  mode,
  assistOpen = true,
  onBeforePreviewRun,
}: {
  toolId: string;
  toolTitle: string;
  spec: UiSpec | null;
  kbCount: number;
  mode: 'live' | 'preview';
  assistOpen?: boolean;
  onBeforePreviewRun?: () => Promise<void>;
}): ReactElement {
  const isLive = mode === 'live';
  const [records, setRecords] = useState<ToolRecord[]>([]);
  const [activeTab, setActiveTab] = useState<'form' | 'records'>('form');
  const [editingRecordId, setEditingRecordId] = useState<string | null>(null);
  const [formData, setFormData] = useState<Record<string, any>>({});
  const [aiOutput, setAiOutput] = useState<string>('');
  const [fileText, setFileText] = useState<string>('');
  const [fileStatus, setFileStatus] = useState<string>('');

  const [savingRecord, setSavingRecord] = useState<boolean>(false);
  const [importingTable, setImportingTable] = useState<boolean>(false);
  const [analyzing, setAnalyzing] = useState<boolean>(false);
  const [recordFilter, setRecordFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('全部');
  const [recordStatus, setRecordStatus] = useState<string>('待處理');
  const [boundRows, setBoundRows] = useState<Array<Record<string, any>>>([]);
  const [boundCols, setBoundCols] = useState<string[]>([]);
  const [boundAccessMode, setBoundAccessMode] = useState<'read' | 'read_write'>('read');
  const [notice, setNotice] = useState<string>('');

  const isBoundTableMode = spec?.data_source?.mode === 'table' && Boolean(spec?.data_source?.table_name);
  const enableStatus = Boolean(spec?.record_config?.enable_status);
  const statusOptions = useMemo(() => {
    const opts = spec?.record_config?.status_options;
    return Array.isArray(opts) && opts.length > 0 ? opts : ['待處理', '處理中', '已結案'];
  }, [spec?.record_config?.status_options]);

  const listFieldDefs = useMemo(() => {
    const allFields = spec?.fields || [];
    const chosen = spec?.record_config?.list_columns;
    if (Array.isArray(chosen) && chosen.length > 0) {
      return allFields.filter((f) => chosen.includes(f.id));
    }
    return allFields.slice(0, 3);
  }, [spec?.fields, spec?.record_config?.list_columns]);

  const [assistInput, setAssistInput] = useState<string>('');
  const [assistBusy, setAssistBusy] = useState<boolean>(false);
  const [assistMessages, setAssistMessages] = useState<AssistMessage[]>([]);

  const initDefaultForm = useCallback((nextSpec: UiSpec | null) => {
    if (!nextSpec) return {};
    const init: Record<string, any> = {};
    for (const f of nextSpec.fields || []) {
      if (f.default !== undefined) init[f.id] = f.default;
      else if (f.type === 'checkbox') init[f.id] = false;
      else if (f.type === 'range' || f.type === 'number') init[f.id] = f.min ?? 0;
      else if (f.type === 'select' && Array.isArray(f.options) && f.options.length > 0) init[f.id] = f.options[0];
      else init[f.id] = '';
    }
    for (const c of nextSpec.checklist_items || []) {
      if (c.id) init[`chk_${c.id}`] = false;
    }
    return init;
  }, []);

  useEffect(() => {
    setFormData((prev) => {
      const defaults = initDefaultForm(spec);
      return { ...defaults, ...prev };
    });
  }, [spec, initDefaultForm]);

  const loadRecords = useCallback(async () => {
    if (!isLive || !toolId) return;
    try {
      if (isBoundTableMode) {
        const r = await fetch(`/main/api/ai-hub/artifacts/${encodeURIComponent(toolId)}/bound-table/rows`, {
          credentials: 'include',
        });
        if (r.ok) {
          const j = await r.json();
          setBoundRows(Array.isArray(j.data) ? j.data : []);
          setBoundCols(Array.isArray(j.columns) ? j.columns : []);
          setBoundAccessMode(j.access_mode === 'read_write' ? 'read_write' : 'read');
        }
      } else {
        const r = await fetch(`/main/api/ai-hub/artifacts/${encodeURIComponent(toolId)}/records`, {
          credentials: 'include',
        });
        if (r.ok) {
          const j = await r.json();
          setRecords(Array.isArray(j.data) ? j.data : []);
        }
      }
    } catch {
      // ignore
    }
  }, [isLive, toolId, isBoundTableMode]);

  useEffect(() => {
    void loadRecords();
  }, [loadRecords]);

  const handleFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setFileStatus(`正在解析「${file.name}」...`);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const r = await fetch('/main/api/ai-hub/parse-upload', {
        method: 'POST',
        credentials: 'include',
        body: fd,
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || '解析失敗');
      setFileText(j.text || '');
      setFormData((prev) => ({ ...prev, uploaded_file_name: file.name, uploaded_text: j.text || '' }));
      setFileStatus(`已載入「${file.name}」`);
    } catch (err: any) {
      setFileStatus('檔案解析失敗：' + (err?.message || '請確認格式'));
    }
  };

  const handleImportRecordsFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !isLive) return;
    setImportingTable(true);
    setNotice('');
    try {
      const fd = new FormData();
      fd.append('file', file);
      const r = await fetch(`/main/api/ai-hub/artifacts/${encodeURIComponent(toolId)}/records/import`, {
        method: 'POST',
        credentials: 'include',
        body: fd,
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || '匯入失敗');
      await loadRecords();
      setNotice(`已從「${file.name}」匯入 ${j.imported_count ?? 0} 筆資料。`);
    } catch (err: any) {
      setNotice('匯入失敗：' + (err?.message || '請確認檔案格式'));
    } finally {
      setImportingTable(false);
    }
  };

  const handleSaveRecord = async (overrideOutput?: string) => {
    if (!isLive) return;
    setSavingRecord(true);
    setNotice('');
    try {
      if (isBoundTableMode) {
        const res = await fetch(`/main/api/ai-hub/artifacts/${encodeURIComponent(toolId)}/bound-table/rows`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ data: formData }),
        });
        const j = await res.json();
        if (!res.ok) throw new Error(j.error || '寫入業務資料表失敗');
        await loadRecords();
        setNotice('已寫入核准業務資料表。');
        return;
      }

      const payload = {
        data: formData,
        ai_output: overrideOutput ?? aiOutput,
        status: enableStatus ? recordStatus : 'active',
      };
      const url = editingRecordId
        ? `/main/api/ai-hub/artifacts/${encodeURIComponent(toolId)}/records/${encodeURIComponent(editingRecordId)}`
        : `/main/api/ai-hub/artifacts/${encodeURIComponent(toolId)}/records`;
      const res = await fetch(url, {
        method: editingRecordId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || '儲存失敗');
      if (j.data?.id) setEditingRecordId(j.data.id);
      await loadRecords();
      setNotice(editingRecordId ? '已更新紀錄。' : '已新增至紀錄列表。');
    } catch (err: any) {
      setNotice('儲存失敗：' + (err?.message || '請稍後再試'));
    } finally {
      setSavingRecord(false);
    }
  };

  const handleDeleteRecord = async (recId: string) => {
    if (!isLive) return;
    const res = await fetch(`/main/api/ai-hub/artifacts/${encodeURIComponent(toolId)}/records/${encodeURIComponent(recId)}`, {
      method: 'DELETE',
      credentials: 'include',
    });
    if (res.ok) {
      if (editingRecordId === recId) {
        setEditingRecordId(null);
        setFormData(initDefaultForm(spec));
        setAiOutput('');
      }
      await loadRecords();
    }
  };

  const handleRunFormAnalysis = async () => {
    if (analyzing) return;
    setAnalyzing(true);
    setAiOutput('正在依據當前表單內容與知識庫分析中...');
    try {
      if (!isLive && onBeforePreviewRun) {
        await onBeforePreviewRun();
      }
      const res = await fetch(`/main/api/ai-hub/artifacts/${encodeURIComponent(toolId)}/page-assist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          task: '請依據目前畫面表單輸入與掛載資料，產出完整且可執行的分析結果。',
          form_data: formData,
          record_count: records.length,
          mode: 'analyze',
        }),
      });
      const j = await res.json();
      setAiOutput(j.reply || j.error || '目前無法取得結果，請稍後再試。');
    } catch {
      setAiOutput('連線異常，請稍後再試。');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleAssistSend = async (assistMode: 'analyze' | 'autofill') => {
    if (assistBusy) return;
    const task =
      assistInput.trim() ||
      (assistMode === 'autofill' ? '請根據目前畫面內容與參考文件，建議各欄位的填寫內容。' : '');
    if (!task) return;
    if (assistInput.trim()) setAssistInput('');

    setAssistMessages((prev) => [...prev, { role: 'user', text: task }]);
    setAssistBusy(true);
    try {
      const selectedRec = editingRecordId ? records.find((r) => r.id === editingRecordId) || null : null;
      const res = await fetch(`/main/api/ai-hub/artifacts/${encodeURIComponent(toolId)}/page-assist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          task,
          form_data: formData,
          selected_record: selectedRec,
          record_count: records.length,
          mode: assistMode,
        }),
      });
      const j = await res.json();
      setAssistMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: j.reply || j.error || '無法取得回應，請稍後再試。',
          suggestedFields: j.suggested_fields || null,
        },
      ]);
    } catch {
      setAssistMessages((prev) => [...prev, { role: 'assistant', text: '連線異常，請稍後再試。' }]);
    } finally {
      setAssistBusy(false);
    }
  };

  const handleApplySuggestedFields = (fields: Record<string, any>) => {
    setFormData((prev) => ({ ...prev, ...fields }));
    setActiveTab('form');
    setNotice('已將建議內容套用至表單欄位。');
  };

  const handleExportCsv = () => {
    if (records.length === 0) return;
    const fieldCols = (spec?.fields || []).map((f) => ({ id: f.id, label: f.label }));
    const headers = ['紀錄編號', '建立者', '單位', '更新時間', ...fieldCols.map((c) => c.label), 'AI 分析結果'];
    const escapeCsv = (val: unknown) => `"${String(val ?? '').replace(/"/g, '""')}"`;
    const rows = records.map((r) => [
      r.id,
      r.owner_name || r.owner_email,
      r.business_unit,
      r.updated_at.slice(0, 16).replace('T', ' '),
      ...fieldCols.map((c) => r.data?.[c.id] ?? ''),
      r.ai_output || '',
    ]);
    const csv = '\uFEFF' + [headers.map(escapeCsv).join(','), ...rows.map((row) => row.map(escapeCsv).join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${toolTitle || 'records'}.csv`;
    a.click();
  };

  const filteredRecords = useMemo(() => {
    const q = recordFilter.trim().toLowerCase();
    return records.filter((r) => {
      const matchStatus = !enableStatus || statusFilter === '全部' || r.status === statusFilter;
      const matchQ =
        !q ||
        r.title.toLowerCase().includes(q) ||
        r.owner_name.toLowerCase().includes(q) ||
        JSON.stringify(r.data).toLowerCase().includes(q);
      return matchStatus && matchQ;
    });
  }, [records, recordFilter, enableStatus, statusFilter]);

  const filteredBoundRows = useMemo(() => {
    const q = recordFilter.trim().toLowerCase();
    if (!q) return boundRows;
    return boundRows.filter((r) => JSON.stringify(r).toLowerCase().includes(q));
  }, [boundRows, recordFilter]);

  const checklistItems = useMemo(() => {
    if (!spec) return [];
    if (Array.isArray(spec.checklist_items) && spec.checklist_items.length > 0) return spec.checklist_items;
    return [];
  }, [spec]);

  const checklistCheckedCount = useMemo(() => {
    return checklistItems.filter((c, idx) => Boolean(formData[`chk_${c.id || idx}`])).length;
  }, [checklistItems, formData]);

  const showAside = isLive && assistOpen;

  return (
    <div className="flex-1 grid grid-cols-1 lg:grid-cols-12">
      <div className={showAside ? 'lg:col-span-8 p-5 space-y-4' : 'lg:col-span-12 p-4 space-y-4'}>
        {spec ? (
          <>
            {isLive && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
                <div className="flex items-center gap-4">
                  <button
                    type="button"
                    onClick={() => setActiveTab('form')}
                    className={`text-xs font-semibold pb-1.5 border-b-2 transition-colors ${
                      activeTab === 'form'
                        ? 'border-[#D5001C] text-[#D5001C]'
                        : 'border-transparent text-slate-500 hover:text-slate-900'
                    }`}
                  >
                    {editingRecordId ? '編輯紀錄' : '表單作業'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('records')}
                    className={`text-xs font-semibold pb-1.5 border-b-2 transition-colors ${
                      activeTab === 'records'
                        ? 'border-[#D5001C] text-[#D5001C]'
                        : 'border-transparent text-slate-500 hover:text-slate-900'
                    }`}
                  >
                    {isBoundTableMode
                      ? `資料表：${spec.data_source?.table_display_name || spec.data_source?.table_name}（${boundRows.length}）`
                      : `紀錄列表（${records.length}）`}
                  </button>
                </div>
                <div className="flex items-center gap-3">
                  {!isBoundTableMode && (
                    <label className="inline-flex items-center gap-1 text-[11px] text-slate-600 hover:text-slate-900 cursor-pointer">
                      <UploadIcon className="w-3.5 h-3.5" />
                      {importingTable ? '匯入中...' : '匯入 Excel / CSV'}
                      <input
                        type="file"
                        accept=".xlsx,.xlsm,.csv"
                        className="hidden"
                        disabled={importingTable}
                        onChange={(e) => void handleImportRecordsFile(e)}
                      />
                    </label>
                  )}
                  {!isBoundTableMode && records.length > 0 && (
                    <button
                      type="button"
                      onClick={handleExportCsv}
                      className="inline-flex items-center gap-1 text-[11px] text-slate-600 hover:text-slate-900"
                    >
                      <DownloadIcon className="w-3.5 h-3.5" />
                      匯出 CSV
                    </button>
                  )}
                </div>
              </div>
            )}

            {notice && (
              <div className="text-xs px-3.5 py-2 rounded-lg bg-white border border-slate-200 text-slate-700">
                {notice}
              </div>
            )}

            {(!isLive || activeTab === 'form') ? (
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
                <div className="xl:col-span-6 bg-white border border-slate-200/80 rounded-xl p-4 space-y-3.5">
                  {spec.layout === 'file_analyzer' && (
                    <div className="space-y-1.5 pb-3 border-b border-slate-100">
                      <label className="block text-xs font-semibold text-slate-700">
                        上傳待分析文件（PDF / DOCX / XLSX / CSV / TXT）
                      </label>
                      <label className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 cursor-pointer text-slate-700">
                        <UploadIcon className="w-3.5 h-3.5" />
                        選擇檔案
                        <input
                          type="file"
                          accept=".pdf,.docx,.xlsx,.xls,.csv,.txt,.md"
                          className="hidden"
                          onChange={(e) => void handleFileUpload(e)}
                        />
                      </label>
                      {fileStatus && <div className="text-[11px] text-slate-500">{fileStatus}</div>}
                      {fileText && (
                        <textarea
                          rows={4}
                          value={fileText}
                          onChange={(e) => {
                            setFileText(e.target.value);
                            setFormData((prev) => ({ ...prev, uploaded_text: e.target.value }));
                          }}
                          className="w-full text-xs border border-slate-200 rounded-lg p-2 bg-slate-50"
                        />
                      )}
                    </div>
                  )}

                  {checklistItems.length > 0 && (
                    <div className="space-y-2 pb-3 border-b border-slate-100">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-700">檢核項目</span>
                        <span className="font-mono text-slate-500">
                          {checklistCheckedCount} / {checklistItems.length}
                        </span>
                      </div>
                      <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                        {checklistItems.map((it, idx) => {
                          const key = `chk_${it.id || idx}`;
                          return (
                            <label
                              key={key}
                              className="flex items-start gap-2 p-2 rounded-lg border border-slate-200/80 bg-slate-50/70 text-xs cursor-pointer"
                            >
                              <input
                                type="checkbox"
                                checked={Boolean(formData[key])}
                                onChange={(e) => setFormData((prev) => ({ ...prev, [key]: e.target.checked }))}
                                className="mt-0.5 accent-[#D5001C]"
                              />
                              <span>{it.label}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {(spec.fields || []).map((f) => {
                    const val = formData[f.id] ?? '';
                    if (f.type === 'textarea') {
                      return (
                        <div key={f.id}>
                          <label className="block text-xs font-semibold text-slate-700 mb-1">{f.label}</label>
                          <textarea
                            rows={3}
                            value={String(val)}
                            onChange={(e) => setFormData((prev) => ({ ...prev, [f.id]: e.target.value }))}
                            className="w-full text-xs border border-slate-200 rounded-lg p-2.5 focus:outline-none focus:border-[#D5001C]"
                          />
                        </div>
                      );
                    }
                    if (f.type === 'select') {
                      const opts = Array.isArray(f.options) && f.options.length > 0 ? f.options : ['預設'];
                      return (
                        <div key={f.id}>
                          <label className="block text-xs font-semibold text-slate-700 mb-1">{f.label}</label>
                          <select
                            value={String(val)}
                            onChange={(e) => setFormData((prev) => ({ ...prev, [f.id]: e.target.value }))}
                            className="w-full h-8 text-xs border border-slate-200 rounded-md px-2 bg-white"
                          >
                            {opts.map((o) => (
                              <option key={o} value={o}>
                                {o}
                              </option>
                            ))}
                          </select>
                        </div>
                      );
                    }
                    if (f.type === 'range') {
                      return (
                        <div key={f.id}>
                          <div className="flex justify-between text-xs font-semibold text-slate-700 mb-1">
                            <span>{f.label}</span>
                            <span className="font-mono text-[#D5001C]">{String(val)}</span>
                          </div>
                          <input
                            type="range"
                            min={f.min ?? 0}
                            max={f.max ?? 100}
                            value={Number(val || 0)}
                            onChange={(e) => setFormData((prev) => ({ ...prev, [f.id]: Number(e.target.value) }))}
                            className="w-full accent-[#D5001C]"
                          />
                        </div>
                      );
                    }
                    if (f.type === 'checkbox') {
                      return (
                        <label key={f.id} className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(val)}
                            onChange={(e) => setFormData((prev) => ({ ...prev, [f.id]: e.target.checked }))}
                            className="accent-[#D5001C]"
                          />
                          <span>{f.label}</span>
                        </label>
                      );
                    }
                    return (
                      <div key={f.id}>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">{f.label}</label>
                        <Input
                          type={f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text'}
                          value={String(val)}
                          onChange={(e) => setFormData((prev) => ({ ...prev, [f.id]: e.target.value }))}
                          className="h-8 text-xs"
                        />
                      </div>
                    );
                  })}

                  {enableStatus && !isBoundTableMode && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">處理狀態</label>
                      <select
                        value={recordStatus}
                        onChange={(e) => setRecordStatus(e.target.value)}
                        className="w-full h-8 text-xs border border-slate-200 rounded-md px-2 bg-white"
                      >
                        {statusOptions.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
                    {isLive && (!isBoundTableMode || boundAccessMode === 'read_write') && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={savingRecord}
                        onClick={() => void handleSaveRecord()}
                      >
                        <SaveIcon className="w-3.5 h-3.5 mr-1" />
                        {savingRecord
                          ? '儲存中...'
                          : isBoundTableMode
                            ? '寫入業務資料表'
                            : editingRecordId
                              ? '更新紀錄'
                              : '儲存紀錄'}
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setEditingRecordId(null);
                        setFormData(initDefaultForm(spec));
                        setAiOutput('');
                        setNotice('');
                      }}
                    >
                      清除重填
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={analyzing}
                      onClick={() => void handleRunFormAnalysis()}
                      className="ml-auto bg-[#D5001C] hover:bg-[#B00017] text-white"
                    >
                      <SparklesIcon className="w-3.5 h-3.5 mr-1" />
                      {analyzing ? '分析中...' : spec.submit_label || '送交 AI 分析'}
                    </Button>
                  </div>
                </div>

                <div className="xl:col-span-6 bg-white border border-slate-200/80 rounded-xl p-4 flex flex-col justify-between min-h-[360px] space-y-3">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                    <h2 className="text-xs font-bold text-slate-800">{spec.output_title || '分析結果'}</h2>
                    {isLive && aiOutput && (
                      <button
                        type="button"
                        onClick={() => void handleSaveRecord(aiOutput)}
                        className="text-[11px] text-[#D5001C] hover:underline font-medium"
                      >
                        連同結果存為紀錄
                      </button>
                    )}
                  </div>
                  <div className="flex-1 text-xs text-slate-700 bg-slate-50 border border-slate-200/70 rounded-lg p-3.5 whitespace-pre-wrap leading-relaxed min-h-[280px]">
                    {aiOutput || '填寫左側欄位後點擊「送交 AI 分析」即可在此檢視即時結果。'}
                  </div>
                </div>
              </div>
            ) : isBoundTableMode ? (
              <div className="bg-white border border-slate-200/80 rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Input
                    value={recordFilter}
                    onChange={(e) => setRecordFilter(e.target.value)}
                    placeholder="搜尋業務資料表內容..."
                    className="h-8 text-xs max-w-sm"
                  />
                  <span className="text-[11px] text-slate-500">
                    權限：{boundAccessMode === 'read_write' ? '可讀寫（受控欄位）' : '唯讀查詢'}
                  </span>
                </div>
                {filteredBoundRows.length === 0 ? (
                  <div className="py-10 text-center text-xs text-slate-400">尚無資料列</div>
                ) : (
                  <div className="overflow-x-auto border border-slate-200/70 rounded-lg">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                        <tr>
                          {boundCols.map((col) => (
                            <th key={col} className="px-3 py-2 font-semibold whitespace-nowrap">
                              {col}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredBoundRows.map((row, idx) => (
                          <tr key={idx} className="hover:bg-slate-50/70">
                            {boundCols.map((col) => (
                              <td key={col} className="px-3 py-2 text-slate-700 max-w-[240px] truncate">
                                {String(row[col] ?? '')}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ) : (
              <div className="bg-white border border-slate-200/80 rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Input
                    value={recordFilter}
                    onChange={(e) => setRecordFilter(e.target.value)}
                    placeholder="搜尋紀錄內容或建立者..."
                    className="h-8 text-xs max-w-sm"
                  />
                  {enableStatus && (
                    <div className="flex flex-wrap items-center gap-1">
                      {['全部', ...statusOptions].map((st) => (
                        <button
                          key={st}
                          type="button"
                          onClick={() => setStatusFilter(st)}
                          className={`text-[11px] px-2.5 py-1 rounded-md ${
                            statusFilter === st
                              ? 'bg-slate-900 text-white font-medium'
                              : 'text-slate-600 hover:bg-slate-100'
                          }`}
                        >
                          {st}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {filteredRecords.length === 0 ? (
                  <div className="py-10 text-center text-xs text-slate-400">尚無儲存紀錄</div>
                ) : (
                  <div className="overflow-x-auto border border-slate-200/70 rounded-lg">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                        <tr>
                          {listFieldDefs.length > 0 ? (
                            listFieldDefs.map((f) => (
                              <th key={f.id} className="px-3 py-2 font-semibold whitespace-nowrap">
                                {f.label}
                              </th>
                            ))
                          ) : (
                            <th className="px-3 py-2 font-semibold">項目摘要</th>
                          )}
                          {enableStatus && <th className="px-3 py-2 font-semibold whitespace-nowrap">狀態</th>}
                          <th className="px-3 py-2 font-semibold whitespace-nowrap">建立者</th>
                          <th className="px-3 py-2 font-semibold whitespace-nowrap">更新時間</th>
                          <th className="px-3 py-2 w-16" />
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredRecords.map((rec) => (
                          <tr key={rec.id} className="hover:bg-slate-50/70">
                            {listFieldDefs.length > 0 ? (
                              listFieldDefs.map((f) => (
                                <td key={f.id} className="px-3 py-2 text-slate-800 max-w-[200px] truncate">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingRecordId(rec.id);
                                      setFormData(rec.data || {});
                                      setAiOutput(rec.ai_output || '');
                                      if (rec.status) setRecordStatus(rec.status);
                                      setActiveTab('form');
                                      setNotice(`已載入紀錄：${rec.title}`);
                                    }}
                                    className="text-left hover:text-[#D5001C] truncate w-full"
                                  >
                                    {String(rec.data?.[f.id] ?? '') || '-'}
                                  </button>
                                </td>
                              ))
                            ) : (
                              <td className="px-3 py-2 text-slate-800 max-w-[240px] truncate">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingRecordId(rec.id);
                                    setFormData(rec.data || {});
                                    setAiOutput(rec.ai_output || '');
                                    setActiveTab('form');
                                    setNotice(`已載入紀錄：${rec.title}`);
                                  }}
                                  className="text-left font-medium hover:text-[#D5001C] truncate w-full"
                                >
                                  {rec.title}
                                </button>
                              </td>
                            )}
                            {enableStatus && (
                              <td className="px-3 py-2 text-slate-600 whitespace-nowrap">{rec.status || '待處理'}</td>
                            )}
                            <td className="px-3 py-2 text-slate-500 whitespace-nowrap">
                              {rec.owner_name || rec.owner_email}
                            </td>
                            <td className="px-3 py-2 text-slate-400 whitespace-nowrap font-mono text-[11px]">
                              {rec.updated_at.slice(0, 16).replace('T', ' ')}
                            </td>
                            <td className="px-3 py-2 text-right">
                              <button
                                type="button"
                                onClick={() => void handleDeleteRecord(rec.id)}
                                title="刪除紀錄"
                                className="p-1 text-slate-400 hover:text-[#D5001C]"
                              >
                                <Trash2Icon className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </>
        ) : (
          <iframe
            title={toolTitle || 'AI 工具'}
            src={`/main/api/ai-hub/artifacts/${encodeURIComponent(toolId)}/render`}
            sandbox="allow-scripts allow-forms allow-same-origin allow-downloads allow-modals allow-popups"
            className="w-full min-h-[calc(100vh-110px)] border border-slate-200 rounded-xl bg-white"
          />
        )}
      </div>

      {showAside && (
        <aside className="lg:col-span-4 bg-white border-l border-slate-200/80 flex flex-col min-h-[calc(100vh-52px)]">
          <div className="px-4 py-3 border-b border-slate-100 space-y-1">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
              <BotIcon className="w-4 h-4 text-[#D5001C]" />
              本頁 AI 助理
            </div>
            <div className="text-[11px] text-slate-500">
              目前讀取：{spec ? `${(spec.fields || []).length} 個表單欄位` : '工具頁面'} ·{' '}
              {editingRecordId ? '編輯中紀錄' : '新表單'} · 掛載知識庫 {kbCount} 份
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50/50 text-xs">
            {assistMessages.length === 0 ? (
              <div className="text-[11px] text-slate-500 leading-relaxed bg-white border border-slate-200/80 rounded-lg p-3">
                助理會自動讀取您目前畫面的表單內容、選取的紀錄與掛載知識庫。您可以直接請我檢查缺漏、產出摘要，或點擊「建議填寫欄位」自動補全表單。
              </div>
            ) : (
              assistMessages.map((m, idx) => (
                <div
                  key={idx}
                  className={
                    m.role === 'user'
                      ? 'ml-6 bg-slate-900 text-white rounded-xl px-3 py-2 leading-relaxed'
                      : 'mr-4 bg-white border border-slate-200 text-slate-800 rounded-xl px-3 py-2.5 space-y-2 leading-relaxed whitespace-pre-wrap'
                  }
                >
                  <div>{m.text}</div>
                  {m.suggestedFields && spec && (
                    <button
                      type="button"
                      onClick={() => handleApplySuggestedFields(m.suggestedFields!)}
                      className="inline-flex items-center gap-1 text-[11px] font-medium px-2.5 py-1 rounded bg-[#D5001C] hover:bg-[#B00017] text-white"
                    >
                      套用至表單
                    </button>
                  )}
                </div>
              ))
            )}
          </div>

          <div className="p-3 border-t border-slate-200/80 bg-white space-y-2">
            <textarea
              rows={2}
              value={assistInput}
              onChange={(e) => setAssistInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleAssistSend('analyze');
                }
              }}
              placeholder="輸入針對當前畫面的任務（例如：檢查缺漏、草擬回覆）..."
              className="w-full text-xs border border-slate-200 rounded-lg p-2 focus:outline-none focus:border-[#D5001C]"
            />
            <div className="flex items-center justify-between gap-2">
              {spec ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={assistBusy}
                  onClick={() => void handleAssistSend('autofill')}
                  className="text-xs"
                >
                  建議填寫欄位
                </Button>
              ) : (
                <span />
              )}
              <Button
                type="button"
                size="sm"
                disabled={assistBusy || !assistInput.trim()}
                onClick={() => void handleAssistSend('analyze')}
                className="bg-[#D5001C] hover:bg-[#B00017] text-white text-xs"
              >
                <SendIcon className="w-3.5 h-3.5 mr-1" />
                {assistBusy ? '處理中...' : '執行任務'}
              </Button>
            </div>
          </div>
        </aside>
      )}
    </div>
  );
}
