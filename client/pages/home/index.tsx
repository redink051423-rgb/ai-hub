import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import { Link } from 'react-router';
import {
  BookOpenIcon,
  BotIcon,
  Building2Icon,
  LayersIcon,
  LayoutGridIcon,
  ListIcon,
  LockIcon,
  MessageSquareTextIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  SendIcon,
  ServerIcon,
  ShieldCheckIcon,
  SparklesIcon,
  UsersIcon,
  XIcon,
} from 'lucide-react';
import { PageContainer } from '#components/page-container';

interface PortalApp {
  id: string;
  title: string;
  bu: string;
  group: string;
  visibility?: 'bu' | 'group' | 'private';
  author: string;
  desc: string;
  url: string;
  external: boolean;
  iconKey: string;
  colorTone: string;
}

interface PortalKpi {
  id: string;
  title: string;
  value: string;
  unit: string;
  delta: string;
  tone: string;
  subtitle: string;
  updatedAt: string;
}

interface PortalData {
  apps: PortalApp[];
  privateApps: PortalApp[];
  kpis: PortalKpi[];
  favorites: string[];
  kpiIds: string[];
  defaultKpiIds: string[];
  fetchedAt: string;
  user: {
    email: string;
    display_name: string;
    bu: string;
    role_label: string;
  } | null;
}

const GROUP_META: Record<string, { desc: string; dotColor: string }> = {
  公用: {
    desc: '跨單位皆可使用的共通 AI 與數位協作工具',
    dotColor: 'text-sky-500',
  },
  數位發展處: {
    desc: '提案價值評估、流程自動化與轉型試點工具',
    dotColor: 'text-blue-500',
  },
  資訊暨資安處: {
    desc: '系統架構審查、風險分級與個資合規檢核工具',
    dotColor: 'text-rose-500',
  },
  人資處: {
    desc: '招募職缺設計、面談題庫與規章問答工具',
    dotColor: 'text-emerald-500',
  },
  跨事業體: {
    desc: '各子公司共享之標準化業務與客服協作應用',
    dotColor: 'text-amber-500',
  },
  我的私有: {
    desc: '僅建立者本人可見之個人專屬工具',
    dotColor: 'text-slate-500',
  },
};

const GROUP_ORDER = ['公用', '數位發展處', '資訊暨資安處', '人資處', '跨事業體'];

const ICON_BG: Record<string, string> = {
  blue: 'bg-gradient-to-br from-sky-400 to-blue-600 text-white',
  sky: 'bg-gradient-to-br from-cyan-400 to-sky-600 text-white',
  indigo: 'bg-gradient-to-br from-indigo-400 to-violet-600 text-white',
  emerald: 'bg-gradient-to-br from-emerald-400 to-teal-600 text-white',
  rose: 'bg-gradient-to-br from-rose-400 to-red-600 text-white',
  amber: 'bg-gradient-to-br from-amber-400 to-orange-600 text-white',
  slate: 'bg-gradient-to-br from-slate-500 to-slate-700 text-white',
};

const KPI_NUM_COLOR: Record<string, string> = {
  blue: 'text-sky-600',
  sky: 'text-sky-600',
  indigo: 'text-indigo-600',
  emerald: 'text-emerald-600',
  rose: 'text-rose-600',
  amber: 'text-amber-600',
  slate: 'text-slate-700',
};

const KPI_BADGE_COLOR: Record<string, string> = {
  blue: 'bg-sky-50 text-sky-700',
  sky: 'bg-sky-50 text-sky-700',
  indigo: 'bg-indigo-50 text-indigo-700',
  emerald: 'bg-emerald-50 text-emerald-700',
  rose: 'bg-rose-50 text-rose-700',
  amber: 'bg-amber-50 text-amber-700',
  slate: 'bg-slate-100 text-slate-600',
};

function renderAppIcon(iconKey: string, sizeClass = 'w-5 h-5'): ReactElement {
  switch (iconKey) {
    case 'book':
      return <BookOpenIcon className={sizeClass} />;
    case 'server':
      return <ServerIcon className={sizeClass} />;
    case 'layers':
      return <LayersIcon className={sizeClass} />;
    case 'sparkles':
      return <SparklesIcon className={sizeClass} />;
    case 'shield':
      return <ShieldCheckIcon className={sizeClass} />;
    case 'users':
      return <UsersIcon className={sizeClass} />;
    case 'building':
      return <Building2Icon className={sizeClass} />;
    case 'lock':
      return <LockIcon className={sizeClass} />;
    default:
      return <BotIcon className={sizeClass} />;
  }
}

