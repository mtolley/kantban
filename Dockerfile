# kantban: the server and the built web app. Bring your own Postgres (DATABASE_URL).
FROM node:22-slim AS build
WORKDIR /src
RUN npm install -g pnpm@8.15.5
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json LICENSE ./
COPY packages packages
COPY apps apps
RUN pnpm install --frozen-lockfile && pnpm dist

FROM node:22-slim
ENV NODE_ENV=production PORT=8080
WORKDIR /opt/kantban
COPY --from=build /src/dist/kantban ./
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "server.mjs"]
