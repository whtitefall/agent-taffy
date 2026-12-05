"""Download the pinned Chinese inference files for MelodyYuuka/Taffy-Bert 2.3.

This only prepares files. It never imports the upstream text package, runs a
model, or downloads Japanese/English BERT, CLAP or WavLM weights.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
from uuid import uuid4

# Use ordinary anonymous HTTP transfers even if a future hub version adds Xet.
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
from huggingface_hub import snapshot_download


REPO = "MelodyYuuka/Taffy-Bert"
REVISION = "cca6805437829e9760ac8f05fe91fabc750808a3"
LOCAL_DATA = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local"))
DEFAULT_MODEL_DIR = LOCAL_DATA / "agent-taffy" / "tts-v23" / "model"
LEGACY_MODEL_DIR = LOCAL_DATA / "agent-taffy" / "tts" / "model"
BERT_DIR = "bert/chinese-roberta-wwm-ext-large"
BERT_WEIGHT = f"{BERT_DIR}/pytorch_model.bin"
GENERATOR_WEIGHT = "Data/Taffy/models/G_11100.pth"

# app.py, the original package initializer and cleaner are retained as source
# references and attribution. The Chinese adapter bypasses their eager imports.
FILES = [
    "LICENSE", "README.md", "app.py", "requirements.txt",
    "attentions.py", "commons.py", "models.py", "modules.py", "transforms.py", "utils.py",
    "monotonic_align/__init__.py", "monotonic_align/core.py",
    "text/__init__.py", "text/cleaner.py", "text/chinese.py", "text/chinese_bert.py",
    "text/tone_sandhi.py", "text/symbols.py", "text/opencpop-strict.txt",
    "Data/Taffy/config.json", GENERATOR_WEIGHT,
    f"{BERT_DIR}/README.md", f"{BERT_DIR}/config.json", f"{BERT_DIR}/added_tokens.json",
    f"{BERT_DIR}/special_tokens_map.json", f"{BERT_DIR}/tokenizer.json",
    f"{BERT_DIR}/tokenizer_config.json", f"{BERT_DIR}/vocab.txt", BERT_WEIGHT,
]
CHECKSUMS = {
    GENERATOR_WEIGHT: "39c4f4a231902fea06da77789a7949cbcdaaa26abbbb455c04760d2abf1eebea",
    BERT_WEIGHT: "4ac62d49144d770c5ca9a5d1d3039c4995665a080febe63198189857c6bd11cd",
}
WEIGHT_SIZES = {GENERATOR_WEIGHT: 728_379_830, BERT_WEIGHT: 1_306_484_351}


def checksum(path: Path) -> str:
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def valid_weight(path: Path, name: str) -> bool:
    return (
        path.is_file()
        and path.stat().st_size == WEIGHT_SIZES[name]
        and checksum(path) == CHECKSUMS[name]
    )


def reuse_bert(model_dir: Path, source_dir: Path) -> bool:
    """Copy only the verified weight, leaving every source file untouched."""
    destination = model_dir / BERT_WEIGHT
    if valid_weight(destination, BERT_WEIGHT):
        print("Verified existing Chinese BERT weight; no download needed", flush=True)
        return True
    source = source_dir / "pytorch_model.bin"
    if not source.is_file():
        print("Reusable Chinese BERT weight not found; downloading it instead", flush=True)
        return False
    if not valid_weight(source, BERT_WEIGHT):
        print("Reusable Chinese BERT weight failed verification; downloading it instead", flush=True)
        return False
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_name(f"{destination.name}.{uuid4().hex}.partial")
    try:
        # Copy instead of linking so later changes in either deployment cannot
        # alter the other deployment's model files.
        shutil.copy2(source, temporary)
        if not valid_weight(temporary, BERT_WEIGHT):
            raise RuntimeError("Copied Chinese BERT weight failed verification")
        os.replace(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)
    print(f"Reused verified Chinese BERT weight from {source}", flush=True)
    return True


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-dir", type=Path, default=DEFAULT_MODEL_DIR)
    parser.add_argument("--reuse-bert-dir", type=Path, default=LEGACY_MODEL_DIR / BERT_DIR,
                        help="Directory containing the reusable pytorch_model.bin; absent files are downloaded")
    args = parser.parse_args()
    model_dir = args.model_dir.expanduser().resolve()
    reuse_dir = args.reuse_bert_dir.expanduser().resolve()
    legacy_dir = LEGACY_MODEL_DIR.resolve()
    if model_dir == legacy_dir or legacy_dir in model_dir.parents:
        parser.error("The v2.3 model directory must be separate from the original Taffy deployment")
    if model_dir == reuse_dir or model_dir in reuse_dir.parents:
        parser.error("The reusable BERT source must be outside the v2.3 destination")
    model_dir.mkdir(parents=True, exist_ok=True)
    reused = reuse_bert(model_dir, reuse_dir)
    requested = [name for name in FILES if not (reused and name == BERT_WEIGHT)]
    snapshot_download(REPO, repo_type="space", revision=REVISION, local_dir=model_dir,
                      allow_patterns=requested, max_workers=3, token=False)
    for name in FILES:
        path = model_dir / name
        if not path.is_file() or path.stat().st_size == 0:
            raise RuntimeError(f"Missing or empty model file: {name}")
    for name in CHECKSUMS:
        if not valid_weight(model_dir / name, name):
            raise RuntimeError(f"Size or SHA256 mismatch: {name}")
        print(f"Verified {name}", flush=True)
    manifest = {
        "repo": REPO, "revision": REVISION, "version": "2.3", "language": "ZH",
        "sha256": CHECKSUMS, "files": FILES,
        "adapter": "scripts/taffy-v23-server.py", "bert_weight_reused": reused,
    }
    (model_dir / "deployment.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Taffy 2.3 Chinese model ready: {model_dir}", flush=True)


if __name__ == "__main__":
    main()
