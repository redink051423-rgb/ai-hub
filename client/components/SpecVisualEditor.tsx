import { useCallback, useEffect, useState, type ChangeEvent, type ReactElement } from 'react';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  DatabaseIcon,
  PlusIcon,
  ShieldCheckIcon,
  Trash2Icon,
  UploadIcon,
  XIcon,
} from 'lucide-react';
import { Button } from '#components/ui/button';
import { Input } from '#components/ui/input';
import type { ChecklistItem, SpecField, UiSpec } from '#components/ToolRuntimeCanvas';

interface ApprovedTable {
  table_name: string;
  display_name: string;
  description: string;
  allowed_columns: string[];
  access_mode: 'read' | 'read_write';
  business_unit: string;
}

interface CandidateTable {
  table_name: string;
  columns: string[];
}

const LAYOUT_OPTIONS: Array<{ value: UiSpec['layout']; label: string }> = [
  { value: 'split', label: '標準表單與 AI 分析' },
  { value: 'file_analyzer', label: '檔案上傳解析工具' },
  { value: 'checklist', label: '多條件檢核清單' },
  { value: 'calculator', label: '參數試算面板' },
  { value: 'dashboard', label: '指標儀表板' },
];

const FIELD_TYPES: Array<{ value: SpecField['type']; label: string }> = [
  { value: 'text', label: '單行文字' },
  { value: 'textarea', label: '多行文字' },
  { value: 'number', label: '數字' },
  { value: 'select', label: '下拉選單' },
  { value: 'date', label: '日期' },
  { value: 'checkbox', label: '勾選框' },
  { value: 'range', label: '滑桿數值' },
];

