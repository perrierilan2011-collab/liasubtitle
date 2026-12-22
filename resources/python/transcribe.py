#!/usr/bin/env python3
"""ClipForge local transcription helper (faster-whisper).

Outputs a JSON transcript with segment- and word-level timestamps.
Progress is printed to stdout as ``PROGRESS <0-100>`` lines.
"""
import argparse
import json
import os
import sys
import traceback


def log_err(message: str) -> None:
    print(message, file=sys.stderr, flush=True)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--audio", required=True)
    parser.add_argument("--model", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--language", default="auto")
    parser.add_argument("--device", default="auto")
    parser.add_argument("--compute", default="auto")
    parser.add_argument("--threads", type=int, default=0)
    parser.add_argument("--duration", type=float, default=0)
    parser.add_argument("--model-name", default="")
    args = parser.parse_args()

    try:
        import ctranslate2
        from faster_whisper import WhisperModel
    except Exception as exc:  # extra deps missing
        log_err(f"DEPENDENCY_ERROR: {exc}")
        return 2

    device = args.device
    if device == "auto":
        try:
            device = "cuda" if ctranslate2.get_cuda_device_count() > 0 else "cpu"
        except Exception:
            device = "cpu"
    if device == "cuda":
        try:
            if ctranslate2.get_cuda_device_count() <= 0:
                device = "cpu"
        except Exception:
            device = "cpu"

    compute = args.compute
    if compute == "auto":
        compute = "float16" if device == "cuda" else "int8"

    threads = args.threads if args.threads and args.threads > 0 else min(8, os.cpu_count() or 4)

    print(f"Loading faster-whisper model ({device}, {compute})...", file=sys.stderr, flush=True)
    try:
        model = WhisperModel(
            args.model,
            device=device,
            compute_type=compute,
            cpu_threads=threads,
            local_files_only=True,
        )
    except Exception as exc:
        log_err(f"MODEL_ERROR: {exc}")
        traceback.print_exc(file=sys.stderr)
        return 3

    language = None if args.language in ("", "auto") else args.language
    try:
        segments_iter, info = model.transcribe(
            args.audio,
            language=language,
            beam_size=5,
            word_timestamps=True,
            vad_filter=True,
            vad_parameters={"min_silence_duration_ms": 350, "speech_pad_ms": 250},
            condition_on_previous_text=True,
            temperature=0.0,
            without_timestamps=False,
            prepend_punctuations="\"'“¿([{-",
            append_punctuations="\"'.。,，!！?？:：”)]}、",
        )
        duration = float(getattr(info, "duration", 0) or args.duration or 0)
        all_segments = []
        all_words = []
        last_progress = -1
        for seg in segments_iter:
            words = []
            seg_words = getattr(seg, "words", None) or []
            for w in seg_words:
                item = {
                    "start": round(float(w.start), 3),
                    "end": round(float(w.end), 3),
                    "word": w.word,
                }
                words.append(item)
                all_words.append(item)
            segment = {
                "start": round(float(seg.start), 3),
                "end": round(float(seg.end), 3),
                "text": (seg.text or "").strip(),
                "words": words,
            }
            # discard obviously hallucinated empty segments
            if segment["text"] or words:
                all_segments.append(segment)
            if duration > 0:
                progress = int(min(99, max(0, float(seg.end) / duration * 100)))
                if progress != last_progress:
                    last_progress = progress
                    print(f"PROGRESS {progress}", flush=True)

        text = " ".join(s["text"] for s in all_segments if s["text"]).strip()
        payload = {
            "language": getattr(info, "language", language or "unknown"),
            "languageProbability": round(float(getattr(info, "language_probability", 0) or 0), 4),
            "duration": round(duration, 3),
            "text": text,
            "segments": all_segments,
            "words": all_words,
            "model": args.model_name,
            "device": device,
            "computeType": compute,
        }
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        with open(args.out, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False)
        print("PROGRESS 100", flush=True)
        print("DONE", flush=True)
        return 0
    except Exception as exc:
        log_err(f"TRANSCRIBE_ERROR: {exc}")
        traceback.print_exc(file=sys.stderr)
        return 4


if __name__ == "__main__":
    sys.exit(main())
