import type { StatusReport } from './get-status.handler.ts';

export type StatusResource = {
  readonly app: string;
  readonly environment: string;
  readonly database_reachable: boolean;
};

export function statusResourceFromReport(report: StatusReport): StatusResource {
  return {
    app: report.app,
    environment: report.environment,
    database_reachable: report.databaseReachable,
  };
}
