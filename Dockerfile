FROM node:22-alpine

WORKDIR /app

# No npm dependencies to install — copy the app as-is.
COPY . .

ENV NODE_ENV=production
ENV PORT=8080

EXPOSE 8080

CMD ["node", "scripts/run-all.mjs"]
