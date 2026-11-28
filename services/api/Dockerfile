FROM node:22-alpine AS build
WORKDIR /app/services/api
COPY services/api/package.json ./
RUN npm install
COPY tsconfig.base.json /app/tsconfig.base.json
COPY services/api/tsconfig.json ./tsconfig.json
COPY services/api/src ./src
RUN npm run build
RUN mkdir -p dist/db && cp src/db/schema.sql dist/db/schema.sql
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app/services/api
COPY --from=build /app/services/api/package.json ./package.json
COPY --from=build /app/services/api/node_modules ./node_modules
COPY --from=build /app/services/api/dist ./dist
EXPOSE 8080
CMD ["node","dist/index.js"]
