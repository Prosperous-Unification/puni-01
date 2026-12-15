/** What auth answers an unlink: the method gone, and how many sessions it made that ended with it. */
export interface PuniUnlinkedBody {
  readonly unlinked: string;
  readonly endedSessions: number;
}
