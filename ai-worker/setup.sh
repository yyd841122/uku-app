#!/usr/bin/env bash
set -euo pipefail

# UkuPlay V2.0 Local GPU AI Sidecar Installer (RTX 4060 Ti / CUDA 12.4)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VENV_DIR="$SCRIPT_DIR/.venv"

echo "==> Creating Python 3.12 virtualenv at $VENV_DIR"
python3 -m venv "$VENV_DIR"
# shellcheck disable=SC1091
source "$VENV_DIR/bin/activate"

pip install --upgrade pip wheel setuptools

echo "==> Installing PyTorch with CUDA 12.4 support (RTX 4060 Ti)"
pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu124

echo "==> Installing UkuPlay AI Sidecar dependencies (htdemucs, beat_this, basic-pitch, faster-whisper, FastAPI)"
pip install -r "$SCRIPT_DIR/requirements.txt"

echo ""
echo "✅ Setup complete! Start the local GPU AI sidecar with:"
echo "   source $VENV_DIR/bin/activate && uvicorn server:app --app-dir $SCRIPT_DIR --host 127.0.0.1 --port 8787"
