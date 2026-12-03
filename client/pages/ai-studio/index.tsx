import { useState, useEffect, useRef, type ChangeEvent, type ReactElement } from 'react';
import { Link } from 'react-router';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { Button } from '#components/ui/button';
import { Badge } from '#components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '#components/ui/card';
import { Input } from '#components/ui/input';
import {
  YulonLoginGate,
  useYulonAuth,
  type YulonAuthUser,
} from '#components/YulonAuthBar';
import {
  PlusIcon,
  SaveIcon,
  SendIcon,
  CheckCircle2Icon,
  XCircleIcon,
  Wand2Icon,
  ExternalLinkIcon,
  CopyIcon,
  CheckIcon,
  Trash2Icon,
  Code2Icon,
  EyeIcon,
  RefreshCwIcon,
  MonitorIcon,
  TabletIcon,
  BookOpenIcon,
  UploadIcon,
  RotateCcwIcon,
  MessageSquareTextIcon,
  ShieldCheckIcon,
  XIcon,
} from 'lucide-react';

interface ArtifactRecord {
  id: string;
  title: string;
  description: string;
  business_unit: string;
  model: string;
  system_prompt: string;
  ui_prompt: string;
  ui_spec_json?: string;
  html_code: string;
  status: 'draft' | 'pending_review' | 'published' | 'rejected' | 'private_ready';
  visibility?: 'private' | 'bu' | 'group' | 'public';
  kb_doc_ids?: string | string[];
  owner_email?: string;
  reviewer_email?: string;
  review_note?: string;
  daily_quota?: number;
  daily_calls?: number;
  expires_at?: string;
  created_at?: string;
  updated_at?: string;
}

interface PromptAsset {
  id: string;
  name?: string;
  title?: string;
  business_unit?: string;
  content?: string;
  prompt_text?: string;
}

interface KbDocOption {
  id: string;
  title: string;
  business_unit: string;
  category: string;
  chunk_count: number;
}

function parseKbIds(raw: string | string[] | undefined): string[] {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.map(String) : [];
    } catch {
      return [];
    }
  }
  return [];
}

const BUSINESS_UNITS = [
  '裕隆集團總部',
  '數位發展處',
  '資訊暨資安處',
  '人資處',
  '裕日車',
  '裕融企業',
  '格上租車',
  '裕電俥電',
  '三義製造',
];

function createBlankArtifact(bu: string, ownerEmail: string, role?: string): ArtifactRecord {
  const isMember = role === 'member';
  return {
    id: `artifact-${Date.now()}`,
    title: '新建立的 AI 工具',
    description: '',
    business_unit: bu,
    model: 'qwen3.8-27b',
    system_prompt: '',
    ui_prompt: '',
    ui_spec_json: '',
    html_code: '',
    status: isMember ? 'private_ready' : 'draft',
    visibility: isMember ? 'private' : 'bu',
    kb_doc_ids: [],
    owner_email: ownerEmail,
    daily_quota: 50,
    daily_calls: 0,
  };
}

function statusLabel(status: ArtifactRecord['status'], visibility?: string): string {
  if (visibility === 'private' || status === 'private_ready') return '個人私有';
  if (status === 'published') return visibility === 'bu' ? '已發佈（單位）' : '已發佈（全集團）';
  if (status === 'pending_review') return '待審核';
  if (status === 'rejected') return '退回修訂';
  return '草稿';
}

