import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import type { Application } from '@nocobase/app-server/application';
import { ServiceProvider } from '@nocobase/service-provider';
import { jobExecutorServiceToken } from '@nocobase/app-server/jobs';
import type { ScheduleExecutor } from '@nocobase/jobs';
import { runArtifactExpirySweep } from '../services/yulon-notifications.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPath = path.resolve(__dirname, '../../storage/database.sqlite');

/**
 * Registers an official NocoBase 3 scheduled job (`app.yulon-ai-governance`)
 * that checks published AI tools approaching their 90-day review expiry every 6 hours
 * and dispatches in-app notifications via `inAppNotificationStoreToken`.
 */
export default class YulonGovernanceSchedulerProvider extends ServiceProvider<Application> {
  readonly name = 'app/yulon-governance-scheduler';
  private scheduler?: ScheduleExecutor;

  override async boot(): Promise<void> {
    if (!this.app.container.has(jobExecutorServiceToken)) return;

    this.scheduler = this.app.container
      .resolve(jobExecutorServiceToken)
      .getScheduleExecutor('app.yulon-ai-governance');

    await this.scheduler.addJob({
      name: 'check-artifact-expiry',
      options: { every: 6 * 60 * 60 * 1000 },
      payload: {},
      execute: async () => {
        const db = new DatabaseSync(dbPath);
        try {
          await runArtifactExpirySweep(this.app, db, 14);
        } finally {
          db.close();
        }
      },
    });

    await this.scheduler.setup();
  }

  override async shutdown(): Promise<void> {
    await this.scheduler?.shutdown();
  }
}
