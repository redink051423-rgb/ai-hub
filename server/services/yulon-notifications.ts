import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Application } from '@nocobase/app-server/application';
import { inAppNotificationStoreToken } from '@nocobase/app-plugin-notification-in-app/server';
import { inferBuFromEmail, resolveRoleFromDb } from '../auth/official-user.js';

export interface NotificationDispatchSummary {
  deliveredCount: number;
  recipientUserIds: string[];
}

export function ensureGovernanceNotificationLog(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_governance_notification_log (
      id TEXT PRIMARY KEY,
      artifact_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      notified_at TEXT NOT NULL
    )
  `);
}

export function listOfficialActiveUsers(db: DatabaseSync) {
  try {
    const rows = db
      .prepare('SELECT id, email, name, username FROM user WHERE deleted_at IS NULL AND disabled_at IS NULL')
      .all() as Array<{ id: string; email: string; name?: string; username?: string }>;
    return rows.map((r) => {
      const role = resolveRoleFromDb(db, r.id, r.email);
      const { bu, bu_code } = inferBuFromEmail(r.email);
      return { ...r, role, bu, bu_code };
    });
  } catch {
    return [];
  }
}

export function findReviewerUserIds(db: DatabaseSync, businessUnit: string): string[] {
  const users = listOfficialActiveUsers(db);
  const matched = users
    .filter((u) => u.role === 'group-admin' || (u.role === 'bu-reviewer' && u.bu === businessUnit))
    .map((u) => u.id);
  return Array.from(new Set(matched));
}

export function findOwnerUserIds(db: DatabaseSync, ownerEmail: string): string[] {
  const users = listOfficialActiveUsers(db);
  const lower = String(ownerEmail || '').trim().toLowerCase();
  const exact = users.filter((u) => u.email.toLowerCase() === lower).map((u) => u.id);
  if (exact.length > 0) return exact;
  // Fallback to group-admin if owner email is a legacy seeded address not yet registered in official user table
  return users.filter((u) => u.role === 'group-admin').map((u) => u.id);
}

export async function deliverInAppNotifications(
  app: Application,
  recipientUserIds: string[],
  title: string,
  body: string,
): Promise<NotificationDispatchSummary> {
  const uniqueIds = Array.from(new Set(recipientUserIds.filter(Boolean)));
  if (uniqueIds.length === 0 || !app.container.has(inAppNotificationStoreToken)) {
    return { deliveredCount: 0, recipientUserIds: [] };
  }
  const store = app.container.resolve(inAppNotificationStoreToken);
  const now = new Date().toISOString();
  const notificationId = `yulon-gov-${crypto.randomUUID()}`;
  let deliveredCount = 0;

  for (const userId of uniqueIds) {
    try {
      await store.deliver({
        deliveryId: `del-${crypto.randomUUID()}`,
        notificationId,
        userId,
        message: {
          to: userId,
          title,
          body,
        },
        createdAt: now,
      });
      deliveredCount++;
    } catch {
      // keep delivering to remaining recipients
    }
  }
  return { deliveredCount, recipientUserIds: uniqueIds };
}

export async function runArtifactExpirySweep(
  app: Application,
  db: DatabaseSync,
  lookaheadDays = 14,
): Promise<{ checked: number; expiring: number; notifiedArtifacts: string[]; deliveredCount: number }> {
  ensureGovernanceNotificationLog(db);
  const now = new Date();
  const cutoff = new Date(now);
  cutoff.setDate(cutoff.getDate() + lookaheadDays);
  const cutoffIso = cutoff.toISOString().slice(0, 10);
  const cooldownCutoff = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();

  let published: Array<{
    id: string;
    title: string;
    business_unit: string;
    owner_email: string;
    expires_at: string;
  }> = [];

  try {
    published = db
      .prepare(
        `SELECT id, title, business_unit, owner_email, expires_at
         FROM ai_web_artifacts
         WHERE status = 'published' AND (visibility IS NULL OR visibility = 'public') AND expires_at IS NOT NULL AND expires_at != ''`,
      )
      .all() as any;
  } catch {
    return { checked: 0, expiring: 0, notifiedArtifacts: [], deliveredCount: 0 };
  }

  const expiringRows = published.filter((r) => String(r.expires_at).slice(0, 10) <= cutoffIso);
  const notifiedArtifacts: string[] = [];
  let totalDelivered = 0;

  for (const row of expiringRows) {
    const recent = db
      .prepare(
        `SELECT id FROM ai_governance_notification_log WHERE artifact_id = ? AND event_type = 'expiry_reminder' AND notified_at >= ? LIMIT 1`,
      )
      .get(row.id, cooldownCutoff);
    if (recent) continue;

    const isOverdue = String(row.expires_at).slice(0, 10) < now.toISOString().slice(0, 10);
    const recipients = Array.from(
      new Set([...findOwnerUserIds(db, row.owner_email), ...findReviewerUserIds(db, row.business_unit)]),
    );
    const title = isOverdue
      ? `覆核逾期提醒：${row.title}（${row.business_unit}）`
      : `90 天覆核即將到期：${row.title}（${row.business_unit}）`;
    const body = isOverdue
      ? `已上架工具「${row.title}」之 90 天覆核期限（${row.expires_at}）已到期。請維護人（${row.owner_email}）與審核主管儘速前往 AI 工具建置中心檢視內容並更新覆核。`
      : `已上架工具「${row.title}」將於 ${row.expires_at} 屆滿 90 天覆核期限。請維護人（${row.owner_email}）提前檢視提示詞與知識庫依據是否仍符合現行規範。`;

    const res = await deliverInAppNotifications(app, recipients, title, body);
    if (res.deliveredCount > 0) {
      db.prepare(
        `INSERT INTO ai_governance_notification_log (id, artifact_id, event_type, notified_at) VALUES (?, ?, 'expiry_reminder', ?)`,
      ).run(`log-${crypto.randomUUID()}`, row.id, now.toISOString());
      notifiedArtifacts.push(row.id);
      totalDelivered += res.deliveredCount;
    }
  }

  return {
    checked: published.length,
    expiring: expiringRows.length,
    notifiedArtifacts,
    deliveredCount: totalDelivered,
  };
}
