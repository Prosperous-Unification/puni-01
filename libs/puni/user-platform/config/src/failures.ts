import { defineException } from 'application-exception';

export const PuniSettingsRefused = defineException({
  tag: 'puni/user-platform-config/SettingsRefused',
  message: ({ problems }: { problems: readonly string[] }) =>
    `the settings of this service are refused: ${problems.join('; ')}`,
});
