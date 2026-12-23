#include "service.hpp"
#include <webview/webview.h>
#include <shobjidl.h>
#include <winhttp.h>
#include <dxgi.h>
#include "assets.hpp"
using namespace lf;
namespace {
Path home() {
    PWSTR p = nullptr;
    require(SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &p)),
            "No se encontró AppData");
    Path folder(p);
    CoTaskMemFree(p);
    return folder / L"LocalForge";
}
template <class T> struct Com {
    T *p = nullptr;
    ~Com() {
        if (p)
            p->Release();
    }
    T *operator->() { return p; }
};
Path pick(HWND owner, S op) {
    Com<IFileOpenDialog> dialog;
    require(
        SUCCEEDED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_ALL, IID_PPV_ARGS(&dialog.p))),
        "No se pudo abrir el selector");
    DWORD flags = FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_NOCHANGEDIR;
    if (op == "file" || op == "dataset") {
        COMDLG_FILTERSPEC spec = op == "file" ? COMDLG_FILTERSPEC{L"GGUF", L"*.gguf"}
                                              : COMDLG_FILTERSPEC{L"Datos", L"*.jsonl;*.csv;*.txt"};
        flags |= FOS_FILEMUSTEXIST;
        dialog->SetFileTypes(1, &spec);
    } else
        flags |= FOS_PICKFOLDERS;
    dialog->SetOptions(flags);
    if (FAILED(dialog->Show(owner)))
        return {};
    Com<IShellItem> item;
    PWSTR p = nullptr;
    require(SUCCEEDED(dialog->GetResult(&item.p)) &&
                SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &p)),
            "Ruta no disponible");
    Path result(p);
    CoTaskMemFree(p);
    return result;
}
struct Http {
    HINTERNET p;
    explicit Http(HINTERNET h) : p(h) { require(p, "No se pudo abrir la conexión HTTPS"); }
    ~Http() { WinHttpCloseHandle(p); }
};
std::wstring wide(const S &s) {
    auto n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, s.c_str(), -1, nullptr, 0);
    require(n > 0, "Texto UTF-8 no válido");
    std::wstring w(n, 0);
    MultiByteToWideChar(CP_UTF8, 0, s.c_str(), -1, w.data(), n);
    w.pop_back();
    return w;
}
void download(S url, Path dst) {
    auto w = wide(url);
    URL_COMPONENTS u{};
    u.dwStructSize = sizeof(u);
    u.dwHostNameLength = u.dwUrlPathLength = u.dwExtraInfoLength = DWORD(-1);
    require(WinHttpCrackUrl(w.c_str(), 0, 0, &u) && u.nScheme == INTERNET_SCHEME_HTTPS, "URL inválida");
    std::wstring hostname(u.lpszHostName, u.dwHostNameLength), path(u.lpszUrlPath, u.dwUrlPathLength);
    if (u.dwExtraInfoLength)
        path.append(u.lpszExtraInfo, u.dwExtraInfoLength);
    Http session(
        WinHttpOpen(L"LocalForge/0.1", WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, nullptr, nullptr, 0));
    WinHttpSetTimeouts(session.p, 20000, 30000, 30000, 90000);
    Http conn(WinHttpConnect(session.p, hostname.c_str(), u.nPort, 0));
    Http request(WinHttpOpenRequest(conn.p, L"GET", path.c_str(), nullptr, nullptr, nullptr,
                                    WINHTTP_FLAG_SECURE));
    DWORD policy = WINHTTP_OPTION_REDIRECT_POLICY_DISALLOW_HTTPS_TO_HTTP;
    require(WinHttpSetOption(request.p, WINHTTP_OPTION_REDIRECT_POLICY, &policy, sizeof(policy)) &&
                WinHttpSendRequest(request.p, nullptr, 0, nullptr, 0, 0, 0) &&
                WinHttpReceiveResponse(request.p, nullptr),
            "Error de red o certificado HTTPS");
    DWORD code = 0, len = sizeof(code);
    WinHttpQueryHeaders(request.p, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, nullptr, &code,
                        &len, nullptr);
    require(code == 200, "Error HTTP " + std::to_string(code));
    std::ofstream f(dst, std::ios::binary);
    std::vector<char> bytes(128 * 1024);
    DWORD n = 0;
    do {
        require(WinHttpReadData(request.p, bytes.data(), DWORD(bytes.size()), &n),
                "Descarga interrumpida");
        f.write(bytes.data(), n);
        require(f.good(), "No queda espacio para la descarga");
    } while (n);
    f.close();
    require(f.good(), "No se pudo guardar la descarga");
}
uint64_t available() {
    MEMORYSTATUSEX m{};
    m.dwLength = sizeof(m);
    GlobalMemoryStatusEx(&m);
    return m.ullAvailPhys;
}
uint64_t dedicated() {
    Com<IDXGIFactory> factory;
    if (FAILED(CreateDXGIFactory(IID_PPV_ARGS(&factory.p))))
        return 0;
    uint64_t maxBytes = 0;
    for (UINT i = 0;; i++) {
        Com<IDXGIAdapter> adapter;
        if (FAILED(factory->EnumAdapters(i, &adapter.p)))
            break;
        DXGI_ADAPTER_DESC d{};
        if (SUCCEEDED(adapter->GetDesc(&d)))
            maxBytes = std::max<uint64_t>(maxBytes, d.DedicatedVideoMemory);
    }
    return maxBytes;
}
J train(const J &req, Path folder, std::atomic<int> &signal, Emit emit) {
    auto root = home(), python = root / L"Runtime/Scripts/python.exe", worker = root / L"worker.py",
         converter = root / L"converter/convert_hf_to_gguf.py";
    require(fs::exists(python) && fs::exists(converter),
            "Instala el entorno con trainer/install.ps1 antes de usar PEFT");
    write(worker, worker_source);
    for (auto f : {"result.json", "control", "events.jsonl", "failure.log"})
        fs::remove(folder / f);
    auto quote = [](const Path &p) { return L"\"" + p.wstring() + L"\""; };
    auto args = quote(python) + L" -I -X utf8 " + quote(worker) + L" " + quote(folder) +
                (req.at("op") == "train" ? L" train " : L" merge ") + quote(converter);
    STARTUPINFOW startup{};
    startup.cb = sizeof(startup);
    PROCESS_INFORMATION proc{};
    require(CreateProcessW(python.c_str(), args.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW,
                           nullptr, root.c_str(), &startup, &proc),
            "No se pudo ejecutar Python");
    CloseHandle(proc.hThread);
    struct Process {
        HANDLE p;
        ~Process() { CloseHandle(p); }
    } process{proc.hProcess};
    std::streamoff offset = 0;
    int last = 0;
    for (;;) {
        auto status = WaitForSingleObject(process.p, 150);
        if (signal != last) {
            last = signal;
            write(folder / "control", last == 1 ? "pause" : "cancel");
        }
        std::ifstream events(folder / "events.jsonl", std::ios::binary);
        events.seekg(offset);
        S line;
        while (std::getline(events, line) && !events.eof()) {
            offset = events.tellg();
            auto item = J::parse(line, nullptr, false);
            if (!item.is_discarded())
                emit(item);
        }
        if (status == WAIT_OBJECT_0)
            break;
        require(status == WAIT_TIMEOUT, "Proceso de entrenamiento desconectado");
    }
    auto r = readJson(folder / "result.json");
    require(r.contains("status"),
            "Python terminó sin resultado. Comprueba RAM e instalación del entorno");
    require(r.at("status") != "failed", r.value("error", "Error de entrenamiento"));
    return r;
}
} // namespace
int WINAPI WinMain(HINSTANCE, HINSTANCE, LPSTR, int) {
    try {
        llama_backend_init();
        webview::webview window(false, nullptr);
        window.set_title("LocalForge");
        window.set_size(1200, 820, WEBVIEW_HINT_NONE);
        auto root = home();
        auto vram = dedicated();
        auto send = [&](J data) {
            if (data.contains("value") && data["value"].is_object()) {
                auto &val = data["value"];
                if (val.contains("device"))
                    val["device"]["dedicated"] = vram;
                if (val.contains("ram"))
                    val["dedicated"] = vram;
            }
            S code = "window.receive(" + data.dump(-1, ' ', true, J::error_handler_t::replace) + ")";
            window.dispatch([&window, code] { window.eval(code); });
        };
        {
            Service service({root, false, available, download, train}, send);
            window.bind("lfPost", [&](const S &raw) -> S {
                J r;
                try {
                    r = J::parse(raw).at(0);
                    S op = r.at("op");
                    if (op == "file" || op == "dataset" || op == "folder" || op == "base" ||
                        op == "export") {
                        auto p = pick((HWND)window.window().value(), op);
                        if (p.empty()) {
                            send({{"rid", r.at("rid")}, {"value", nullptr}});
                            return "true";
                        }
                        if (op == "export") {
                            auto uid = slug(r.at("uid"));
                            auto run = root / "runs" / uid;
                            bool lite = fs::exists(run / "adapter.lfa");
                            auto dest = p / ("LocalForge-" + uid + (lite ? ".lfa" : ""));
                            require(!fs::exists(dest), "El destino ya existe");
                            fs::copy(run / (lite ? "adapter.lfa" : "adapter"), dest,
                                     fs::copy_options::recursive);
                            send({{"rid", r.at("rid")}, {"value", true}});
                            return "true";
                        }
                        if (op == "base") {
                            send({{"rid", r.at("rid")}, {"value", p.u8string()}});
                            return "true";
                        }
                        r["source"] = p.u8string();
                    }
                    service.post(r);
                } catch (std::exception &e) {
                    if (r.is_object())
                        send({{"rid", r.value("rid", 0)}, {"error", e.what()}});
                }
                return "true";
            });
            window.set_html(html_source);
            window.run();
        }
        llama_backend_free();
        return 0;
    } catch (std::exception &e) {
        MessageBoxW(nullptr, wide(S("LocalForge requiere WebView2. ") + e.what()).c_str(), L"LocalForge",
                    MB_ICONERROR);
        return 1;
    }
}
