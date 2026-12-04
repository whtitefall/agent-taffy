"""Download and verify only the pinned Taffy inference files."""
import argparse
import hashlib
import json
from pathlib import Path
from huggingface_hub import snapshot_download

REPO = "songdaooi/Taffy-Bert-VITS2"
REVISION = "8d3a82bc3a94242cf91cee4f32902f13357653e9"
FILES = [
    "LICENSE", "app.py", "attentions.py", "commons.py", "models.py", "modules.py",
    "transforms.py", "utils.py", "monotonic_align/__init__.py", "monotonic_align/core.py",
    "text/__init__.py", "text/cleaner.py", "text/chinese.py", "text/chinese_bert.py",
    "text/english_bert_mock.py", "text/tone_sandhi.py", "text/symbols.py", "text/opencpop-strict.txt",
    "configs/config.json", "logs/Taffy/config.json", "logs/Taffy/G_15800.pth",
    "bert/chinese-roberta-wwm-ext-large/pytorch_model.bin",
    "bert/chinese-roberta-wwm-ext-large/config.json",
    "bert/chinese-roberta-wwm-ext-large/added_tokens.json",
    "bert/chinese-roberta-wwm-ext-large/special_tokens_map.json",
    "bert/chinese-roberta-wwm-ext-large/tokenizer.json",
    "bert/chinese-roberta-wwm-ext-large/tokenizer_config.json",
    "bert/chinese-roberta-wwm-ext-large/vocab.txt",
]
CHECKSUMS = {
    "logs/Taffy/G_15800.pth": "de9643c67cb99a208471b54c8557b5bc8a43e8d7ae73aca39e0b0fa9e3fba6a8",
    "bert/chinese-roberta-wwm-ext-large/pytorch_model.bin": "4ac62d49144d770c5ca9a5d1d3039c4995665a080febe63198189857c6bd11cd",
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-dir", type=Path, required=True)
    args = parser.parse_args()
    snapshot_download(REPO, repo_type="space", revision=REVISION, local_dir=args.model_dir,
                      allow_patterns=FILES, max_workers=3, token=False)
    for name in FILES:
        if not (args.model_dir / name).is_file():
            raise RuntimeError(f"Missing model file: {name}")
    for name, expected in CHECKSUMS.items():
        with (args.model_dir / name).open("rb") as source:
            actual = hashlib.file_digest(source, "sha256").hexdigest()
        if actual != expected:
            raise RuntimeError(f"SHA256 mismatch: {name}")
        print(f"Verified {name}", flush=True)
    (args.model_dir / "deployment.json").write_text(json.dumps({
        "repo": REPO, "revision": REVISION, "sha256": CHECKSUMS,
    }, indent=2), encoding="utf-8")
    print(f"Model ready: {args.model_dir}", flush=True)


if __name__ == "__main__":
    main()
