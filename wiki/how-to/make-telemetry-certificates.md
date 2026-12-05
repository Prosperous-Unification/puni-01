---
puni-doc-type: wiki-page
title: Making certificates for telemetry
read-when: making the certificate authorities and the certificates servers send their telemetry with
---

# Making certificates for telemetry

Each server sends its telemetry to the proxy server's collectors over mutual TLS. Each side shows
a certificate. Two certificate authorities sign them:

- `platform` signs the certificates servers use for their logs and metrics.
- `sessions` signs the agent host's certificate for agent sessions.

Because the two are separate, a server holding a platform certificate can't write the session
stream.

The owner makes them on their own laptop:

- `puni dash ops certs ca platform` makes an authority. It is never replaced once made.
- `puni dash ops certs issue m1plat1 --ca platform --use client` issues a server's certificate.
- `puni dash ops certs issue m4agentproxy1 --ca platform --use server --address ADDRESS` issues a
  collector's certificate for each address it listens on.

Everything is kept in `puni/certs` under the data directory (`XDG_DATA_HOME`, else
`~/.local/share`). Only you can open it: folders are `0700` and keys `0600`.
