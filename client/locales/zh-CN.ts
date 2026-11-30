import fileUi from '../extensions/nocobase-file-component-ui/locales/zh-CN.js';
import type { AppResource } from './en-US.js';
import systemZhCN from './system/zh-CN.js';

const zhCN = {
  ...systemZhCN,
  ...fileUi,
  'navigation.home': '首頁',
  'settings.title': '系統設定',
  'settings.categories.account': '帳號與權限',
  'settings.categories.business': '業務管理',
  'settings.categories.ai': 'AI 治理中心',
  'settings.categories.system': '系統管理',
  settings: {
    ...systemZhCN.settings,
    permissionManagement: '權限管理',
    notificationManagement: '通知管理',
    notificationTemplates: '通知範本',
  },
  databaseExplorer: {
    ...systemZhCN.databaseExplorer,
    title: '資料庫總覽',
  },
} as AppResource;

export default zhCN;
