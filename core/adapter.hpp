#pragma once
#include "base.hpp"
namespace lf {
// Frozen transformer, trainable output projection W + (alpha/r) B A.
// All arrays are row-major. Checkpoints contain both factors and the next step.
struct Head {
    using Vec = std::vector<float>;
    int d, v, r, step = 0;
    float scale, loss = 0;
    S model;
    Vec A, B, z, da, db;
    Head(int width, int vocab, int rank, float alpha, S id)
        : d(width), v(vocab), r(rank), scale(alpha / r), model(id) {
        require(d > 0 && d <= 8192 && v > 0 && v <= 262144 && r > 0 && r <= 16,
                "Dimensiones fuera del modo ligero");
        A.resize(r * d);
        B.resize(v * r);
        z.resize(r);
        std::mt19937 rng(42);
        std::normal_distribution<float> init(0, 1.f / std::sqrt(float(d)));
        for (float &x : A)
            x = init(rng);
    }
    void apply(const float *h, float *logits) {
        require(h && logits, "La arquitectura no expone la última capa y los logits");
        for (int k = 0; k < r; k++)
            z[k] = std::inner_product(h, h + d, A.data() + k * d, 0.f);
        for (int i = 0; i < v; i++)
            logits[i] += scale * std::inner_product(z.begin(), z.end(), B.data() + i * r, 0.f);
    }
    float accumulate(const float *h, float *logits, int y) {
        require(y >= 0 && y < v, "Token objetivo inválido");
        if (da.empty()) {
            da.resize(A.size());
            db.resize(B.size());
        }
        apply(h, logits);
        float high = *std::max_element(logits, logits + v), expected = logits[y], total = 0;
        for (int i = 0; i < v; i++) {
            logits[i] = std::exp(logits[i] - high);
            total += logits[i];
        }
        Vec dz(r);
        for (int i = 0; i < v; i++) {
            float g = (logits[i] / total - (i == y)) * scale;
            for (int k = 0; k < r; k++) {
                dz[k] += B[i * r + k] * g;
                db[i * r + k] += z[k] * g;
            }
        }
        for (int k = 0; k < r; k++)
            for (int j = 0; j < d; j++)
                da[k * d + j] += dz[k] * h[j];
        float result = std::log(total) + high - expected;
        require(std::isfinite(result), "Pérdida no finita. Baja el learning rate");
        return result;
    }
    void update(float rate, int tokens) {
        double norm = 0;
        for (auto &a : {&da, &db})
            for (float g : *a)
                norm += double(g) * g;
        double eta = rate / std::max(double(tokens), std::sqrt(norm));
        for (size_t i = 0; i < A.size(); i++) {
            A[i] -= eta * da[i];
            da[i] = 0;
        }
        for (size_t i = 0; i < B.size(); i++) {
            B[i] -= eta * db[i];
            db[i] = 0;
        }
        ++step;
    }
    void save(const Path &file) const {
        J meta = {{"format", "LF1"}, {"model", model}, {"width", d},   {"vocab", v},
                  {"rank", r},       {"scale", scale}, {"step", step}, {"loss", loss}};
        auto temp = file;
        temp += ".new";
        std::ofstream f(temp, std::ios::binary);
        f << dump(meta) << "\n";
        for (auto a : {&A, &B})
            f.write((const char *)a->data(), a->size() * sizeof(float));
        f.close();
        require(f.good(), "No se pudo guardar el adaptador");
        replace(temp, file);
    }
    static Head load(const Path &file, int d, int v, S model) {
        std::ifstream f(file, std::ios::binary);
        S line;
        std::getline(f, line);
        J m = J::parse(line);
        require(m.at("format") == "LF1" && m.at("width") == d && m.at("vocab") == v &&
                    m.at("model") == model,
                "Base incompatible");
        int r = integer(m, "rank", 1, 16);
        Head a(d, v, r, m.at("scale").get<float>() * r, model);
        a.step = m.at("step");
        a.loss = m.at("loss");
        for (auto b : {&a.A, &a.B})
            f.read((char *)b->data(), b->size() * sizeof(float));
        require(f.good(), "Checkpoint truncado");
        return a;
    }
};
inline double schedule(S name, int t, int total, int warm) {
    if (t < warm)
        return (t + 1.) / warm;
    double p = (t - warm) / double(std::max(1, total - warm));
    if (name == "linear")
        return 1 - p;
    if (name == "cosine")
        return (1 + std::cos(3.141592653589793 * p)) / 2;
    return 1;
}
} // namespace lf
