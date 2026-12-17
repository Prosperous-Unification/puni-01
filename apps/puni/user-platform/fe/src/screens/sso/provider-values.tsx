import type { PuniSsoConnectionBody } from '@puni-monorepo/user-platform-contracts';
import type { PuniGuideValue } from '../../guides';
import { PuniField, PuniInput, PuniTextarea } from '../../kit';
import { readText } from '../sign-in/ask-auth';

const labels: Readonly<Record<PuniGuideValue | 'domain', string>> = {
  discoveryUrl: 'Discovery URL',
  clientId: 'Client ID',
  clientSecret: 'Client secret',
  metadataUrl: 'Metadata URL',
  metadataXml: 'Metadata XML',
  domain: 'Domain of the people who sign in',
};

export type PuniProviderValue = keyof typeof labels;

/** The fields of `values`; none is required here, so that auth names each that is missing. */
export function PuniProviderValues({
  values,
}: {
  readonly values: readonly (readonly [PuniProviderValue, string | undefined])[];
}) {
  return values.map(([value, hint]) => (
    <PuniField key={value} label={labels[value]} hint={hint}>
      {(id) =>
        value === 'metadataXml' ? (
          <PuniTextarea id={id} name={value} />
        ) : (
          <PuniInput
            id={id}
            name={value}
            type={value === 'clientSecret' ? 'password' : 'text'}
            autoComplete="off"
          />
        )
      }
    </PuniField>
  ));
}

export function readProviderValues(
  form: FormData,
  values: readonly PuniProviderValue[],
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    values.flatMap((value) => {
      const text = readText(form, value).trim();
      return text === '' ? [] : [[value, text]];
    }),
  );
}

export function PuniServiceProviderValues({
  connection,
}: {
  readonly connection: PuniSsoConnectionBody;
}) {
  const shown =
    'redirectUri' in connection
      ? [['Redirect URI', connection.redirectUri] as const]
      : [
          ['Entity ID and metadata URL', connection.entityId] as const,
          ['Assertion consumer service URL', connection.acsUrl] as const,
        ];
  return (
    <dl
      className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm"
      aria-label="Values for the provider"
    >
      {shown.map(([label, value]) => (
        <div key={label} className="contents">
          <dt>{label}</dt>
          <dd className="font-mono break-all">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
