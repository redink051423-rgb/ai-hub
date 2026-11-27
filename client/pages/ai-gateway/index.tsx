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
  PlayIcon,
  ShieldCheckIcon,
  ShieldAlertIcon,
  RefreshCwIcon,
  CopyIcon,
  CheckIcon,
  ExternalLinkIcon,
  FileCode2Icon,
  ServerIcon,
  ActivityIcon,
} from 'lucide-react';

interface TraceItem {
  step: string;
  status: 'ok' | 'blocked' | 'warn';
  detail: string;
}

const TARGET_BUS = [
  {
    code: 'carplus',
    name: '格上租車',
    defaultAmount: 45000,
    defaultText: '客戶租賃商務車三日，交車時反映車內異味並要求折讓租金與更換車輛。',
    defaultExtra: '{"plate_no":"RDE-8821","rental_days":3}',
  },
  {
    code: 'yulon-energy',
    name: '裕電俥電',
    defaultAmount: 28000,
    defaultText: '台中中港快充站 2 號槍出現通訊逾時錯誤碼 E-402，無法啟動充電。',
    defaultExtra: '{"station_id":"TXG-FAST-02","charger_kw":180}',
  },
  {
    code: 'tac',
    name: '裕融企業',
    defaultAmount: 180000,
    defaultText: '中古車分期申請案，客戶近期聯徵查詢次數偏高且財力證明僅附存摺封面。',
    defaultExtra: '{"case_no":"TAC-2026-9918","risk_tier":"B2"}',
  },
];

