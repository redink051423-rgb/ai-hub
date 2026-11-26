import { defineAppRoutes } from '@nocobase/app-client/plugins';
import {
  agentsRoute,
  modelsRoute,
  skillsRoute,
  usageRoute,
} from '@nocobase/app-plugin-agents/client/routes';
import { BarChart3, BookOpenText, Bot, Cpu } from 'lucide-react';

/**
 * Mount only the 4 enterprise-approved AI Agent administration surfaces under System Settings -> AI:
 * - 模型管理 (/models)
 * - Agent 管理 (/agents)
 * - Skills 管理 (/skills)
 * - 用量查看 (/usage)
 * Intentionally excludes runtimesRoute (機器連接 / Runner) for enterprise security governance.
 */
export default defineAppRoutes([
  {
    ...modelsRoute,
    parent: 'settingsAi',
    navigation: {
      title: '模型管理',
      description: '統一設定與管理集團核准的模型服務與預設對話模型',
      icon: Cpu,
      order: 10,
    },
    breadcrumb: { title: '模型管理' },
  },
  {
    ...agentsRoute,
    parent: 'settingsAi',
    navigation: {
      title: 'Agent 管理',
      description: '統一管理各事業體 AI 員工角色、系統指示與可用模型',
      icon: Bot,
      order: 20,
    },
    breadcrumb: { title: 'Agent 管理' },
  },
  {
    ...skillsRoute,
    parent: 'settingsAi',
    navigation: {
      title: 'Skills 管理',
      description: '維護可供 Agent 調用的集團標準技能與提示詞資產',
      icon: BookOpenText,
      order: 30,
    },
    breadcrumb: { title: 'Skills 管理' },
  },
  {
    ...usageRoute,
    parent: 'settingsAi',
    navigation: {
      title: '用量查看',
      description: '追蹤各模型與 Agent 的 Token 消耗、呼叫次數與成本統計',
      icon: BarChart3,
      order: 40,
    },
    breadcrumb: { title: '用量查看' },
  },
]);
