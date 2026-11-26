import databaseExplorerRoutes from './pages/settings/database-explorer/routes.js';
import aiAgentsRoutes from './pages/settings/ai-agents/routes.js';
import { knowledgeDefinition } from '@nocobase/app-plugin-knowledge/client/routes';
import { createAppClientConfig } from '@nocobase/app-client';
import { readAppClientRuntimeConfig } from '@nocobase/app-client/runtime';
import { includeNotificationTemplateRoutes } from './pages/settings/notification-routes.js';
import { Home, Sparkles, Wand2, Server, BookOpen } from 'lucide-react';
import settingsShellRoutes from './pages/settings/shell-routes.js';
import {
  defineAppRoutes,
  type AppClientRouteContribution,
} from '@nocobase/app-client/plugins';

const appRoutes: AppClientRouteContribution = defineAppRoutes([
  {
    authz: 'skip',
    auth: 'required',
    componentLoader: () => import('./pages/ai-hub/index.js'),
    name: 'ai-hub',
    navigation: { title: '集團 AI 資產全景', icon: Sparkles },
    path: '/ai-hub',
  },
  {
    authz: 'skip',
    auth: 'required',
    componentLoader: () => import('./pages/ai-studio/index.js'),
    name: 'ai-studio',
    navigation: { title: 'AI 工具建置中心', icon: Wand2 },
    path: '/ai-studio',
  },
  {
    authz: 'skip',
    auth: 'required',
    componentLoader: () => import('./pages/ai-gateway/index.js'),
    name: 'ai-gateway',
    navigation: { title: '企業 AI 整合閘道', icon: Server },
    path: '/ai-gateway',
  },
  {
    ...knowledgeDefinition({ path: '/ai-knowledge' }),
    authz: 'skip',
    navigation: { title: '集團知識庫中心', icon: BookOpen },
    breadcrumb: { title: '集團知識庫中心' },
  },
  {
    // Every signed-in user reaches the landing page. `authz: 'skip'` takes it out of page authorization entirely, so
    // no permission change can leave a user signed in with nowhere to land.
    authz: 'skip',
    auth: 'required',
    componentLoader: () => import('./pages/home/index.js'),
    name: 'home',
    navigation: { title: 'navigation.home', icon: Home },
    path: '/',
  },
  {
    // Declares no navigation, so the application decides where its entry goes (for example a sidebar item with an
    // unread badge). The plugin's API answers each person's own messages only, so the page needs no authorization of
    // its own.
    authz: 'skip',
    auth: 'required',
    componentLoader: () => import('./pages/inbox.js'),
    name: 'inbox',
    path: '/inbox',
  },
  {
    auth: 'guest',
    authz: 'skip',
    componentLoader: () => import('./pages/auth/login.js'),
    name: 'login',
    path: '/login',
  },
  {
    auth: 'guest',
    authz: 'skip',
    componentLoader: () => import('./pages/auth/register.js'),
    name: 'register',
    path: '/register',
  },
  {
    auth: 'guest',
    authz: 'skip',
    componentLoader: () => import('./pages/auth/forgot-password.js'),
    name: 'forgot-password',
    path: '/forgot-password',
  },
  {
    auth: 'guest',
    authz: 'skip',
    componentLoader: () => import('./pages/auth/reset-password.js'),
    name: 'reset-password',
    path: '/reset-password',
  },
  {
    // Where a command line's sign-in sends the person to approve it (`pages/auth/device.tsx`). Optional rather than
    // required so it renders outside the shell, like the sign-in pages; the page sends a guest to sign in and back.
    auth: 'optional',
    authz: 'skip',
    componentLoader: () => import('./pages/auth/device.js'),
    name: 'device',
    path: '/device',
  },
]);

// The System settings shell stays registered: it shows only the modules a viewer may open, and none until the
// application or its plugins contribute one. Business administration such as `./pages/settings/routes.js` joins it.
export function createApplicationRoutes(
  rawConfig: unknown = readAppClientRuntimeConfig(),
): readonly AppClientRouteContribution[] {
  const config = createAppClientConfig({ rawConfig });
  return includeNotificationTemplateRoutes(
    [appRoutes, settingsShellRoutes, databaseExplorerRoutes, aiAgentsRoutes],
    config.get<boolean>('notificationTemplates.invitationConfigured') === true,
  );
}

const routes: readonly AppClientRouteContribution[] = createApplicationRoutes();

export default routes;
