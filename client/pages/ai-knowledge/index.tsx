import { useState, useEffect, type ReactElement } from 'react';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { Button } from '#components/ui/button';
import { Badge } from '#components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '#components/ui/card';
import { Input } from '#components/ui/input';
import {
  YulonAuthHeaderControls,
  YulonLoginGate,
  useYulonAuth,
} from '#components/YulonAuthBar';
import {
  UploadIcon,
  SearchIcon,
  Trash2Icon,
  FileTextIcon,
  RefreshCwIcon,
} from 'lucide-react';

interface KbDoc {
  id: string;
  title: string;
  business_unit: string;
  category: string;
  chunk_count: number;
  owner_email: string;
  created_at: string;
}

interface KbHit {
  id: string;
  doc_id: string;
  business_unit: string;
  doc_title: string;
  chunk_index: number;
  chunk_text: string;
  score: number;
}

const QUICK_QUERIES = [
  '客戶反映車內異味並要求現金全額退費，金額超過 3 萬要怎麼處理？',
  '充電樁出現故障碼 E-402 通訊逾時，現場排查順序與備料是什麼？',
  '中古車融資申請人聯徵查詢超過 4 次且金額超過 10 萬要補哪些文件？',
];

export default function AiKnowledgePage(): ReactElement {
  const { user, directory, ssoMode, loading: authLoading, login, logout } = useYulonAuth();
  const canManageKb = Boolean(user && user.role !== 'member');

  const [docs, setDocs] = useState<KbDoc[]>([]);
  const [loadingDocs, setLoadingDocs] = useState<boolean>(false);

  const [uploadMode, setUploadMode] = useState<'file' | 'text'>('file');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [title, setTitle] = useState<string>('');
  const [category, setCategory] = useState<string>('部門 SOP');
  const [content, setContent] = useState<string>('');
  const [uploading, setUploading] = useState<boolean>(false);

  const [query, setQuery] = useState<string>(QUICK_QUERIES[0]);
  const [searching, setSearching] = useState<boolean>(false);
  const [hits, setHits] = useState<KbHit[]>([]);
  const [answer, setAnswer] = useState<string>('');

  const [feedback, setFeedback] = useState<{ type: 'info' | 'success' | 'error'; text: string } | null>(null);

  const loadDocs = async () => {
    setLoadingDocs(true);
    try {
      const res = await fetch('/main/api/kb/documents', { credentials: 'include' });
      if (res.ok) {
        const j = await res.json();
        setDocs(j.data || []);
      }
    } finally {
      setLoadingDocs(false);
    }
  };

  useEffect(() => {
    setHits([]);
    setAnswer('');
    setFeedback(null);
    if (user) {
      void loadDocs();
    } else {
      setDocs([]);
    }
  }, [user?.email]);

  const handleFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSelectedFile(file);
    if (!title.trim()) {
      setTitle(file.name);
    }
    setFeedback({
      type: 'info',
      text: `已選取檔案：${file.name}（${(file.size / 1024).toFixed(1)} KB），點擊「解析並入庫」將自動擷取文字、執行個資掃描與切片。`,
    });
  };

  const handleUpload = async () => {
    if (!user) return;
    setUploading(true);
    setFeedback(null);
    try {
      let res: Response;
      if (uploadMode === 'file') {
        if (!selectedFile) {
          setFeedback({ type: 'error', text: '請先選取 PDF、Word、Excel、Markdown 或純文字檔案。' });
          setUploading(false);
          return;
        }
        const fd = new FormData();
        fd.append('file', selectedFile);
        fd.append('title', title.trim() || selectedFile.name);
        fd.append('category', category);
        fd.append('business_unit', user.bu);
        res = await fetch('/main/api/kb/upload-file', {
          method: 'POST',
          credentials: 'include',
          body: fd,
        });
      } else {
        if (!content.trim()) {
          setFeedback({ type: 'error', text: '請先貼上文件內容。' });
          setUploading(false);
          return;
        }
        res = await fetch('/main/api/kb/upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            title: title.trim() || `部門知識-${Date.now()}.md`,
            category,
            business_unit: user.bu,
            content,
          }),
        });
      }
      const j = await res.json();
      if (res.ok && j.success) {
        setTitle('');
        setContent('');
        setSelectedFile(null);
        setFeedback({
          type: 'success',
          text: `入庫成功：「${j.data.title}」已切分為 ${j.data.chunk_count} 個切片並歸屬「${j.data.business_unit}」。`,
        });
        await loadDocs();
      } else {
        setFeedback({ type: 'error', text: j.error || '上傳失敗' });
      }
    } catch (e: any) {
      setFeedback({ type: 'error', text: '上傳異常：' + (e.message || '網路錯誤') });
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async (id: string) => {
    const res = await fetch(`/main/api/kb/documents/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      credentials: 'include',
    });
    const j = await res.json().catch(() => ({}));
    if (res.ok) {
      setFeedback({ type: 'info', text: '已移除知識庫文件與對應切片。' });
      await loadDocs();
    } else {
      setFeedback({ type: 'error', text: j.error || '刪除失敗' });
    }
  };

  const handleSearch = async (overrideQuery?: string) => {
    const q = (overrideQuery ?? query).trim();
    if (!q) return;
    setQuery(q);
    setSearching(true);
    setHits([]);
    setAnswer('');
    try {
      const res = await fetch('/main/api/kb/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ query: q, top_k: 3, ask_llm: true }),
      });
      const j = await res.json();
      if (res.ok && j.success) {
        setHits(j.hits || []);
        setAnswer(j.answer || '');
      } else {
        setFeedback({ type: 'error', text: j.error || '檢索失敗' });
      }
    } catch (e: any) {
      setFeedback({ type: 'error', text: '檢索異常：' + (e.message || '網路錯誤') });
    } finally {
      setSearching(false);
    }
  };

  return (
    <PageContainer className="max-w-none px-4 py-4 space-y-4">
      <PageHeader
        title="集團知識庫中心"
        description="集中管理各事業體標準規範與作業手冊，依組織權限提供精準檢索與附來源依據之問答服務。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {user && (
              <Button variant="outline" size="sm" onClick={() => void loadDocs()}>
                <RefreshCwIcon className="w-4 h-4 mr-1" />
                重新整理
              </Button>
            )}
            <YulonAuthHeaderControls user={user} onLogout={logout} />
          </div>
        }
      />

      {authLoading ? (
        <div className="text-xs text-slate-500 py-8 text-center">正在驗證企業帳號狀態...</div>
      ) : !user ? (
        <YulonLoginGate
          pageTitle="集團知識庫中心"
          directory={directory}
          ssoMode={ssoMode}
          onLogin={login}
        />
      ) : (
        <>
          {feedback && (
            <div
              className={`text-xs px-3.5 py-2.5 rounded-lg border ${
                feedback.type === 'error'
                  ? 'bg-rose-50 border-rose-200 text-rose-700'
                  : feedback.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-slate-50 border-slate-200 text-slate-700'
              }`}
            >
              {feedback.text}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {/* Left 5 cols: Document List & Upload */}
            <div className="lg:col-span-5 space-y-4">
              <Card>
                <CardHeader className="py-3 px-4 border-b border-slate-100">
                  <CardTitle className="text-sm font-bold text-slate-900">
                    已入庫文件清單（共 {docs.length} 份）
                  </CardTitle>
                </CardHeader>
                <CardContent className="p-3 space-y-2">
                  {loadingDocs ? (
                    <div className="text-xs text-slate-500 py-2">讀取中...</div>
                  ) : docs.length === 0 ? (
                    <div className="text-xs text-slate-500 py-2">目前權限範圍內尚無文件。</div>
                  ) : (
                    docs.map((d) => (
                      <div key={d.id} className="border border-slate-200 rounded-lg p-3 bg-white flex items-start justify-between gap-2">
                        <div className="space-y-1">
                          <div className="flex items-center gap-1.5">
                            <FileTextIcon className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                            <span className="text-xs font-bold text-slate-900">{d.title}</span>
                          </div>
                          <div className="text-[11px] text-slate-500 flex flex-wrap gap-2">
                            <Badge variant="secondary" className="text-[10px]">{d.business_unit}</Badge>
                            <span>{d.category}</span>
                            <span className="font-mono">{d.chunk_count} 個切片</span>
                          </div>
                        </div>
                        {canManageKb && (
                          <button
                            type="button"
                            onClick={() => void handleDelete(d.id)}
                            className="text-slate-400 hover:text-rose-600 p-1"
                            title="刪除文件"
                          >
                            <Trash2Icon className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </CardContent>
              </Card>

              {canManageKb ? (
                <Card>
                  <CardHeader className="py-3 px-4 border-b border-slate-100 flex flex-row items-center justify-between">
                    <CardTitle className="text-sm font-bold text-slate-900">
                      上傳部門文件（自動解析與個資掃描）
                    </CardTitle>
                    <div className="flex items-center gap-1 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setUploadMode('file')}
                        className={`px-2 py-0.5 rounded ${uploadMode === 'file' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}
                      >
                        檔案上傳
                      </button>
                      <button
                        type="button"
                        onClick={() => setUploadMode('text')}
                        className={`px-2 py-0.5 rounded ${uploadMode === 'text' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}
                      >
                        貼上文字
                      </button>
                    </div>
                  </CardHeader>
                  <CardContent className="p-4 space-y-3">
                    <div className="flex items-center gap-2">
                      <Input
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        placeholder="文件名稱（未填則沿用檔名）"
                        className="h-8 text-xs"
                      />
                      <Input
                        value={category}
                        onChange={(e) => setCategory(e.target.value)}
                        placeholder="分類"
                        className="h-8 text-xs w-28"
                      />
                    </div>

                    {uploadMode === 'file' ? (
                      <label className="flex flex-col items-center justify-center gap-1.5 border border-dashed border-slate-300 hover:border-slate-500 rounded-lg p-5 bg-slate-50/70 cursor-pointer transition-colors">
                        <UploadIcon className="w-5 h-5 text-slate-500" />
                        <div className="text-xs font-medium text-slate-800">
                          {selectedFile ? selectedFile.name : '點擊選取檔案上傳'}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          支援 PDF、Word（.docx）、Excel（.xlsx）、Markdown、TXT、CSV（上限 10 MB）
                        </div>
                        <input
                          type="file"
                          accept=".pdf,.docx,.xlsx,.xlsm,.txt,.md,.csv"
                          onChange={handleFilePick}
                          className="hidden"
                        />
                      </label>
                    ) : (
                      <textarea
                        rows={4}
                        spellCheck={false}
                        value={content}
                        onChange={(e) => setContent(e.target.value)}
                        placeholder="直接貼上部門 SOP 條文（內建個資防漏掃描，禁止貼入身分證字號或 API 金鑰）..."
                        className="w-full text-xs border border-slate-200 rounded-lg p-2.5 focus:outline-none focus:border-[#D5001C]"
                      />
                    )}

                    <Button
                      type="button"
                      onClick={handleUpload}
                      disabled={uploading}
                      className="w-full bg-slate-900 hover:bg-slate-800 text-white text-xs"
                    >
                      {uploading ? '正在解析並執行個資掃描...' : uploadMode === 'file' ? '解析檔案並切片入庫' : '執行個資掃描並切片入庫'}
                    </Button>
                  </CardContent>
                </Card>
              ) : (
                <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-3.5">
                  目前為一般同仁檢索權限，可查詢所屬事業體與集團共用文件。如需新增或更新知識庫檔案，請洽所屬事業體 AI 種子窗口。
                </div>
              )}
            </div>

        {/* Right 7 cols: RAG Hit Testing Inspector + Grounded Answer */}
        <Card className="lg:col-span-7">
          <CardHeader className="py-3 px-4 border-b border-slate-100">
            <CardTitle className="text-sm font-bold text-slate-900">
              知識庫問答與來源依據檢索
            </CardTitle>
          </CardHeader>
          <CardContent className="p-4 space-y-4">
            <div className="flex flex-wrap gap-1.5">
              {QUICK_QUERIES.map((q, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => void handleSearch(q)}
                  className="text-[11px] bg-slate-50 hover:bg-slate-100 text-slate-700 px-2.5 py-1 rounded-md text-left"
                >
                  {q.slice(0, 26)}...
                </button>
              ))}
            </div>

            <div className="flex gap-2">
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleSearch();
                }}
                placeholder="輸入業務問題，系統將依權限檢索規範並附上引用來源..."
                className="h-9 text-xs"
              />
              <Button
                type="button"
                onClick={() => void handleSearch()}
                disabled={searching}
                className="bg-[#D5001C] hover:bg-[#B00017] text-white text-xs shrink-0"
              >
                <SearchIcon className="w-4 h-4 mr-1.5" />
                {searching ? '查詢中...' : '查詢知識庫'}
              </Button>
            </div>

            {answer && (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-1.5">
                <div className="text-xs font-bold text-slate-900">
                  檢索答覆（附規範引用來源）
                </div>
                <pre className="whitespace-pre-wrap text-xs text-slate-800 leading-relaxed">{answer}</pre>
              </div>
            )}

            <div className="space-y-2">
              <div className="text-xs font-bold text-slate-800">
                參考依據來源（共 {hits.length} 筆）
              </div>
              {hits.length === 0 ? (
                <div className="text-xs text-slate-500 bg-slate-50 rounded-lg p-4">
                  尚未執行查詢，或目前權限範圍內查無對應規範條文。
                </div>
              ) : (
                hits.map((h) => (
                  <div key={h.id} className="border border-slate-200 rounded-lg p-3 bg-slate-50 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-bold text-slate-900">{h.doc_title}</span>
                        <Badge variant="secondary" className="text-[10px]">{h.business_unit}</Badge>
                        <span className="font-mono text-[11px] text-slate-500">#切片 {h.chunk_index}</span>
                      </div>
                      <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded bg-white border border-slate-200 text-[#D5001C]">
                        相關度 {Math.round(h.score * 100)}%
                      </span>
                    </div>
                    <p className="text-xs text-slate-700 leading-relaxed">{h.chunk_text}</p>
                  </div>
                ))
              )}
            </div>
          </CardContent>
        </Card>
      </div>
      </>
      )}
    </PageContainer>
  );
}
