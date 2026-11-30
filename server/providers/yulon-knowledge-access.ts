import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import type { Application } from '@nocobase/app-server/application';
import { ServiceProvider } from '@nocobase/service-provider';
import {
  knowledgeAccessToken,
  type KnowledgeAccessResolver,
  type KnowledgeReader,
} from '@nocobase/app-plugin-knowledge/server/tokens';
import type { KnowledgeAccess, SpaceRef } from '@nocobase/app-plugin-knowledge/shared/knowledge';
import { resolveUserById } from '../auth/official-user.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPath = path.resolve(__dirname, '../../storage/database.sqlite');

const YULON_SPACES: ReadonlyArray<SpaceRef & { readonly title: string }> = [
  { scope: 'default', scopeId: '', title: '裕隆集團總部共用知識庫' },
  { scope: 'bu', scopeId: 'carplus', title: '格上租車知識空間' },
  { scope: 'bu', scopeId: 'yulon-energy', title: '裕電俥電知識空間' },
  { scope: 'bu', scopeId: 'tac', title: '裕融企業知識空間' },
];

const NO_SPACE_ACCESS: KnowledgeAccess = { read: false, propose: false, edit: false, manage: false };
const READ_ONLY_ACCESS: KnowledgeAccess = { read: true, propose: false, edit: false, manage: false };
const PROPOSE_ACCESS: KnowledgeAccess = { read: true, propose: true, edit: false, manage: false };
const FULL_ACCESS: KnowledgeAccess = { read: true, propose: true, edit: true, manage: true };

function normalizeSpace(ref: SpaceRef): (SpaceRef & { readonly title: string }) | null {
  const rawScope = String(ref?.scope || '').trim().toLowerCase();
  const scope = rawScope === 'system' ? 'default' : rawScope;
  const scopeId = String(ref?.scopeId || '').trim().toLowerCase();
  return YULON_SPACES.find((s) => s.scope === scope && s.scopeId === scopeId) ?? null;
}

function accessForUserOnSpace(
  user: ReturnType<typeof resolveUserById>,
  space: SpaceRef,
): KnowledgeAccess {
  if (!user) return NO_SPACE_ACCESS;
  const norm = normalizeSpace(space);
  if (!norm) return NO_SPACE_ACCESS;
  if (user.role === 'group-admin') return FULL_ACCESS;
  if (norm.scope === 'default') {
    return user.role === 'member' ? READ_ONLY_ACCESS : PROPOSE_ACCESS;
  }
  if (norm.scope === 'bu' && norm.scopeId === user.bu_code) {
    return user.role === 'member' ? READ_ONLY_ACCESS : FULL_ACCESS;
  }
  return NO_SPACE_ACCESS;
}

export default class YulonKnowledgeAccessProvider extends ServiceProvider<Application> {
  readonly name = 'app/yulon-knowledge-access';

  override register(): void {
    const resolver: KnowledgeAccessResolver = {
      space(ref: SpaceRef): SpaceRef | null {
        const found = normalizeSpace(ref);
        return found ? { scope: found.scope, scopeId: found.scopeId } : null;
      },
      inherits(ref: SpaceRef): readonly SpaceRef[] {
        const found = normalizeSpace(ref);
        if (!found || found.scope === 'default') return [];
        return [{ scope: 'default', scopeId: '' }];
      },
      async title(ref: SpaceRef): Promise<string | null> {
        return normalizeSpace(ref)?.title ?? null;
      },
      forReader(reader: KnowledgeReader) {
        let cachedUser: ReturnType<typeof resolveUserById> | undefined;
        const getUser = () => {
          if (cachedUser !== undefined) return cachedUser;
          const db = new DatabaseSync(dbPath);
          try {
            cachedUser = resolveUserById(db, reader.userId);
          } finally {
            db.close();
          }
          return cachedUser;
        };
        return {
          async access(ref: SpaceRef): Promise<KnowledgeAccess> {
            return accessForUserOnSpace(getUser(), ref);
          },
          async directory() {
            const u = getUser();
            return YULON_SPACES.map((s) => ({
              scope: s.scope,
              scopeId: s.scopeId,
              title: s.title,
              access: accessForUserOnSpace(u, s),
            })).filter((item) => item.access.read);
          },
        };
      },
      async names(refs) {
        const map = new Map<string, string>();
        const userIds = refs.filter((r) => r.kind === 'user').map((r) => r.id);
        if (userIds.length > 0) {
          const db = new DatabaseSync(dbPath);
          try {
            for (const id of userIds) {
              const u = resolveUserById(db, id);
              if (u) map.set(`user:${id}`, `${u.display_name}（${u.bu}）`);
            }
          } finally {
            db.close();
          }
        }
        return map;
      },
    };

    this.app.container.singleton(knowledgeAccessToken, () => resolver);
  }
}