export function SpecVisualEditor({
  spec,
  onChange,
  toolId,
  isGroupAdmin = false,
  onBeforeImport,
}: {
  spec: UiSpec;
  onChange: (next: UiSpec) => void;
  toolId?: string;
  isGroupAdmin?: boolean;
  onBeforeImport?: () => Promise<void>;
}): ReactElement {
  const fields = Array.isArray(spec.fields) ? spec.fields : [];
  const checklistItems = Array.isArray(spec.checklist_items) ? spec.checklist_items : [];
  const recordConfig = spec.record_config || {};
  const dataSource = spec.data_source || { mode: 'records' as const };
  const listColumns = Array.isArray(recordConfig.list_columns) ? recordConfig.list_columns : [];

  const [importing, setImporting] = useState(false);
  const [importMsg, setImportMsg] = useState('');
  const [approvedTables, setApprovedTables] = useState<ApprovedTable[]>([]);
  const [candidateTables, setCandidateTables] = useState<CandidateTable[]>([]);
  const [whitelistOpen, setWhitelistOpen] = useState(false);

  // Whitelist modal draft
  const [wlTable, setWlTable] = useState('');
  const [wlDisplay, setWlDisplay] = useState('');
  const [wlAccess, setWlAccess] = useState<'read' | 'read_write'>('read');
  const [wlCols, setWlCols] = useState<string[]>([]);
  const [wlSaving, setWlSaving] = useState(false);

  const loadDataTables = useCallback(async () => {
    try {
      const r = await fetch('/main/api/ai-hub/data-tables', { credentials: 'include' });
      if (r.ok) {
        const j = await r.json();
        setApprovedTables(Array.isArray(j.data) ? j.data : []);
        if (Array.isArray(j.candidate_tables)) setCandidateTables(j.candidate_tables);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadDataTables();
  }, [loadDataTables]);

  const updateField = (idx: number, patch: Partial<SpecField>) => {
    const next = fields.map((f, i) => (i === idx ? { ...f, ...patch } : f));
    onChange({ ...spec, fields: next });
  };

  const moveField = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= fields.length) return;
    const copy = [...fields];
    const [item] = copy.splice(idx, 1);
    copy.splice(target, 0, item);
    onChange({ ...spec, fields: copy });
  };

  const removeField = (idx: number) => {
    const removedId = fields[idx]?.id;
    const nextListCols = listColumns.filter((c) => c !== removedId);
    onChange({
      ...spec,
      fields: fields.filter((_, i) => i !== idx),
      record_config: { ...recordConfig, list_columns: nextListCols },
    });
  };

  const addField = () => {
    const nextIdx = fields.length + 1;
    const newField: SpecField = {
      id: `field_${Date.now().toString(36)}_${nextIdx}`,
      label: `欄位 ${nextIdx}`,
      type: 'text',
    };
    onChange({ ...spec, fields: [...fields, newField] });
  };

  const updateChecklist = (idx: number, patch: Partial<ChecklistItem>) => {
    const next = checklistItems.map((c, i) => (i === idx ? { ...c, ...patch } : c));
    onChange({ ...spec, checklist_items: next });
  };

  const addChecklist = () => {
    const nextIdx = checklistItems.length + 1;
    onChange({
      ...spec,
      checklist_items: [
        ...checklistItems,
        { id: `chk_${Date.now().toString(36)}_${nextIdx}`, label: `檢核項目 ${nextIdx}`, category: '檢核' },
      ],
    });
  };

  const removeChecklist = (idx: number) => {
    onChange({ ...spec, checklist_items: checklistItems.filter((_, i) => i !== idx) });
  };

  const toggleListColumn = (fieldId: string) => {
    const next = listColumns.includes(fieldId)
      ? listColumns.filter((c) => c !== fieldId)
      : [...listColumns, fieldId];
    onChange({ ...spec, record_config: { ...recordConfig, list_columns: next } });
  };

  const handleImportExcelSchema = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !toolId) return;
    setImporting(true);
    setImportMsg('');
    try {
      if (onBeforeImport) await onBeforeImport();
      const fd = new FormData();
      fd.append('file', file);
      const r = await fetch(`/main/api/ai-hub/artifacts/${encodeURIComponent(toolId)}/records/import`, {
        method: 'POST',
        credentials: 'include',
        body: fd,
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || '匯入失敗');
      const suggested: SpecField[] = Array.isArray(j.suggested_fields) ? j.suggested_fields : [];
      if (suggested.length > 0) {
        onChange({
          ...spec,
          data_source: { mode: 'records' },
          fields: suggested,
          record_config: {
            ...recordConfig,
            list_columns: suggested.slice(0, 4).map((f) => f.id),
          },
        });
      }
      setImportMsg(`已從「${file.name}」建立 ${suggested.length} 個欄位並匯入 ${j.imported_count ?? 0} 筆初始資料。`);
    } catch (err: any) {
      setImportMsg('匯入失敗：' + (err?.message || '請確認檔案格式'));
    } finally {
      setImporting(false);
    }
  };

  const handleSaveWhitelist = async () => {
    if (!wlTable || wlCols.length === 0) return;
    setWlSaving(true);
    try {
      const r = await fetch('/main/api/ai-hub/data-tables', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          table_name: wlTable,
          display_name: wlDisplay.trim() || wlTable,
          allowed_columns: wlCols,
          access_mode: wlAccess,
        }),
      });
      if (r.ok) {
        await loadDataTables();
        setWhitelistOpen(false);
      }
    } finally {
      setWlSaving(false);
    }
  };

  const handleRemoveWhitelist = async (tableName: string) => {
    const r = await fetch(`/main/api/ai-hub/data-tables/${encodeURIComponent(tableName)}`, {
      method: 'DELETE',
      credentials: 'include',
    });
    if (r.ok) await loadDataTables();
  };

  const selectedCandidate = candidateTables.find((t) => t.table_name === wlTable);

  return (
    <div className="bg-white border border-slate-200/80 rounded-xl p-4 space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pb-3 border-b border-slate-100">
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">工具版型</label>
          <select
            value={spec.layout || 'split'}
            onChange={(e) => onChange({ ...spec, layout: e.target.value as UiSpec['layout'] })}
            className="w-full h-8 text-xs border border-slate-200 rounded-md px-2 bg-white"
          >
            {LAYOUT_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">送出按鈕文字</label>
          <Input
            value={spec.submit_label || ''}
            onChange={(e) => onChange({ ...spec, submit_label: e.target.value })}
            placeholder="送交 AI 分析"
            className="h-8 text-xs"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">結果區標題</label>
          <Input
            value={spec.output_title || ''}
            onChange={(e) => onChange({ ...spec, output_title: e.target.value })}
            placeholder="分析結果"
            className="h-8 text-xs"
          />
        </div>
      </div>

      {/* Data Source & Records Table Settings */}
      <div className="rounded-lg border border-slate-200/80 bg-slate-50/50 p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
            <DatabaseIcon className="w-3.5 h-3.5 text-[#D5001C]" />
            資料來源與紀錄表設定
          </div>
          {isGroupAdmin && (
            <button
              type="button"
              onClick={() => {
                if (candidateTables.length > 0 && !wlTable) {
                  setWlTable(candidateTables[0].table_name);
                  setWlDisplay(candidateTables[0].table_name);
                  setWlCols(candidateTables[0].columns.slice(0, 5));
                }
                setWhitelistOpen(true);
              }}
              className="text-[11px] text-[#D5001C] hover:underline font-medium"
            >
              管理核准業務資料表白名單
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-slate-700 mb-1">資料儲存與查詢模式</label>
            <select
              value={dataSource.mode || 'records'}
              onChange={(e) => {
                const nextMode = e.target.value === 'table' ? 'table' : 'records';
                onChange({
                  ...spec,
                  data_source:
                    nextMode === 'records'
                      ? { mode: 'records' }
                      : {
                          mode: 'table',
                          table_name: approvedTables[0]?.table_name || '',
                          table_display_name: approvedTables[0]?.display_name || '',
                          access_mode: approvedTables[0]?.access_mode || 'read',
                        },
                });
              }}
              className="w-full h-8 text-xs border border-slate-200 rounded-md px-2 bg-white"
            >
              <option value="records">工具內建紀錄表（可存查、匯入 Excel）</option>
              <option value="table">連接已核准業務資料表（安全白名單）</option>
            </select>
          </div>

          {dataSource.mode === 'table' ? (
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">選擇核准業務資料表</label>
              <select
                value={dataSource.table_name || ''}
                onChange={(e) => {
                  const found = approvedTables.find((t) => t.table_name === e.target.value);
                  onChange({
                    ...spec,
                    data_source: {
                      mode: 'table',
                      table_name: found?.table_name || '',
                      table_display_name: found?.display_name || '',
                      access_mode: found?.access_mode || 'read',
                    },
                  });
                }}
                className="w-full h-8 text-xs border border-slate-200 rounded-md px-2 bg-white"
              >
                {approvedTables.length === 0 ? (
                  <option value="">目前尚無開放之業務資料表</option>
                ) : (
                  approvedTables.map((t) => (
                    <option key={t.table_name} value={t.table_name}>
                      {t.display_name}（{t.access_mode === 'read_write' ? '可讀寫' : '唯讀'}）
                    </option>
                  ))
                )}
              </select>
            </div>
          ) : (
            <div className="flex items-end">
              {toolId && (
                <label className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-xs text-slate-700 cursor-pointer">
                  <UploadIcon className="w-3.5 h-3.5" />
                  {importing ? '正在匯入...' : '匯入 Excel / CSV 建立資料表'}
                  <input
                    type="file"
                    accept=".xlsx,.xlsm,.csv"
                    className="hidden"
                    disabled={importing}
                    onChange={(e) => void handleImportExcelSchema(e)}
                  />
                </label>
              )}
            </div>
          )}
        </div>

        {importMsg && <div className="text-[11px] text-emerald-700">{importMsg}</div>}

        {dataSource.mode !== 'table' && fields.length > 0 && (
          <div className="space-y-2 pt-2 border-t border-slate-200/70">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-slate-700">紀錄列表顯示欄位（未勾選則顯示前 3 欄）</span>
              <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(recordConfig.enable_status)}
                  onChange={(e) =>
                    onChange({
                      ...spec,
                      record_config: {
                        ...recordConfig,
                        enable_status: e.target.checked,
                        status_options: recordConfig.status_options || ['待處理', '處理中', '已結案'],
                      },
                    })
                  }
                  className="accent-[#D5001C]"
                />
                啟用處理狀態追蹤
              </label>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {fields.map((f) => {
                const checked = listColumns.includes(f.id);
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => toggleListColumn(f.id)}
                    className={`text-[11px] px-2 py-0.5 rounded border transition-colors ${
                      checked
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {f.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Form Fields List */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold text-slate-800">輸入欄位設定（{fields.length}）</span>
          <Button type="button" variant="outline" size="sm" onClick={addField}>
            <PlusIcon className="w-3.5 h-3.5 mr-1" />
            新增欄位
          </Button>
        </div>

        {fields.length === 0 ? (
          <div className="text-xs text-slate-400 border border-dashed border-slate-200 rounded-lg py-6 text-center">
            尚無表單欄位，點擊右上角「新增欄位」、匯入 Excel／CSV 或由左側自然語言對話生成。
          </div>
        ) : (
          <div className="space-y-2">
            {fields.map((f, idx) => (
              <div
                key={f.id || idx}
                className="border border-slate-200/80 rounded-lg p-2.5 bg-slate-50/50 space-y-2"
              >
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                  <div className="sm:col-span-6">
                    <Input
                      value={f.label}
                      onChange={(e) => updateField(idx, { label: e.target.value })}
                      placeholder="欄位名稱"
                      className="h-8 text-xs bg-white"
                    />
                  </div>
                  <div className="sm:col-span-4">
                    <select
                      value={f.type}
                      onChange={(e) => {
                        const nextType = e.target.value as SpecField['type'];
                        updateField(idx, {
                          type: nextType,
                          options: nextType === 'select' && !f.options?.length ? ['選項一', '選項二'] : f.options,
                        });
                      }}
                      className="w-full h-8 text-xs border border-slate-200 rounded-md px-2 bg-white"
                    >
                      {FIELD_TYPES.map((t) => (
                        <option key={t.value} value={t.value}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-2 flex items-center justify-end gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveField(idx, -1)}
                      title="上移"
                      className="p-1 text-slate-400 hover:text-slate-700 disabled:opacity-30"
                    >
                      <ArrowUpIcon className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === fields.length - 1}
                      onClick={() => moveField(idx, 1)}
                      title="下移"
                      className="p-1 text-slate-400 hover:text-slate-700 disabled:opacity-30"
                    >
                      <ArrowDownIcon className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeField(idx)}
                      title="刪除欄位"
                      className="p-1 text-slate-400 hover:text-[#D5001C]"
                    >
                      <Trash2Icon className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {f.type === 'select' && (
                  <Input
                    value={(f.options || []).join('、')}
                    onChange={(e) =>
                      updateField(idx, {
                        options: e.target.value
                          .split(/[、,，]/)
                          .map((s) => s.trim())
                          .filter(Boolean),
                      })
                    }
                    placeholder="輸入下拉選項，以頓號或逗號分隔（例：高、中、低）"
                    className="h-7 text-[11px] bg-white"
                  />
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {spec.layout === 'checklist' && (
        <div className="space-y-2.5 pt-3 border-t border-slate-100">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-800">檢核項目（{checklistItems.length}）</span>
            <Button type="button" variant="outline" size="sm" onClick={addChecklist}>
              <PlusIcon className="w-3.5 h-3.5 mr-1" />
              新增檢核項
            </Button>
          </div>
          <div className="space-y-1.5">
            {checklistItems.map((it, idx) => (
              <div key={it.id || idx} className="flex items-center gap-2">
                <Input
                  value={it.label}
                  onChange={(e) => updateChecklist(idx, { label: e.target.value })}
                  placeholder="輸入檢核條件說明"
                  className="h-8 text-xs flex-1"
                />
                <button
                  type="button"
                  onClick={() => removeChecklist(idx)}
                  title="刪除檢核項"
                  className="p-1 text-slate-400 hover:text-[#D5001C]"
                >
                  <Trash2Icon className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Group Admin Whitelist Modal */}
      {whitelistOpen && isGroupAdmin && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheckIcon className="w-4 h-4 text-[#D5001C]" />
                <h3 className="text-sm font-bold text-slate-900">管理核准業務資料表白名單</h3>
              </div>
              <button type="button" onClick={() => setWhitelistOpen(false)} className="text-slate-400 hover:text-slate-700">
                <XIcon className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4 text-xs max-h-[70vh] overflow-y-auto">
              {approvedTables.length > 0 && (
                <div className="space-y-1.5">
                  <div className="font-semibold text-slate-700">已核准開放之資料表</div>
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                    {approvedTables.map((t) => (
                      <div key={t.table_name} className="px-3 py-2 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 truncate">
                            {t.display_name}（{t.table_name}）
                          </div>
                          <div className="text-[11px] text-slate-500 truncate">
                            {t.access_mode === 'read_write' ? '可讀寫' : '唯讀'} · 欄位：{t.allowed_columns.join('、')}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleRemoveWhitelist(t.table_name)}
                          className="text-[11px] text-slate-400 hover:text-[#D5001C] shrink-0"
                        >
                          移除
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-2.5 pt-2 border-t border-slate-100">
                <div className="font-semibold text-slate-700">新增或更新核准資料表（系統核心表已自動隱藏）</div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] text-slate-600 mb-1">資料表</label>
                    <select
                      value={wlTable}
                      onChange={(e) => {
                        const found = candidateTables.find((t) => t.table_name === e.target.value);
                        setWlTable(e.target.value);
                        setWlDisplay(e.target.value);
                        setWlCols(found ? found.columns.slice(0, 6) : []);
                      }}
                      className="w-full h-8 text-xs border border-slate-200 rounded-md px-2 bg-white"
                    >
                      {candidateTables.map((t) => (
                        <option key={t.table_name} value={t.table_name}>
                          {t.table_name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-600 mb-1">權限模式</label>
                    <select
                      value={wlAccess}
                      onChange={(e) => setWlAccess(e.target.value === 'read_write' ? 'read_write' : 'read')}
                      className="w-full h-8 text-xs border border-slate-200 rounded-md px-2 bg-white"
                    >
                      <option value="read">唯讀查詢</option>
                      <option value="read_write">允許查詢與寫入</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 mb-1">顯示名稱</label>
                  <Input value={wlDisplay} onChange={(e) => setWlDisplay(e.target.value)} className="h-8 text-xs" />
                </div>
                {selectedCandidate && (
                  <div>
                    <label className="block text-[11px] text-slate-600 mb-1">開放欄位（僅勾選非機敏欄位）</label>
                    <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto">
                      {selectedCandidate.columns.map((col) => {
                        const checked = wlCols.includes(col);
                        return (
                          <button
                            key={col}
                            type="button"
                            onClick={() =>
                              setWlCols((prev) =>
                                prev.includes(col) ? prev.filter((x) => x !== col) : [...prev, col],
                              )
                            }
                            className={`text-[11px] px-2 py-0.5 rounded border ${
                              checked
                                ? 'bg-slate-900 text-white border-slate-900'
                                : 'bg-slate-50 text-slate-700 border-slate-200'
                            }`}
                          >
                            {col}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
            <div className="px-5 py-3.5 border-t border-slate-100 flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setWhitelistOpen(false)}>
                關閉
              </Button>
              <Button
                size="sm"
                disabled={wlSaving || !wlTable || wlCols.length === 0}
                onClick={() => void handleSaveWhitelist()}
                className="bg-[#D5001C] hover:bg-[#B00017] text-white"
              >
                {wlSaving ? '儲存中...' : '儲存核准'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
