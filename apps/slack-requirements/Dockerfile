# syntax=docker/dockerfile:1
# Build from the monorepo root:
#   docker build -f apps/slack-requirements/Dockerfile -t slack-requirements .

FROM node:24-slim AS base
ENV CI=true \
    PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH
# Same version as `packageManager` in the root package.json.
RUN npm install --global pnpm@11.22.0
WORKDIR /repo

# Install everything, compile the app and the workspace packages it depends on,
# then reinstall production dependencies only.
FROM base AS build
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store
RUN pnpm --filter "@ai-tooling/slack-requirements..." run build
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    rm -rf node_modules apps/*/node_modules packages/*/node_modules && \
    pnpm install --frozen-lockfile --prod --store-dir /pnpm/store
# Gather what the process needs at runtime: manifests, compiled output, node_modules
# (pnpm links workspace packages with relative symlinks, kept by cp -a) and the skills'
# Markdown, which @ai-tooling/skills reads from disk.
RUN mkdir -p /out && \
    cp -a package.json node_modules /out/ && \
    for dir in apps/slack-requirements packages/*; do \
      [ -d "$dir/dist" ] || continue; \
      mkdir -p "/out/$dir" && cp -a "$dir/package.json" "$dir/dist" "/out/$dir/"; \
      [ ! -d "$dir/node_modules" ] || cp -a "$dir/node_modules" "/out/$dir/"; \
    done && \
    for dir in own vendor; do \
      [ ! -d "packages/skills/$dir" ] || cp -a "packages/skills/$dir" /out/packages/skills/; \
    done

FROM node:24-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out ./
# Files stay root-owned and read-only to the process; it runs as the image's unprivileged user.
USER node
CMD ["node", "apps/slack-requirements/dist/main.js"]