export default function AiGatewayPage(): ReactElement {
  const { user, directory, ssoMode, loading: authLoading, login, logout } = useYulonAuth();
  const [sourceChannel, setSourceChannel] = useState<string>('M365 Copilot');
  const [targetBu, setTargetBu] = useState<string>('carplus');
  const [amount, setAmount] = useState<string>('45000');
  const [requestText, setRequestText] = useState<string>(TARGET_BUS[0].defaultText);
  const [extraFields, setExtraFields] = useState<string>(TARGET_BUS[0].defaultExtra);

  const [rightTab, setRightTab] = useState<'trace' | 'openapi' | 'mcp'>('trace');
  const [running, setRunning] = useState<boolean>(false);
  const [execResult, setExecResult] = useState<any | null>(null);

  const [nb2Configs, setNb2Configs] = useState<any[]>([]);
  const [nb2Orders, setNb2Orders] = useState<any[]>([]);
  const [openApiSpec, setOpenApiSpec] = useState<string>('');
  const [mcpManifest, setMcpManifest] = useState<string>('');
  const [copiedKey, setCopiedKey] = useState<string>('');

  const loadGatewayData = async () => {
    try {
      const [cfgRes, ordRes, oaRes, mcpRes] = await Promise.all([
        fetch('/main/api/gateway/nb2-configs'),
        fetch('/main/api/gateway/nb2-work-orders'),
        fetch('/main/api/gateway/openapi.json'),
        fetch('/main/api/gateway/mcp/tools'),
      ]);
      if (cfgRes.ok) {
        const j = await cfgRes.json();
        setNb2Configs(j.data || []);
      }
      if (ordRes.ok) {
        const j = await ordRes.json();
        setNb2Orders(j.data || []);
      }
      if (oaRes.ok) {
        const j = await oaRes.json();
        setOpenApiSpec(JSON.stringify(j, null, 2));
      }
      if (mcpRes.ok) {
        const j = await mcpRes.json();
        setMcpManifest(JSON.stringify(j, null, 2));
      }
    } catch (e) {
      console.error('Failed to load gateway data', e);
    }
  };

  useEffect(() => {
    void loadGatewayData();
  }, []);

  const handleTargetBuChange = (code: string) => {
    setTargetBu(code);
    const preset = TARGET_BUS.find((b) => b.code === code);
    if (preset) {
      setAmount(String(preset.defaultAmount));
      setRequestText(preset.defaultText);
      setExtraFields(preset.defaultExtra);
    }
  };

  const handleRunAction = async () => {
    if (!user) return;
    setRunning(true);
    setExecResult(null);
    let parsedExtra: any = extraFields;
    try {
      parsedExtra = JSON.parse(extraFields);
    } catch {
      parsedExtra = { raw: extraFields };
    }

    try {
      const useMcp = sourceChannel === 'MCP JSON-RPC 2.0';
      const url = useMcp ? '/main/api/gateway/mcp' : '/main/api/gateway/actions/work-order';
      const payload = useMcp
        ? {
            jsonrpc: '2.0',
            id: Date.now(),
            method: 'tools/call',
            params: {
              name: 'execute_ai_work_order',
              arguments: {
                bu_code: targetBu,
                request_text: requestText,
                amount: Number(amount || 0),
                extra_fields: parsedExtra,
                source_channel: sourceChannel,
              },
            },
          }
        : {
            bu_code: targetBu,
            request_text: requestText,
            amount: Number(amount || 0),
            extra_fields: parsedExtra,
            source_channel: sourceChannel,
          };

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        credentials: 'include',
        body: JSON.stringify(payload),
      });

      const json = await res.json();
      if (useMcp) {
        if (json.result?.content?.[0]?.text) {
          setExecResult(JSON.parse(json.result.content[0].text));
        } else {
          setExecResult(json.error?.data || { ok: false, httpStatus: res.status, error: json.error?.message });
        }
      } else {
        setExecResult(json);
      }
      setRightTab('trace');
      await loadGatewayData();
    } catch (e: any) {
      setExecResult({ ok: false, httpStatus: 500, error: e.message || '執行失敗' });
    } finally {
      setRunning(false);
    }
  };

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(''), 1800);
    } catch {
      // ignore
    }
  };

  const isCrossBuAttempt = Boolean(user && user.role !== 'group-admin' && user.bu_code !== targetBu);

  return (
    <PageContainer className="max-w-none px-4 py-4 space-y-4">
      <PageHeader
        title="企業 AI 整合閘道"
        description="統一對接 M365 Copilot 與 Google Gemini Enterprise，依員工登入身分與各事業體參數規範執行跨部門工單派發。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {user && (
              <>
                <a
                  href="/main/settings"
                  className="inline-flex items-center justify-center rounded-md text-xs font-medium border border-slate-200 bg-white hover:bg-slate-50 h-8 px-3 text-slate-700"
                >
                  管理 API 密鑰
                </a>
                <Button variant="outline" size="sm" onClick={loadGatewayData}>
                  <RefreshCwIcon className="w-4 h-4 mr-1.5" />
                  重新整理
                </Button>
              </>
            )}
            <YulonAuthHeaderControls user={user} onLogout={logout} />
          </div>
        }
      />

      {authLoading ? (
        <div className="text-xs text-slate-500 py-8 text-center">正在驗證企業帳號狀態...</div>
      ) : !user ? (
        <YulonLoginGate
          pageTitle="企業 AI 整合閘道"
          directory={directory}
          ssoMode={ssoMode}
          onLogin={login}
        />
      ) : (
        <>

      {/* Live Subsidiary Config Strip */}
      <Card>
        <CardHeader className="py-2.5 px-4 border-b border-slate-100">
          <CardTitle className="text-xs font-bold text-slate-800">
            各事業體現行參數規範
          </CardTitle>
        </CardHeader>
        <CardContent className="p-3">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {nb2Configs.map((cfg) => (
              <div key={cfg.bu_code} className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-900">{cfg.bu_name}</span>
                  <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-600">
                    {cfg.bu_code}
                  </span>
                </div>
                <div className="text-[11px] text-slate-600">
                  部門代碼：<span className="font-mono">{cfg.dept_code}</span> | 審批門檻：
                  <span className="font-mono font-bold text-slate-900">
                    {Number(cfg.approval_threshold || 0).toLocaleString()}
                  </span>
                </div>
                <div className="text-[11px] text-slate-500 truncate">通知：{cfg.notify_email}</div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Left: Simulated External AI Entry */}
        <Card className="lg:col-span-5">
          <CardHeader className="py-3 px-4 border-b border-slate-100">
            <CardTitle className="text-sm font-bold text-slate-900">
              跨部門工單派發
            </CardTitle>
          </CardHeader>
          <CardContent className="p-4 space-y-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">呼叫入口</label>
              <select
                value={sourceChannel}
                onChange={(e) => setSourceChannel(e.target.value)}
                className="w-full h-8 text-xs border border-slate-200 rounded-md px-2.5 bg-white"
              >
                <option value="M365 Copilot">M365 Copilot</option>
                <option value="Google Gemini Enterprise">Google Gemini Enterprise</option>
                <option value="MCP JSON-RPC 2.0">MCP 標準協議</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                目前驗證身分
              </label>
              <div className="h-8 text-xs border border-slate-200 rounded-md px-2.5 bg-slate-50 text-slate-700 flex items-center justify-between">
                <span>{user.bu}｜{user.display_name}（{user.role_label}）</span>
                <span className="font-mono text-[11px] text-slate-500">{user.email}</span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">目標事業體</label>
                <select
                  value={targetBu}
                  onChange={(e) => handleTargetBuChange(e.target.value)}
                  className="w-full h-8 text-xs border border-slate-200 rounded-md px-2.5 bg-white"
                >
                  {TARGET_BUS.map((b) => (
                    <option key={b.code} value={b.code}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">申請或估價金額</label>
                <Input
                  type="number"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="h-8 text-xs font-mono"
                />
              </div>
            </div>

            {isCrossBuAttempt && (
              <div className="text-[11px] px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-800">
                提醒：目前所選發起人與目標事業體不同，系統將於送出時依權限隔離政策拒絕跨公司存取。
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">自然語言請求內容</label>
              <textarea
                rows={3}
                spellCheck={false}
                value={requestText}
                onChange={(e) => setRequestText(e.target.value)}
                className="w-full text-xs border border-slate-200 rounded-lg p-2.5"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                子公司差異化擴充欄位（JSON，免修改核心資料表結構）
              </label>
              <textarea
                rows={2}
                spellCheck={false}
                value={extraFields}
                onChange={(e) => setExtraFields(e.target.value)}
                className="w-full text-xs font-mono border border-slate-200 rounded-lg p-2 bg-slate-50"
              />
            </div>

            <Button
              type="button"
              onClick={handleRunAction}
              disabled={running}
              className="w-full bg-[#D5001C] hover:bg-[#B00017] text-white text-xs"
            >
              <PlayIcon className="w-4 h-4 mr-1.5" />
              {running ? '閘道執行中（身分檢查 ➔ 參數表 ➔ Qwen ➔ 寫入）...' : '透過閘道執行 Action'}
            </Button>
          </CardContent>
        </Card>

        {/* Right: Execution Trace + Specs + NocoBase 2 Live Work Orders */}
        <Card className="lg:col-span-7 overflow-hidden">
          <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setRightTab('trace')}
                className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-md ${
                  rightTab === 'trace'
                    ? 'bg-white text-slate-900 shadow-sm border border-slate-200'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <ActivityIcon className="w-3.5 h-3.5" />
                執行紀錄與工單
              </button>
              <button
                type="button"
                onClick={() => setRightTab('openapi')}
                className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-md ${
                  rightTab === 'openapi'
                    ? 'bg-white text-slate-900 shadow-sm border border-slate-200'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <FileCode2Icon className="w-3.5 h-3.5" />
                OpenAPI 規格
              </button>
              <button
                type="button"
                onClick={() => setRightTab('mcp')}
                className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-md ${
                  rightTab === 'mcp'
                    ? 'bg-white text-slate-900 shadow-sm border border-slate-200'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <ServerIcon className="w-3.5 h-3.5" />
                MCP 工具清單
              </button>
            </div>
          </div>

          <CardContent className="p-4 space-y-4">
            {rightTab === 'trace' && (
              <>
                {execResult ? (
                  <div className="space-y-3">
                    <div
                      className={`p-3 rounded-lg border text-xs flex items-start gap-2.5 ${
                        execResult.ok
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                          : 'bg-rose-50 border-rose-200 text-rose-800'
                      }`}
                    >
                      {execResult.ok ? (
                        <ShieldCheckIcon className="w-4 h-4 mt-0.5 shrink-0 text-emerald-600" />
                      ) : (
                        <ShieldAlertIcon className="w-4 h-4 mt-0.5 shrink-0 text-rose-600" />
                      )}
                      <div>
                        <div className="font-bold">
                          {execResult.ok
                            ? `執行成功（工單：${execResult.ticket?.ticket_no} | 模型：${execResult.modelUsed}）`
                            : `請求已阻擋或失敗（HTTP ${execResult.httpStatus || 403}）：${execResult.error}`}
                        </div>
                        {execResult.ticket?.approval_status && (
                          <div className="mt-1">審批判定：{execResult.ticket.approval_status}</div>
                        )}
                      </div>
                    </div>

                    {Array.isArray(execResult.trace) && (
                      <div className="space-y-1.5">
                        {execResult.trace.map((t: TraceItem, i: number) => (
                          <div
                            key={i}
                            className="flex items-start justify-between gap-2 text-xs px-3 py-2 rounded border border-slate-200 bg-white"
                          >
                            <div>
                              <span className="font-semibold text-slate-900">{t.step}：</span>
                              <span className="text-slate-600">{t.detail}</span>
                            </div>
                            <Badge
                              variant={t.status === 'ok' ? 'default' : t.status === 'blocked' ? 'destructive' : 'secondary'}
                              className="text-[10px] shrink-0"
                            >
                              {t.status}
                            </Badge>
                          </div>
                        ))}
                      </div>
                    )}

                    {execResult.ticket?.ai_response && (
                      <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                        <div className="text-[11px] font-bold text-slate-700 mb-1">
                          依子公司專屬 Prompt 產出之 AI 處置建議
                        </div>
                        <pre className="whitespace-pre-wrap text-xs text-slate-800 leading-relaxed">
                          {execResult.ticket.ai_response}
                        </pre>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-lg p-4">
                    尚未送出工單。請於左側選擇身分與目標事業體，點擊「透過閘道送出工單」查看審批與處置軌跡。
                  </div>
                )}

                <div>
                  <div className="text-xs font-bold text-slate-800 mb-2">
                    近期跨系統工單紀錄（最近 {nb2Orders.length} 筆）
                  </div>
                  <div className="overflow-x-auto border border-slate-200 rounded-lg">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="px-3 py-2">工單編號</th>
                          <th className="px-3 py-2">事業體</th>
                          <th className="px-3 py-2">來源</th>
                          <th className="px-3 py-2">發起人</th>
                          <th className="px-3 py-2">金額</th>
                          <th className="px-3 py-2">審批判定</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {nb2Orders.length === 0 ? (
                          <tr>
                            <td colSpan={6} className="px-3 py-4 text-center text-slate-400">
                              目前尚無工單，請點擊左側按鈕建立第一筆跨系統工單。
                            </td>
                          </tr>
                        ) : (
                          nb2Orders.map((o) => (
                            <tr key={o.id} className="hover:bg-slate-50">
                              <td className="px-3 py-2 font-mono font-semibold text-slate-900">{o.ticket_no}</td>
                              <td className="px-3 py-2">{o.bu_name}</td>
                              <td className="px-3 py-2 text-[11px]">{o.source_channel}</td>
                              <td className="px-3 py-2 font-mono text-[11px]">{o.requester_email}</td>
                              <td className="px-3 py-2 font-mono">{Number(o.amount || 0).toLocaleString()}</td>
                              <td className="px-3 py-2 text-[11px]">{o.approval_status}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            )}

            {rightTab === 'openapi' && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-slate-600">
                    註冊網址：<code className="font-mono text-slate-900">http://localhost:13000/main/api/gateway/openapi.json</code>
                  </span>
                  <Button variant="outline" size="sm" onClick={() => handleCopy('openapi', openApiSpec)}>
                    {copiedKey === 'openapi' ? <CheckIcon className="w-3.5 h-3.5 mr-1 text-emerald-600" /> : <CopyIcon className="w-3.5 h-3.5 mr-1" />}
                    {copiedKey === 'openapi' ? '已複製' : '複製規格'}
                  </Button>
                </div>
                <pre className="bg-slate-950 text-slate-100 text-xs font-mono p-4 rounded-lg overflow-auto max-h-[520px]">
                  {openApiSpec}
                </pre>
              </div>
            )}

            {rightTab === 'mcp' && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-slate-600">
                    MCP JSON-RPC 端點：<code className="font-mono text-slate-900">POST http://localhost:13000/main/api/gateway/mcp</code>
                  </span>
                  <Button variant="outline" size="sm" onClick={() => handleCopy('mcp', mcpManifest)}>
                    {copiedKey === 'mcp' ? <CheckIcon className="w-3.5 h-3.5 mr-1 text-emerald-600" /> : <CopyIcon className="w-3.5 h-3.5 mr-1" />}
                    {copiedKey === 'mcp' ? '已複製' : '複製清單'}
                  </Button>
                </div>
                <pre className="bg-slate-950 text-slate-100 text-xs font-mono p-4 rounded-lg overflow-auto max-h-[520px]">
                  {mcpManifest}
                </pre>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
      </>
      )}
    </PageContainer>
  );
}
