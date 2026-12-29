FROM node:26-slim AS dependencies
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# The pnpm version comes from the packageManager field, the one place that names it (NTOOL-009).
RUN npm install --global "$(node -p "require('./package.json').packageManager")" \
  && pnpm install --frozen-lockfile --prod

FROM node:26-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY scripts ./scripts
USER node
# `node` itself, in the exec form, so SIGTERM reaches it (NREL-011). The flags are those of `pnpm start`.
CMD ["node", "--disable-sigusr1", "--disable-proto=delete", "src/main.ts"]