export default function HomePage(): ReactElement {
  const [data, setData] = useState<PortalData | null>(null);
  const [loading, setLoading] = useState(true);
  const [topTab, setTopTab] = useState<'landing' | 'readme'>('landing');
  const [searchQuery, setSearchQuery] = useState('');
  const [layoutMode, setLayoutMode] = useState<'byGroup' | 'flat'>('byGroup');
  const [selectedCategory, setSelectedCategory] = useState<string>('全部');
  const [viewMode, setViewMode] = useState<'card' | 'list'>('card');

  const [favoriteIds, setFavoriteIds] = useState<string[]>([]);
  const [kpiIds, setKpiIds] = useState<string[]>([]);

  // Shortcuts modal
  const [favModalOpen, setFavModalOpen] = useState(false);
  const [draftFavIds, setDraftFavIds] = useState<string[]>([]);
  const [favSearch, setFavSearch] = useState('');

  // KPI modal
  const [kpiModalOpen, setKpiModalOpen] = useState(false);
  const [draftKpiIds, setDraftKpiIds] = useState<string[]>([]);
  const [kpiSearch, setKpiSearch] = useState('');

  // Floating AI Assistant Drawer
  const [chatOpen, setChatOpen] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [messages, setMessages] = useState<Array<{ role: 'user' | 'assistant'; text: string }>>([
    {
      role: 'assistant',
      text: '你好，我是總管理處 AI 助理。你可以詢問現有部門工具、比較各單位審批規範，或請我協助草擬工作提示詞。',
    },
  ]);

  const loadPortalData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/main/api/ai-hub/portal-data', { credentials: 'include' });
      if (!res.ok) return;
      const json: PortalData = await res.json();
      setData(json);
      setFavoriteIds(json.favorites || []);
      setKpiIds(json.kpiIds || json.defaultKpiIds || []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPortalData();
  }, [loadPortalData]);

  const allApps = useMemo(() => {
    if (!data) return [];
    return [...data.apps, ...data.privateApps];
  }, [data]);

  const shortcutApps = useMemo(() => {
    return favoriteIds.map((id) => allApps.find((a) => a.id === id) || null);
  }, [favoriteIds, allApps]);

  const visibleKpis = useMemo(() => {
    if (!data) return [];
    return kpiIds
      .map((id) => data.kpis.find((k) => k.id === id))
      .filter((k): k is PortalKpi => Boolean(k));
  }, [data, kpiIds]);

  const filteredApps = useMemo(() => {
    if (!data) return [];
    const q = searchQuery.trim().toLowerCase();
    const pool = selectedCategory === '我的私有' ? data.privateApps : data.apps;
    return pool.filter((a) => {
      const matchCat =
        selectedCategory === '全部' ||
        selectedCategory === '我的私有' ||
        a.group === selectedCategory;
      const matchQ =
        !q ||
        a.title.toLowerCase().includes(q) ||
        a.desc.toLowerCase().includes(q) ||
        a.author.toLowerCase().includes(q) ||
        a.bu.toLowerCase().includes(q);
      return matchCat && matchQ;
    });
  }, [data, searchQuery, selectedCategory]);

  const groupedApps = useMemo(() => {
    const groups: Array<{ name: string; items: PortalApp[] }> = [];
    const order = selectedCategory === '我的私有' ? ['我的私有'] : GROUP_ORDER;
    for (const gName of order) {
      const items = filteredApps.filter((a) => a.group === gName);
      if (items.length > 0) groups.push({ name: gName, items });
    }
    return groups;
  }, [filteredApps, selectedCategory]);

  const openFavModal = () => {
    setDraftFavIds([...favoriteIds]);
    setFavSearch('');
    setFavModalOpen(true);
  };

  const saveFavModal = async () => {
    const next = draftFavIds.slice(0, 6);
    setFavoriteIds(next);
    setFavModalOpen(false);
    await fetch('/main/api/ai-hub/marketplace/favorites', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ app_ids: next }),
    }).catch(() => undefined);
  };

  const openKpiModal = () => {
    setDraftKpiIds([...kpiIds]);
    setKpiSearch('');
    setKpiModalOpen(true);
  };

  const saveKpiModal = async () => {
    const next = draftKpiIds.slice(0, 6);
    setKpiIds(next);
    setKpiModalOpen(false);
    await fetch('/main/api/ai-hub/portal/kpi-prefs', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ kpi_ids: next }),
    }).catch(() => undefined);
  };

  const handleSendChat = async () => {
    const text = chatInput.trim();
    if (!text || chatBusy) return;
    setChatInput('');
    setMessages((prev) => [...prev, { role: 'user', text }]);
    setChatBusy(true);
    try {
      const res = await fetch('/main/api/ai-hub/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          model: 'qwen3.8-27b',
          systemPrompt:
            '你是裕隆集團總管理處 AI Hub 專屬助理，全程以簡潔專業的臺灣繁體中文回答，禁止使用 Emoji。',
          message: text,
        }),
      });
      const json = await res.json();
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', text: json.reply || json.error || '目前無法取得回覆，請稍後再試。' },
      ]);
    } catch {
      setMessages((prev) => [...prev, { role: 'assistant', text: '連線異常，請稍後再試。' }]);
    } finally {
      setChatBusy(false);
    }
  };

  const categories = ['全部', '公用', '數位發展處', '資訊暨資安處', '人資處', '跨事業體', '我的私有'];

  return (
    <PageContainer className="max-w-none px-0 py-0 bg-[#F7F9FC] min-h-screen">
      {/* Sub-navigation Bar matching Landing Page / Readme */}
      <div className="bg-white border-b border-slate-200/80 px-6 flex items-center justify-between">
        <div className="flex items-center gap-6">
          <button
            type="button"
            onClick={() => setTopTab('landing')}
            className={`py-2.5 text-xs font-medium border-b-2 transition-colors ${
              topTab === 'landing'
                ? 'border-sky-600 text-sky-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            首頁總覽
          </button>
          <button
            type="button"
            onClick={() => setTopTab('readme')}
            className={`py-2.5 text-xs font-medium border-b-2 transition-colors ${
              topTab === 'readme'
                ? 'border-sky-600 text-sky-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            使用指南
          </button>
        </div>
        <Link
          to="/ai-studio"
          className="text-xs font-medium text-sky-700 hover:text-sky-800 inline-flex items-center gap-1 py-1.5"
        >
          <PlusIcon className="w-3.5 h-3.5" />
          建立 AI 工具
        </Link>
      </div>

      {topTab === 'readme' ? (
        <div className="max-w-4xl mx-auto px-6 py-8">
          <div className="bg-white border border-slate-200/80 rounded-2xl p-6 space-y-5">
            <div>
              <span className="inline-block text-[11px] font-medium text-sky-700 bg-sky-50 px-2.5 py-1 rounded-full">
                總管理處 AI Hub 使用指南
              </span>
              <h1 className="text-xl font-bold text-slate-900 mt-3">
                從日常小工具到跨處室治理的統一協作入口
              </h1>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs text-slate-600 leading-relaxed">
              <div className="p-4 rounded-xl bg-slate-50 space-y-1.5">
                <div className="font-semibold text-slate-900">1. 個人捷徑與 KPI</div>
                <p>點選首頁右上角鉛筆圖示，可自由釘選 6 個最常用工具與 6 張個人關注指標，設定會自動儲存在您的帳號下。</p>
              </div>
              <div className="p-4 rounded-xl bg-slate-50 space-y-1.5">
                <div className="font-semibold text-slate-900">2. 建立與送審工具</div>
                <p>透過「建立 AI 工具」即可用自然語言產生互動介面；個人私有工具免審核即用，公開工具須經處室主管核准上架。</p>
              </div>
              <div className="p-4 rounded-xl bg-slate-50 space-y-1.5">
                <div className="font-semibold text-slate-900">3. 知識庫與 90 天覆核</div>
                <p>已發佈工具可掛載集團知識庫文件作為依據，並納入每 90 天一次的週期覆核機制，確保內容正確與資安合規。</p>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="max-w-[1440px] mx-auto px-6 py-5 space-y-6">
          {/* Ice-Blue Hero Banner with Right-Side 2x3 Shortcuts */}
          <section className="relative overflow-hidden rounded-2xl border border-sky-100 bg-gradient-to-r from-[#EDF6FC] via-[#F4F9FD] to-[#EAF4FC] px-7 py-6">
            <div className="pointer-events-none absolute -right-12 -top-12 h-64 w-64 rounded-full bg-sky-200/35 blur-2xl" />
            <div className="relative grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
              <div className="lg:col-span-6 space-y-3">
                <span className="inline-block text-[11px] font-medium text-sky-700 bg-white/90 border border-sky-100 px-3 py-1 rounded-full">
                  總管理處 AI Hub
                </span>
                <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 tracking-tight">
                  讓每天，從這裡開始。
                </h1>
                <p className="text-xs text-slate-600">
                  把常用工具放在手邊，讓每一天的協作更順手。
                </p>
                <div className="pt-1 max-w-md relative">
                  <SearchIcon className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="搜尋工具、作者或用途"
                    className="w-full h-10 pl-10 pr-4 text-xs bg-white border border-slate-200/90 rounded-full shadow-xs focus:outline-none focus:border-sky-400"
                  />
                </div>
              </div>

              {/* Right 2x3 Personal Shortcuts */}
              <div className="lg:col-span-6 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700">我的捷徑</span>
                  <button
                    type="button"
                    onClick={openFavModal}
                    title="編輯我的捷徑"
                    className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-white/70 transition-colors"
                  >
                    <PencilIcon className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {Array.from({ length: 6 }).map((_, idx) => {
                    const app = shortcutApps[idx];
                    if (!app) {
                      return (
                        <button
                          key={`empty-fav-${idx}`}
                          type="button"
                          onClick={openFavModal}
                          className="h-[76px] rounded-xl border border-dashed border-sky-200/90 bg-white/55 hover:bg-white/90 text-slate-400 hover:text-sky-600 flex flex-col items-center justify-center gap-1 text-[11px] transition-colors"
                        >
                          <PlusIcon className="w-4 h-4" />
                          <span>加入 App</span>
                        </button>
                      );
                    }
                    const iconCls = ICON_BG[app.colorTone] || ICON_BG.blue;
                    const cardInner = (
                      <div className="h-[76px] rounded-xl bg-white/90 hover:bg-white border border-white shadow-xs px-3 py-2 flex flex-col items-center justify-center gap-1.5 transition-all hover:shadow-sm">
                        <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${iconCls}`}>
                          {renderAppIcon(app.iconKey, 'w-4 h-4')}
                        </div>
                        <span className="text-[11px] font-medium text-slate-800 truncate w-full text-center">
                          {app.title}
                        </span>
                      </div>
                    );
                    return app.external ? (
                      <a key={app.id} href={app.url} target="_blank" rel="noreferrer">
                        {cardInner}
                      </a>
                    ) : (
                      <Link key={app.id} to={app.url}>
                        {cardInner}
                      </Link>
                    );
                  })}
                </div>
              </div>
            </div>
          </section>

          {/* 6-Card Personal KPI Strip */}
          <section className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xs font-semibold text-slate-700">我的觀察數據</h2>
              <div className="flex items-center gap-3 text-[11px] text-slate-500">
                <span>讀取於 {data?.fetchedAt || '--:--:--'}</span>
                <button
                  type="button"
                  onClick={() => void loadPortalData()}
                  className="inline-flex items-center gap-1 hover:text-slate-900"
                >
                  <RefreshCwIcon className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
                  重新整理
                </button>
                <button
                  type="button"
                  onClick={openKpiModal}
                  title="編輯我的 KPI"
                  className="p-1 rounded hover:bg-slate-200/70 text-slate-500 hover:text-slate-900"
                >
                  <PencilIcon className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
              {visibleKpis.map((kpi) => (
                <div
                  key={kpi.id}
                  className="bg-white rounded-xl border border-slate-200/75 px-4 py-3.5 flex flex-col justify-between min-h-[124px]"
                >
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-slate-600 truncate">{kpi.title}</div>
                    <div className="flex items-baseline gap-1.5 flex-wrap">
                      <span className={`text-2xl font-bold font-mono ${KPI_NUM_COLOR[kpi.tone] || 'text-slate-900'}`}>
                        {kpi.value}
                      </span>
                      <span className="text-[11px] text-slate-500">{kpi.unit}</span>
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${
                          KPI_BADGE_COLOR[kpi.tone] || KPI_BADGE_COLOR.slate
                        }`}
                      >
                        {kpi.delta}
                      </span>
                    </div>
                  </div>
                  <div className="pt-2 space-y-0.5">
                    <div className="text-[10px] text-slate-500 truncate">{kpi.subtitle}</div>
                    <div className="text-[10px] text-slate-400">資料 {kpi.updatedAt}</div>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* | Apps Grouped Directory */}
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="w-1 h-4 bg-sky-600 rounded-full inline-block" />
                <h2 className="text-sm font-bold text-slate-900">Apps</h2>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-slate-500 bg-white border border-slate-200 rounded-full px-3 py-1">
                  共 {filteredApps.length} 項
                </span>
                <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
                  <button
                    type="button"
                    onClick={() => setViewMode('list')}
                    className={`p-1.5 rounded-md ${
                      viewMode === 'list' ? 'bg-sky-50 text-sky-700' : 'text-slate-500 hover:text-slate-800'
                    }`}
                    title="列表檢視"
                  >
                    <ListIcon className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('card')}
                    className={`p-1.5 rounded-md ${
                      viewMode === 'card' ? 'bg-sky-50 text-sky-700' : 'text-slate-500 hover:text-slate-800'
                    }`}
                    title="卡片檢視"
                  >
                    <LayoutGridIcon className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>

            {/* Filter Pill Bar: 依功能 / Category Pills / 依應用 */}
            <div className="inline-flex flex-wrap items-center gap-1 bg-white border border-slate-200/80 rounded-xl p-1">
              <button
                type="button"
                onClick={() => setLayoutMode('byGroup')}
                className={`text-[11px] px-2.5 py-1 rounded-lg font-medium ${
                  layoutMode === 'byGroup' ? 'bg-sky-50 text-sky-700' : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                依功能
              </button>
              <span className="text-slate-200 mx-0.5">|</span>
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`text-[11px] px-2.5 py-1 rounded-lg transition-colors ${
                    selectedCategory === cat
                      ? 'bg-slate-900 text-white font-medium'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {cat}
                </button>
              ))}
              <span className="text-slate-200 mx-0.5">|</span>
              <button
                type="button"
                onClick={() => setLayoutMode('flat')}
                className={`text-[11px] px-2.5 py-1 rounded-lg font-medium ${
                  layoutMode === 'flat' ? 'bg-sky-50 text-sky-700' : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                依應用
              </button>
            </div>

            {filteredApps.length === 0 ? (
              <div className="bg-white border border-slate-200/80 rounded-xl py-10 text-center text-xs text-slate-400">
                目前篩選條件下尚無對應應用
              </div>
            ) : layoutMode === 'flat' ? (
              <AppCollectionView apps={filteredApps} viewMode={viewMode} />
            ) : (
              <div className="space-y-6">
                {groupedApps.map((g) => {
                  const meta = GROUP_META[g.name] || { desc: '', dotColor: 'text-slate-400' };
                  return (
                    <div key={g.name} className="space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <span className={`w-6 h-6 rounded-lg bg-white border border-slate-200/80 flex items-center justify-center ${meta.dotColor}`}>
                            <PlusIcon className="w-3.5 h-3.5" />
                          </span>
                          <div>
                            <div className="text-xs font-bold text-slate-900">{g.name}</div>
                            {meta.desc && <div className="text-[11px] text-slate-500">{meta.desc}</div>}
                          </div>
                        </div>
                        <span className="text-[11px] text-slate-500 bg-white border border-slate-200/80 rounded-full px-2.5 py-0.5">
                          {g.items.length} 項
                        </span>
                      </div>
                      <AppCollectionView apps={g.items} viewMode={viewMode} />
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Floating Bottom-Right AI Assistant Button & Drawer */}
      <button
        type="button"
        onClick={() => setChatOpen((v) => !v)}
        title="總管理處 AI 助理"
        className="fixed bottom-6 right-6 z-40 w-12 h-12 rounded-full bg-sky-600 hover:bg-sky-700 text-white shadow-lg flex items-center justify-center transition-transform hover:scale-105"
      >
        <MessageSquareTextIcon className="w-5 h-5" />
      </button>

      {chatOpen && (
        <div className="fixed bottom-20 right-6 z-40 w-80 sm:w-96 bg-white border border-slate-200 rounded-2xl shadow-xl overflow-hidden flex flex-col h-[460px]">
          <div className="px-4 py-3 bg-slate-900 text-white flex items-center justify-between">
            <div className="text-xs font-semibold">總管理處 AI 助理</div>
            <button type="button" onClick={() => setChatOpen(false)} className="text-slate-300 hover:text-white">
              <XIcon className="w-4 h-4" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-3.5 space-y-2.5 bg-slate-50 text-xs">
            {messages.map((m, i) => (
              <div
                key={i}
                className={
                  m.role === 'user'
                    ? 'ml-8 bg-slate-900 text-white rounded-xl px-3 py-2 leading-relaxed'
                    : 'mr-6 bg-white border border-slate-200 text-slate-800 rounded-xl px-3 py-2 leading-relaxed whitespace-pre-wrap'
                }
              >
                {m.text}
              </div>
            ))}
          </div>
          <div className="p-2.5 bg-white border-t border-slate-200 flex gap-2">
            <input
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleSendChat();
              }}
              placeholder="輸入問題..."
              className="flex-1 text-xs border border-slate-200 rounded-lg px-3 py-1.5 focus:outline-none focus:border-sky-500"
            />
            <button
              type="button"
              disabled={chatBusy}
              onClick={() => void handleSendChat()}
              className="bg-sky-600 hover:bg-sky-700 text-white px-3 py-1.5 rounded-lg text-xs inline-flex items-center gap-1 disabled:opacity-50"
            >
              <SendIcon className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Modal 1: 編輯我的捷徑 (6 Slots) */}
      {favModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-4xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-start justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">編輯我的捷徑 · {draftFavIds.length}/6</h3>
                <p className="text-[11px] text-slate-500 mt-0.5">最多選擇六個 App，點選下方卡片即可加入首頁捷徑。</p>
              </div>
              <button type="button" onClick={() => setFavModalOpen(false)} className="text-slate-400 hover:text-slate-700">
                <XIcon className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <div className="grid grid-cols-3 sm:grid-cols-6 gap-2.5">
                {Array.from({ length: 6 }).map((_, idx) => {
                  const id = draftFavIds[idx];
                  const app = id ? allApps.find((a) => a.id === id) : null;
                  if (!app) {
                    return (
                      <div
                        key={`slot-${idx}`}
                        className="relative h-20 rounded-xl border border-dashed border-slate-200 flex flex-col items-center justify-center text-[11px] text-slate-400 gap-1"
                      >
                        <span className="absolute top-1.5 left-2 text-[10px] text-slate-400">{idx + 1}</span>
                        <PlusIcon className="w-3.5 h-3.5" />
                        <span>尚可加入</span>
                      </div>
                    );
                  }
                  const iconCls = ICON_BG[app.colorTone] || ICON_BG.blue;
                  return (
                    <div
                      key={`slot-${app.id}`}
                      className="relative h-20 rounded-xl border border-sky-200 bg-sky-50/40 p-2 flex flex-col items-center justify-center gap-1"
                    >
                      <span className="absolute top-1.5 left-2 text-[10px] text-slate-400">{idx + 1}</span>
                      <button
                        type="button"
                        onClick={() => setDraftFavIds((prev) => prev.filter((x) => x !== app.id))}
                        className="absolute top-1.5 right-1.5 text-slate-400 hover:text-rose-600"
                      >
                        <XIcon className="w-3 h-3" />
                      </button>
                      <div className={`w-7 h-7 rounded-lg flex items-center justify-center ${iconCls}`}>
                        {renderAppIcon(app.iconKey, 'w-3.5 h-3.5')}
                      </div>
                      <span className="text-[10px] font-medium text-slate-800 truncate w-full text-center">
                        {app.title}
                      </span>
                    </div>
                  );
                })}
              </div>

              <div className="space-y-1.5">
                <input
                  type="text"
                  value={favSearch}
                  onChange={(e) => setFavSearch(e.target.value)}
                  placeholder="搜尋工具名稱或用途"
                  className="w-full h-9 px-3 text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-sky-400"
                />
                {draftFavIds.length >= 6 && (
                  <p className="text-[11px] text-slate-500">已選滿六個，請先取消一個再加入。</p>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2.5 max-h-64 overflow-y-auto pr-1">
                {allApps
                  .filter(
                    (a) =>
                      !favSearch.trim() ||
                      a.title.toLowerCase().includes(favSearch.trim().toLowerCase()) ||
                      a.desc.toLowerCase().includes(favSearch.trim().toLowerCase()),
                  )
                  .map((app) => {
                    const selected = draftFavIds.includes(app.id);
                    const disabled = !selected && draftFavIds.length >= 6;
                    const iconCls = ICON_BG[app.colorTone] || ICON_BG.blue;
                    return (
                      <button
                        key={app.id}
                        type="button"
                        disabled={disabled}
                        onClick={() => {
                          if (selected) {
                            setDraftFavIds((prev) => prev.filter((x) => x !== app.id));
                          } else if (draftFavIds.length < 6) {
                            setDraftFavIds((prev) => [...prev, app.id]);
                          }
                        }}
                        className={`relative h-24 rounded-xl border p-2.5 flex flex-col items-center justify-center gap-1.5 transition-colors ${
                          selected
                            ? 'border-sky-500 bg-sky-50/50'
                            : disabled
                              ? 'border-slate-100 opacity-45 cursor-not-allowed'
                              : 'border-slate-200 hover:border-sky-300 hover:bg-slate-50'
                        }`}
                      >
                        <span className="absolute top-1.5 right-2 text-[11px] text-slate-400">
                          {selected ? '✓' : '+'}
                        </span>
                        <div className={`w-9 h-9 rounded-xl flex items-center justify-center ${iconCls}`}>
                          {renderAppIcon(app.iconKey, 'w-4 h-4')}
                        </div>
                        <span className="text-[11px] font-medium text-slate-800 truncate w-full text-center">
                          {app.title}
                        </span>
                      </button>
                    );
                  })}
              </div>
            </div>
            <div className="px-6 py-3.5 border-t border-slate-100 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setFavModalOpen(false)}
                className="text-xs px-4 py-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void saveFavModal()}
                className="text-xs px-4 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white font-medium"
              >
                儲存
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal 2: 編輯我的 KPI (6 Slots) */}
      {kpiModalOpen && data && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-4xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-start justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">編輯我的 KPI · {draftKpiIds.length}/6</h3>
                <p className="text-[11px] text-slate-500 mt-0.5">最多選擇六張 KPI 卡片，按儲存後套用到首頁。</p>
              </div>
              <button type="button" onClick={() => setKpiModalOpen(false)} className="text-slate-400 hover:text-slate-700">
                <XIcon className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5">
                {Array.from({ length: 6 }).map((_, idx) => {
                  const id = draftKpiIds[idx];
                  const kpi = id ? data.kpis.find((k) => k.id === id) : null;
                  if (!kpi) {
                    return (
                      <div
                        key={`kslot-${idx}`}
                        className="relative h-20 rounded-xl border border-dashed border-slate-200 flex flex-col items-center justify-center text-[11px] text-slate-400 gap-1"
                      >
                        <span className="absolute top-1.5 left-2 text-[10px] text-slate-400">{idx + 1}</span>
                        <PlusIcon className="w-3.5 h-3.5" />
                        <span>尚可加入</span>
                      </div>
                    );
                  }
                  return (
                    <div
                      key={`kslot-${kpi.id}`}
                      className="relative h-20 rounded-xl border border-sky-200 bg-sky-50/40 p-2.5 flex flex-col justify-between"
                    >
                      <button
                        type="button"
                        onClick={() => setDraftKpiIds((prev) => prev.filter((x) => x !== kpi.id))}
                        className="absolute top-1.5 right-1.5 text-slate-400 hover:text-rose-600"
                      >
                        <XIcon className="w-3 h-3" />
                      </button>
                      <div className="text-[10px] text-slate-600 truncate pr-3">{kpi.title}</div>
                      <div className={`text-base font-bold font-mono ${KPI_NUM_COLOR[kpi.tone] || 'text-slate-900'}`}>
                        {kpi.value} <span className="text-[10px] font-normal text-slate-500">{kpi.unit}</span>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="space-y-1.5">
                <input
                  type="text"
                  value={kpiSearch}
                  onChange={(e) => setKpiSearch(e.target.value)}
                  placeholder="搜尋 KPI 名稱或卡片說明"
                  className="w-full h-9 px-3 text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-sky-400"
                />
                {draftKpiIds.length >= 6 && (
                  <p className="text-[11px] text-slate-500">已選滿六張，請先移除一張再加入。</p>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2.5 max-h-64 overflow-y-auto pr-1">
                {data.kpis
                  .filter(
                    (k) =>
                      !kpiSearch.trim() ||
                      k.title.toLowerCase().includes(kpiSearch.trim().toLowerCase()) ||
                      k.subtitle.toLowerCase().includes(kpiSearch.trim().toLowerCase()),
                  )
                  .map((kpi) => {
                    const selected = draftKpiIds.includes(kpi.id);
                    const disabled = !selected && draftKpiIds.length >= 6;
                    return (
                      <button
                        key={kpi.id}
                        type="button"
                        disabled={disabled}
                        onClick={() => {
                          if (selected) {
                            setDraftKpiIds((prev) => prev.filter((x) => x !== kpi.id));
                          } else if (draftKpiIds.length < 6) {
                            setDraftKpiIds((prev) => [...prev, kpi.id]);
                          }
                        }}
                        className={`relative rounded-xl border p-3 text-left flex flex-col justify-between min-h-[104px] transition-colors ${
                          selected
                            ? 'border-sky-500 bg-sky-50/40'
                            : disabled
                              ? 'border-slate-100 opacity-45 cursor-not-allowed'
                              : 'border-slate-200 hover:border-sky-300 hover:bg-slate-50'
                        }`}
                      >
                        <span className="absolute top-1.5 right-2 text-[11px] text-slate-400">
                          {selected ? '✓' : '+'}
                        </span>
                        <div className="text-[11px] font-medium text-slate-700 pr-3 truncate">{kpi.title}</div>
                        <div className={`text-lg font-bold font-mono ${KPI_NUM_COLOR[kpi.tone] || 'text-slate-900'}`}>
                          {kpi.value} <span className="text-[10px] font-normal text-slate-500">{kpi.unit}</span>
                        </div>
                        <div className="text-[10px] text-slate-400 truncate">{kpi.subtitle}</div>
                      </button>
                    );
                  })}
              </div>
            </div>
            <div className="px-6 py-3.5 border-t border-slate-100 flex items-center justify-between">
              <button
                type="button"
                onClick={() => setDraftKpiIds(data.defaultKpiIds || [])}
                className="text-xs px-3 py-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
              >
                恢復預設
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setKpiModalOpen(false)}
                  className="text-xs px-4 py-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => void saveKpiModal()}
                  className="text-xs px-4 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white font-medium"
                >
                  儲存
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </PageContainer>
  );
}

function AppCollectionView({ apps, viewMode }: { apps: PortalApp[]; viewMode: 'card' | 'list' }): ReactElement {
  if (viewMode === 'list') {
    return (
      <div className="bg-white border border-slate-200/80 rounded-xl divide-y divide-slate-100">
        {apps.map((app) => {
          const iconCls = ICON_BG[app.colorTone] || ICON_BG.blue;
          const row = (
            <div className="px-4 py-3 flex items-center justify-between gap-4 hover:bg-slate-50/70 transition-colors">
              <div className="flex items-center gap-3 min-w-0">
                <div className={`w-9 h-9 rounded-xl shrink-0 flex items-center justify-center ${iconCls}`}>
                  {renderAppIcon(app.iconKey, 'w-4 h-4')}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-900 truncate">{app.title}</span>
                    {app.visibility === 'bu' && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200 shrink-0">
                        單位限定
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-500 truncate">{app.desc}</div>
                </div>
              </div>
              <div className="text-[11px] text-slate-400 shrink-0">作者：{app.author}</div>
            </div>
          );
          return app.external ? (
            <a key={app.id} href={app.url} target="_blank" rel="noreferrer" className="block">
              {row}
            </a>
          ) : (
            <Link key={app.id} to={app.url} className="block">
              {row}
            </Link>
          );
        })}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
      {apps.map((app) => {
        const iconCls = ICON_BG[app.colorTone] || ICON_BG.blue;
        const card = (
          <div className="bg-white border border-slate-200/75 hover:border-sky-300 hover:shadow-sm rounded-xl p-3.5 h-full flex flex-col justify-between gap-3 transition-all">
            <div className="flex items-start gap-2.5">
              <div className={`w-10 h-10 rounded-xl shrink-0 flex items-center justify-center ${iconCls}`}>
                {renderAppIcon(app.iconKey, 'w-5 h-5')}
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <div className="text-xs font-bold text-slate-900 truncate">{app.title}</div>
                <p className="text-[11px] text-slate-500 leading-snug line-clamp-2">{app.desc}</p>
              </div>
            </div>
            <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400">
              {app.visibility === 'bu' ? (
                <span className="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200 shrink-0">
                  單位限定
                </span>
              ) : (
                <span />
              )}
              <span className="truncate">作者：{app.author}</span>
            </div>
          </div>
        );
        return app.external ? (
          <a key={app.id} href={app.url} target="_blank" rel="noreferrer" className="block h-full">
            {card}
          </a>
        ) : (
          <Link key={app.id} to={app.url} className="block h-full">
            {card}
          </Link>
        );
      })}
    </div>
  );
}
