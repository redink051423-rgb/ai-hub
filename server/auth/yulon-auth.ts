import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const secretFilePath = path.resolve(__dirname, '../../storage/.yulon_auth_secret');

export type YulonRole = 'member' | 'bu-seed' | 'bu-reviewer' | 'group-admin';

export interface AuthUser {
  email: string;
  display_name: string;
  role: YulonRole;
  bu: string;
  bu_code: string;
  title: string;
}

export const ROLE_LABELS: Record<YulonRole, string> = {
  member: '一般同仁',
  'bu-seed': '子公司 AI 種子窗口',
  'bu-reviewer': '事業體審核主管',
  'group-admin': '集團總部審核員',
};

export const SESSION_COOKIE_NAME = 'yulon_ai_session';

let cachedSecret: string | null = null;

function getAuthSecret(): string {
  if (cachedSecret) return cachedSecret;
  if (process.env.YULON_AUTH_SECRET && process.env.YULON_AUTH_SECRET.trim().length >= 16) {
    cachedSecret = process.env.YULON_AUTH_SECRET.trim();
    return cachedSecret;
  }
  try {
    if (fs.existsSync(secretFilePath)) {
      const existing = fs.readFileSync(secretFilePath, 'utf8').trim();
      if (existing.length >= 32) {
        cachedSecret = existing;
        return cachedSecret;
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.mkdirSync(path.dirname(secretFilePath), { recursive: true });
    fs.writeFileSync(secretFilePath, generated, { mode: 0o600 });
    cachedSecret = generated;
    return cachedSecret;
  } catch {
    cachedSecret = crypto.createHash('sha256').update('yulon-local-fallback-secret-v1').digest('hex');
    return cachedSecret;
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const [salt, keyHex] = String(storedHash || '').split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function signSessionToken(user: AuthUser, ttlSeconds = 60 * 60 * 24): string {
  const payload = {
    ...user,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getAuthSecret()).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sig}`;
}

export function verifySessionToken(token: string): AuthUser | null {
  if (!token || !token.includes('.')) return null;
  const [payloadB64, sig] = token.split('.');
  if (!payloadB64 || !sig) return null;
  const expected = crypto.createHmac('sha256', getAuthSecret()).update(payloadB64).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    if (!parsed.email || !parsed.role || !parsed.bu) return null;
    return {
      email: String(parsed.email),
      display_name: String(parsed.display_name || parsed.email),
      role: parsed.role as YulonRole,
      bu: String(parsed.bu),
      bu_code: String(parsed.bu_code || 'yulon-hq'),
      title: String(parsed.title || ROLE_LABELS[parsed.role as YulonRole] || ''),
    };
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function resolveAuthUser(c: any): AuthUser | null {
  const authHeader = c.req.header('authorization') || '';
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    const u = verifySessionToken(token);
    if (u) return u;
  }
  const cookies = parseCookies(c.req.header('cookie'));
  const sessionCookie = cookies[SESSION_COOKIE_NAME];
  if (sessionCookie) {
    const u = verifySessionToken(sessionCookie);
    if (u) return u;
  }
  return null;
}

export function buildSessionCookie(token: string, maxAgeSeconds = 60 * 60 * 24): string {
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`;
}

export function buildClearSessionCookie(): string {
  return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
}

export function getSsoStatus() {
  const issuer = process.env.OIDC_ISSUER?.trim() || '';
  return {
    mode: issuer ? 'oidc-sso' : 'local-enterprise-auth',
    issuer: issuer || null,
    ssoConfigured: Boolean(issuer),
  };
}

export const SEED_ACCOUNTS: Array<{
  email: string;
  display_name: string;
  role: YulonRole;
  business_unit: string;
  bu_code: string;
  title: string;
}> = [
  {
    email: 'admin@yulon-group.com',
    display_name: '陳總監',
    role: 'group-admin',
    business_unit: '裕隆集團總部',
    bu_code: 'yulon-hq',
    title: '集團 AI 治理審核員',
  },
  {
    email: 'reviewer.cs@car-plus.com.tw',
    display_name: '林經理',
    role: 'bu-reviewer',
    business_unit: '格上租車',
    bu_code: 'carplus',
    title: '客服部審核主管',
  },
  {
    email: 'seed.cs@car-plus.com.tw',
    display_name: '張專員',
    role: 'bu-seed',
    business_unit: '格上租車',
    bu_code: 'carplus',
    title: 'AI 種子窗口',
  },
  {
    email: 'seed.ops@yulon-energy.com.tw',
    display_name: '吳工程師',
    role: 'bu-seed',
    business_unit: '裕電俥電',
    bu_code: 'yulon-energy',
    title: '充電維運 AI 種子窗口',
  },
  {
    email: 'seed.risk@tac.com.tw',
    display_name: '王襄理',
    role: 'bu-seed',
    business_unit: '裕融企業',
    bu_code: 'tac',
    title: '徵審風控 AI 種子窗口',
  },
  {
    email: 'member.cs@car-plus.com.tw',
    display_name: '黃專員',
    role: 'member',
    business_unit: '格上租車',
    bu_code: 'carplus',
    title: '客服專員（一般同仁）',
  },
];

export function ensureUsersTable(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_hub_users (
      email TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member',
      business_unit TEXT NOT NULL DEFAULT '裕隆集團總部',
      bu_code TEXT NOT NULL DEFAULT 'yulon-hq',
      title TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    )
  `);

  const count = (db.prepare('SELECT count(*) as count FROM ai_hub_users').get() as { count: number }).count;
  if (count === 0) {
    const now = new Date().toISOString();
    const defaultPwdHash = hashPassword('Yulon@2026');
    const stmt = db.prepare(`
      INSERT OR IGNORE INTO ai_hub_users (email, display_name, password_hash, role, business_unit, bu_code, title, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const acc of SEED_ACCOUNTS) {
      stmt.run(acc.email, acc.display_name, defaultPwdHash, acc.role, acc.business_unit, acc.bu_code, acc.title, now);
    }
  }
}
