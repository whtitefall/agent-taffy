"""Chinese-only HTTP adapter for MelodyYuuka/Taffy-Bert 2.3 / G_11100.

Runs independently of the original Taffy service. Chinese preprocessing and BERT
features come from the downloaded upstream code; its eager multilingual package
initializers are deliberately bypassed. This server never downloads resources.
"""

import argparse
import ast
import asyncio
from contextlib import asynccontextmanager
import importlib
import importlib.machinery
import importlib.util
from io import BytesIO
import ipaddress
import json
import logging
import os
from pathlib import Path
import re
import sys
from types import ModuleType, SimpleNamespace
from typing import Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from pydantic import Field, field_validator


LOGGER = logging.getLogger("taffy.v23")
DEFAULT_MODEL_DIR = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local")) / "agent-taffy" / "tts-v23" / "model"

# Reuse the current HTTP request validation and strict checkpoint verification.
# Importing the module constructs an unused app but does not load its engine.
_common_spec = importlib.util.spec_from_file_location(
    "_taffy_v23_http_common", Path(__file__).with_name("taffy-local-server.py")
)
_common = importlib.util.module_from_spec(_common_spec)
sys.modules[_common_spec.name] = _common
_common_spec.loader.exec_module(_common)


class TtsRequest(_common.TtsRequest):
    speaker: str = "永雏塔菲"
    language: Literal["ZH"] = "ZH"
    sdp_ratio: float = Field(default=0.5, ge=0, le=1, allow_inf_nan=False)
    noise_scale: float = Field(default=0.6, ge=0.1, le=2, allow_inf_nan=False)
    noise_scale_w: float = Field(default=0.9, ge=0.1, le=2, allow_inf_nan=False)
    style_text: str | None = Field(default=None, max_length=500)
    style_weight: float = Field(default=0.7, ge=0, le=1, allow_inf_nan=False)

    @field_validator("style_text")
    @classmethod
    def optional_style(cls, value: str | None) -> str | None:
        return value.strip() or None if value is not None else None


def chinese_package(model_dir: Path, device: str):
    """Expose the upstream symbols without executing text/__init__.py.

    The upstream initializer automatically downloads three BERT models, and its
    cleaner eagerly imports Japanese/English dependencies even for Chinese.
    """
    package = ModuleType("text")
    package.__package__ = "text"
    package.__path__ = [str(model_dir / "text")]
    package.__spec__ = importlib.machinery.ModuleSpec("text", loader=None, is_package=True)
    package.__spec__.submodule_search_locations = package.__path__
    sys.modules["text"] = package
    symbols_module = importlib.import_module("text.symbols")
    for name, value in vars(symbols_module).items():
        if not name.startswith("_"):
            setattr(package, name, value)
    symbol_to_id = {symbol: index for index, symbol in enumerate(symbols_module.symbols)}

    def cleaned_text_to_sequence(phones, tones, language):
        return (
            [symbol_to_id[phone] for phone in phones],
            [tone + symbols_module.language_tone_start_map[language] for tone in tones],
            [symbols_module.language_id_map[language]] * len(phones),
        )

    package.cleaned_text_to_sequence = cleaned_text_to_sequence
    # Only Chinese BERT's default-device field is needed by this inference path.
    config_module = ModuleType("config")
    config_module.config = SimpleNamespace(bert_gen_config=SimpleNamespace(device=device))
    sys.modules["config"] = config_module
    chinese = importlib.import_module("text.chinese")
    return symbols_module, chinese, cleaned_text_to_sequence


def unused_vector_quantizer(model_dir: Path) -> None:
    """Bypass the fixed upstream file's unused optional import, with a guard."""
    syntax = ast.parse((model_dir / "models.py").read_text(encoding="utf-8"))
    imports = [node for node in ast.walk(syntax) if isinstance(node, ast.ImportFrom)
               and node.module == "vector_quantize_pytorch"]
    referenced = any(isinstance(node, ast.Name) and node.id == "VectorQuantize"
                     and isinstance(node.ctx, ast.Load) for node in ast.walk(syntax))
    if (len(imports) != 1 or len(imports[0].names) != 1
            or imports[0].names[0].name != "VectorQuantize"
            or imports[0].names[0].asname is not None or referenced):
        raise RuntimeError("Upstream VectorQuantize import changed or is now used; review this model version before loading")

    class UnusedVectorQuantize:
        def __new__(cls, *_args, **_kwargs):
            raise RuntimeError("VectorQuantize was unexpectedly instantiated by the inference model")

    optional = ModuleType("vector_quantize_pytorch")
    optional.VectorQuantize = UnusedVectorQuantize
    sys.modules["vector_quantize_pytorch"] = optional


