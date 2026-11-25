import type { Application } from '@nocobase/app-server/application';
import type { AppRouteContribution } from '@nocobase/app-server/router';
import { yulonAiHubRoutes } from './yulon-ai-hub.js';

const routes: readonly AppRouteContribution<Application>[] = [
  yulonAiHubRoutes,
];

export default routes;
