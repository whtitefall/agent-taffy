"""Loopback HTTP server for the original Taffy Bert-VITS2 checkpoint.

The separately installed model directory contains the upstream inference code,
checkpoint and Chinese BERT files. This module never downloads model files.
"""

from __future__ import annotations

import argparse
import asyncio
from contextlib import asynccontextmanager
from io import BytesIO
import ipaddress
import logging
import os
from pathlib import Path
import re
import sys
import threading
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field, field_validator


LOGGER = logging.getLogger("taffy.local")
DEFAULT_MODEL_DIR = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local")) / "agent-taffy" / "tts" / "model"


class TtsRequest(BaseModel):
    text: str = Field(min_length=1, max_length=500)
    speaker: str = "taffy"
    sdp_ratio: float = Field(default=0.2, ge=0, le=1, allow_inf_nan=False)
    noise_scale: float = Field(default=0.6, ge=0.1, le=1.5, allow_inf_nan=False)
    noise_scale_w: float = Field(default=0.8, ge=0.1, le=1.4, allow_inf_nan=False)
    length_scale: float = Field(default=1, ge=0.1, le=2, allow_inf_nan=False)

    @field_validator("text")
    @classmethod
    def nonempty_text(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("text must contain spoken text")
        return value


def load_generator_checkpoint(torch: Any, model: Any, checkpoint_path: Path) -> None:
    """Check every parameter; only known obsolete conditioning layers may differ."""
    checkpoint = torch.load(checkpoint_path, map_location="cpu", weights_only=True)
    saved = checkpoint.get("model") if isinstance(checkpoint, dict) else None
    if not isinstance(saved, dict):
        raise RuntimeError("Taffy checkpoint has no model state dictionary")
    expected = model.state_dict()
    missing = sorted(set(expected) - set(saved))
    mismatched = sorted(
        name for name in expected.keys() & saved.keys()
        if not torch.is_tensor(saved[name]) or saved[name].shape != expected[name].shape
    )
    legacy_prefixes = ["enc_p.encoder"] + [f"flow.flows.{i}.enc" for i in (0, 2, 4, 6)]
    legacy_suffixes = ("cond_layer.bias", "cond_layer.weight_g", "cond_layer.weight_v", "cond_pre.bias", "cond_pre.weight")
    legacy = {f"{prefix}.{suffix}" for prefix in legacy_prefixes for suffix in legacy_suffixes}
    extras = set(saved) - set(expected)
    unexpected = sorted(extras - legacy)
    if missing or mismatched or unexpected:
        raise RuntimeError(
            "Taffy checkpoint is incompatible: "
            f"missing={missing}, wrong_shape={mismatched}, unexpected={unexpected}"
        )
    if extras:
        LOGGER.info("Ignoring %d checkpoint-only legacy parameters: %s", len(extras), ", ".join(sorted(extras)))
    model.load_state_dict({name: saved[name] for name in expected}, strict=True)


class TaffyEngine:
    def __init__(self, model_dir: Path, device: str):
        self.model_dir = model_dir.expanduser().resolve()
        self.device_name = device
        self.state = "loading"
        self.error: str | None = None
        self.sample_rate: int | None = None
        self.speakers: list[str] = []
        self.lock = threading.Lock()

    def load(self) -> None:
        try:
            # Upstream BERT chooses its device during import. Apply CPU mode
            # before importing torch so it never allocates a CUDA model first.
            if self.device_name == "cpu":
                os.environ["CUDA_VISIBLE_DEVICES"] = ""
            # Upstream Chinese BERT uses a relative path to ./bert, so set the
            # process directory before importing its modules.
            if not self.model_dir.is_dir():
                raise FileNotFoundError(f"Model directory not found: {self.model_dir}")
            os.chdir(self.model_dir)
            sys.path.insert(0, str(self.model_dir))
            os.environ.setdefault("HF_HUB_OFFLINE", "1")
            os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
            import torch
            import commons
            import utils
            from models import SynthesizerTrn
            from text import cleaned_text_to_sequence, get_bert
            from text.cleaner import clean_text
            from text.symbols import symbols

            self.torch = torch
            requested_device = self.device_name
            if requested_device == "auto":
                requested_device = "cuda:0" if torch.cuda.is_available() else "cpu"
            self.device = torch.device(requested_device)
            if self.device.type == "cuda" and not torch.cuda.is_available():
                raise RuntimeError("CUDA is unavailable; install the CUDA-enabled PyTorch build")
            if self.device.type == "cuda" and self.device.index is None:
                self.device = torch.device("cuda:0")
            self.device_name = str(self.device)
            if self.device.type == "cpu":
                torch.set_num_threads(max(1, min(8, os.cpu_count() or 1)))
            LOGGER.info("Loading Taffy on %s from %s", self.device, self.model_dir)
            self.hps = utils.get_hparams_from_file(str(self.model_dir / "configs" / "config.json"))
            self.model = SynthesizerTrn(
                len(symbols),
                self.hps.data.filter_length // 2 + 1,
                self.hps.train.segment_size // self.hps.data.hop_length,
                n_speakers=self.hps.data.n_speakers,
                **self.hps.model,
            )
            load_generator_checkpoint(torch, self.model, self.model_dir / "logs" / "Taffy" / "G_15800.pth")
            self.model.to(self.device).eval()
            # Eagerly load BERT so health only becomes ready after both models.
            from text import chinese_bert
            chinese_bert.device = self.device
            chinese_bert.model.to(self.device).eval()
            self.commons = commons
            self.clean_text = clean_text
            self.cleaned_text_to_sequence = cleaned_text_to_sequence
            self.get_bert = get_bert
            self.sample_rate = int(self.hps.data.sampling_rate)
            self.speakers = list(self.hps.data.spk2id.keys())
            self.state = "ready"
            LOGGER.info("Taffy ready: device=%s sample_rate=%s speakers=%s", self.device, self.sample_rate, self.speakers)
        except Exception as error:
            self.error = str(error)
            self.state = "error"
            LOGGER.exception("Unable to load Taffy")

    def synthesize(self, request: TtsRequest) -> bytes:
        if self.state != "ready":
            raise HTTPException(503, self.error or "Taffy model is still loading")
        if request.speaker not in self.speakers:
            raise HTTPException(422, f"Unknown speaker: {request.speaker}")
        with self.lock, self.torch.inference_mode():
            norm_text, phones, tones, word2ph = self.clean_text(request.text, "ZH")
            if len(norm_text) > 500:
                raise HTTPException(422, "Normalized text exceeds the 500-character limit")
            if not re.search(r"[\u4e00-\u9fff]", norm_text):
                raise HTTPException(422, "Taffy requires Chinese spoken text")
            phones, tones, languages = self.cleaned_text_to_sequence(phones, tones, "ZH")
            if self.hps.data.add_blank:
                phones = self.commons.intersperse(phones, 0)
                tones = self.commons.intersperse(tones, 0)
                languages = self.commons.intersperse(languages, 0)
                word2ph = [count * 2 for count in word2ph]
                word2ph[0] += 1
            bert = self.get_bert(norm_text, word2ph, "ZH")
            if bert.shape[-1] != len(phones):
                raise RuntimeError("BERT features do not match the phoneme sequence")
            torch = self.torch
            audio = self.model.infer(
                torch.LongTensor(phones).to(self.device).unsqueeze(0),
                torch.LongTensor([len(phones)]).to(self.device),
                torch.LongTensor([self.hps.data.spk2id[request.speaker]]).to(self.device),
                torch.LongTensor(tones).to(self.device).unsqueeze(0),
                torch.LongTensor(languages).to(self.device).unsqueeze(0),
                bert.to(self.device).unsqueeze(0),
                sdp_ratio=request.sdp_ratio,
                noise_scale=request.noise_scale,
                noise_scale_w=request.noise_scale_w,
                length_scale=request.length_scale,
            )[0][0, 0].cpu().float().numpy()
            import numpy as np
            from scipy.io import wavfile
            if not audio.size or not np.isfinite(audio).all():
                raise RuntimeError("Taffy returned invalid audio")
            pcm = np.rint(np.clip(audio, -1, 1) * 32767).astype(np.int16)
            with BytesIO() as output:
                wavfile.write(output, self.sample_rate, pcm)
                return output.getvalue()


def create_app(model_dir: Path = DEFAULT_MODEL_DIR, device: str = "auto") -> FastAPI:
    engine = TaffyEngine(model_dir, device)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        task = asyncio.create_task(asyncio.to_thread(engine.load))
        yield
        await task

    application = FastAPI(title="Taffy local speech", version="0.1.0", lifespan=lifespan)
    application.state.engine = engine

    @application.exception_handler(RequestValidationError)
    async def invalid_request(_request: Request, error: RequestValidationError):
        # Pydantic's raw input/ctx can contain NaN/Infinity or ValueError objects,
        # which JSONResponse cannot serialize. Keep a stable JSON-only 422 body.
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
        })

    @application.post("/tts")
    def tts(request: TtsRequest):
        try:
            return Response(engine.synthesize(request), media_type="audio/wav")
        except HTTPException:
            raise
        except Exception as error:
            LOGGER.exception("Taffy synthesis failed")
            raise HTTPException(500, "Taffy synthesis failed; check the local service log") from error

    return application


app = create_app()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-dir", type=Path, default=DEFAULT_MODEL_DIR)
    parser.add_argument("--device", default="auto", help="auto, cuda, cuda:0, or cpu")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=9880)
    args = parser.parse_args()
    if args.host != "localhost":
        try:
            loopback = ipaddress.ip_address(args.host).is_loopback
        except ValueError:
            loopback = False
        if not loopback:
            parser.error("--host must be a loopback address")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    import uvicorn
    uvicorn.run(create_app(args.model_dir, args.device), host=args.host, port=args.port)


if __name__ == "__main__":
    main()
