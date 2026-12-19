import { defineException } from 'application-exception';

export const PuniRunTrailerRefused = defineException({
  tag: 'puni/shared-ports/RunTrailerRefused',
  message: ({ run }: { run: string }) =>
    `the run id ${JSON.stringify(run)} cannot be named in a Puni-Run trailer: it must be one token with no space`,
});
