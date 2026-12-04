# 多阶段构建：build 阶段装依赖并构建，运行阶段只保留 dist/（服务端是不依赖 node_modules 的单文件）。
#   docker build --build-arg APP_COMMIT=$(git rev-parse HEAD) -t agent-briefing .
# 拉不到 Docker Hub 时，用 --build-arg NODE_IMAGE=<镜像代理>/library/node:26-slim 换基础镜像。
ARG NODE_IMAGE=node:26-slim

FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# 运行阶段和 deploy/Dockerfile.prebuilt 保持一致
FROM ${NODE_IMAGE}
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 DATA_DIR=/data
COPY --from=build /app/dist ./dist
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ARG APP_COMMIT=dev
ENV APP_COMMIT=${APP_COMMIT}
LABEL org.opencontainers.image.revision=${APP_COMMIT}
CMD ["node", "dist/server/main.js"]
