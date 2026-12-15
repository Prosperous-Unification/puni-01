# The canary's image: its TypeScript on Bun alone, with the version and commit put in at build time.
# Its context is the repository's root, at the commit built:
#   docker build -f apps/puni/canary/Dockerfile --build-arg VERSION="$(puni dash ci version)" \
#     --build-arg COMMIT="$(git rev-parse HEAD)" .
FROM docker.io/oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18 AS build
WORKDIR /build
COPY apps/puni/canary/src/ src/
ARG VERSION
ARG COMMIT
RUN ["bun", "src/build.ts", "/canary"]

FROM docker.io/oven/bun:1.4.5-distroless@sha256:3a210956422ad81cf7532e1fc1f2eb9275d6ef4c2337a9d25d530f798e80726a
ARG VERSION
ARG COMMIT
# Its own, in place of the labels of Bun's image, which would name Bun's source.
LABEL org.opencontainers.image.title="canary" \
  org.opencontainers.image.description="The service that proves an app reaches the cluster" \
  org.opencontainers.image.source="https://github.com/Prosperous-Unification/puni-01" \
  org.opencontainers.image.url="https://github.com/Prosperous-Unification/puni-01" \
  org.opencontainers.image.version="${VERSION}" \
  org.opencontainers.image.revision="${COMMIT}"
# Its unit gives it a root file system it cannot write to, so Bun keeps no transpiler cache.
ENV BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
COPY --from=build /canary/ /canary/
USER 1000:1000
EXPOSE 3000
# As buildCanary returns it.
ENTRYPOINT ["/usr/local/bin/bun", "--config=/canary/bunfig.toml", "/canary/main.ts"]
