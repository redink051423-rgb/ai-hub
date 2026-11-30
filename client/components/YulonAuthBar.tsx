import React, { useCallback, useEffect, useState } from 'react';
import { LockIcon } from 'lucide-react';

export type YulonRole = 'member' | 'bu-seed' | 'bu-reviewer' | 'group-admin';

export interface YulonAuthUser {
  id?: string;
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

/**
 * Reads the official NocoBase 3 Better Auth session & resolved BU/RBAC identity
 * from `/main/api/ai-hub/me`. No separate login wall or duplicate session cookie.
 */
export function useYulonAuth() {
  const [user, setUser] = useState<YulonAuthUser | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await fetch('/main/api/ai-hub/me', { credentials: 'include' });
      const json = await resp.json();
      setUser(json.authenticated ? json.user : null);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const login = useCallback(async (): Promise<YulonAuthUser> => {
    window.location.href = '/main/login';
    throw new Error('Redirecting to official sign-in');
  }, []);

  const logout = useCallback(async () => {
    window.location.href = '/main/login';
  }, []);

  return {
    user,
    directory: [] as DirectoryHint[],
    ssoMode: 'official-better-auth',
    loading,
    login,
    logout,
    refresh,
  };
}

export function YulonAuthHeaderControls({
  user,
}: {
  user: YulonAuthUser | null;
  onLogout?: () => Promise<void>;
}) {
  const isEmbedded =
    typeof window !== 'undefined' &&
    (window.self !== window.top || new URLSearchParams(window.location.search).get('embed') === '1');

  return (
    <div className="flex flex-wrap items-center gap-2">
      {user && (
        <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-md px-2.5 py-1 text-xs text-slate-700">
          <span className="font-semibold text-slate-900">{user.bu}</span>
          <span className="text-slate-300">|</span>
          <span>{user.display_name}</span>
          <span className="text-slate-500">（{user.role_label}）</span>
        </div>
      )}
      {!isEmbedded && (
        <a
          href="http://localhost:13001"
          className="text-xs font-medium text-slate-600 hover:text-slate-900 px-3 py-1.5 rounded-md border border-slate-200 bg-white transition-colors"
        >
          返回應用市集
        </a>
      )}
    </div>
  );
}

export function YulonLoginGate({
  pageTitle,
}: {
  pageTitle: string;
  directory?: DirectoryHint[];
  ssoMode?: string;
  onLogin?: (email: string, password: string) => Promise<YulonAuthUser>;
}) {
  return (
    <div className="max-w-md mx-auto mt-10 bg-white border border-slate-200 rounded-xl p-6 shadow-sm space-y-4 text-center">
      <div className="flex items-center justify-center gap-2 text-slate-900">
        <LockIcon className="w-4 h-4 text-[#D5001C]" />
        <h2 className="text-base font-bold">請先登入企業帳號</h2>
      </div>
      <p className="text-xs text-slate-500">
        請先登入企業帳號以載入「{pageTitle}」的部門權限與個人工具（若已在主平台登入，請點擊下方按鈕完成本次連線驗證）。
      </p>
      <a
        href="/main/login"
        className="inline-flex items-center justify-center bg-[#D5001C] hover:bg-[#B00017] text-white text-xs font-semibold px-4 py-2 rounded-lg transition-colors"
      >
        前往登入
      </a>
    </div>
  );
}
