# Landing Here Vũng Tàu + CRM chủ nhà + MCP. Không có dependency npm.
FROM node:22-alpine
WORKDIR /app
COPY server.js seed.json site.html crm.html widget.html tool-outcomes.json ./
COPY img ./img
ENV PORT=3314 DB_FILE=/data/db.json
EXPOSE 3314
CMD ["node", "server.js"]