export default function AiStudioPage(): ReactElement {
  const { user: activeUser, directory, ssoMode, loading: authLoading, login, logout } = useYulonAuth();

  const [artifacts, setArtifacts] = useState<ArtifactRecord[]>([]);
  const [current, setCurrent] = useState<ArtifactRecord>(createBlankArtifact('裕隆集團總部', ''));
  const [models, setModels] = useState<string[]>([
    'qwen3.8-27b',
  ]);
  const [promptAssets, setPromptAssets] = useState<PromptAsset[]>([]);
  const [kbDocs, setKbDocs] = useState<KbDocOption[]>([]);

  const [rightTab, setRightTab] = useState<'preview' | 'code'>('preview');
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);
  const [viewport, setViewport] = useState<'desktop' | 'tablet'>('desktop');
  const [previewKey, setPreviewKey] = useState<number>(0);

  const [loadingList, setLoadingList] = useState<boolean>(false);
  const [generating, setGenerating] = useState<boolean>(false);
  const [iterating, setIterating] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [reviewConfirmOpen, setReviewConfirmOpen] = useState<boolean>(false);
  const [reviewing, setReviewing] = useState<boolean>(false);
  const [copiedUrl, setCopiedUrl] = useState<boolean>(false);
  const [previousHtml, setPreviousHtml] = useState<string>('');
  const [streamStatus, setStreamStatus] = useState<string>('');
  const [chatPrompt, setChatPrompt] = useState<string>('');
  const [chatHistory, setChatHistory] = useState<Array<{ role: 'user' | 'assistant'; text: string }>>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [feedback, setFeedback] = useState<{
    type: 'info' | 'success' | 'error';
    text: string;
    showHomeLink?: boolean;
  } | null>(null);

  const loadDataForUser = async (u: YulonAuthUser) => {
    setLoadingList(true);
    try {
      const [artRes, qwenRes, promptRes, kbRes] = await Promise.all([
        fetch('/main/api/ai-hub/artifacts', { credentials: 'include' }),
        fetch('/main/api/ai-hub/qwen-status'),
        fetch('/main/api/ai-hub/prompts'),
        fetch('/main/api/kb/documents', { credentials: 'include' }),
      ]);

      if (qwenRes.ok) {
        const qwenJson = await qwenRes.json();
        if (Array.isArray(qwenJson.availableModels) && qwenJson.availableModels.length > 0) {
          setModels(qwenJson.availableModels);
        }
      }

      if (promptRes.ok) {
        const pJson = await promptRes.json();
        if (Array.isArray(pJson.data)) {
          setPromptAssets(pJson.data);
        }
      }

      if (kbRes.ok) {
        const kbJson = await kbRes.json();
        if (Array.isArray(kbJson.data)) {
          setKbDocs(kbJson.data);
        }
      }

      if (artRes.ok) {
        const artJson = await artRes.json();
        const list: ArtifactRecord[] = Array.isArray(artJson.data) ? artJson.data : [];
        setArtifacts(list);
        setCurrent(createBlankArtifact(u.bu, u.email, u.role));
        setPreviewKey((k) => k + 1);
      }
    } catch (e: any) {
      setFeedback({ type: 'error', text: '讀取資料失敗：' + (e.message || '未知錯誤') });
    } finally {
      setLoadingList(false);
    }
  };

  useEffect(() => {
    setFeedback(null);
    if (activeUser) {
      void loadDataForUser(activeUser);
    } else {
      setArtifacts([]);
      setKbDocs([]);
    }
  }, [activeUser?.email]);

  const handleNewArtifact = () => {
    if (!activeUser) return;
    const fresh = createBlankArtifact(activeUser.bu, activeUser.email, activeUser.role);
    setCurrent(fresh);
    setFeedback({
      type: 'info',
      text:
        activeUser.role === 'member'
          ? '已建立「個人私有」工具草稿，免審核即可儲存並於專屬連結使用。'
          : `已為「${activeUser.bu}」建立空白草稿，請填寫提示詞與畫面需求後生成介面。`,
    });
  };

  const handleSelectArtifact = (item: ArtifactRecord) => {
    setCurrent(item);
    setPreviousHtml('');
    setChatHistory([]);
    setPreviewKey((k) => k + 1);
    setFeedback(null);
  };

  const handleUploadHtmlFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 512 * 1024) {
      setFeedback({ type: 'error', text: 'HTML 檔案大小請控制在 512KB 以內。' });
      return;
    }
    const text = await file.text();
    if (!text.trim()) {
      setFeedback({ type: 'error', text: '上傳的檔案內容為空。' });
      return;
    }
    if (current.html_code) setPreviousHtml(current.html_code);
    const baseName = file.name.replace(/\.(html?|HTML?)$/, '');
    setCurrent((prev) => ({
      ...prev,
      title: prev.title === '新建立的 AI 工具' && baseName ? baseName : prev.title,
      html_code: text,
    }));
    setRightTab('preview');
    setPreviewKey((k) => k + 1);
    setFeedback({ type: 'success', text: `已載入本機 HTML 檔案「${file.name}」，可於右側直接預覽或繼續微調。` });
  };

  const streamFreeformHtml = async (params: {
    mode: 'create' | 'iterate';
    instruction?: string;
    history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  }): Promise<{
    html: string;
    uiSpec?: any;
    suggestedTitle?: string;
    suggestedDescription?: string;
    suggestedSystemPrompt?: string;
    elapsedSec?: string;
  } | null> => {
    if (!activeUser) return null;
    setStreamStatus('正在連線至內網模型建置工具介面...');
    const res = await fetch('/main/api/ai-hub/artifacts/generate-stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        id: current.id,
        title: current.title,
        business_unit: activeUser.role === 'group-admin' ? current.business_unit : activeUser.bu,
        model: current.model,
        system_prompt: current.system_prompt,
        ui_prompt: current.ui_prompt,
        current_html: current.html_code,
        current_spec: current.ui_spec_json || '',
        chat_history: params.history || chatHistory.slice(-4),
        instruction: params.instruction || '',
        mode: params.mode,
      }),
    });
    if (!res.ok || !res.body) {
      throw new Error('生成服務暫時忙碌，請稍後再試。');
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        try {
          const evt = JSON.parse(trimmed.slice(5).trim());
          if (evt.type === 'chunk') {
            setStreamStatus(`正在由 ${evt.model || 'qwen3.8-27b'} 設計介面... 已生成 ${evt.chars} 字（${evt.elapsedSec}s）`);
          } else if (evt.type === 'done' && evt.html_code) {
            return {
              html: evt.html_code,
              uiSpec: evt.ui_spec,
              suggestedTitle: evt.suggested_title,
              suggestedDescription: evt.suggested_description,
              suggestedSystemPrompt: evt.suggested_system_prompt,
              elapsedSec: evt.elapsedSec,
            };
          } else if (evt.type === 'error') {
            throw new Error(evt.error || '生成失敗');
          }
        } catch (parseErr: any) {
          if (parseErr?.message && !parseErr.message.includes('JSON')) throw parseErr;
        }
      }
    }
    return null;
  };

  const handleSendChatDesign = async (overrideInstruction?: string) => {
    if (!activeUser || iterating || generating) return;
    const instr = (overrideInstruction ?? chatPrompt).trim();
    if (!instr) return;
    if (!overrideInstruction) setChatPrompt('');
    const isCreate = !current.html_code.trim();
    const nextHistory = [...chatHistory, { role: 'user' as const, text: instr }];
    setChatHistory(nextHistory);
    if (isCreate) setGenerating(true);
    else setIterating(true);
    try {
      const result = await streamFreeformHtml({
        mode: isCreate ? 'create' : 'iterate',
        instruction: instr,
        history: nextHistory.slice(-4),
      });
      if (result?.html) {
        if (current.html_code && result.html !== current.html_code) {
          setPreviousHtml(current.html_code);
        }
        const nextRecord: ArtifactRecord = {
          ...current,
          title:
            current.title === '新建立的 AI 工具' && result.suggestedTitle
              ? result.suggestedTitle
              : current.title,
          description:
            !current.description.trim() && result.suggestedDescription
              ? result.suggestedDescription
              : current.description,
          system_prompt:
            !current.system_prompt.trim() && result.suggestedSystemPrompt
              ? result.suggestedSystemPrompt
              : current.system_prompt,
          ui_prompt: isCreate ? instr : current.ui_prompt || instr,
          ui_spec_json: result.uiSpec ? JSON.stringify(result.uiSpec) : current.ui_spec_json,
          html_code: result.html,
        };
        setCurrent(nextRecord);
        setRightTab('preview');
        setPreviewKey((k) => k + 1);
        // Silent draft sync so right-hand iframe test immediately reads latest system_prompt and kb_doc_ids
        try {
          await saveToDb(nextRecord);
        } catch {
          // ignore silent save error during preview
        }
        setChatHistory((prev) => [
          ...prev,
          {
            role: 'assistant',
            text: isCreate
              ? `已依需求建置工具並同步暫存草稿（耗時 ${result.elapsedSec || '-'}s），可於右側直接測試或繼續輸入調整需求。`
              : `已保留既有欄位並完成介面微調（耗時 ${result.elapsedSec || '-'}s）。`,
          },
        ]);
      } else {
        setChatHistory((prev) => [
          ...prev,
          { role: 'assistant', text: '未能取得完整更新，已保留原本畫面。' },
        ]);
      }
    } catch (err: any) {
      setChatHistory((prev) => [
        ...prev,
        { role: 'assistant', text: '生成或調整失敗：' + (err?.message || '網路異常') },
      ]);
    } finally {
      setGenerating(false);
      setIterating(false);
      setStreamStatus('');
    }
  };

  const handleUndoHtml = () => {
    if (!previousHtml) return;
    setCurrent((prev) => ({ ...prev, html_code: previousHtml }));
    setPreviousHtml('');
    setPreviewKey((k) => k + 1);
    setFeedback({ type: 'info', text: '已復原至上一版工具介面。' });
  };

  const handleToggleKbDoc = (docId: string) => {
    const existing = parseKbIds(current.kb_doc_ids);
    const next = existing.includes(docId) ? existing.filter((x) => x !== docId) : [...existing, docId];
    setCurrent((prev) => ({ ...prev, kb_doc_ids: next }));
  };

  const handleImportPromptAsset = (assetId: string) => {
    if (!assetId) return;
    const found = promptAssets.find((p) => String(p.id) === assetId);
    if (!found) return;
    const text = found.content || found.prompt_text || '';
    if (text) {
      setCurrent((prev) => ({ ...prev, system_prompt: text }));
      setFeedback({ type: 'info', text: `已從集團標準提示詞庫匯入：${found.title || found.name || found.id}` });
    }
  };

  const handleGenerate = async () => {
    if (!activeUser) return;
    setGenerating(true);
    setFeedback({ type: 'info', text: '正在由 AI 依需求自由設計介面，右側將即時更新...' });
    try {
      const result = await streamFreeformHtml({ mode: 'create' });
      if (result?.html) {
        if (current.html_code) setPreviousHtml(current.html_code);
        setCurrent((prev) => ({ ...prev, html_code: result.html }));
        setRightTab('preview');
        setPreviewKey((k) => k + 1);
        setFeedback({
          type: 'success',
          text: `已完成介面生成（耗時 ${result.elapsedSec || '-'}s），請於右側直接預覽並互動測試。`,
        });
      } else {
        setFeedback({ type: 'error', text: '介面生成未回傳完整 HTML，請稍後重試。' });
      }
    } catch (e: any) {
      setFeedback({ type: 'error', text: '生成請求發生錯誤：' + (e.message || '網路異常') });
    } finally {
      setGenerating(false);
      setStreamStatus('');
    }
  };

  const saveToDb = async (record: ArtifactRecord): Promise<ArtifactRecord | null> => {
    const rawVis = record.visibility || 'bu';
    const normalizedVis =
      activeUser?.role === 'member' && (rawVis === 'group' || rawVis === 'public') ? 'bu' : rawVis;
    const payload = {
      ...record,
      visibility: normalizedVis,
      kb_doc_ids: parseKbIds(record.kb_doc_ids),
    };
    const res = await fetch('/main/api/ai-hub/artifacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(payload),
    });
    const json = await res.json();
    if (!res.ok) {
      throw new Error(json.error || `HTTP ${res.status}`);
    }
    const saved: ArtifactRecord = json.data;
    setCurrent(saved);
    setArtifacts((prev) => {
      const idx = prev.findIndex((a) => a.id === saved.id);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = saved;
        return copy;
      }
      return [saved, ...prev];
    });
    return saved;
  };

  const handleSaveDraft = async () => {
    setSaving(true);
    try {
      const saved = await saveToDb(current);
      if (saved) {
        setPreviewKey((k) => k + 1);
        const kbCount = parseKbIds(saved.kb_doc_ids).length;
        setFeedback({
          type: 'success',
          text:
            saved.visibility === 'private'
              ? `已儲存至個人私有（已掛載 ${kbCount} 份知識庫），可於首頁「我的私有」開啟。`
              : `已儲存工具草稿（已掛載 ${kbCount} 份知識庫）。`,
          showHomeLink: saved.visibility === 'private',
        });
      }
    } catch (e: any) {
      setFeedback({ type: 'error', text: '儲存失敗：' + (e.message || '請稍後再試') });
    } finally {
      setSaving(false);
    }
  };

  const handleSubmitReview = () => {
    setReviewConfirmOpen(true);
  };

  const executeSubmitReview = async () => {
    setReviewConfirmOpen(false);
    setSubmitting(true);
    try {
      const saved = await saveToDb(current);
      if (!saved) return;
      const res = await fetch(`/main/api/ai-hub/artifacts/${encodeURIComponent(saved.id)}/submit-review`, {
        method: 'POST',
        credentials: 'include',
      });
      const json = await res.json();
      if (res.ok && json.data) {
        const updated: ArtifactRecord = json.data;
        setCurrent(updated);
        setArtifacts((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
        setFeedback({
          type: 'success',
          text: '已送交單位審核，核准後將出現在首頁。',
        });
      } else {
        setFeedback({ type: 'error', text: json.error || '提交審核失敗' });
      }
    } catch (e: any) {
      setFeedback({ type: 'error', text: '提交失敗：' + (e.message || '請稍後再試') });
    } finally {
      setSubmitting(false);
    }
  };

  const handleReviewDecision = async (decision: 'approve' | 'reject') => {
    setReviewing(true);
    try {
      const saved = await saveToDb(current);
      if (!saved) return;
      const res = await fetch(`/main/api/ai-hub/artifacts/${encodeURIComponent(saved.id)}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ decision }),
      });
      const json = await res.json();
      if (res.ok && json.data) {
        const updated: ArtifactRecord = json.data;
        setCurrent(updated);
        setArtifacts((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
        setFeedback({
          type: decision === 'approve' ? 'success' : 'info',
          text:
            decision === 'approve'
              ? `審核通過並已分享至首頁（90 天覆核到期日：${updated.expires_at}）。`
              : '已退回修訂，維護人調整後可重新提交審核。',
          showHomeLink: decision === 'approve',
        });
      } else {
        setFeedback({ type: 'error', text: json.error || '審核操作失敗' });
      }
    } catch (e: any) {
      setFeedback({ type: 'error', text: '審核異常：' + (e.message || '未知錯誤') });
    } finally {
      setReviewing(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!activeUser) return;
    try {
      const res = await fetch(`/main/api/ai-hub/artifacts/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (res.ok) {
        const nextList = artifacts.filter((a) => a.id !== id);
        setArtifacts(nextList);
        if (current.id === id) {
          setCurrent(nextList[0] || createBlankArtifact(activeUser.bu, activeUser.email, activeUser.role));
        }
        setFeedback({ type: 'info', text: `已刪除工具：${id}` });
      } else {
        const j = await res.json().catch(() => ({}));
        setFeedback({ type: 'error', text: j.error || '無權刪除' });
      }
    } catch (e: any) {
      setFeedback({ type: 'error', text: '刪除失敗：' + (e.message || '未知錯誤') });
    }
  };

  const publishedUrl = `${window.location.origin}/main/tools/${encodeURIComponent(current.id)}`;
  const canApprove = activeUser?.role === 'bu-reviewer' || activeUser?.role === 'group-admin';
  const isPrivateTool = current.visibility === 'private' || current.status === 'private_ready';
  const selectedKbIds = parseKbIds(current.kb_doc_ids);

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(publishedUrl);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      setFeedback({ type: 'error', text: '無法自動複製網址，請手動複製。' });
    }
  };

  return (
    <PageContainer className="max-w-none px-4 py-4 space-y-4">
      <PageHeader
        title="AI 工具建置中心"
        description="結合標準技能、知識庫依據與自然語言描述建置互動工具，支援個人私有與單位或全集團分享。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {activeUser && (
              <>
                <select
                  value={artifacts.some((a) => a.id === current.id) ? current.id : '__new__'}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '__new__') {
                      handleNewArtifact();
                    } else {
                      const found = artifacts.find((a) => a.id === val);
                      if (found) handleSelectArtifact(found);
                    }
                  }}
                  disabled={loadingList}
                  className="h-8 text-xs border border-slate-200 rounded-md px-2.5 bg-white text-slate-700 max-w-[220px]"
                >
                  <option value="__new__">＋ 建立新工具</option>
                  {artifacts.filter((a) => a.owner_email === activeUser.email).length > 0 && (
                    <optgroup label="我建立的工具">
                      {artifacts
                        .filter((a) => a.owner_email === activeUser.email)
                        .map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.title}（{statusLabel(a.status, a.visibility)}）
                          </option>
                        ))}
                    </optgroup>
                  )}
                  {canApprove && artifacts.filter((a) => a.status === 'pending_review' && a.owner_email !== activeUser.email).length > 0 && (
                    <optgroup label="待我審核">
                      {artifacts
                        .filter((a) => a.status === 'pending_review' && a.owner_email !== activeUser.email)
                        .map((a) => (
                          <option key={a.id} value={a.id}>
                            [待審] {a.title}（{a.business_unit}）
                          </option>
                        ))}
                    </optgroup>
                  )}
                </select>
                {artifacts.some((a) => a.id === current.id) && (
                  <button
                    type="button"
                    onClick={() => void handleDelete(current.id)}
                    title="刪除此工具"
                    className="p-1.5 rounded-md text-slate-400 hover:text-[#D5001C] hover:bg-slate-100 transition-colors"
                  >
                    <Trash2Icon className="w-4 h-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleNewArtifact}
                  title="新增空白草稿"
                  className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                >
                  <PlusIcon className="w-4 h-4" />
                </button>
                {isPrivateTool ? (
                  <>
                    <Button variant="outline" size="sm" onClick={handleSaveDraft} disabled={saving}>
                      <SaveIcon className="w-4 h-4 mr-1" />
                      {saving ? '儲存中...' : '儲存至我的私有'}
                    </Button>
                    <Link
                      to={`/tools/${encodeURIComponent(current.id)}`}
                      className="inline-flex items-center justify-center rounded-md text-xs font-medium bg-[#D5001C] hover:bg-[#B00017] h-8 px-3 text-white"
                    >
                      <ExternalLinkIcon className="w-3.5 h-3.5 mr-1" />
                      開啟私有工具
                    </Link>
                  </>
                ) : (
                  <>
                    {(current.status === 'draft' || current.status === 'rejected') && (
                      <>
                        <Button variant="outline" size="sm" onClick={handleSaveDraft} disabled={saving}>
                          <SaveIcon className="w-4 h-4 mr-1" />
                          {saving ? '儲存中...' : '儲存草稿'}
                        </Button>
                        <Button
                          size="sm"
                          onClick={handleSubmitReview}
                          disabled={submitting}
                          className="bg-[#D5001C] hover:bg-[#B00017] text-white"
                        >
                          <SendIcon className="w-4 h-4 mr-1" />
                          {submitting ? '送審中...' : '送審並分享至首頁'}
                        </Button>
                      </>
                    )}
                    {current.status === 'pending_review' && canApprove && (
                      <>
                        <Button variant="outline" size="sm" onClick={() => handleReviewDecision('reject')} disabled={reviewing}>
                          <XCircleIcon className="w-4 h-4 mr-1" />
                          退回
                        </Button>
                        <Button
                          size="sm"
                          onClick={() => handleReviewDecision('approve')}
                          disabled={reviewing}
                          className="bg-[#D5001C] hover:bg-[#B00017] text-white"
                        >
                          <CheckCircle2Icon className="w-4 h-4 mr-1" />
                          核准並上架首頁
                        </Button>
                      </>
                    )}
                    {current.status === 'published' && (
                      <>
                        <Button variant="outline" size="sm" onClick={handleSaveDraft} disabled={saving}>
                          <SaveIcon className="w-4 h-4 mr-1" />
                          更新儲存
                        </Button>
                        <Button variant="outline" size="sm" onClick={handleCopyUrl}>
                          {copiedUrl ? <CheckIcon className="w-4 h-4 mr-1 text-emerald-600" /> : <CopyIcon className="w-4 h-4 mr-1" />}
                          {copiedUrl ? '已複製' : '複製連結'}
                        </Button>
                        <Link
                          to={`/tools/${encodeURIComponent(current.id)}`}
                          className="inline-flex items-center justify-center rounded-md text-xs font-medium bg-[#D5001C] hover:bg-[#B00017] h-8 px-3 text-white"
                        >
                          <ExternalLinkIcon className="w-3.5 h-3.5 mr-1" />
                          開啟工具
                        </Link>
                      </>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        }
      />

      {authLoading ? (
        <div className="text-xs text-slate-500 py-8 text-center">正在驗證企業帳號狀態...</div>
      ) : !activeUser ? (
        <YulonLoginGate
          pageTitle="AI 工具建置中心"
          directory={directory}
          ssoMode={ssoMode}
          onLogin={login}
        />
      ) : (
        <>

      {feedback && (
        <div
          className={`text-xs px-3.5 py-2.5 rounded-lg border flex flex-wrap items-center justify-between gap-2 ${
            feedback.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-700'
              : feedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-slate-50 border-slate-200 text-slate-700'
          }`}
        >
          <span>{feedback.text}</span>
          {feedback.showHomeLink && (
            <a href="/main/" className="text-xs font-semibold underline hover:opacity-80">
              前往首頁檢視
            </a>
          )}
        </div>
      )}

      {/* Main Split-Pane Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <div className="lg:col-span-5 space-y-4">
          <Card>
            <CardHeader className="py-3 px-4 border-b border-slate-100 flex flex-row items-center justify-between">
              <CardTitle className="text-sm font-bold text-slate-900">
                1. 工具基本資訊與分享範圍
              </CardTitle>
              <button
                type="button"
                onClick={() => {
                  const next = !showAdvanced;
                  setShowAdvanced(next);
                  if (!next && rightTab === 'code') setRightTab('preview');
                }}
                className="text-[11px] text-slate-500 hover:text-slate-900 underline"
              >
                {showAdvanced ? '收合進階設定' : '回答規則與進階設定'}
              </button>
            </CardHeader>
            <CardContent className="p-4 space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">工具名稱</label>
                <Input
                  value={current.title}
                  onChange={(e) => setCurrent({ ...current, title: e.target.value })}
                  placeholder="輸入工具名稱（首頁卡片標題）"
                  className="h-8 text-xs"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">工具簡介（顯示於首頁卡片）</label>
                <Input
                  value={current.description}
                  onChange={(e) => setCurrent({ ...current, description: e.target.value })}
                  placeholder="一句話說明工具用途，生成時亦會自動建議"
                  className="h-8 text-xs"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">所屬單位</label>
                  <select
                    value={activeUser.role === 'group-admin' ? current.business_unit : activeUser.bu}
                    disabled={activeUser.role !== 'group-admin'}
                    onChange={(e) => setCurrent({ ...current, business_unit: e.target.value })}
                    className="w-full h-8 text-xs border border-slate-200 rounded-md px-2 bg-white disabled:bg-slate-100"
                  >
                    {BUSINESS_UNITS.map((bu) => (
                      <option key={bu} value={bu}>
                        {bu}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">分享範圍</label>
                  <select
                    value={
                      current.visibility === 'public'
                        ? 'group'
                        : current.visibility || (activeUser.role === 'member' ? 'private' : 'bu')
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      const nextVis: 'private' | 'bu' | 'group' =
                        val === 'private' ? 'private' : val === 'group' ? 'group' : 'bu';
                      setCurrent({
                        ...current,
                        visibility: nextVis,
                        status:
                          nextVis === 'private'
                            ? 'private_ready'
                            : current.status === 'private_ready'
                              ? 'draft'
                              : current.status,
                      });
                    }}
                    className="w-full h-8 text-xs border border-slate-200 rounded-md px-2 bg-white"
                  >
                    <option value="private">個人私有（僅本人可用，免審核）</option>
                    <option value="bu">僅限所屬單位（經單位審核後分享至首頁）</option>
                    {activeUser.role !== 'member' && (
                      <option value="group">全集團共享（經審核後上架至全集團首頁）</option>
                    )}
                  </select>
                </div>
              </div>

              <p className="text-[11px] text-slate-500">
                {isPrivateTool
                  ? '私有工具儲存後即可在首頁「我的私有」開啟，不開放予其他同仁。'
                  : current.visibility === 'bu'
                    ? `送審核准後將分享至首頁，僅「${activeUser.role === 'group-admin' ? current.business_unit : activeUser.bu}」同仁可見與開啟。`
                    : '送審核准後將上架至全集團首頁，供各事業體同仁使用。'}
              </p>

              {current.review_note && (
                <div className="text-[11px] text-slate-700 bg-amber-50 border border-amber-200 rounded-md px-3 py-1.5">
                  審核備註：{current.review_note}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="py-3 px-4 border-b border-slate-100 flex flex-row items-center justify-between gap-2">
              <CardTitle className="text-sm font-bold text-slate-900">
                2. 自然語言建置對話
              </CardTitle>
              <div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".html,.htm"
                  className="hidden"
                  onChange={(e) => void handleUploadHtmlFile(e)}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-700"
                >
                  <UploadIcon className="w-3.5 h-3.5" />
                  匯入自訂網頁檔
                </button>
              </div>
            </CardHeader>
            <CardContent className="p-4 space-y-3">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700">
                    掛載參考知識庫（已選 {selectedKbIds.length} 份）
                  </span>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => void loadDataForUser(activeUser)}
                      className="text-[11px] text-slate-500 hover:text-slate-900 inline-flex items-center gap-1"
                    >
                      <RefreshCwIcon className="w-3 h-3" />
                      同步文件
                    </button>
                    <a href="/main/ai-knowledge" className="text-[11px] text-slate-500 hover:text-slate-900 underline">
                      集團知識庫中心
                    </a>
                  </div>
                </div>
                {kbDocs.length === 0 ? (
                  <div className="text-[11px] text-slate-500">目前權限範圍內尚無可掛載的知識文件。</div>
                ) : (
                  <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                    {kbDocs.map((doc) => {
                      const checked = selectedKbIds.includes(doc.id);
                      return (
                        <button
                          key={doc.id}
                          type="button"
                          onClick={() => handleToggleKbDoc(doc.id)}
                          className={`text-[11px] px-2.5 py-1 rounded-full border transition-colors ${
                            checked
                              ? 'bg-slate-900 text-white border-slate-900'
                              : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                          }`}
                        >
                          {doc.title}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="border-t border-slate-100 pt-3 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5">
                    <MessageSquareTextIcon className="w-3.5 h-3.5 text-slate-500" />
                    {current.html_code ? '繼續對話微調工具' : '描述想開發的工具'}
                  </span>
                  <span className="text-[11px] text-slate-400">
                    {current.html_code ? '保留既有欄位增量修改' : '自動判斷版型並生成'}
                  </span>
                </div>

                {chatHistory.length === 0 ? (
                  <div className="rounded-lg bg-slate-50 border border-slate-200/80 p-3 text-[11px] text-slate-600 leading-relaxed">
                    直接用自然語言描述工具用途、輸入欄位或互動方式（例如分析上傳的 Excel／PDF 報表、多條件檢核清單、試算表或部門問答助手），送出後右側將即時建置可操作介面。
                  </div>
                ) : (
                  <div className="max-h-48 overflow-y-auto space-y-1.5 bg-slate-50 border border-slate-200/80 rounded-lg p-2.5 text-[11px]">
                    {chatHistory.map((m, idx) => (
                      <div
                        key={idx}
                        className={m.role === 'user' ? 'text-slate-900 font-medium' : 'text-slate-600'}
                      >
                        {m.role === 'user' ? '需求：' : '系統：'}
                        {m.text}
                      </div>
                    ))}
                  </div>
                )}

                <textarea
                  rows={3}
                  spellCheck={false}
                  value={chatPrompt}
                  onChange={(e) => setChatPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleSendChatDesign();
                    }
                  }}
                  placeholder={
                    current.html_code
                      ? '輸入修改指令（例：改成藍色配色、新增「備註」欄位、改為檔案上傳解析版型）...'
                      : '描述想做的工具功能與畫面需求（Enter 送出，Shift+Enter 換行）...'
                  }
                  className="w-full text-xs border border-slate-200 rounded-lg p-2.5 focus:outline-none focus:border-[#D5001C]"
                />
                <Button
                  type="button"
                  disabled={generating || iterating || !chatPrompt.trim()}
                  onClick={() => void handleSendChatDesign()}
                  className="w-full bg-slate-900 hover:bg-slate-800 text-white text-xs"
                >
                  <Wand2Icon className="w-4 h-4 mr-1.5" />
                  {generating || iterating
                    ? '正在建置與同步草稿...'
                    : current.html_code
                      ? '套用對話微調'
                      : '開始建置工具介面'}
                </Button>
              </div>
            </CardContent>
          </Card>

          {showAdvanced && (
            <Card>
              <CardHeader className="py-3 px-4 border-b border-slate-100 flex flex-row items-center justify-between">
                <CardTitle className="text-sm font-bold text-slate-900">
                  回答規則與進階設定
                </CardTitle>
                <div className="inline-flex items-center gap-1.5">
                  <BookOpenIcon className="w-3.5 h-3.5 text-slate-500" />
                  <select
                    defaultValue=""
                    disabled={promptAssets.length === 0}
                    onChange={(e) => {
                      handleImportPromptAsset(e.target.value);
                      e.target.value = '';
                    }}
                    className="h-7 text-[11px] border border-slate-200 rounded px-2 bg-slate-50 text-slate-700 disabled:opacity-60"
                  >
                    <option value="">
                      {promptAssets.length === 0 ? '目前尚無集團標準提示詞' : '從集團標準提示詞庫匯入...'}
                    </option>
                    {promptAssets.map((p) => (
                      <option key={p.id} value={String(p.id)}>
                        {p.title || p.name || p.id}
                      </option>
                    ))}
                  </select>
                </div>
              </CardHeader>
              <CardContent className="p-4 space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">AI 回答規則</label>
                  <textarea
                    rows={4}
                    spellCheck={false}
                    value={current.system_prompt}
                    onChange={(e) => setCurrent({ ...current, system_prompt: e.target.value })}
                    placeholder="輸入部門作業規範、回答原則或語氣要求..."
                    className="w-full text-xs border border-slate-200 rounded-lg p-2.5 focus:outline-none focus:border-[#D5001C]"
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    資安規範：請勿在指令中貼入身分證字號、客戶卡號、帳號密碼或任何 API 金鑰。
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">工具識別碼</label>
                    <Input
                      value={current.id}
                      onChange={(e) => setCurrent({ ...current, id: e.target.value })}
                      className="h-8 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">AI 模型</label>
                    <select
                      value={current.model}
                      onChange={(e) => setCurrent({ ...current, model: e.target.value })}
                      className="w-full h-8 text-xs font-mono border border-slate-200 rounded-md px-2 bg-white"
                    >
                      {models.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">每日呼叫上限</label>
                    <Input
                      type="number"
                      min={1}
                      max={500}
                      value={current.daily_quota ?? 50}
                      onChange={(e) => setCurrent({ ...current, daily_quota: Number(e.target.value || 50) })}
                      className="h-8 text-xs font-mono"
                    />
                  </div>
                </div>

                <div className="text-[11px] text-slate-500 flex flex-wrap justify-between gap-2">
                  <span>維護人：{current.owner_email || activeUser.email}</span>
                  <span>今日用量：{current.daily_calls ?? 0} / {current.daily_quota ?? 50}</span>
                  <span>90 天覆核日：{isPrivateTool ? '私有免覆核' : (current.expires_at || '尚未發佈')}</span>
                </div>
              </CardContent>
            </Card>
          )}
        </div>

        {/* Right Pane: Sandboxed Canvas Preview */}
        <div className="lg:col-span-7">
          <Card className="overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setRightTab('preview')}
                  className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-md ${
                    rightTab === 'preview'
                      ? 'bg-white text-slate-900 shadow-sm border border-slate-200'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <EyeIcon className="w-3.5 h-3.5" />
                  介面預覽
                </button>
                {showAdvanced && (
                  <button
                    type="button"
                    onClick={() => setRightTab('code')}
                    className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-md ${
                      rightTab === 'code'
                        ? 'bg-white text-slate-900 shadow-sm border border-slate-200'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Code2Icon className="w-3.5 h-3.5" />
                    檢視原始碼
                  </button>
                )}
                <Badge variant={current.status === 'published' ? 'default' : 'secondary'} className="text-[11px]">
                  {statusLabel(current.status, current.visibility)}
                </Badge>
              </div>

              <div className="flex items-center gap-1.5">
                {rightTab === 'preview' && (
                  <>
                    <button
                      type="button"
                      onClick={() => setViewport('desktop')}
                      className={`p-1.5 rounded border text-xs ${
                        viewport === 'desktop'
                          ? 'bg-white border-slate-300 text-slate-900'
                          : 'border-transparent text-slate-500 hover:text-slate-800'
                      }`}
                      title="桌面寬度"
                    >
                      <MonitorIcon className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewport('tablet')}
                      className={`p-1.5 rounded border text-xs ${
                        viewport === 'tablet'
                          ? 'bg-white border-slate-300 text-slate-900'
                          : 'border-transparent text-slate-500 hover:text-slate-800'
                      }`}
                      title="平板寬度"
                    >
                      <TabletIcon className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewKey((k) => k + 1)}
                      className="p-1.5 rounded border border-slate-200 bg-white text-slate-600 hover:text-slate-900"
                      title="重新載入預覽"
                    >
                      <RefreshCwIcon className="w-3.5 h-3.5" />
                    </button>
                    {previousHtml && (
                      <button
                        type="button"
                        onClick={handleUndoHtml}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 bg-white text-[11px] text-slate-600 hover:text-slate-900"
                        title="復原上一版"
                      >
                        <RotateCcwIcon className="w-3 h-3" />
                        復原上一版
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>

            <div className="relative bg-slate-50/70 min-h-[680px] flex justify-center p-2">
              {(generating || iterating) && streamStatus && (
                <div className="absolute inset-x-6 top-6 z-10 rounded-xl bg-slate-900/90 text-white px-4 py-2.5 text-xs flex items-center justify-between shadow-lg">
                  <span>{streamStatus}</span>
                  <RefreshCwIcon className="w-3.5 h-3.5 animate-spin shrink-0 ml-2" />
                </div>
              )}
              {rightTab === 'preview' ? (
                current.html_code ? (
                  <iframe
                    key={previewKey}
                    title={current.title}
                    srcDoc={current.html_code}
                    sandbox="allow-scripts allow-forms allow-same-origin allow-downloads allow-modals allow-popups"
                    className={`bg-white rounded-lg shadow-sm border border-slate-300 h-[660px] transition-all ${
                      viewport === 'desktop' ? 'w-full' : 'w-[768px] max-w-full'
                    }`}
                  />
                ) : (
                  <div className="flex flex-col items-center justify-center text-center p-8 text-slate-500 space-y-2">
                    <p className="text-sm font-semibold text-slate-700">尚未生成工具介面</p>
                    <p className="text-xs max-w-sm">
                      在左側對話框描述您想建立的工具用途與欄位需求，送出後即可於此即時預覽與測試。
                    </p>
                  </div>
                )
              ) : (
                <textarea
                  spellCheck={false}
                  value={current.html_code}
                  onChange={(e) => setCurrent({ ...current, html_code: e.target.value })}
                  className="w-full h-[660px] font-mono text-xs bg-slate-950 text-slate-100 rounded-lg p-4 border border-slate-800 focus:outline-none"
                />
              )}
            </div>
          </Card>
        </div>
      </div>
      {reviewConfirmOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheckIcon className="w-4 h-4 text-[#D5001C]" />
                <h3 className="text-sm font-bold text-slate-900">送審與分享確認</h3>
              </div>
              <button
                type="button"
                onClick={() => setReviewConfirmOpen(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <XIcon className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs text-slate-700">
              <div className="rounded-lg bg-slate-50 border border-slate-200/80 p-3 space-y-2">
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">工具名稱</span>
                  <span className="font-semibold text-slate-900 text-right">{current.title}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">分享對象</span>
                  <span className="font-semibold text-slate-900 text-right">
                    {current.visibility === 'bu'
                      ? `僅限 ${activeUser.role === 'group-admin' ? current.business_unit : activeUser.bu}`
                      : '全集團共享'}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">掛載知識庫</span>
                  <span className="text-slate-900 text-right">
                    {selectedKbIds.length === 0
                      ? '未掛載'
                      : kbDocs
                          .filter((d) => selectedKbIds.includes(d.id))
                          .map((d) => d.title)
                          .join('、') || `${selectedKbIds.length} 份文件`}
                  </span>
                </div>
              </div>
              <p className="text-[11px] text-slate-500 leading-relaxed">
                送審後系統將自動檢查並攔截機敏個資與憑證；經主管核准後，此工具將顯示於對應範圍的首頁。
              </p>
            </div>
            <div className="px-5 py-3.5 border-t border-slate-100 flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setReviewConfirmOpen(false)}>
                返回調整
              </Button>
              <Button
                size="sm"
                onClick={() => void executeSubmitReview()}
                className="bg-[#D5001C] hover:bg-[#B00017] text-white"
              >
                確認送審
              </Button>
            </div>
          </div>
        </div>
      )}
      </>
      )}
    </PageContainer>
  );
}
