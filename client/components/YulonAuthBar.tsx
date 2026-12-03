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

export function YulonAuthHeaderControls(_props: {
  user: YulonAuthUser | null;
  onLogout?: () => Promise<void>;
}) {
  return null;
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
        登入後即可載入「{pageTitle}」的部門權限與個人工具。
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
