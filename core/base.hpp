#pragma once
#include <nlohmann/json.hpp>
#include <filesystem>
#include <fstream>
#include <chrono>
#include <atomic>
#include <thread>
#include <memory>
#include <functional>
#include <algorithm>
#include <cmath>
#include <random>
#include <numeric>
#include <cctype>
#include "llama.h"
#include "gguf.h"
#include "ggml-backend.h"
#include "picosha2.h"
#ifdef _WIN32
#include <windows.h>
#endif

namespace lf {
using J = nlohmann::json;
using S = std::string;
namespace fs = std::filesystem;
using Path = fs::path;
using Emit = std::function<void(J)>;
inline void require(bool yes, const S &why) {
    if (!yes)
        throw std::runtime_error(why);
}
inline S lower(S s) {
    for (char &c : s)
        c = char(std::tolower((unsigned char)c));
    return s;
}
inline int64_t now() {
    using namespace std::chrono;
    return duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count();
}
inline S dump(const J &j) { return j.dump(-1, ' ', false, J::error_handler_t::replace); }
inline S leaf(const S &s) {
    require(!s.empty() && s.size() <= 160 && s != "." && s != ".." &&
                s.find_first_of("/\\:") == S::npos && s.find('\0') == S::npos,
            "Nombre de archivo no válido");
    return s;
}
inline S slug(S s) {
    require(!s.empty() && s.size() <= 96 &&
                s.find_first_not_of(
                    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-") == S::npos,
            "Identificador no válido");
    return s;
}
inline S read(const Path &p, size_t cap = 64 * 1024 * 1024) {
    require(fs::file_size(p) <= cap, "Archivo demasiado grande");
    std::ifstream f(p, std::ios::binary);
    require(f.good(), "No se pudo leer el archivo");
    return S(std::istreambuf_iterator<char>(f), {});
}
inline void replace(const Path &temp, const Path &dst) {
#ifdef _WIN32
    require(MoveFileExW(temp.c_str(), dst.c_str(), MOVEFILE_WRITE_THROUGH | MOVEFILE_REPLACE_EXISTING) !=
                0,
            "Error al guardar");
#else
    fs::rename(temp, dst);
#endif
}
inline void write(const Path &p, const S &text) {
    auto tmp = p;
    tmp += ".new";
    std::ofstream f(tmp, std::ios::binary | std::ios::trunc);
    f << text;
    f.close();
    require(f.good(), "No hay espacio o permisos para guardar");
    replace(tmp, p);
}
inline J readJson(const Path &p, J def = J::object()) { return fs::exists(p) ? J::parse(read(p)) : def; }
inline S digest(const Path &p) {
    std::ifstream in(p, std::ios::binary);
    require(in.good(), "No se pudo abrir el modelo");
    picosha2::hash256_one_by_one h;
    std::vector<unsigned char> b(256 * 1024);
    while (in) {
        in.read((char *)b.data(), b.size());
        h.process(b.begin(), b.begin() + in.gcount());
    }
    require(in.eof(), "Lectura incompleta del GGUF");
    h.finish();
    return picosha2::get_hash_hex_string(h);
}
inline double number(const J &o, const char *key, double low, double high) {
    double n = o.at(key).get<double>();
    require(std::isfinite(n) && n >= low && n <= high, S("Fuera de rango: ") + key);
    return n;
}
inline int integer(const J &o, const char *k, int a, int b) {
    double v = number(o, k, a, b);
    require(v == std::floor(v), S("Se esperaba entero: ") + k);
    return int(v);
}
struct Host {
    Path home;
    bool mobile = false;
    std::function<uint64_t()> available;
    std::function<void(S, Path)> download;
    std::function<J(const J &, Path, std::atomic<int> &, Emit)> train;
    Path documents;
};
} // namespace lf
