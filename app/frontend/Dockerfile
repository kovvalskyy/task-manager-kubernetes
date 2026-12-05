FROM nginx:alpine

ARG APP_VERSION=2.0.0
LABEL org.opencontainers.image.version="${APP_VERSION}"

COPY src /usr/share/nginx/html

EXPOSE 80
