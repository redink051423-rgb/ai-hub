import NotificationManagementProvider from './notification-management.js';
import SubmissionProvider from './submission.js';
import YulonKnowledgeAccessProvider from './yulon-knowledge-access.js';
import YulonGovernanceSchedulerProvider from './yulon-governance-scheduler.js';
import type { ApplicationServiceProviderConstructor } from '@nocobase/app-server/application';

const serviceProviders: readonly ApplicationServiceProviderConstructor[] = [
  SubmissionProvider,
  NotificationManagementProvider,
  YulonKnowledgeAccessProvider,
  YulonGovernanceSchedulerProvider,
];

export default serviceProviders;
