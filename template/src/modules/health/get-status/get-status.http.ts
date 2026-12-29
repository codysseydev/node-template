import type { GetStatusHandler } from './get-status.handler.ts';
import { statusResourceFromReport, type StatusResource } from './status.resource.ts';

export class GetStatusHttp {
  readonly #getStatus: Pick<GetStatusHandler, 'handle'>;

  constructor(getStatus: Pick<GetStatusHandler, 'handle'>) {
    this.#getStatus = getStatus;
  }

  async respond(): Promise<{ readonly data: StatusResource }> {
    return { data: statusResourceFromReport(await this.#getStatus.handle()) };
  }
}
