import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import {
  PuniServiceCallDefective,
  PuniServiceCallRefused,
  defectCall,
  refuseCall,
} from '@puni-monorepo/shared-service';
import { fileOrAsk } from './record-task';

describe('[p20] filing a record', () => {
  const filing = (file: () => never) => fileOrAsk(() => Promise.resolve().then(file));

  test('a refusal other values can repair is kept for the record task', async () => {
    const answered = await filing(() => refuseCall('bad topics', undefined, 'record-values'));
    expect(answered).toEqual({ unfiled: 'bad topics' });
  });

  test('a refusal they cannot repair, and a defect, are thrown', async () => {
    await rejects(
      filing(() => refuseCall('finish the review first')),
      PuniServiceCallRefused,
    );
    await rejects(
      filing(() => defectCall('no records checkout')),
      PuniServiceCallDefective,
    );
  });
});
