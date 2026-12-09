import { type ReactElement } from 'react';
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { Button } from '#components/ui/button';
import { Input } from '#components/ui/input';
import type { ChecklistItem, SpecField, UiSpec } from '#components/ToolRuntimeCanvas';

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
}: {
  spec: UiSpec;
  onChange: (next: UiSpec) => void;
}): ReactElement {
  const fields = Array.isArray(spec.fields) ? spec.fields : [];
  const checklistItems = Array.isArray(spec.checklist_items) ? spec.checklist_items : [];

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
    onChange({ ...spec, fields: fields.filter((_, i) => i !== idx) });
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
            尚無表單欄位，點擊右上角「新增欄位」或由左側自然語言對話生成。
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
    </div>
  );
}
