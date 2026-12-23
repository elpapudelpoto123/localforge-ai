"""Local-only supervised fine-tuning. Called with an immutable job directory."""
import gc
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import traceback

os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", TOKENIZERS_PARALLELISM="false",
                  PYTHONUTF8="1", HF_HUB_DISABLE_TELEMETRY="1")


def write_json(path, value):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(value, ensure_ascii=False, allow_nan=False), encoding="utf-8")
    os.replace(tmp, path)


def event(folder, **values):
    with (folder / "events.jsonl").open("a", encoding="utf-8") as f:
        print(json.dumps(values, ensure_ascii=False, allow_nan=False), file=f, flush=True)


def data_rows(tok, job):
    rows = []
    cap = min(job["config"]["context"], 4096)
    system = job["config"].get("system", "")
    for index, pair in enumerate(job["pairs"], 1):
        question, answer = pair["q"].strip(), pair["a"].strip()
        if not question or not answer:
            raise ValueError(f"Ejemplo {index} incompleto")
        if tok.chat_template:
            messages = [{"role": "user", "content": question}]
            if system:
                messages.insert(0, {"role": "system", "content": system})
            x = tok.apply_chat_template(messages, tokenize=True, add_generation_prompt=True)
        else:
            x = tok.encode(f"{system}\nuser: {question}\nassistant: ", add_special_tokens=True)
        y = tok.encode(answer, add_special_tokens=False)
        if tok.eos_token_id is not None:
            y.append(tok.eos_token_id)
        if not x or not y or len(x) + len(y) > cap:
            raise ValueError(f"Ejemplo {index} inválido o supera {cap} tokens")
        rows.append((x + y, [-100] * len(x) + y))
    if not rows:
        raise ValueError("Dataset vacío")
    return rows


def batches(rows, size, pad, device, torch):
    width = max(len(x) for x, _ in rows)
    inputs, targets, masks = [], [], []
    for x, y in rows:
        n = width - len(x)
        inputs.append(x + [pad] * n)
        targets.append(y + [-100] * n)
        masks.append([1] * len(x) + [0] * n)
    return {k: torch.tensor(v, device=device, dtype=torch.long)
            for k, v in zip(("input_ids", "labels", "attention_mask"), (inputs, targets, masks))}


def checkpoint(folder, step, model, optim, sched, loss, torch):
    # One atomically replaced file couples weights, optimizer, RNG and scheduler.
    from peft import get_peft_model_state_dict
    state = dict(step=step, weights=get_peft_model_state_dict(model), optim=optim.state_dict(),
                 scheduler=sched.state_dict(), rng=torch.get_rng_state(), loss=loss,
                 cuda=torch.cuda.get_rng_state_all() if torch.cuda.is_available() else [])
    tmp = folder / "checkpoint.tmp"
    torch.save(state, tmp)
    os.replace(tmp, folder / "checkpoint.pt")


