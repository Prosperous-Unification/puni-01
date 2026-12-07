import { afterEach } from 'bun:test';

export interface PuniClosable {
  close(): Promise<void>;
}

export function closeAfterEach(): <Opened extends PuniClosable>(opened: Opened) => Opened {
  const open: PuniClosable[] = [];
  afterEach(async () => {
    for (const opened of open.splice(0).reverse()) await opened.close();
  });
  return (opened) => {
    open.push(opened);
    return opened;
  };
}
