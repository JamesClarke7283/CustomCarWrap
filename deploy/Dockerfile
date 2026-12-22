FROM python:3.14-slim
RUN pip install --no-cache-dir quart==0.23.1 hypercorn==0.18.0 httpx==0.29.0 pillow==13.0.0 numpy==2.5.5 trimesh==5.2.6 python-dotenv==1.2.4
ADD https://github.com/JamesClarke7283/CustomCarWrap.git#main /app
WORKDIR /app
RUN useradd app && mkdir /data && chown app /data
USER app
ENV HOST=0.0.0.0 DATA_DIR=/data PYTHONUNBUFFERED=1
CMD ["python", "-m", "customcarwrap"]