class TaffyV23Engine(_common.TaffyEngine):
    def asset(self, *names: str) -> Path:
        for name in names:
            candidate = self.model_dir / name
            if candidate.is_file():
                return candidate
        raise FileNotFoundError(f"Missing model asset: {names[0]} under {self.model_dir}")

    def load(self) -> None:
        try:
            if self.device_name == "cpu":
                os.environ["CUDA_VISIBLE_DEVICES"] = ""
            if not self.model_dir.is_dir():
                raise FileNotFoundError(f"Model directory not found: {self.model_dir}")
            os.environ["HF_HUB_OFFLINE"] = "1"
            os.environ["TRANSFORMERS_OFFLINE"] = "1"
            os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
            os.chdir(self.model_dir)
            sys.path.insert(0, str(self.model_dir))
            import torch

            self.torch = torch
            requested = self.device_name
            if requested == "auto":
                requested = "cuda:0" if torch.cuda.is_available() else "cpu"
            self.device = torch.device(requested)
            if self.device.type == "cuda" and not torch.cuda.is_available():
                raise RuntimeError("CUDA is unavailable; install CUDA-enabled PyTorch or use --device cpu")
            if self.device.type == "cuda" and self.device.index is None:
                self.device = torch.device("cuda:0")
            self.device_name = str(self.device)
            if self.device.type == "cpu":
                torch.set_num_threads(max(1, min(8, os.cpu_count() or 1)))
            symbols, chinese, self.to_sequence = chinese_package(self.model_dir, self.device_name)
            unused_vector_quantizer(self.model_dir)
            import commons
            from models import SynthesizerTrn

            self.commons = commons
            self.chinese = chinese
            config_path = self.asset("Data/Taffy/config.json", "configs/config.json", "config.json")
            checkpoint_path = self.asset("Data/Taffy/models/G_11100.pth", "models/G_11100.pth", "G_11100.pth")
            config = json.loads(config_path.read_text(encoding="utf-8"))
            if str(config.get("version", "2.3")) != "2.3":
                raise RuntimeError("The selected configuration is not a Bert-VITS2 2.3 model")
            self.data = config["data"]
            self.sample_rate = int(self.data["sampling_rate"])
            self.speakers = list(self.data["spk2id"])
            self.model = SynthesizerTrn(
                len(symbols.symbols), self.data["filter_length"] // 2 + 1,
                config["train"]["segment_size"] // self.data["hop_length"],
                n_speakers=self.data["n_speakers"], **config["model"],
            )
            _common.load_generator_checkpoint(torch, self.model, checkpoint_path)
            self.model.to(self.device).eval()
            # Chinese BERT is loaded once, with no foreign-language tokenizer imports.
            self.chinese_bert = importlib.import_module("text.chinese_bert")
            from transformers import AutoModelForMaskedLM

            self.chinese_bert.models[self.device_name] = AutoModelForMaskedLM.from_pretrained(
                self.model_dir / "bert" / "chinese-roberta-wwm-ext-large", local_files_only=True,
            ).to(self.device).eval()
            self.state = "ready"
            LOGGER.info("Taffy 2.3 ready: device=%s sample_rate=%s speakers=%s", self.device_name, self.sample_rate, self.speakers)
        except Exception as error:
            self.error = f"{type(error).__name__}: {error}"
            self.state = "error"
            LOGGER.exception("Unable to load Taffy 2.3")

    def text_features(self, request: TtsRequest):
        try:
            normalized = self.chinese.text_normalize(request.text)
            if len(normalized) > 500:
                raise ValueError("Normalized text exceeds the 500-character limit")
            if not re.search(r"[\u4e00-\u9fff]", normalized):
                raise ValueError("Taffy 2.3 requires Chinese spoken text")
            phones, tones, word2ph = self.chinese.g2p(normalized)
        except (ValueError, AssertionError) as error:
            raise HTTPException(422, f"Chinese text normalization failed: {error}") from error
        phones, tones, languages = self.to_sequence(phones, tones, "ZH")
        if self.data["add_blank"]:
            phones = self.commons.intersperse(phones, 0)
            tones = self.commons.intersperse(tones, 0)
            languages = self.commons.intersperse(languages, 0)
            word2ph = [count * 2 for count in word2ph]
            word2ph[0] += 1
        bert = self.chinese_bert.get_bert_feature(
            normalized, word2ph, self.device_name, request.style_text, request.style_weight,
        )
        if bert.shape[-1] != len(phones):
            raise RuntimeError("BERT features do not match the phoneme sequence")
        # Exactly as the upstream 2.3 get_text: inactive language channels are
        # random 1024-dimensional tensors, rather than 2.0's zero tensors.
        ja_bert = self.torch.randn(1024, len(phones))
        en_bert = self.torch.randn(1024, len(phones))
        return bert, ja_bert, en_bert, phones, tones, languages

    def synthesize(self, request: TtsRequest) -> bytes:
        if self.state != "ready":
            raise HTTPException(503, self.error or "Taffy 2.3 is still loading")
        speaker = "永雏塔菲" if request.speaker == "taffy" else request.speaker
        if speaker not in self.speakers:
            raise HTTPException(422, f"Unknown speaker: {request.speaker}; available: {self.speakers}")
        with self.lock, self.torch.inference_mode():
            bert, ja_bert, en_bert, phones, tones, languages = self.text_features(request)
            torch = self.torch
            audio = self.model.infer(
                torch.LongTensor(phones).to(self.device).unsqueeze(0),
                torch.LongTensor([len(phones)]).to(self.device),
                torch.LongTensor([self.data["spk2id"][speaker]]).to(self.device),
                torch.LongTensor(tones).to(self.device).unsqueeze(0),
                torch.LongTensor(languages).to(self.device).unsqueeze(0),
                bert.to(self.device).unsqueeze(0),
                ja_bert.to(self.device).unsqueeze(0),
                en_bert.to(self.device).unsqueeze(0),
                sdp_ratio=request.sdp_ratio, noise_scale=request.noise_scale,
                noise_scale_w=request.noise_scale_w, length_scale=request.length_scale,
            )[0][0, 0].cpu().float().numpy()
            import numpy as np
            from scipy.io import wavfile

            if not audio.size or not np.isfinite(audio).all():
                raise RuntimeError("Taffy 2.3 returned invalid audio")
            pcm = np.rint(np.clip(audio, -1, 1) * 32767).astype(np.int16)
            with BytesIO() as output:
                wavfile.write(output, self.sample_rate, pcm)
                return output.getvalue()


