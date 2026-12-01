FROM node:22-alpine

WORKDIR /app

# No npm dependencies to install — copy the app as-is.
COPY . .

# Hugging Face Docker Spaces run the container as UID 1000.
RUN addgroup -g 1000 app && adduser -u 1000 -G app -D app && chown -R app:app /app
USER app

ENV NODE_ENV=production
ENV PORT=7860

EXPOSE 7860

CMD ["node", "scripts/run-all.mjs"]
