# Build from repository root: docker build -f backend/Dockerfile -t vigilpay/backend:latest .
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY shared/package.json ./shared/package.json
COPY backend/package.json ./backend/package.json
COPY frontend/package.json ./frontend/package.json

RUN npm ci --workspace=shared --workspace=backend --include-workspace-root \
 && npm install --no-save @typescript/typescript-linux-x64@7.0.2 \
 && (npm install-scripts approve esbuild lightningcss 2>/dev/null || true)

COPY shared ./shared
COPY backend ./backend

RUN npm -w shared run build && npm -w backend run build

FROM node:22-alpine AS prod-deps
WORKDIR /app

COPY package.json package-lock.json ./
COPY shared/package.json ./shared/package.json
COPY backend/package.json ./backend/package.json
COPY frontend/package.json ./frontend/package.json

RUN npm ci --omit=dev --workspace=shared --workspace=backend --include-workspace-root \
 && mkdir -p /app/shared/node_modules /app/backend/node_modules

FROM node:22-alpine AS runtime
WORKDIR /app/backend

ENV NODE_ENV=production

COPY --from=prod-deps --chown=node:node /app/package.json /app/package.json
COPY --from=prod-deps --chown=node:node /app/node_modules /app/node_modules
COPY --from=prod-deps --chown=node:node /app/shared/package.json /app/shared/package.json
COPY --from=prod-deps --chown=node:node /app/shared/node_modules /app/shared/node_modules
COPY --from=prod-deps --chown=node:node /app/backend/package.json /app/backend/package.json
COPY --from=prod-deps --chown=node:node /app/backend/node_modules /app/backend/node_modules
COPY --from=builder --chown=node:node /app/shared/dist /app/shared/dist
COPY --from=builder --chown=node:node /app/backend/dist /app/backend/dist

USER node
EXPOSE 8080
CMD ["node", "dist/index.js"]

