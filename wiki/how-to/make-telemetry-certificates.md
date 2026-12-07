---
puni-doc-type: wiki-page
title: Making certificates for telemetry
read-when: making the certificate authorities and the certificates servers send their telemetry with
---

# Making certificates for telemetry

Servers send telemetry to the proxy server's collectors over mutual TLS, with certificates from
two authorities, `platform` and `sessions`, kept apart so a platform certificate cannot write the
session stream. The owner makes them on their own laptop; `puni dash ops certs --help` gives the
options and [`certificates.resource.ts`](../../libs/puni/dash/ops/src/certificates.resource.ts)
where they are kept.

```sh
puni dash ops certs ca platform
puni dash ops certs issue m1plat1 --ca platform --use client
puni dash ops certs issue m4agentproxy1 --ca platform --use server --address ADDRESS
```
