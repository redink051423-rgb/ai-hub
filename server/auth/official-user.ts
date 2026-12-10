import type { DatabaseSync } from 'node:sqlite';
import type { Application } from '@nocobase/app-server/application';
import { authenticationToken, type AuthEnv } from '@nocobase/app-plugin-authentication';
import { isApiKeySession } from '@nocobase/app-plugin-api-keys/server';
import type { Context } from 'hono';

export type YulonRole = 'member' | 'bu-seed' | 'bu-reviewer' | 'group-admin';

export interface OfficialHubUser {
  id: string;
  email: string;
  display_name: string;
  role: YulonRole;
  role_label: string;
  bu: string;
  bu_code: string;
  title: string;
  auth_method?: 'api-key' | 'session';
}

export const ROLE_LABELS: Record<YulonRole, string> = {
  member: '一般同仁',
  'bu-seed': '子公司 AI 種子窗口',
  'bu-reviewer': '事業體審核主管',
  'group-admin': '集團總部審核員',
};

export function inferBuFromEmail(email: string): { bu: string; bu_code: string } {
  const lower = String(email || '').toLowerCase();
  if (lower.endsWith('@car-plus.com.tw')) return { bu: '格上租車', bu_code: 'carplus' };
  if (lower.endsWith('@yulon-energy.com.tw')) return { bu: '裕電俥電', bu_code: 'yulon-energy' };
  if (lower.endsWith('@tac.com.tw')) return { bu: '裕融企業', bu_code: 'tac' };
  if (lower.endsWith('@yulon-nissan.com.tw')) return { bu: '裕日車', bu_code: 'ynm' };
  return { bu: '裕隆集團總部', bu_code: 'yulon-hq' };
}

export function resolveRoleFromDb(db: DatabaseSync, userId: string, email: string): YulonRole {
  try {
    const rows = db
      .prepare(
        `SELECT permission_set_key FROM authorization_permission_set_assignments WHERE subject_type = 'user' AND subject_id = ?`,
      )
      .all(userId) as Array<{ permission_set_key: string }>;
    const keys = new Set(rows.map((r) => String(r.permission_set_key || '').toLowerCase()));
    if (
      keys.has('super-admin') ||
      keys.has('admin') ||
      keys.has('root') ||
      keys.has('system-admin') ||
      keys.has('unrestricted') ||
      keys.has('group-admin')
    ) {
      return 'group-admin';
    }
    if (keys.has('bu-reviewer')) return 'bu-reviewer';
    if (keys.has('bu-seed')) return 'bu-seed';
    if (keys.has('member')) return 'member';
  } catch {
    // fallback if table not initialized yet
  }
  const lower = String(email || '').toLowerCase();
  if (lower.startsWith('admin@') || lower.includes('super')) return 'group-admin';
  if (lower.startsWith('reviewer.')) return 'bu-reviewer';
  if (lower.startsWith('seed.')) return 'bu-seed';
  return 'member';
}

export function resolveUserById(db: DatabaseSync, userId: string): OfficialHubUser | null {
  try {
    const row = db
      .prepare('SELECT id, email, name, username FROM user WHERE id = ? AND deleted_at IS NULL AND disabled_at IS NULL')
      .get(userId) as { id: string; email: string; name?: string; username?: string } | undefined;
    if (!row) return null;
    const role = resolveRoleFromDb(db, row.id, row.email);
    const { bu, bu_code } = inferBuFromEmail(row.email);
    return {
      id: row.id,
      email: row.email,
      display_name: row.name || row.username || row.email,
      role,
      role_label: ROLE_LABELS[role],
      bu,
      bu_code,
      title: ROLE_LABELS[role],
    };
  } catch {
    return null;
  }
}

export async function resolveOfficialSessionUser(
  app: Application,
  c: Context,
  db: DatabaseSync,
): Promise<OfficialHubUser | null> {
  try {
    const authService = app.container.resolve(authenticationToken);
    const apiKeyHeader = c.req.raw.headers.get('x-api-key')?.trim();
    const session =
      (c as Context<AuthEnv>).get('auth') ??
      (apiKeyHeader
        ? await authService.getSession(c.req.raw.headers)
        : await authService.getSession(c.req.raw.headers, {
            disableRefresh: true,
            disableCookieCache: true,
          }));
    if (!session?.user?.id && apiKeyHeader) {
      const apiObj = (authService as any).auth?.api ?? (authService as any).api;
      if (typeof apiObj?.verifyApiKey === 'function') {
        const verified = await apiObj.verifyApiKey({ body: { key: apiKeyHeader } }).catch(() => null);
        const refId = verified?.key?.referenceId || verified?.key?.userId;
        if (verified?.valid && refId) {
          const resolved = resolveUserById(db, String(refId));
          if (resolved) return { ...resolved, auth_method: 'api-key' };
        }
      }
      return null;
    }
    if (!session?.user?.id) return null;
    const u = session.user;
    const role = resolveRoleFromDb(db, String(u.id), String(u.email || ''));
    const { bu, bu_code } = inferBuFromEmail(String(u.email || ''));
    const viaApiKey = isApiKeySession(session as any, c.req.raw.headers);
    return {
      id: String(u.id),
      email: String(u.email || ''),
      display_name: String(u.name || (u as any).username || u.email || ''),
      role,
      role_label: ROLE_LABELS[role],
      bu,
      bu_code,
      title: ROLE_LABELS[role],
      auth_method: viaApiKey ? 'api-key' : 'session',
    };
  } catch {
    return null;
  }
}
