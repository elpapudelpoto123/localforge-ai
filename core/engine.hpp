#pragma once
#include "adapter.hpp"
#include <deque>
namespace lf {
using Tokens = std::vector<llama_token>;
struct Engine {
    std::unique_ptr<llama_model, decltype(&llama_model_free)> model{nullptr, llama_model_free};
    std::unique_ptr<llama_context, decltype(&llama_free)> ctx{nullptr, llama_free};
    const llama_vocab *vocab = nullptr;
    S id, signature;
    int width = 0, vsize = 0;
    void unload() {
        ctx.reset();
        model.reset();
        vocab = nullptr;
        signature.clear();
        id.clear();
    }
    void open(const Path &p, const J &cfg, bool hidden) {
        S key = cfg.at("id");
        int threads = integer(cfg, "threads", 1, 128), layers = integer(cfg, "gpu", 0, 999);
        int window = integer(cfg, "context", 128, 131072);
        S sig = dump(J::array({key, threads, layers, window, hidden}));
        if (signature == sig && ctx)
            return;
        unload();
        auto mp = llama_model_default_params();
        mp.n_gpu_layers = layers;
        model.reset(llama_model_load_from_file(p.u8string().c_str(), mp));
        require(model != nullptr, "No se pudo cargar. Revisa la arquitectura y la memoria");
        try {
            require(!llama_model_has_encoder(model.get()) && llama_model_has_decoder(model.get()),
                    "Se requiere un modelo de texto causal");
            auto cp = llama_context_default_params();
            cp.n_ctx = window;
            cp.n_batch = std::min(window, hidden ? 16 : 256);
            cp.n_ubatch = cp.n_batch;
            cp.n_threads = cp.n_threads_batch = threads;
            cp.embeddings = hidden;
            cp.pooling_type = LLAMA_POOLING_TYPE_NONE;
            ctx.reset(llama_init_from_model(model.get(), cp));
            require(ctx != nullptr, "Falta memoria para el contexto");
            vocab = llama_model_get_vocab(model.get());
            width = llama_model_n_embd_out(model.get());
            vsize = llama_vocab_n_tokens(vocab);
            signature = sig;
            id = key;
        } catch (...) {
            unload();
            throw;
        }
    }
    Tokens encode(const S &text, bool special, bool parse = true) {
        int n = llama_tokenize(vocab, text.data(), int(text.size()), nullptr, 0, special, parse);
        require(n < 0 && n > -10000000, "Texto vacío o demasiado grande");
        Tokens ids(-n);
        require(llama_tokenize(vocab, text.data(), int(text.size()), ids.data(), int(ids.size()),
                               special, parse) == -n,
                "Falló la tokenización");
        return ids;
    }
    S piece(llama_token t) {
        S s(64, '\0');
        int n = llama_token_to_piece(vocab, t, s.data(), int(s.size()), 0, true);
        if (n < 0) {
            s.resize(-n);
            n = llama_token_to_piece(vocab, t, s.data(), int(s.size()), 0, true);
        }
        require(n >= 0, "Token inválido");
        s.resize(n);
        return s;
    }
    static bool completeUtf8(const S &bytes) {
        if (bytes.empty())
            return false;
        size_t pos = bytes.size() - 1;
        while (pos > 0 && (static_cast<unsigned char>(bytes[pos]) & 0xc0) == 0x80)
            --pos;
        auto lead = static_cast<unsigned char>(bytes[pos]);
        size_t len = lead < 0x80 ? 1 : (lead < 0xe0 ? 2 : (lead < 0xf0 ? 3 : 4));
        return pos + len <= bytes.size();
    }
    S prompt(const J &cfg, J messages) {
        S system = cfg.value("system", ""), templ = cfg.value("template", "auto");
        if (!system.empty())
            messages.insert(messages.begin(), J{{"role", "system"}, {"text", system}});
        std::vector<llama_chat_message> lines;
        for (auto &m : messages)
            lines.push_back(
                {m.at("role").get_ref<const S &>().c_str(), m.at("text").get_ref<const S &>().c_str()});
        if (templ == "plain") {
            S s;
            for (auto &m : lines)
                s += S(m.role) + ": " + m.content + "\n";
            return s + "assistant: ";
        }
        const char *fmt =
            templ == "auto" ? llama_model_chat_template(model.get(), nullptr) : templ.c_str();
        auto apply = [&](char *b, int n) {
            return llama_chat_apply_template(fmt ? fmt : "chatml", lines.data(), lines.size(), true, b,
                                             n);
        };
        int length = apply(nullptr, 0);
        require(length > 0, "Plantilla no reconocida. Selecciona ChatML o texto simple");
        S out(length + 1, '\0');
        apply(out.data(), int(out.size()));
        out.resize(length);
        return out;
    }
    void reset() { llama_memory_clear(llama_get_memory(ctx.get()), true); }
    void decode(Tokens &ids, std::atomic<int> &control) {
        for (size_t i = 0; i < ids.size() && !control; i += llama_n_batch(ctx.get())) {
            int n = int(std::min<size_t>(ids.size() - i, llama_n_batch(ctx.get())));
            require(llama_decode(ctx.get(), llama_batch_get_one(ids.data() + i, n)) == 0,
                    "Error al procesar el contexto");
        }
    }
    void next(llama_token t) {
        require(llama_decode(ctx.get(), llama_batch_get_one(&t, 1)) == 0,
                "Contexto agotado o fallo de memoria");
    }
    J generate(const J &c, const J &messages, const Path &adapter, std::atomic<int> &control,
               Emit send) {
        std::unique_ptr<Head> head;
        if (!adapter.empty())
            head = std::make_unique<Head>(Head::load(adapter, width, vsize, id));
        int budget = integer(c, "budget", 0, 65536), limit = integer(c, "max", 1, 131072);
        S text = prompt(c, messages);
        bool think = c.value("thinking", false);
        bool inside =
            think && text.rfind("<think>") != S::npos &&
            (text.rfind("</think>") == S::npos || text.rfind("<think>") > text.rfind("</think>"));
        // Only enforce a budget on atomic delimiters, otherwise fall back to ordinary sampling.
        Tokens start, end;
        if (think) {
            start = encode("<think>", false);
            end = encode("</think>", false);
            think = start.size() == 1 && end.size() == 1 && start != end &&
                    piece(start[0]) == "<think>" && piece(end[0]) == "</think>";
            if (!think) {
                inside = false;
                send({{"notice", "Delimitadores no compatibles. Se aplican los ajustes normales"}});
            }
        }
        auto ids = encode(text, true);
        if (think && budget > 0 && !inside) {
            ids.push_back(start[0]);
            inside = true;
        }
        if (inside && budget == 0) {
            ids.push_back(end[0]);
            inside = false;
        }
        int room = int(llama_n_ctx(ctx.get())) - int(ids.size());
        require(room > 1, "El historial excede el contexto. Auméntalo o crea otro chat");
        limit = std::min(limit, room);
        budget = std::min(budget, std::max(0, limit - 2));
        std::unique_ptr<llama_sampler, decltype(&llama_sampler_free)> chain(
            llama_sampler_chain_init(llama_sampler_chain_default_params()), llama_sampler_free);
        auto add = [&](auto p) { llama_sampler_chain_add(chain.get(), p); };
        double temp = number(c, "temp", 0, 2);
        if (temp == 0)
            add(llama_sampler_init_greedy());
        else {
            add(llama_sampler_init_top_k(integer(c, "k", 0, 1000)));
            add(llama_sampler_init_top_p(number(c, "p", 0.01, 1), 1));
            add(llama_sampler_init_temp(temp));
            add(llama_sampler_init_dist(LLAMA_DEFAULT_SEED));
        }
        reset();
        decode(ids, control);
        int spent = 0, generated = 0;
        S out, pending;
        for (int i = 0; i < limit && !control; i++) {
            auto logits = llama_get_logits_ith(ctx.get(), -1);
            require(logits, "No hay logits");
            if (head)
                head->apply(llama_get_embeddings_ith(ctx.get(), -1), logits);
            if (think && !inside)
                logits[start[0]] = -INFINITY;
            auto token =
                inside && spent >= budget ? end[0] : llama_sampler_sample(chain.get(), ctx.get(), -1);
            if (llama_vocab_is_eog(vocab, token))
                break;
            ++generated;
            if (think && token == end[0])
                inside = false;
            else if (inside) {
                ++spent;
                if (spent == 1 || spent % 8 == 0)
                    send({{"spent", spent}});
            } else {
                pending += piece(token);
                // Stream complete UTF-8 sequences, including byte-fallback vocabularies.
                if (completeUtf8(pending)) {
                    send({{"delta", pending}});
                    out += pending;
                    pending.clear();
                }
            }
            if (i + 1 < limit)
                next(token);
        }
        return {
            {"text", out}, {"spent", spent}, {"generated", generated}, {"stopped", control.load() != 0}};
    }
    J train(const J &c, const J &job, Path folder, std::atomic<int> &control, Emit send) {
        const auto &pairs = job.at("pairs");
        auto &hp = job.at("hp");
        int rank = integer(hp, "rank", 1, 16), batch = integer(hp, "batch", 1, 4),
            epochs = integer(hp, "epochs", 1, 10);
        int every = integer(hp, "save", 1, 10000), warm = integer(hp, "warmup", 0, 100000);
        float alpha = number(hp, "alpha", 0.1, 256), rate = number(hp, "lr", 1e-7, 0.1);
        require(pairs.is_array() && !pairs.empty() && pairs.size() <= 128, "Usa entre 1 y 128 ejemplos");
        // Validate the complete dataset before the first update.
        std::vector<std::pair<Tokens, Tokens>> examples;
        auto cap = std::min(512, integer(c, "context", 128, 131072));
        for (size_t i = 0; i < pairs.size(); i++) {
            S q = pairs[i].at("q"), answer = pairs[i].at("a");
            auto x = encode(prompt(c, J::array({J{{"role", "user"}, {"text", q}}})), true);
            auto y = encode(answer, false, false);
            auto eos = llama_vocab_eos(vocab);
            if (eos >= 0)
                y.push_back(eos);
            auto length = x.size() + y.size();
            require(length <= size_t(cap), "El ejemplo " + std::to_string(i + 1) + " ocupa " +
                                               std::to_string(length) +
                                               " tokens con plantilla. Límite: " + std::to_string(cap));
            examples.emplace_back(std::move(x), std::move(y));
        }
        int steps = (int(pairs.size()) + batch - 1) / batch;
        auto ck = folder / "checkpoint.lfa";
        Head a = fs::exists(ck) ? Head::load(ck, width, vsize, id) : Head(width, vsize, rank, alpha, id);
        require(a.r == rank, "El rango cambió");
        while (a.step < epochs * steps) {
            int first = (a.step % steps) * batch, n = 0;
            double loss = 0;
            for (int i = first; i < std::min(int(pairs.size()), first + batch) && !control; i++) {
                auto &[x, y] = examples[i];
                reset();
                decode(x, control);
                for (auto t : y) {
                    if (control)
                        break;
                    loss += a.accumulate(llama_get_embeddings_ith(ctx.get(), -1),
                                         llama_get_logits_ith(ctx.get(), -1), t);
                    ++n;
                    next(t);
                }
            }
            if (control) {
                a.save(ck);
                return {{"status", control == 1 ? "paused" : "cancelled"}};
            }
            a.update(rate * schedule(hp.at("scheduler"), a.step, epochs * steps, warm), n);
            a.loss = loss / n;
            if (a.step % every == 0 || a.step == steps * epochs)
                a.save(ck);
            send({{"step", a.step}, {"total", steps * epochs}, {"loss", a.loss}});
        }
        a.save(folder / "adapter.lfa");
        return {{"status", "done"}, {"loss", a.loss}, {"steps", a.step}};
    }
};
} // namespace lf
