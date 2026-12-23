#include "service.hpp"
#include "catalog.hpp"
#include "engine.hpp"
#include <iostream>
using namespace lf;
int main(int argc, char **argv) {
    try {
        auto folder = fs::temp_directory_path() / ("lf-test-" + std::to_string(now()));
        fs::create_directories(folder);
        Host host{folder};
        Catalog cat(host);
        require(cat.scan()["models"].empty(), "inicio");
        auto bad = folder / "bad.gguf";
        write(bad, "GGUF" + S(65, 'x'));
        bool rejected = false;
        try {
            inspect(bad);
        } catch (...) {
            rejected = true;
        }
        require(rejected, "cabecera inválida aceptada");
        Head head(2, 3, 2, 4, "example");
        float h[] = {1, 2};
        auto loss = [&]() {
            float x[] = {1, -1, 2};
            return head.accumulate(h, x, 1);
        };
        double before = loss();
        head.update(.05, 1);
        require(loss() < before, "la pérdida no bajó");
        head.save(folder / "state.lfa");
        auto loaded = Head::load(folder / "state.lfa", 2, 3, "example");
        require(loaded.B == head.B && loaded.A == head.A, "persistencia de factores");
        require(schedule("linear", 2, 4, 0) == .5 && schedule("constant", 0, 10, 5) == .2, "scheduler");
        if (argc > 1) {
            llama_backend_init();
            auto p = fs::u8path(argv[1]);
            bool check = false;
            try {
                cat.add(p.u8string(), false, "wrong");
            } catch (...) {
                check = true;
            }
            require(check && cat.scan()["models"].empty(), "checksum");
            auto m = cat.add(p.u8string(), false, "");
            require(cat.scan()["models"].size() == 1, "import");
            std::cout << dump(m) << std::endl;
            Engine e;
            J c = {{"id", m.at("id")}, {"context", 256},     {"gpu", 0}, {"threads", 2},
                   {"budget", 0},      {"max", 8},           {"p", .95}, {"temp", 0.0},
                   {"k", 40},          {"template", "plain"}};
            std::atomic<int> stop{0};
            auto print = [](J v) { std::cout << dump(v) << std::endl; };
            e.open(cat.path(c["id"]), c, false);
            auto input = J::array({J{{"role", "user"}, {"text", "Once upon a time"}}});
            auto result = e.generate(c, input, {}, stop, print);
            print(result);
            require(result.at("generated") > 0, "generación");
            e.open(p, c, true);
            J job = {{"pairs", J::array({J{{"q", "Hello"}, {"a", "The world"}}})},
                     {"hp",
                      {{"batch", 1},
                       {"epochs", 2},
                       {"rank", 2},
                       {"alpha", 4},
                       {"lr", .02},
                       {"scheduler", "constant"},
                       {"save", 1},
                       {"warmup", 0}}}};
            auto r = e.train(c, job, folder, stop, [&](J x) {
                print(x);
                stop = 1;
            });
            require(r["status"] == "paused", "pausa");
            stop = 0;
            print(e.train(c, job, folder, stop, print));
            print(e.generate(c, input, folder / "adapter.lfa", stop, print));
            e.unload();
            cat.remove(J::array({m["id"]}));
            require(fs::exists(p), "borrado del original");
            fs::copy_file(p, cat.dir / "test.gguf");
            require(cat.scan()["models"].size() == 1, "descubrimiento");
            cat.remove(J::array({m["id"]}));
            require(fs::exists(cat.dir / "test.gguf") && cat.scan()["models"].empty(), "desvinculación");
            require(cat.scan(true)["models"].size() == 1, "redetección");
            llama_backend_free();
        }
        fs::remove_all(folder);
        std::cout << "OK\n";
        return 0;
    } catch (std::exception &e) {
        std::cerr << e.what() << std::endl;
        return 1;
    }
}
