#pragma once
#include "catalog.hpp"
#include "engine.hpp"
#include <condition_variable>
#include <mutex>
namespace lf {
class Service {
    Host host;
    Catalog catalog;
    Engine engine;
    Emit notify;
    std::mutex mutex;
    std::condition_variable ready;
    std::deque<J> inbox;
    std::atomic<int> control{0}; // 1 pause, 2 cancel
    std::atomic<bool> leaving{false};
    std::thread worker;
    J resources() {
        size_t free = 0, total = 0;
        auto dev = ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_GPU);
        if (dev)
            ggml_backend_dev_memory(dev, &free, &total);
        return {{"ram", host.available()},
                {"vram", free},
                {"gpu", llama_supports_gpu_offload()},
                {"mobile", host.mobile}};
    }
    Path runDir(const J &job) { return host.home / "runs" / slug(job.at("uid")); }
    J run(const J &req, const S &op, Emit emit) {
        if (op == "init") {
            auto data = catalog.scan();
            data["state"] = readJson(host.home / "state.json");
            data["device"] = resources();
            return data;
        }
        if (op == "stats")
            return resources();
        if (op == "scan")
            return catalog.scan(req.value("restore", false));
        if (op == "folder") {
            engine.unload();
            catalog.setDir(req.at("source"));
            return catalog.scan();
        }
        if (op == "file" || op == "url") {
            auto m = catalog.add(req.at("source"), op == "url", req.value("sha", ""));
            auto data = catalog.scan();
            data["selected"] = m.at("id");
            return data;
        }
        if (op == "dataset") {
            auto path = fs::u8path(req.at("source").get<S>());
            return {{"name", path.filename().u8string()}, {"text", read(path, 8 * 1024 * 1024)}};
        }
        if (op == "remove") {
            engine.unload();
            catalog.remove(req.at("ids"));
            return catalog.scan();
        }
        if (op == "unload") {
            engine.unload();
            return true;
        }
        if (op == "load" || op == "chat") {
            J c = req.at("config");
            S adapter = c.value("adapter", "");
            if (host.mobile)
                integer(c, "context", 128, 8192);
            engine.open(catalog.path(c.at("id")), c, !adapter.empty());
            if (op == "load")
                return true;
            Path p;
            if (!adapter.empty())
                p = host.home / "runs" / slug(adapter) / "adapter.lfa";
            return engine.generate(c, req.at("messages"), p, control, emit);
        }
        if (op == "train" || op == "merge") {
            engine.unload();
            auto job = req.at("job");
            auto c = job.at("config");
            S id = c.at("id");
            Path folder = runDir(job);
            fs::create_directories(folder);
            auto path = catalog.path(id);
            auto snapshot = folder / "request.json";
            if (fs::exists(snapshot))
                require(readJson(snapshot) == job, "El trabajo original cambió. Crea uno nuevo");
            else
                write(snapshot, dump(job));
            J result;
            if (job.at("hp").at("mode") == "lite") {
                require(op == "train", "Los adaptadores ligeros se aplican al generar");
                require(fs::file_size(path) <= 1536ull * 1024 * 1024,
                        "El modo ligero admite GGUF de hasta 1,5 GiB");
                require(fs::file_size(path) + 384ull * 1024 * 1024 < host.available(),
                        "Falta RAM disponible para entrenamiento ligero");
                c["context"] = std::min(512, integer(c, "context", 128, 131072));
                engine.open(path, c, true);
                try {
                    result = engine.train(c, job, folder, control, emit);
                } catch (...) {
                    engine.unload();
                    throw;
                }
                engine.unload();
            } else {
                require(!host.mobile && bool(host.train), "Este entrenamiento requiere Windows");
                result = host.train(req, folder, control, emit);
                if (op == "merge" && result.at("status") == "done") {
                    Path file = folder / "merged.gguf";
                    auto quant = req.value("quant", "F16");
                    if (quant != "F16") {
                        emit({{"log", "Cuantizando " + quant}});
                        auto q = llama_model_quantize_default_params();
                        if (quant == "Q4_K_M")
                            q.ftype = LLAMA_FTYPE_MOSTLY_Q4_K_M;
                        else if (quant == "Q8_0")
                            q.ftype = LLAMA_FTYPE_MOSTLY_Q8_0;
                        else
                            throw std::runtime_error("Cuantización desconocida");
                        auto target = folder / "quant.gguf";
                        require(llama_model_quantize(file.u8string().c_str(), target.u8string().c_str(),
                                                     &q) == 0,
                                "Error de cuantización");
                        fs::remove(file);
                        file = target;
                    }
                    auto m = catalog.add(file.u8string(), false, "");
                    fs::remove(file);
                    auto &entry = catalog.items().at(m["id"].get<S>());
                    entry["origin"] = job.at("uid");
                    catalog.save();
                    result["model"] = entry;
                    result["quant"] = quant;
                }
            }
            result["date"] = now();
            write(folder / (op + ".json"), dump(result));
            return result;
        }
        throw std::runtime_error("Operación desconocida");
    }
    void work() {
        while (true) {
            J req;
            {
                std::unique_lock<std::mutex> lock(mutex);
                ready.wait(lock, [&] { return leaving || !inbox.empty(); });
                if (leaving)
                    return;
                req = std::move(inbox.front());
                inbox.pop_front();
                control = 0;
            }
            auto id = req.at("rid");
            try {
                auto result =
                    run(req, req.at("op"), [&](J data) { notify({{"rid", id}, {"event", data}}); });
                notify({{"rid", id}, {"value", result}, {"loaded", engine.id}});
            } catch (const std::exception &e) {
                notify({{"rid", id}, {"error", e.what()}, {"loaded", engine.id}});
            }
        }
    }

  public:
    Service(Host h, Emit cb)
        : host(std::move(h)), catalog(host), notify(std::move(cb)), worker([this] { work(); }) {}
    ~Service() {
        leaving = true;
        control = 2;
        ready.notify_all();
        worker.join();
    }
    void pause() { control = 1; }
    void post(J req) {
        auto id = req.at("rid");
        try {
            S op = req.at("op");
            if (op == "control") {
                control = req.value("pause", false) ? 1 : 2;
            } else if (op == "save") {
                S data = dump(req.at("state"));
                require(data.size() <= 64 * 1024 * 1024,
                        "Estado superior a 64 MiB. Reduce el historial o dataset");
                write(host.home / "state.json", data);
            } else {
                std::lock_guard<std::mutex> lock(mutex);
                inbox.push_back(std::move(req));
                ready.notify_one();
                return;
            }
            notify({{"rid", id}, {"value", true}});
        } catch (std::exception &e) {
            notify({{"rid", id}, {"error", e.what()}});
        }
    }
};
} // namespace lf
