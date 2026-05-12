FROM node:22-bookworm AS builder

WORKDIR /workspace

RUN npm install -g pnpm@latest

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./

COPY tsconfig.base.json ./

COPY lib/ ./lib/

COPY artifacts/uniops/package.json ./artifacts/uniops/

ENV npm_config_user_agent="pnpm/latest"

RUN pnpm config set fetch-retries 10 && \
    pnpm config set fetch-timeout 600000 && \
    pnpm install --frozen-lockfile --ignore-scripts

COPY artifacts/uniops/ ./artifacts/uniops/

WORKDIR /workspace/artifacts/uniops

ARG VITE_API_URL=/api/v1
ENV VITE_API_URL=$VITE_API_URL

RUN pnpm build:standalone

FROM nginx:1.27-alpine AS production

COPY --from=builder /workspace/artifacts/uniops/dist /usr/share/nginx/html

COPY artifacts/uniops/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://localhost/health || exit 1

CMD ["nginx", "-g", "daemon off;"]