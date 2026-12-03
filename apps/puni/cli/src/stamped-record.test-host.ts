import { placeRecord } from '@puni-monorepo/shared-records';

const by = 'h_host/u_user/w_none/h_none/m_none/e_none';

/** The text of a record at `path`, in the directory of its status, that the records rules pass; `extra` is further front matter lines. */
export function stampedRecord(path: string, extra = ''): string {
  const place = placeRecord(path);
  if (place?.status === undefined) throw new Error(`${path} is in no status's directory`);
  const at = `${path.split('/').at(-1)?.slice(0, 10) ?? ''}T10:00:00Z`;
  return `---\npuni-doc-type: record\nkind: ${place.kind}\ntitle: A note\nstatus: ${place.status}\nprev-status: none\nstatus-changed-at: ${at}\nstatus-changed-by: ${by}\ncreated-at: ${at}\ncreated-by: ${by}\nupdated-at: ${at}\nupdated-by: ${by}\ncommit: abc1234\ntopics: notes\nsummary: What it says.\n${extra}---\n\nBody.\n`;
}
