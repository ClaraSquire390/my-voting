FROM python:3.12-slim
WORKDIR /app
COPY server.py index.html app.js style.css ./
ENV PORT=8000 DATA_DIR=/data
EXPOSE 8000
CMD ["python", "server.py"]
