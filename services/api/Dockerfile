FROM node:22-alpine AS build
WORKDIR /app
COPY package.json tsconfig.base.json ./
COPY services/api/package.json services/api/tsconfig.json ./services/api/
RUN npm install --workspace @jpsigma/api
COPY services/api/src ./services/api/src
RUN npm run build --workspace @jpsigma/api
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/services/api/package.json ./services/api/package.json
COPY --from=build /app/services/api/dist ./services/api/dist
EXPOSE 8080
CMD ["node","services/api/dist/index.js"]
