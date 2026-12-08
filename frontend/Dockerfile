# Build from repository root: docker build -f frontend/Dockerfile -t vigilpay/frontend:latest .
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
COPY shared/package.json ./shared/package.json
COPY backend/package.json ./backend/package.json
COPY frontend/package.json ./frontend/package.json

<<<<<<< Updated upstream
RUN npm ci --workspace=frontend --include-workspace-root
=======
RUN npm ci --workspace=frontend --include-workspace-root \
 && npm install --no-save @typescript/typescript-linux-x64@7.0.2 lightningcss-linux-x64-musl@1.32.0 @tailwindcss/oxide-linux-x64-musl@4.3.3 \
 && (npm install-scripts approve esbuild lightningcss @tailwindcss/oxide 2>/dev/null || true)
>>>>>>> Stashed changes

COPY frontend ./frontend

ARG NEXT_PUBLIC_MOCK_MODE=false
ARG NEXT_PUBLIC_API_URL=http://localhost:8080
ARG NEXT_PUBLIC_WS_URL=ws://localhost:8080/stream
ENV NEXT_PUBLIC_MOCK_MODE=$NEXT_PUBLIC_MOCK_MODE \
    NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL \
    NEXT_PUBLIC_WS_URL=$NEXT_PUBLIC_WS_URL \
    NEXT_TELEMETRY_DISABLED=1

RUN npm -w frontend run build && \
    mkdir -p /out && \
    if [ -f /app/frontend/.next/standalone/frontend/server.js ]; then \
      cp -r /app/frontend/.next/standalone/. /out/; \
      mkdir -p /out/frontend/.next /out/frontend/public; \
      cp -r /app/frontend/.next/static /out/frontend/.next/static; \
      cp -r /app/frontend/public/. /out/frontend/public/; \
    else \
      mkdir -p /out/frontend/.next /out/frontend/public; \
      cp -r /app/frontend/.next/standalone/. /out/frontend/; \
      cp -r /app/frontend/.next/static /out/frontend/.next/static; \
      cp -r /app/frontend/public/. /out/frontend/public/; \
    fi

FROM node:22-alpine AS runtime
WORKDIR /app/frontend

ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    NEXT_TELEMETRY_DISABLED=1

COPY --from=builder --chown=node:node /out /app

USER node
EXPOSE 3000
CMD ["node", "server.js"]

