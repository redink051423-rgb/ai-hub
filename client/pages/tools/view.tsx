import { useEffect, useState, type ReactElement } from 'react';
import { Link, useParams } from 'react-router';
import {
  ArrowLeftIcon,
  LockIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  ShieldCheckIcon,
} from 'lucide-react';
import { PageContainer } from '#components/page-container';
import { ToolRuntimeCanvas, parseKbCount, parseUiSpec } from '#components/ToolRuntimeCanvas';

interface ToolDetail {
  id: string;
  title: string;
  description?: string;
  business_unit?: string;
  visibility?: string;
  status?: string;
  ui_spec_json?: string;
  kb_doc_ids?: string | string[];
  html_code?: string;
}

function visibilityLabel(visibility?: string, bu?: string): string {
  if (visibility === 'private') return '個人私有';
  if (visibility === 'bu') return `僅限 ${bu || '所屬單位'}`;
  return '全集團共享';
}

export default function ToolViewPage(): ReactElement {
  const { id } = useParams<{ id: string }>();
  const [tool, setTool] = useState<ToolDetail | null>(null);
  const [error, setError] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [assistOpen, setAssistOpen] = useState<boolean>(true);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!id) {
        setError('未指定工具識別碼。');
        setLoading(false);
        return;
      }
      setLoading(true);
      setError('');
      try {
        const res = await fetch(`/main/api/ai-hub/artifacts/${encodeURIComponent(id)}`, {
          credentials: 'include',
        });
        const json = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok || !json.data) {
          setError(json.error || '您目前沒有權限檢視此工具，或該工具尚未發佈。');
          setTool(null);
        } else {
          setTool(json.data);
        }
      } catch {
        if (!cancelled) setError('連線異常，請稍後再試。');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [id]);

  const spec = parseUiSpec(tool?.ui_spec_json);
  const kbCount = parseKbCount(tool?.kb_doc_ids);

  return (
    <PageContainer className="max-w-none px-0 py-0 bg-[#F7F9FC] min-h-screen flex flex-col">
      <header className="bg-white border-b border-slate-200/80 px-5 py-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 shrink-0"
          >
            <ArrowLeftIcon className="w-3.5 h-3.5" />
            返回首頁
          </Link>
          <span className="text-slate-200">|</span>
          <div className="min-w-0">
            <h1 className="text-sm font-bold text-slate-900 truncate">
              {tool?.title || (loading ? '載入工具中...' : '無法開啟工具')}
            </h1>
            {tool?.description && (
              <p className="text-[11px] text-slate-500 truncate">{tool.description}</p>
            )}
          </div>
        </div>

        {tool && (
          <div className="flex items-center gap-3 text-[11px] text-slate-500 shrink-0">
            <span className="inline-flex items-center gap-1">
              {tool.visibility === 'private' ? (
                <LockIcon className="w-3 h-3" />
              ) : (
                <ShieldCheckIcon className="w-3 h-3 text-[#D5001C]" />
              )}
              {visibilityLabel(tool.visibility, tool.business_unit)}
            </span>
            <button
              type="button"
              onClick={() => setAssistOpen((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-700"
            >
              {assistOpen ? <PanelRightCloseIcon className="w-3.5 h-3.5" /> : <PanelRightOpenIcon className="w-3.5 h-3.5" />}
              本頁 AI 助理
            </button>
          </div>
        )}
      </header>

      <main className="flex-1 flex flex-col">
        {loading ? (
          <div className="flex-1 flex items-center justify-center text-xs text-slate-500 py-16">
            正在載入工具環境...
          </div>
        ) : error ? (
          <div className="max-w-md mx-auto my-16 bg-white border border-slate-200 rounded-xl p-6 text-center space-y-3">
            <h2 className="text-sm font-bold text-slate-900">無法開啟此工具</h2>
            <p className="text-xs text-slate-500 leading-relaxed">{error}</p>
            <Link
              to="/"
              className="inline-flex items-center justify-center bg-[#D5001C] hover:bg-[#B00017] text-white text-xs font-medium px-4 py-2 rounded-lg"
            >
              返回首頁
            </Link>
          </div>
        ) : (
          <ToolRuntimeCanvas
            toolId={tool!.id}
            toolTitle={tool!.title}
            spec={spec}
            kbCount={kbCount}
            mode="live"
            assistOpen={assistOpen}
          />
        )}
      </main>
    </PageContainer>
  );
}