def create_app(model_dir: Path = DEFAULT_MODEL_DIR, device: str = "auto") -> FastAPI:
    engine = TaffyV23Engine(model_dir, device)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        loading = asyncio.create_task(asyncio.to_thread(engine.load))
        yield
        await loading

    application = FastAPI(title="Taffy 2.3 local speech", version="2.3", lifespan=lifespan)
    application.state.engine = engine

    @application.exception_handler(RequestValidationError)
    async def invalid_request(_request: Request, error: RequestValidationError):
        return JSONResponse(status_code=422, content={"detail": [
            {"loc": list(item["loc"]), "msg": item["msg"], "type": item["type"]}
            for item in error.errors()
        ]})

    @application.get("/health")
    def health():
        return JSONResponse(status_code=200 if engine.state == "ready" else 503, content={
            "service": "agent-taffy-tts", "ready": engine.state == "ready", "state": engine.state,
            "device": engine.device_name, "sample_rate": engine.sample_rate,
            "model_dir": str(engine.model_dir),
            "speakers": engine.speakers, "error": engine.error,
            "model_version": "2.3", "checkpoint": "G_11100.pth", "languages": ["ZH"],
        })

    @application.post("/tts")
    def tts(request: TtsRequest):
        try:
            return Response(engine.synthesize(request), media_type="audio/wav", headers={"Cache-Control": "no-store"})
        except HTTPException:
            raise
        except Exception as error:
            LOGGER.exception("Taffy 2.3 synthesis failed")
            raise HTTPException(500, "Taffy 2.3 synthesis failed; check the local service log") from error

    return application


app = create_app()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-dir", type=Path, default=DEFAULT_MODEL_DIR)
    parser.add_argument("--device", default="auto", help="auto, cuda, cuda:0, or cpu")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=9881)
    args = parser.parse_args()
    if args.host != "localhost":
        try:
            loopback = ipaddress.ip_address(args.host).is_loopback
        except ValueError:
            loopback = False
        if not loopback:
            parser.error("--host must be a loopback address")
    if not 1 <= args.port <= 65535:
        parser.error("--port must be between 1 and 65535")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    import uvicorn

    uvicorn.run(create_app(args.model_dir, args.device), host=args.host, port=args.port)


if __name__ == "__main__":
    main()
