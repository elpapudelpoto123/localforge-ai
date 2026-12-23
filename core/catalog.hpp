#pragma once
#include "base.hpp"
namespace lf {
inline J inspect(const Path &p, S expected = "") {
    auto bytes = fs::file_size(p);
    require(bytes >= 24 && !fs::is_symlink(p), "GGUF vacío o enlace no permitido");
    std::ifstream file(p, std::ios::binary);
    char magic[4];
    uint32_t version;
    uint64_t tensors, kv;
    file.read(magic, 4).read((char *)&version, 4).read((char *)&tensors, 8).read((char *)&kv, 8);
    require(file && S(magic, 4) == "GGUF" && (version == 2 || version == 3) && tensors &&
                tensors <= 1000000 && kv <= 1000000 && tensors <= bytes / 24 && kv <= bytes / 12,
            "Cabecera GGUF inválida o versión no compatible");
    ggml_context *raw = nullptr;
    std::unique_ptr<gguf_context, decltype(&gguf_free)> g(
        gguf_init_from_file(p.u8string().c_str(), {true, &raw}), gguf_free);
    std::unique_ptr<ggml_context, decltype(&ggml_free)> ctx(raw, ggml_free);
    require(g && ctx, "Metadatos GGUF inválidos");
    auto str = [&](const char *key) -> S {
        auto i = gguf_find_key(g.get(), key);
        return i >= 0 && gguf_get_kv_type(g.get(), i) == GGUF_TYPE_STRING ? gguf_get_val_str(g.get(), i)
                                                                          : "";
    };
    auto arch = str("general.architecture");
    require(!arch.empty() && str("general.type") != "adapter" &&
                gguf_find_tensor(g.get(), "token_embd.weight") >= 0,
            "Se necesita un GGUF de texto completo");
    uint64_t count = 0;
    size_t biggest = 0;
    S type;
    for (auto t = ggml_get_first_tensor(raw); t; t = ggml_get_next_tensor(raw, t)) {
        count += ggml_nelements(t);
        if (ggml_nbytes(t) > biggest) {
            biggest = ggml_nbytes(t);
            type = ggml_type_name(t->type);
        }
    }
    auto start = gguf_get_data_offset(g.get());
    require(start < bytes, "Faltan los pesos del modelo");
    for (int64_t i = 0; i < gguf_get_n_tensors(g.get()); ++i) {
        size_t off = gguf_get_tensor_offset(g.get(), i);
        require(off <= bytes - start && gguf_get_tensor_size(g.get(), i) <= bytes - start - off,
                "GGUF truncado");
    }
    const char *names[] = {"F32",    "F16",    "Q4_0",    "Q4_1",   "",       "",        "",
                           "Q8_0",   "Q5_0",   "Q5_1",    "Q2_K",   "Q3_K_S", "Q3_K_M",  "Q3_K_L",
                           "Q4_K_S", "Q4_K_M", "Q5_K_S",  "Q5_K_M", "Q6_K",   "IQ2_XXS", "IQ2_XS",
                           "Q2_K_S", "IQ3_XS", "IQ3_XXS", "IQ1_S",  "IQ4_NL", "IQ3_S",   "IQ3_M",
                           "IQ2_S",  "IQ2_M",  "IQ4_XS",  "IQ1_M",  "BF16",   "",        "",
                           "",       "TQ1_0",  "TQ2_0",   "MXFP4",  "NVFP4"};
    auto i = gguf_find_key(g.get(), "general.file_type");
    if (i >= 0 && gguf_get_kv_type(g.get(), i) == GGUF_TYPE_UINT32) {
        auto q = gguf_get_val_u32(g.get(), i);
        if (q < std::size(names) && *names[q])
            type = names[q];
    }
    auto sha = digest(p);
    require(expected.empty() || lower(expected) == sha, "SHA-256 distinto del esperado");
    auto name = str("general.name"), tpl = str("tokenizer.chat_template");
    bool thinking = tpl.find("<think>") != S::npos || tpl.find("</think>") != S::npos;
    return {
        {"id", sha},       {"size", bytes},        {"quant", type},
        {"params", count}, {"date", now()},        {"name", name.empty() ? p.stem().u8string() : name},
        {"arch", arch},    {"thinking", thinking}, {"owned", false}};
}
struct Catalog {
    Host &host;
    Path dir, manifest;
    J db;
    Catalog(Host &h) : host(h), manifest(h.home / "catalog.json") {
        fs::create_directories(h.home);
        db = readJson(manifest, {{"folder", "Models"}, {"items", J::object()}, {"hidden", J::object()}});
        setDir(db.at("folder"));
    }
    void setDir(S v) {
        auto p = fs::u8path(host.mobile ? slug(v) : v);
        if (!p.is_absolute())
            p = (host.documents.empty() ? host.home : host.documents) / p;
        fs::create_directories(p);
        require(fs::is_directory(p) && !fs::is_symlink(p), "Carpeta no válida");
        dir = p;
        db["folder"] = v;
    }
    void save() { write(manifest, dump(db)); }
    S key() const { return db.at("folder").get<S>(); }
    J &items() {
        auto &n = db["items"][key()];
        if (n.is_null())
            n = J::object();
        return n;
    }
    Path path(S id) {
        auto p = dir / fs::u8path(leaf(items().at(id).at("file")));
        require(!fs::is_symlink(p) && fs::is_regular_file(p), "Modelo ausente");
        return p;
    }
    static int64_t stamp(Path p) { return fs::last_write_time(p).time_since_epoch().count(); }
    J scan(bool restore = false) {
        J out = J::object(), warnings = J::array(), list = J::array();
        auto &hidden = db["hidden"][key()];
        if (restore || hidden.is_null())
            hidden = J::object();
        std::map<S, J> known;
        for (auto &m : items())
            known[m.at("file").get<S>()] = m;
        for (const auto &entry : fs::directory_iterator(dir)) {
            auto p = entry.path();
            auto file = p.filename().u8string();
            if (lower(p.extension().u8string()) != ".gguf" || entry.is_symlink() ||
                !entry.is_regular_file() || hidden.contains(file))
                continue;
            try {
                auto &old = known[file];
                J m;
                if (old.is_object() && old.value("stamp", int64_t(0)) == stamp(p) &&
                    old.at("size") == fs::file_size(p))
                    m = old;
                else
                    m = inspect(p);
                m["file"] = file;
                m["stamp"] = stamp(p);
                S id = m.at("id");
                if (!out.contains(id) || m.at("owned") == true)
                    out[id] = m;
            } catch (const std::exception &e) {
                warnings.push_back(file + " · " + e.what());
            }
        }
        items() = out;
        save();
        for (auto &m : out)
            list.push_back(m);
        return {
            {"models", list}, {"folder", host.mobile ? key() : dir.u8string()}, {"warnings", warnings}};
    }
    J add(S src, bool url, S expected) {
        auto tmp = dir / (".localforge-" + std::to_string(now()) + "-" +
                          std::to_string(std::random_device{}()) + ".part");
        try {
            if (url) {
                require(src.rfind("https://", 0) == 0 && src.size() < 8192,
                        "Solo se admiten enlaces HTTPS");
                host.download(src, tmp);
            } else
                fs::copy_file(fs::u8path(src), tmp);
            auto m = inspect(tmp, expected);
            S id = m["id"];
            require(!items().contains(id), "Ese modelo ya está en la biblioteca");
            auto file = id + ".gguf";
            require(!fs::exists(dir / file), "El archivo ya existe. Vuelve a detectar modelos");
            if (m.at("name") == tmp.stem().u8string())
                m["name"] = url ? "Modelo " + id.substr(0, 8) : fs::u8path(src).stem().u8string();
            fs::rename(tmp, dir / file);
            m["file"] = file;
            m["owned"] = true;
            m["stamp"] = stamp(dir / file);
            items()[id] = m;
            if (db["hidden"][key()].is_object())
                db["hidden"][key()].erase(file);
            save();
            return m;
        } catch (...) {
            std::error_code ec;
            fs::remove(tmp, ec);
            throw;
        }
    }
    void remove(const J &ids) {
        for (S id : ids) {
            auto p = path(id);
            J m = items().at(id);
            if (m.at("owned") == true) {
                require(p.filename() == (id + ".gguf") && digest(p) == id,
                        "El archivo cambió. Actualiza la biblioteca");
                fs::remove(p);
            } else
                db["hidden"][key()][p.filename().u8string()] = true;
            items().erase(id);
            save();
        }
    }
};
} // namespace lf
