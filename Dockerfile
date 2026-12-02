# Stage 1: build TypeScript
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Stage 2: minimal production runtime
FROM node:22-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    DEPUTY_TOKEN_PATH=/data/tokens.json \
    DEPUTY_CALLBACK_HOST=0.0.0.0 \
    MCP_TRANSPORT=http \
    MCP_HTTP_HOST=0.0.0.0 \
    MCP_HTTP_PORT=3000

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist

RUN mkdir -p /data && chown -R node:node /data /app

USER node

VOLUME ["/data"]
EXPOSE 3000 8788

ENTRYPOINT ["node", "dist/cli.js"]
CMD ["serve"]
