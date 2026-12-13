# --- Frontend build + static serve ---
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginx:1.27-alpine AS runtime
# Template form: the nginx entrypoint runs envsubst on /etc/nginx/templates/*
# at startup, so ${VITE_API_URL} in nginx.conf is filled from container env.
COPY nginx.conf /etc/nginx/templates/default.conf.template
COPY --from=build /app/dist /usr/share/nginx/html
# Keeps earlier builds' /assets files (see nginx.conf).
COPY --chmod=755 docker/keep-old-assets.sh /docker-entrypoint.d/40-keep-old-assets.sh
RUN sed -i 's/\r$//' /docker-entrypoint.d/40-keep-old-assets.sh
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