def train(folder, job):
    import torch
    from peft import (LoraConfig, get_peft_model, prepare_model_for_kbit_training,
                      set_peft_model_state_dict)
    from transformers import (AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig,
                              get_scheduler, set_seed)
    set_seed(42)
    hp, base = job["hp"], Path(job["base"])
    if not base.is_dir() or not any(base.glob("*.safetensors")):
        raise ValueError("Elige una carpeta con config.json, tokenizer y pesos safetensors")
    gpu = torch.cuda.is_available()
    device = "cuda:0" if gpu else "cpu"
    four = hp["mode"] == "qlora"
    if four and not gpu:
        raise ValueError("QLoRA requiere CUDA y bitsandbytes. Usa LoRA en CPU")
    dtype = (torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16) if gpu else torch.float32
    kw = dict(local_files_only=True, trust_remote_code=False, use_safetensors=True, dtype=dtype)
    if four:
        kw.update(device_map={"": 0}, quantization_config=BitsAndBytesConfig(
            load_in_4bit=True, bnb_4bit_compute_dtype=dtype, bnb_4bit_use_double_quant=True,
            bnb_4bit_quant_type="nf4"))
    tok = AutoTokenizer.from_pretrained(base, local_files_only=True, trust_remote_code=False)
    rows = data_rows(tok, job)
    event(folder, log=f"{device} · {len(rows)} ejemplos · {dtype}")
    model = AutoModelForCausalLM.from_pretrained(base, **kw)
    model.config.use_cache = False
    if four:
        model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=True,
                                                gradient_checkpointing_kwargs={"use_reentrant": False})
    else:
        model.to(device)
        if model.supports_gradient_checkpointing:
            model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})
    model = get_peft_model(model, LoraConfig(r=hp["rank"], lora_alpha=hp["alpha"],
                           target_modules="all-linear", task_type="CAUSAL_LM", bias="none"))
    model.train()
    params = [p for p in model.parameters() if p.requires_grad]
    opt = torch.optim.AdamW(params, lr=hp["lr"])
    size = hp["batch"]
    per_epoch = math.ceil(len(rows) / size)
    total = per_epoch * hp["epochs"]
    name = hp["scheduler"]
    sched = get_scheduler("constant_with_warmup" if name == "constant" else name, opt,
                          num_warmup_steps=hp["warmup"], num_training_steps=total)
    step, loss = 0, None
    saved = folder / "checkpoint.pt"
    if saved.exists():
        state = torch.load(saved, map_location="cpu", weights_only=True)
        set_peft_model_state_dict(model, state["weights"])
        opt.load_state_dict(state["optim"])
        sched.load_state_dict(state["scheduler"])
        step, loss = state["step"], state["loss"]
        torch.set_rng_state(state["rng"])
        if gpu and state["cuda"]:
            torch.cuda.set_rng_state_all(state["cuda"])
        del state
        event(folder, log=f"Reanudado en paso {step}")
    while step < total:
        control = folder / "control"
        if control.exists():
            action = control.read_text().strip()
            if action in ("pause", "cancel"):
                checkpoint(folder, step, model, opt, sched, loss, torch)
                return dict(status="paused" if action == "pause" else "cancelled", loss=loss, steps=step)
        start = (step % per_epoch) * size
        data = batches(rows[start:start + size], size, tok.pad_token_id or tok.eos_token_id or 0,
                       device, torch)
        opt.zero_grad(set_to_none=True)
        error = model(**data).loss
        if not torch.isfinite(error):
            raise RuntimeError("Pérdida no finita. Reduce la tasa de aprendizaje")
        error.backward()
        torch.nn.utils.clip_grad_norm_(params, 1.0, error_if_nonfinite=True)
        opt.step()
        sched.step()
        step += 1
        loss = float(error.detach().cpu())
        event(folder, step=step, total=total, loss=loss, lr=opt.param_groups[0]["lr"])
        if step % hp["save"] == 0 or step == total:
            checkpoint(folder, step, model, opt, sched, loss, torch)
    model.save_pretrained(folder / "adapter", safe_serialization=True)
    return dict(status="done", steps=step, loss=loss)


def merge(folder, job, converter):
    import torch
    from peft import PeftModel
    from transformers import AutoModelForCausalLM, AutoTokenizer
    event(folder, log="Fusionando adaptador PEFT en la base original")
    base = job["base"]
    original = AutoModelForCausalLM.from_pretrained(base, local_files_only=True, dtype=torch.float32,
                                                    trust_remote_code=False, use_safetensors=True)
    peft = PeftModel.from_pretrained(original, str(folder / "adapter"), local_files_only=True)
    merged = peft.merge_and_unload(safe_merge=True)
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        merged.half().save_pretrained(tmp, safe_serialization=True)
        AutoTokenizer.from_pretrained(base, local_files_only=True, trust_remote_code=False).save_pretrained(tmp)
        del merged, peft, original
        gc.collect()
        event(folder, log="Convirtiendo a GGUF F16")
        subprocess.run([sys.executable, str(converter), tmp, "--outfile", str(folder / "merged.gguf"),
                        "--outtype", "f16"], check=True)
    return dict(status="done")


def main():
    folder, operation, converter = Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3])
    try:
        job = json.loads((folder / "request.json").read_text(encoding="utf-8"))
        event(folder, log="Preparando entorno de entrenamiento local")
        result = train(folder, job) if operation == "train" else merge(folder, job, converter)
        write_json(folder / "result.json", result)
    except Exception as exc:
        (folder / "failure.log").write_text(traceback.format_exc(), encoding="utf-8")
        write_json(folder / "result.json", dict(status="failed", error=str(exc)[:1500]))
        raise


if __name__ == "__main__":
    main()
