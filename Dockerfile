# StreamPay demo container — serves the Next.js web UI (Streams page included).
FROM node:22-alpine AS deps
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.8.1 --activate
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY packages/aevum/package.json packages/aevum/
COPY web/package.json web/
COPY examples/package.json examples/
RUN pnpm install --frozen-lockfile --filter web...

FROM deps AS build
COPY . .
# Point the UI at the deployed StreamPay on Aevum testnet at build time.
ARG NEXT_PUBLIC_STREAMPAY_AEVUM
ARG NEXT_PUBLIC_NETWORKS=aevum
ENV NEXT_PUBLIC_STREAMPAY_AEVUM=$NEXT_PUBLIC_STREAMPAY_AEVUM \
    NEXT_PUBLIC_NETWORKS=$NEXT_PUBLIC_NETWORKS
RUN pnpm --filter web build

FROM node:22-alpine AS run
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/web/.next ./.next
COPY --from=build /app/web/public ./public
COPY --from=build /app/web/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
EXPOSE 3000
CMD ["node", "node_modules/next/dist/bin/next", "start", "-p", "3000"]
