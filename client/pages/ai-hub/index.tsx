import { useState, useEffect, useMemo, type ReactElement } from 'react';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { Button } from '#components/ui/button';
import { Badge } from '#components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '#components/ui/card';
import { Input } from '#components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '#components/ui/table';
import {
  SparklesIcon,
  CpuIcon,
  BookOpenIcon,
  BriefcaseIcon,
  ServerIcon,
  CheckCircle2Icon,
  ShieldCheckIcon,
  SearchIcon,
  CopyIcon,
  CheckIcon,
  RefreshCwIcon,
  ExternalLinkIcon,
  XIcon,
} from 'lucide-react';

interface SummaryData {
  promptCount: number;
  skillCount: number;
  kbCount: number;
  useCaseCount: number;
  modelCount: number;
  benchmarkCount: number;
  complianceCount: number;
}

export default function AiHubPage(): ReactElement {
  const [activeTab, setActiveTab] = useState<string>('prompts');
  const [summary, setSummary] = useState<SummaryData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [selectedBu, setSelectedBu] = useState<string>('all');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [selectedItem, setSelectedItem] = useState<any | null>(null);

  // Data states
  const [prompts, setPrompts] = useState<any[]>([]);
  const [skills, setSkills] = useState<any[]>([]);
  const [knowledge, setKnowledge] = useState<any[]>([]);
  const [useCases, setUseCases] = useState<any[]>([]);
  const [models, setModels] = useState<any[]>([]);
  const [benchmarks, setBenchmarks] = useState<any[]>([]);
  const [compliance, setCompliance] = useState<any[]>([]);

  const fetchSummary = async () => {
    try {
      const res = await fetch('/main/api/ai-hub/summary');
      if (res.ok) {
        const json = await res.json();
        setSummary(json.data);
      }
    } catch (e) {
      console.error('Failed to load summary', e);
    }
  };

  const fetchTabData = async (tab: string) => {
    try {
      let endpoint = '';
      if (tab === 'prompts') endpoint = '/main/api/ai-hub/prompts';
      else if (tab === 'skills') endpoint = '/main/api/ai-hub/skills';
      else if (tab === 'knowledge') endpoint = '/main/api/ai-hub/knowledge';
      else if (tab === 'use-cases') endpoint = '/main/api/ai-hub/use-cases';
      else if (tab === 'models') endpoint = '/main/api/ai-hub/models';
      else if (tab === 'benchmarks') endpoint = '/main/api/ai-hub/benchmarks';
      else if (tab === 'compliance') endpoint = '/main/api/ai-hub/compliance';

      if (!endpoint) return;
      const res = await fetch(endpoint);
      if (res.ok) {
        const json = await res.json();
        if (tab === 'prompts') setPrompts(json.data);
        else if (tab === 'skills') setSkills(json.data);
        else if (tab === 'knowledge') setKnowledge(json.data);
        else if (tab === 'use-cases') setUseCases(json.data);
        else if (tab === 'models') setModels(json.data);
        else if (tab === 'benchmarks') setBenchmarks(json.data);
        else if (tab === 'compliance') setCompliance(json.data);
      }
    } catch (e) {
      console.error('Failed to fetch tab data', e);
    }
  };

  useEffect(() => {
    setLoading(true);
    Promise.all([
      fetchSummary(),
      fetchTabData('prompts'),
      fetchTabData('skills'),
      fetchTabData('knowledge'),
      fetchTabData('use-cases'),
      fetchTabData('models'),
      fetchTabData('benchmarks'),
      fetchTabData('compliance'),
    ]).finally(() => setLoading(false));
  }, []);

  const handleCopy = (id: string, text: string) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const tabsConfig = [
    { id: 'prompts', label: '提示詞資產庫', icon: SparklesIcon, count: summary?.promptCount ?? 0 },
    { id: 'skills', label: 'Agent 技能庫', icon: CpuIcon, count: summary?.skillCount ?? 0 },
    { id: 'knowledge', label: 'RAG 知識庫', icon: BookOpenIcon, count: summary?.kbCount ?? 0 },
    { id: 'use-cases', label: 'AI 落地案例庫', icon: BriefcaseIcon, count: summary?.useCaseCount ?? 0 },
    { id: 'models', label: '模型端點網關', icon: ServerIcon, count: summary?.modelCount ?? 0 },
    { id: 'benchmarks', label: '基準評測庫', icon: CheckCircle2Icon, count: summary?.benchmarkCount ?? 0 },
    { id: 'compliance', label: '資安合規庫', icon: ShieldCheckIcon, count: summary?.complianceCount ?? 0 },
  ];

  // Filter current data based on search and business unit
  const filteredData = useMemo(() => {
    let list: any[] = [];
    if (activeTab === 'prompts') list = prompts;
    else if (activeTab === 'skills') list = skills;
    else if (activeTab === 'knowledge') list = knowledge;
    else if (activeTab === 'use-cases') list = useCases;
    else if (activeTab === 'models') list = models;
    else if (activeTab === 'benchmarks') list = benchmarks;
    else if (activeTab === 'compliance') list = compliance;

    return list.filter((item) => {
      const name = item.name || item.title || item.app_name || '';
      const category = item.category || item.domain || item.model_family || '';
      const description = item.description || item.business_problem || item.pii_protection || '';
      const bu = item.business_unit || item.provider || '';

      const matchSearch =
        !searchTerm ||
        name.toLowerCase().includes(searchTerm.toLowerCase()) ||
        category.toLowerCase().includes(searchTerm.toLowerCase()) ||
        description.toLowerCase().includes(searchTerm.toLowerCase()) ||
        bu.toLowerCase().includes(searchTerm.toLowerCase());

      const matchBu =
        selectedBu === 'all' ||
        (item.business_unit && item.business_unit.includes(selectedBu));

      return matchSearch && matchBu;
    });
  }, [activeTab, prompts, skills, knowledge, useCases, models, benchmarks, compliance, searchTerm, selectedBu]);

  const totalAssets = summary
    ? summary.promptCount +
      summary.skillCount +
      summary.kbCount +
      summary.useCaseCount +
      summary.modelCount +
      summary.benchmarkCount +
      summary.complianceCount
    : 0;

  return (
    <PageContainer className="mx-auto max-w-7xl" spellCheck={false}>
      {/* Page Header */}
      <PageHeader
        eyebrow="裕隆集團 AI 生態圈"
        title="AI 通用資產管理中心"
        description="匯聚集團五大事業體之提示詞、智能體技能、領域向量知識庫、端側模型網關與合規審計基準，推動通用 AI 資產互通共用。"
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                fetchSummary();
                fetchTabData(activeTab);
              }}
            >
              <RefreshCwIcon className="mr-1.5 size-3.5" />
              重新整理
            </Button>
          </div>
        }
      />

      {/* KPI Overview Cards */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Card className="p-4">
          <CardHeader className="p-0 pb-1">
            <CardDescription className="text-xs font-medium">總登記資產規模</CardDescription>
            <CardTitle className="text-2xl font-bold">{totalAssets} 項</CardTitle>
          </CardHeader>
          <p className="text-xs text-muted-foreground">涵蓋 7 大類通用資產模組</p>
        </Card>

        <Card className="p-4">
          <CardHeader className="p-0 pb-1">
            <CardDescription className="text-xs font-medium">接入集團事業體</CardDescription>
            <CardTitle className="text-2xl font-bold">5 個主要實體</CardTitle>
          </CardHeader>
          <p className="text-xs text-muted-foreground">裕日車、裕隆製造、裕融金融、裕電俥電、台元</p>
        </Card>

        <Card className="p-4">
          <CardHeader className="p-0 pb-1">
            <CardDescription className="text-xs font-medium">活躍模型端點</CardDescription>
            <CardTitle className="text-2xl font-bold">{summary?.modelCount ?? 0} 座</CardTitle>
          </CardHeader>
          <p className="text-xs text-muted-foreground">私有化 Qwen 3.8 與雲端雙軌協同</p>
        </Card>

        <Card className="p-4">
          <CardHeader className="p-0 pb-1">
            <CardDescription className="text-xs font-medium">資安審計通過率</CardDescription>
            <CardTitle className="text-2xl font-bold">100%</CardTitle>
          </CardHeader>
          <p className="text-xs text-muted-foreground">金管會與製造私網個資合規基準</p>
        </Card>
      </div>

      {/* Tabs Navigation */}
      <div className="flex flex-col gap-4">
        <div className="flex overflow-x-auto border-b border-border pb-1">
          <div className="flex gap-2">
            {tabsConfig.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => {
                    setActiveTab(tab.id);
                    setSelectedItem(null);
                  }}
                  className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                    isActive
                      ? 'bg-primary text-primary-foreground shadow-sm'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                  }`}
                >
                  <Icon className="size-4" />
                  <span>{tab.label}</span>
                  <span
                    className={`ml-1 rounded-full px-1.5 py-0.2 text-xs font-semibold ${
                      isActive ? 'bg-primary-foreground/20 text-primary-foreground' : 'bg-muted text-muted-foreground'
                    }`}
                  >
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Toolbar: Search and Filter */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-1 items-center gap-2 max-w-md">
            <div className="relative w-full">
              <SearchIcon className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
              <Input
                placeholder="搜尋資產名稱、業務場景、類別或事業體..."
                className="pl-9 text-sm"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
          </div>

          {/* Business Unit Quick Selector */}
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span>事業體：</span>
            {[
              { id: 'all', label: '全集團' },
              { id: '裕日車', label: '裕日車' },
              { id: '裕隆汽車', label: '裕隆製造' },
              { id: '裕融企業', label: '裕融金融' },
              { id: '格上租車', label: '格上租車' },
              { id: '裕電俥電', label: '裕電俥電' },
              { id: '總部', label: '集團總部' },
            ].map((bu) => (
              <button
                key={bu.id}
                onClick={() => setSelectedBu(bu.id)}
                className={`rounded px-2 py-1 transition-colors ${
                  selectedBu === bu.id
                    ? 'bg-secondary text-secondary-foreground font-semibold'
                    : 'hover:bg-muted'
                }`}
              >
                {bu.label}
              </button>
            ))}
          </div>
        </div>

        {/* Tab Content Display */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          {/* Main Table / List Column */}
          <div className={`${selectedItem ? 'lg:col-span-2' : 'lg:col-span-3'} transition-all`}>
            <Card className="overflow-hidden border">
              <div className="overflow-x-auto">
                {/* 1. Prompts */}
                {activeTab === 'prompts' && (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-16">編號</TableHead>
                        <TableHead>資產名稱</TableHead>
                        <TableHead>應用領域</TableHead>
                        <TableHead>事業體</TableHead>
                        <TableHead>適配模型</TableHead>
                        <TableHead className="text-right">調用頻次</TableHead>
                        <TableHead className="text-right">評分</TableHead>
                        <TableHead className="text-center w-20">操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredData.map((item) => (
                        <TableRow
                          key={item.id}
                          className="cursor-pointer hover:bg-muted/50"
                          onClick={() => setSelectedItem(item)}
                        >
                          <TableCell className="font-mono text-xs text-muted-foreground">{item.id}</TableCell>
                          <TableCell className="font-medium text-foreground">{item.name}</TableCell>
                          <TableCell>
                            <Badge variant="outline">{item.category}</Badge>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">{item.business_unit}</TableCell>
                          <TableCell className="text-xs font-mono">{item.model_target}</TableCell>
                          <TableCell className="text-right font-mono text-xs">{item.usage_count?.toLocaleString()}</TableCell>
                          <TableCell className="text-right font-medium text-xs">{item.rating}</TableCell>
                          <TableCell className="text-center">
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleCopy(item.id, item.template_body);
                              }}
                              title="複製 Prompt 模板"
                            >
                              {copiedId === item.id ? (
                                <CheckIcon className="size-3.5 text-green-600" />
                              ) : (
                                <CopyIcon className="size-3.5" />
                              )}
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}

                {/* 2. Skills */}
                {activeTab === 'skills' && (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-16">編號</TableHead>
                        <TableHead>技能名稱</TableHead>
                        <TableHead>執行環境</TableHead>
                        <TableHead>事業體</TableHead>
                        <TableHead>權限等級</TableHead>
                        <TableHead>負責團隊</TableHead>
                        <TableHead className="text-right">狀態</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredData.map((item) => (
                        <TableRow
                          key={item.id}
                          className="cursor-pointer hover:bg-muted/50"
                          onClick={() => setSelectedItem(item)}
                        >
                          <TableCell className="font-mono text-xs text-muted-foreground">{item.id}</TableCell>
                          <TableCell className="font-medium">{item.name}</TableCell>
                          <TableCell>
                            <Badge variant="secondary" className="font-mono text-[11px]">{item.runtime_env}</Badge>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">{item.business_unit}</TableCell>
                          <TableCell>
                            <Badge
                              variant={item.auth_level === 'restricted' || item.auth_level === 'confidential' ? 'destructive' : 'outline'}
                              className="text-[11px]"
                            >
                              {item.auth_level}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">{item.team_owner}</TableCell>
                          <TableCell className="text-right">
                            <span className="inline-flex items-center gap-1 text-xs text-green-600 font-medium">
                              <CheckCircle2Icon className="size-3.5" />
                              {item.status}
                            </span>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}

                {/* 3. Knowledge Bases */}
                {activeTab === 'knowledge' && (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-16">編號</TableHead>
                        <TableHead>知識庫名稱</TableHead>
                        <TableHead>領域類別</TableHead>
                        <TableHead>主責事業體</TableHead>
                        <TableHead className="text-right">文件數</TableHead>
                        <TableHead className="text-right">總 Token 量</TableHead>
                        <TableHead>嵌入模型</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredData.map((item) => (
                        <TableRow
                          key={item.id}
                          className="cursor-pointer hover:bg-muted/50"
                          onClick={() => setSelectedItem(item)}
                        >
                          <TableCell className="font-mono text-xs text-muted-foreground">{item.id}</TableCell>
                          <TableCell className="font-medium">{item.name}</TableCell>
                          <TableCell>
                            <Badge variant="outline">{item.domain}</Badge>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">{item.business_unit}</TableCell>
                          <TableCell className="text-right font-mono text-xs">{item.doc_count}</TableCell>
                          <TableCell className="text-right font-mono text-xs">{item.token_size}</TableCell>
                          <TableCell className="font-mono text-xs text-muted-foreground">{item.embedding_model}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}

                {/* 4. Use Cases */}
                {activeTab === 'use-cases' && (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-16">編號</TableHead>
                        <TableHead>案例名稱</TableHead>
                        <TableHead>推進階段</TableHead>
                        <TableHead>落地事業體</TableHead>
                        <TableHead>技術棧</TableHead>
                        <TableHead>商業成效指標</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredData.map((item) => (
                        <TableRow
                          key={item.id}
                          className="cursor-pointer hover:bg-muted/50"
                          onClick={() => setSelectedItem(item)}
                        >
                          <TableCell className="font-mono text-xs text-muted-foreground">{item.id}</TableCell>
                          <TableCell className="font-medium">{item.title}</TableCell>
                          <TableCell>
                            <Badge variant={item.stage?.includes('正式') ? 'default' : 'secondary'} className="text-[11px]">
                              {item.stage}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">{item.business_unit}</TableCell>
                          <TableCell className="text-xs font-mono text-muted-foreground">{item.tech_stack}</TableCell>
                          <TableCell className="text-xs">{item.roi_summary}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}

                {/* 5. Models */}
                {activeTab === 'models' && (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-16">編號</TableHead>
                        <TableHead>模型名稱</TableHead>
                        <TableHead>提供方</TableHead>
                        <TableHead>部署架構</TableHead>
                        <TableHead>健康狀態</TableHead>
                        <TableHead className="text-right">最大並發</TableHead>
                        <TableHead className="text-right">費用費率</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredData.map((item) => (
                        <TableRow
                          key={item.id}
                          className="cursor-pointer hover:bg-muted/50"
                          onClick={() => setSelectedItem(item)}
                        >
                          <TableCell className="font-mono text-xs text-muted-foreground">{item.id}</TableCell>
                          <TableCell className="font-medium">{item.name}</TableCell>
                          <TableCell className="text-xs text-muted-foreground">{item.provider}</TableCell>
                          <TableCell>
                            <Badge variant="outline" className="font-mono text-[11px]">{item.host_type}</Badge>
                          </TableCell>
                          <TableCell>
                            <span className="inline-flex items-center gap-1.5 text-xs text-green-600 font-medium">
                              <span className="size-2 rounded-full bg-green-500 animate-pulse" />
                              {item.status}
                            </span>
                          </TableCell>
                          <TableCell className="text-right font-mono text-xs">{item.max_concurrency}</TableCell>
                          <TableCell className="text-right font-mono text-xs">{item.cost_per_1k_tokens}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}

                {/* 6. Benchmarks */}
                {activeTab === 'benchmarks' && (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-16">編號</TableHead>
                        <TableHead>評測套件</TableHead>
                        <TableHead>評測維度</TableHead>
                        <TableHead>主責事業體</TableHead>
                        <TableHead className="text-right">測試樣本數</TableHead>
                        <TableHead className="text-right">基準門檻</TableHead>
                        <TableHead className="text-right">最新實測</TableHead>
                        <TableHead className="text-center">狀態</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredData.map((item) => (
                        <TableRow
                          key={item.id}
                          className="cursor-pointer hover:bg-muted/50"
                          onClick={() => setSelectedItem(item)}
                        >
                          <TableCell className="font-mono text-xs text-muted-foreground">{item.id}</TableCell>
                          <TableCell className="font-medium">{item.name}</TableCell>
                          <TableCell>
                            <Badge variant="outline">{item.domain}</Badge>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">{item.business_unit}</TableCell>
                          <TableCell className="text-right font-mono text-xs">{item.sample_size?.toLocaleString()}</TableCell>
                          <TableCell className="text-right font-mono text-xs">{item.pass_score}%</TableCell>
                          <TableCell className="text-right font-mono text-xs font-semibold text-green-600">
                            {item.current_score}%
                          </TableCell>
                          <TableCell className="text-center">
                            <span className="inline-flex items-center gap-1 text-xs text-green-600">
                              <CheckCircle2Icon className="size-3.5" />
                              {item.status}
                            </span>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}

                {/* 7. Compliance */}
                {activeTab === 'compliance' && (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-24">審查案號</TableHead>
                        <TableHead>受審專案名稱</TableHead>
                        <TableHead>主責部門</TableHead>
                        <TableHead>風險等級</TableHead>
                        <TableHead>審查狀態</TableHead>
                        <TableHead>覆審週期</TableHead>
                        <TableHead className="text-right">核定日期</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredData.map((item) => (
                        <TableRow
                          key={item.id}
                          className="cursor-pointer hover:bg-muted/50"
                          onClick={() => setSelectedItem(item)}
                        >
                          <TableCell className="font-mono text-xs text-muted-foreground">{item.review_code}</TableCell>
                          <TableCell className="font-medium">{item.app_name}</TableCell>
                          <TableCell className="text-xs text-muted-foreground">{item.business_unit}</TableCell>
                          <TableCell>
                            <Badge
                              variant={item.risk_level?.includes('高度') ? 'destructive' : item.risk_level?.includes('中度') ? 'secondary' : 'outline'}
                              className="text-[11px]"
                            >
                              {item.risk_level?.split(' ')[0]}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            <span className="inline-flex items-center gap-1 text-xs text-green-600">
                              <CheckCircle2Icon className="size-3.5" />
                              {item.audit_status}
                            </span>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">{item.review_cycle}</TableCell>
                          <TableCell className="text-right font-mono text-xs">{item.ciso_signoff_at}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </div>
            </Card>
          </div>

          {/* Right Inspector Drawer / Detail Column */}
          {selectedItem && (
            <div className="lg:col-span-1">
              <Card className="sticky top-6 border shadow-sm">
                <CardHeader className="pb-3 border-b">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-xs font-mono text-muted-foreground">{selectedItem.id || selectedItem.review_code}</div>
                      <CardTitle className="text-base font-semibold leading-tight mt-1">
                        {selectedItem.name || selectedItem.title || selectedItem.app_name}
                      </CardTitle>
                    </div>
                    <Button variant="ghost" size="icon-xs" onClick={() => setSelectedItem(null)}>
                      <XIcon className="size-4" />
                    </Button>
                  </div>
                  <CardDescription className="text-xs mt-1">
                    所屬實體：{selectedItem.business_unit || selectedItem.provider || '集團統籌'}
                  </CardDescription>
                </CardHeader>

                <CardContent className="space-y-4 pt-4 text-xs">
                  {/* Detailed inspector views per tab */}
                  {activeTab === 'prompts' && (
                    <>
                      <div>
                        <div className="font-medium text-foreground mb-1">系統提示詞 (System Prompt)</div>
                        <div className="rounded bg-muted p-2 font-mono text-[11px] leading-relaxed break-words">
                          {selectedItem.system_prompt}
                        </div>
                      </div>
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <span className="font-medium text-foreground">模板本文 (Template Body)</span>
                          <Button
                            variant="outline"
                            size="icon-xs"
                            onClick={() => handleCopy(selectedItem.id, selectedItem.template_body)}
                          >
                            {copiedId === selectedItem.id ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
                          </Button>
                        </div>
                        <div className="rounded bg-muted p-2 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap">
                          {selectedItem.template_body}
                        </div>
                      </div>
                      <div>
                        <div className="font-medium text-foreground mb-1">參數變數清單</div>
                        <div className="flex flex-wrap gap-1">
                          {selectedItem.variables?.split(',').map((v: string) => (
                            <Badge key={v} variant="secondary" className="font-mono text-[10px]">
                              {v.trim()}
                            </Badge>
                          ))}
                        </div>
                      </div>
                    </>
                  )}

                  {activeTab === 'skills' && (
                    <>
                      <div>
                        <div className="font-medium text-foreground mb-1">技能描述</div>
                        <p className="text-muted-foreground">{selectedItem.description}</p>
                      </div>
                      <div>
                        <div className="font-medium text-foreground mb-1">介面呼叫參數</div>
                        <div className="rounded bg-muted p-2 font-mono text-[11px]">
                          {selectedItem.input_params}
                        </div>
                      </div>
                      <div>
                        <div className="font-medium text-foreground mb-1">執行環境與權限配置</div>
                        <div className="rounded bg-muted p-2 font-mono text-[11px] space-y-1">
                          <div>Runtime: {selectedItem.runtime_env}</div>
                          <div>權限等級: {selectedItem.auth_level}</div>
                          <div>負責團隊: {selectedItem.team_owner}</div>
                        </div>
                      </div>
                    </>
                  )}

                  {activeTab === 'knowledge' && (
                    <>
                      <div>
                        <div className="font-medium text-foreground mb-1">切片策略 (Chunk Strategy)</div>
                        <p className="text-muted-foreground">{selectedItem.chunk_strategy}</p>
                      </div>
                      <div>
                        <div className="font-medium text-foreground mb-1">向量資料庫配置</div>
                        <div className="rounded bg-muted p-2 font-mono text-[11px] space-y-1">
                          <div>嵌入向量模型: {selectedItem.embedding_model}</div>
                          <div>文檔規模: {selectedItem.doc_count} 份</div>
                          <div>Token 量級: {selectedItem.token_size}</div>
                          <div>安全分級: {selectedItem.security_level}</div>
                        </div>
                      </div>
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <span className="font-medium text-foreground">RAG API 查詢端點</span>
                          <Button
                            variant="outline"
                            size="icon-xs"
                            onClick={() => handleCopy(selectedItem.id, selectedItem.endpoint_url)}
                          >
                            {copiedId === selectedItem.id ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
                          </Button>
                        </div>
                        <div className="rounded bg-muted p-2 font-mono text-[11px] break-all">
                          {selectedItem.endpoint_url}
                        </div>
                      </div>
                    </>
                  )}

                  {activeTab === 'use-cases' && (
                    <>
                      <div>
                        <div className="font-medium text-foreground mb-1">痛點問題</div>
                        <p className="text-muted-foreground">{selectedItem.business_problem}</p>
                      </div>
                      <div>
                        <div className="font-medium text-foreground mb-1">AI 解決方案</div>
                        <p className="text-muted-foreground">{selectedItem.ai_solution}</p>
                      </div>
                      <div>
                        <div className="font-medium text-foreground mb-1">量化效益總結</div>
                        <div className="rounded bg-muted p-2 font-mono text-[11px] space-y-1">
                          <div>效益成效: {selectedItem.roi_summary}</div>
                          <div>技術架構: {selectedItem.tech_stack}</div>
                          <div>專案負責: {selectedItem.team_lead}</div>
                          <div>上線日期: {selectedItem.launch_date}</div>
                        </div>
                      </div>
                    </>
                  )}

                  {activeTab === 'models' && (
                    <>
                      <div>
                        <div className="font-medium text-foreground mb-1">模型家族與架構</div>
                        <div className="rounded bg-muted p-2 font-mono text-[11px] space-y-1">
                          <div>Model Family: {selectedItem.model_family}</div>
                          <div>部署架構: {selectedItem.host_type}</div>
                          <div>上下文視窗: {selectedItem.context_window}</div>
                          <div>授權範疇: {selectedItem.auth_scope}</div>
                        </div>
                      </div>
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <span className="font-medium text-foreground">API 網關端點</span>
                          <Button
                            variant="outline"
                            size="icon-xs"
                            onClick={() => handleCopy(selectedItem.id, selectedItem.endpoint_url)}
                          >
                            {copiedId === selectedItem.id ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
                          </Button>
                        </div>
                        <div className="rounded bg-muted p-2 font-mono text-[11px] break-all">
                          {selectedItem.endpoint_url}
                        </div>
                      </div>
                    </>
                  )}

                  {activeTab === 'benchmarks' && (
                    <>
                      <div>
                        <div className="font-medium text-foreground mb-1">評測維度與指標</div>
                        <p className="text-muted-foreground">{selectedItem.metrics}</p>
                      </div>
                      <div className="rounded bg-muted p-2 font-mono text-[11px] space-y-1">
                        <div>基準門檻: {selectedItem.pass_score}%</div>
                        <div>最新實測得分: {selectedItem.current_score}%</div>
                        <div>測試樣本: {selectedItem.sample_size} 筆黃金標準集</div>
                        <div>評測覆核人: {selectedItem.reviewer}</div>
                        <div>最近評測日期: {selectedItem.last_eval_at}</div>
                      </div>
                    </>
                  )}

                  {activeTab === 'compliance' && (
                    <>
                      <div>
                        <div className="font-medium text-foreground mb-1">個資保護措施 (PII Protection)</div>
                        <p className="text-muted-foreground">{selectedItem.pii_protection}</p>
                      </div>
                      <div>
                        <div className="font-medium text-foreground mb-1">智慧財產與合規邊界</div>
                        <p className="text-muted-foreground">{selectedItem.ip_compliance}</p>
                      </div>
                      <div className="rounded bg-muted p-2 font-mono text-[11px] space-y-1">
                        <div>風險等級: {selectedItem.risk_level}</div>
                        <div>稽核狀態: {selectedItem.audit_status}</div>
                        <div>CISO 簽核日期: {selectedItem.ciso_signoff_at}</div>
                        <div>覆審週期: {selectedItem.review_cycle}</div>
                      </div>
                    </>
                  )}

                  <div className="pt-2 border-t flex items-center justify-between text-[11px] text-muted-foreground">
                    <span>最後更新：{selectedItem.updated_at || '2026-11-18'}</span>
                    <span className="font-semibold text-primary">已同步至集團 AI Hub</span>
                  </div>
                </CardContent>
              </Card>
            </div>
          )}
        </div>
      </div>
    </PageContainer>
  );
}
