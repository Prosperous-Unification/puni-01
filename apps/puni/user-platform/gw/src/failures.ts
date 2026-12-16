import { defineException } from 'application-exception';

export const PuniClientKeyRefused = defineException({
  tag: 'puni/user-platform-gw/ClientKeyRefused',
  message: ({ path, problem }: { path: string; problem: string }) =>
    `the secret ${path}, the key the gateway proves itself to auth by, is refused: ${problem}`,
});
