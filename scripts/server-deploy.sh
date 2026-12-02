#!/bin/bash
# Runs on the server after sources are copied to /opt/upscale.
set -e
cd /opt/upscale

echo "== backend"
cd backend
npx prisma generate --schema src/prisma/schema.prisma >/dev/null
npx prisma db push --schema src/prisma/schema.prisma --skip-generate | tail -1
npm run build >/dev/null
pm2 restart upscale-api >/dev/null
cd ..

echo "== frontend"
cd frontend
npm install --no-audit --no-fund onnxruntime-web mp4-muxer >/dev/null 2>&1
mkdir -p public/ort public/models
cp node_modules/onnxruntime-web/dist/ort.webgpu.min.js public/ort/
cp node_modules/onnxruntime-web/dist/*.wasm node_modules/onnxruntime-web/dist/*.mjs public/ort/
cp /opt/upscale/models/realesr-general-x4v3.onnx public/models/
npm run build 2>&1 | grep -E "error|Error|Failed|✓ Compiled|Type error" || true
pm2 restart upscale-web >/dev/null
cd ..

echo "== worker"
cp ai-engine/cpu_worker.py cpu_worker.py
pm2 delete upscale-worker >/dev/null 2>&1 || true
MAX_DURATION_SEC=60 pm2 start /opt/upscale/venv/bin/python --name upscale-worker -- /opt/upscale/cpu_worker.py >/dev/null
pm2 save >/dev/null
sleep 5
pm2 jlist | python3 -c 'import sys,json; [print(p["name"], p["pm2_env"]["status"]) for p in json.load(sys.stdin)]'
