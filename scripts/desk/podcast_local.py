"""Local podcast helpers for the research desk (STOCK-520). No network, no paid API.

    python podcast_local.py transcribe <audio-file> <model-dir>
        Transcribe with mlx-whisper from a local model directory.
        stdout: {"model": str, "segments": [{"start", "end", "text"}]}
    python podcast_local.py to-traditional
        stdin: JSON list of strings (Simplified or mixed Chinese)
        stdout: JSON list converted with OpenCC s2twp (Taiwan wording, keeps 台)

Run with the transcription venv's interpreter; Node spawns it with -I.
"""

import json
import os
import sys

# Steers Whisper towards Traditional characters and finance vocabulary.
INITIAL_PROMPT = "以下是台灣股市投資節目的繁體中文逐字稿，會提到台積電、聯發科、鴻海等上市櫃公司。"


def transcribe(audio, model_dir):
    import mlx_whisper

    result = mlx_whisper.transcribe(
        audio,
        path_or_hf_repo=model_dir,
        language="zh",
        initial_prompt=INITIAL_PROMPT,
        condition_on_previous_text=False,
        verbose=None,
    )
    segments = [
        {"start": round(float(s["start"]), 2), "end": round(float(s["end"]), 2), "text": s["text"].strip()}
        for s in result.get("segments", [])
        if s.get("text", "").strip()
    ]
    return {"model": "mlx-whisper:" + os.path.basename(os.path.normpath(model_dir)), "segments": segments}


def to_traditional(texts):
    import opencc

    converter = opencc.OpenCC("s2twp")
    return [converter.convert(text) for text in texts]


def main(argv):
    if len(argv) == 4 and argv[1] == "transcribe":
        out = transcribe(argv[2], argv[3])
    elif len(argv) == 2 and argv[1] == "to-traditional":
        texts = json.load(sys.stdin)
        if not isinstance(texts, list) or not all(isinstance(t, str) for t in texts):
            raise SystemExit("to-traditional expects a JSON list of strings")
        out = to_traditional(texts)
    else:
        raise SystemExit(__doc__)
    sys.stdout.write(json.dumps(out, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
