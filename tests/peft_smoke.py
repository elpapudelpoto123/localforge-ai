"""No downloads. Build a tiny random Llama and its tokenizer in a temp folder."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile

import sentencepiece as sp
from transformers import LlamaConfig, LlamaForCausalLM, LlamaTokenizer

root = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory() as tmp:
    d = Path(tmp)
    base = d / "base"
    base.mkdir()
    sp.SentencePieceTrainer.train(sentence_iterator=iter(["Hola mundo. Una historia breve.",
        "El gato duerme.", "Ayer comí pan.", "Buen día."] * 20), model_prefix=str(base / "tokenizer"),
        vocab_size=32, hard_vocab_limit=False, bos_id=1, eos_id=2, unk_id=0)
    tok = LlamaTokenizer(vocab_file=str(base / "tokenizer.model"))
    tok.save_pretrained(base)
    config = LlamaConfig(vocab_size=len(tok), hidden_size=32, intermediate_size=64,
                         num_hidden_layers=1, num_attention_heads=4, num_key_value_heads=2,
                         max_position_embeddings=256)
    LlamaForCausalLM(config).save_pretrained(base)
    job = dict(config=dict(context=256), base=str(base), pairs=[dict(q="Hola", a="mundo")],
               hp=dict(rank=2, alpha=4, lr=.001, epochs=2, batch=1, warmup=0, save=1,
                       scheduler="cosine", mode="lora"))
    (d / "request.json").write_text(json.dumps(job))

    def run(op):
        subprocess.run([sys.executable, str(root / "trainer/worker.py"), str(d), op,
                        str(root / "deps/llama/convert_hf_to_gguf.py")], check=True)
        return json.loads((d / "result.json").read_text())

    (d / "control").write_text("pause")
    assert run("train")["status"] == "paused"
    (d / "control").unlink()
    assert run("train")["steps"] == 2
    assert (d / "adapter/adapter_model.safetensors").is_file()
    assert run("merge")["status"] == "done"
    assert (d / "merged.gguf").read_bytes()[:4] == b"GGUF"
    print("PEFT + GGUF OK")
