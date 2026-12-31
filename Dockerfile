# syntax=docker/dockerfile:1

# Build stage: the app is an SPA (react-router ssr: false), so only
# build/client is needed at runtime — no Node server, no node_modules.
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# Runtime stage: serve the static SPA with nginx. Cloud Run injects
# PORT; docker/nginx.conf.template is rendered by the nginx entrypoint
# (envsubst) into /etc/nginx/conf.d/next-pass.conf.
FROM nginx:alpine
ENV PORT=8080
COPY --from=build /app/build/client /usr/share/nginx/html
COPY docker/nginx.conf.template /etc/nginx/templates/next-pass.conf.template
RUN rm /etc/nginx/conf.d/default.conf
EXPOSE 8080
CMD ["nginx", "-g", "daemon off;"]
