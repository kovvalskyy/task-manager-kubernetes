FROM node:24-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src

ARG APP_VERSION=2.0.0
ARG APP_VARIANT=local
ENV APP_VERSION=${APP_VERSION} APP_VARIANT=${APP_VARIANT}
LABEL org.opencontainers.image.version="${APP_VERSION}"

EXPOSE 8080
CMD ["npm", "start"]
