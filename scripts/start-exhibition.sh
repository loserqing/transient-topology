#!/bin/bash
set -euo pipefail

ART_PROJECT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
ART_BUILD=1
ART_CHECK_ONLY=0
ART_CHECK_OLLAMA=1
usage() {
  cat <<'HELP'
用法：bash scripts/start-exhibition.sh [--no-build] [--check] [--skip-ollama-check]
  默认：检查资源与模型，构建，启动带故障恢复的服务并防止休眠。
  --no-build           使用已有 dist；不重新构建。
  --check              只检查依赖/资源及 Ollama 标签，不构建、不启动服务。
  --skip-ollama-check  跳过 Ollama 联机检查，适合离线排练；不代表模型可用。
环境：PORT=18130 HOST=127.0.0.1 ART_DATA_DIR=<项目>/data
      OLLAMA_URL=http://127.0.0.1:11434 ART_REHEARSAL=1（仅离线排练）
此脚本不打开浏览器、不获取摄像头、不下载或调用模型。
HELP
}
for ART_ARG in "$@"; do
  case "$ART_ARG" in
    --no-build) ART_BUILD=0 ;;
    --check) ART_CHECK_ONLY=1 ;;
    --skip-ollama-check) ART_CHECK_OLLAMA=0 ;;
    -h|--help) usage; exit 0 ;;
    *) printf '未知参数：%s\n' "$ART_ARG" >&2; usage; exit 2 ;;
  esac
done
cd "$ART_PROJECT_DIR"
ART_NODE="$(command -v node || true)"
if [[ -z "$ART_NODE" ]] || ! command -v npm >/dev/null; then
  printf '请先安装 Node.js 与 npm，并让当前终端能找到它们。\n' >&2; exit 1
fi
"$ART_NODE" --input-type=module -e '
const [major,minor]=process.versions.node.split(".").map(Number);
if(!((major===20&&minor>=19)||(major===22&&minor>=12)||major>22)){
  console.error("当前 Vite 需要 Node 20.19+ 或 22.12+；展机建议使用已验证的 Node 22 LTS。");process.exit(1);
}'
if [[ ! -d node_modules/vite ]]; then
  printf '缺少项目依赖。请在展前安装环境时于项目目录运行 npm ci。\n' >&2; exit 1
fi
export PORT="${PORT:-18130}" HOST="${HOST:-127.0.0.1}"
export ART_DATA_DIR="${ART_DATA_DIR:-$ART_PROJECT_DIR/data}"
export OLLAMA_URL="${OLLAMA_URL:-http://127.0.0.1:11434}"
if [[ ! "$PORT" =~ ^[0-9]+$ ]] || (( PORT < 1 || PORT > 65535 )); then
  printf 'PORT 必须为 1–65535。\n' >&2; exit 2
fi
if [[ "$HOST" != '127.0.0.1' && "$HOST" != 'localhost' ]]; then
  printf '此展览启动器只绑定本机：HOST 使用 127.0.0.1 或 localhost。\n' >&2; exit 2
fi
for ART_RESOURCE in \
  public/assets/mediapipe-tasks/vision_bundle.mjs \
  public/assets/mediapipe-tasks/wasm/vision_wasm_internal.wasm \
  public/assets/mediapipe-tasks/models/face_landmarker.task \
  public/assets/mediapipe-tasks/models/pose_landmarker_lite.task \
  public/models/depth-small-fp16.onnx \
  public/mirror-runtime/ort/ort.webgpu.min.mjs \
  public/mirror-runtime/ort/ort-wasm-simd-threaded.jsep.mjs \
  public/mirror-runtime/ort/ort-wasm-simd-threaded.jsep.wasm; do
  if [[ ! -s "$ART_RESOURCE" ]]; then
    printf '缺少本地资源：%s。请复制完整项目资源，不会自动下载。\n' "$ART_RESOURCE" >&2; exit 1
  fi
done
if (( ART_CHECK_OLLAMA )); then
  "$ART_NODE" --input-type=module <<'JS'
import {DEFAULT_CONFIG} from './shared/roles.js';
try {
  const response=await fetch(process.env.OLLAMA_URL.replace(/\/$/,'')+'/api/tags',{signal:AbortSignal.timeout(5000)});
  if(!response.ok)throw Error(`HTTP ${response.status}`);
  const names=(await response.json()).models?.map(model=>model.name)||[];
  console.log(`Ollama 已安装：${names.join('、')||'无模型'}`);
  if(!names.length)throw Error('没有已安装模型；请先在展前迁移已有模型，或使用 --skip-ollama-check 进行排练。');
  const config=DEFAULT_CONFIG;
  const missing=[...new Set([config.chatModel,config.codeModel])].filter(name=>!names.includes(name));
  if(missing.length)throw Error(`展览所需的本地模型未安装：${missing.join('、')}。请在展前准备这些模型；本脚本不会下载。`);
} catch(error) {
  console.error(`Ollama 检查未通过：${error.message}\n请启动已有 Ollama 应用/服务；脚本不会启动推理或下载模型。`);
  process.exit(1);
}
JS
fi
printf '数据目录：%s\n' "$ART_DATA_DIR"
if (( ART_CHECK_ONLY )); then printf '检查完成；未构建、未启动服务。\n'; exit 0; fi
if (( ART_BUILD )); then npm run build; fi
for ART_PAGE in admin a b c; do
  if [[ ! -s "dist/$ART_PAGE.html" ]]; then
    printf '缺少 dist/%s.html，请先 npm run build。\n' "$ART_PAGE" >&2; exit 1
  fi
done
if [[ ! -x /usr/bin/caffeinate ]]; then
  printf '此启动器面向 macOS，未找到 caffeinate。\n' >&2; exit 1
fi
printf '总控：http://127.0.0.1:%s/admin.html\n按 Ctrl-C 正常停止并保存；浏览器窗口请另用 open-exhibition.sh 打开。\n' "$PORT"
"$ART_NODE" scripts/supervise-exhibition.mjs &
ART_SERVER_PID=$!
/usr/bin/caffeinate -dims -w "$ART_SERVER_PID" &
ART_AWAKE_PID=$!
cleanup() {
  trap - EXIT INT TERM
  kill -TERM "$ART_SERVER_PID" 2>/dev/null || true
  wait "$ART_SERVER_PID" 2>/dev/null || true
  kill "$ART_AWAKE_PID" 2>/dev/null || true
  wait "$ART_AWAKE_PID" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
wait "$ART_SERVER_PID"
