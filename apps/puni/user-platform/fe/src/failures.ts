import { defineException } from 'application-exception';

export const PuniFeBuildFailed = defineException({
  tag: 'puni/user-platform-fe/FeBuildFailed',
  message: ({ problems }: { problems: readonly string[] }) =>
    `Bun's bundler could not build the fe's pages: ${problems.join('; ')}`,
});

export const PuniFeAssetsMissing = defineException({
  tag: 'puni/user-platform-fe/FeAssetsMissing',
  message: ({ directory }: { directory: string }) =>
    `${directory} holds no index.html: run the fe's build target, which writes it, or name the directory it wrote in PUNI_FE_ASSETS`,
});

export const PuniCallerAddressUnknown = defineException({
  tag: 'puni/user-platform-fe/CallerAddressUnknown',
  message: () =>
    "the fe's server cannot tell the address a request came from, which it adds to X-Forwarded-For: serve it on a TCP port",
});

export const PuniPageRootMissing = defineException({
  tag: 'puni/user-platform-fe/PageRootMissing',
  message: () => 'the page has no element with the id root, which index.html declares',
});
