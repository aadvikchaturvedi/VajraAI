# Build the SPA, then serve it from unprivileged nginx. /api is proxied to platform-api,
# so the browser sees one origin and platform-api needs no CORS entry for the console.
FROM node:22.16.0-alpine AS build
WORKDIR /app
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM nginxinc/nginx-unprivileged:1.27.3-alpine
COPY web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
