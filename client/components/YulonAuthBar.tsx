import React, { useCallback, useEffect, useState } from 'react';
import { LogInIcon, LogOutIcon, LockIcon } from 'lucide-react';

export type YulonRole = 'member' | 'bu-seed' | 'bu-reviewer' | 'group-admin';

export interface YulonAuthUser {
  email: string;
  display_name: string;
  role: YulonRole;
  role_label: string;
  bu: string;
  bu_code: string;
  title: string;
}

export interface DirectoryHint {
  email: string;
  display_name: string;
  role: YulonRole;
  role_label: string;
  bu: string;
  title: string;
}

export function useYulonAuth() {
  const [user, setUser] = useState<YulonAuthUser | null>(null);
  const [directory, setDirectory] = useState<DirectoryHint[]>([]);
  const [ssoMode, setSsoMode] = useState<string>('local-enterprise-auth');
  const [loading, setLoading] = useState<boolean>(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await fetch('/main/api/ai-hub/auth/me', { credentials: 'include' });
      const json = await resp.json();
      setUser(json.authenticated ? json.user : null);
      if (Array.isArray(json.directory)) setDirectory(json.directory);
      if (json.sso?.mode) setSsoMode(json.sso.mode);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const login = useCallback(async (email: string, password: string) => {
    const resp = await fetch('/main/api/ai-hub/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ email, password }),
    });
    const json = await resp.json();
    if (!resp.ok || !json.success) {
      throw new Error(json.error || '登入失敗');
    }
    setUser(json.user);
    return json.user as YulonAuthUser;
  }, []);

  const logout = useCallback(async () => {
    await fetch('/main/api/ai-hub/auth/logout', { method: 'POST', credentials: 'include' });
    setUser(null);
  }, []);

  return { user, directory, ssoMode, loading, login, logout, refresh };
}

export function YulonAuthHeaderControls({
  user,
  onLogout,
}: {
  user: YulonAuthUser | null;
  onLogout: () => Promise<void>;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {user && (
        <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-md px-2.5 py-1 text-xs text-slate-700">
          <span className="font-semibold text-slate-900">{user.bu}</span>
          <span className="text-slate-300">|</span>
          <span>{user.display_name}</span>
          <span className="text-slate-500">（{user.role_label}）</span>
          <button
            type="button"
            onClick={onLogout}
            className="ml-1 inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-900 pl-2 border-l border-slate-200"
            title="登出帳號"
          >
            <LogOutIcon className="w-3 h-3" />
            登出
          </button>
        </div>
      )}
      <a
        href="http://localhost:13001"
        className="text-xs font-medium text-slate-600 hover:text-slate-900 px-3 py-1.5 rounded-md border border-slate-200 bg-white transition-colors"
      >
        返回應用市集
      </a>
    </div>
  );
}

export function YulonLoginGate({
  pageTitle,
  directory,
  ssoMode,
  onLogin,
}: {
  pageTitle: string;
  directory: DirectoryHint[];
  ssoMode: string;
  onLogin: (email: string, password: string) => Promise<YulonAuthUser>;
}) {
  const [email, setEmail] = useState('seed.cs@car-plus.com.tw');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await onLogin(email, password);
    } catch (err: any) {
      setError(err.message || '登入失敗');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-md mx-auto mt-10 bg-white border border-slate-200 rounded-xl p-6 shadow-sm space-y-5">
      <div className="space-y-1">
        <div className="flex items-center gap-2 text-slate-900">
          <LockIcon className="w-4 h-4 text-[#D5001C]" />
          <h2 className="text-base font-bold">企業帳號驗證</h2>
        </div>
        <p className="text-xs text-slate-500">
          請登入裕隆集團企業帳號以進入「{pageTitle}」，系統將依您的事業體與角色套用對應存取權限。
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-3">
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">企業信箱</label>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@yulon-group.com"
            className="w-full text-xs border border-slate-300 rounded-lg px-3 py-2 focus:outline-none focus:border-slate-500"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">密碼</label>
          <input
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="請輸入企業帳號密碼"
            className="w-full text-xs border border-slate-300 rounded-lg px-3 py-2 focus:outline-none focus:border-slate-500"
          />
        </div>

        {error && (
          <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={submitting}
          className="w-full inline-flex items-center justify-center gap-1.5 bg-[#D5001C] hover:bg-[#B00017] disabled:opacity-60 text-white text-xs font-semibold py-2.5 rounded-lg transition-colors"
        >
          <LogInIcon className="w-3.5 h-3.5" />
          {submitting ? '驗證中...' : '登入企業帳號'}
        </button>
      </form>

      {ssoMode === 'local-enterprise-auth' && directory.length > 0 && (
        <div className="pt-4 border-t border-slate-100 space-y-2">
          <div className="text-[11px] font-semibold text-slate-600">
            本機環境預置帳號（點選帶入信箱，預設密碼為 Yulon@2026）：
          </div>
          <div className="space-y-1">
            {directory.map((acc) => (
              <button
                key={acc.email}
                type="button"
                onClick={() => {
                  setEmail(acc.email);
                  setPassword('Yulon@2026');
                  setError(null);
                }}
                className="w-full text-left text-[11px] px-2.5 py-1.5 rounded-md border border-slate-200 hover:bg-slate-50 flex items-center justify-between"
              >
                <span className="text-slate-800 font-medium">
                  {acc.bu}｜{acc.display_name}（{acc.role_label}）
                </span>
                <span className="font-mono text-slate-400">{acc.email}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
