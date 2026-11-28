# Contexto de build: raíz del repositorio. Los medios viven en frontend/public/media
# (media-hd es un enlace a media dentro del propio frontend).
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json frontend/
RUN cd frontend && npm ci --ignore-scripts
COPY frontend frontend
ARG NEXT_PUBLIC_API_URL=http://localhost:8080/api/v1
ARG NEXT_PUBLIC_SITE_URL=http://localhost:3000
ARG NEXT_PUBLIC_FILES_URL=http://localhost:8080/files
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL NEXT_PUBLIC_SITE_URL=$NEXT_PUBLIC_SITE_URL NEXT_PUBLIC_FILES_URL=$NEXT_PUBLIC_FILES_URL NEXT_TELEMETRY_DISABLED=1
RUN cd frontend && npm run postinstall && npm run build

FROM node:22-bookworm-slim
WORKDIR /app
# next start vuelve a evaluar next.config.ts: sin NEXT_PUBLIC_FILES_URL, images.remotePatterns solo
# permitiría localhost y el optimizador rechazaría los pósters de /files (400 "url" parameter is not allowed).
ARG NEXT_PUBLIC_API_URL=http://localhost:8080/api/v1
ARG NEXT_PUBLIC_SITE_URL=http://localhost:3000
ARG NEXT_PUBLIC_FILES_URL=http://localhost:8080/files
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL NEXT_PUBLIC_SITE_URL=$NEXT_PUBLIC_SITE_URL NEXT_PUBLIC_FILES_URL=$NEXT_PUBLIC_FILES_URL
COPY --from=build /app /app
USER node
WORKDIR /app/frontend
EXPOSE 3000
CMD ["npx", "next", "start", "-H", "0.0.0.0", "-p", "3000"]
