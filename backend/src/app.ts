import cookieParser from 'cookie-parser';
import express, { Application } from 'express';
import { AutomationEngineConfig } from './automation/types';
import { env } from './config/env';
import { corsMiddleware } from './middleware/cors';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import apiRoutes from './routes';
import { AttachmentStorageProvider } from './storage/attachmentStorage';

export interface CreateAppOptions {
  /**
   * Optional factory for automation configuration. Production server leaves this
   * undefined so getProductionAutomationConfig() (fail-closed) is always used.
   */
  automationConfigProvider?: () => AutomationEngineConfig;
  attachmentStorageProvider?: AttachmentStorageProvider;
}

/**
 * Creates and configures the Express application instance.
 */
export const createApp = (options?: CreateAppOptions): Application => {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.trustProxy > 0 ? env.trustProxy : false);

  if (options?.automationConfigProvider) {
    app.locals.automationConfigProvider = options.automationConfigProvider;
  }
  if (options?.attachmentStorageProvider) {
    app.locals.attachmentStorageProvider = options.attachmentStorageProvider;
  }

  app.use(corsMiddleware);
  app.use(cookieParser());
  app.use(express.json({ limit: '100kb' }));
  app.use(express.urlencoded({ extended: true, limit: '100kb' }));

  app.use('/api', apiRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
};
