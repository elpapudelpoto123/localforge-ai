// Integration test bridge. Only built on the test host. Paths are explicitly supplied by the fixture.
#include "service.hpp"
#include <iostream>
using namespace lf;
int main(int argc, char **argv) {
    if (argc != 3)
        return 2;
    llama_backend_init();
    {
        std::mutex lines;
        Host host{argv[1], false, [] { return 4ull << 30; }};
        Service service(host, [&](J message) {
            std::lock_guard<std::mutex> guard(lines);
            std::cout << dump(message) << std::endl;
        });
        S line;
        while (std::getline(std::cin, line)) {
            auto r = J::parse(line);
            if (r.at("op") == "file")
                r["source"] = argv[2];
            service.post(r);
        }
    }
    llama_backend_free();
}
