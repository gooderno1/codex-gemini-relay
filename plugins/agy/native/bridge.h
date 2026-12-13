#pragma once
#include "base.h"

namespace relay {
// One stdio endpoint per Codex connection. Never share a worker between
// projects or transfer approval tickets, cancellation or replies across pipes.
struct Bridge {
    mutex gate, output;
    shared_ptr<Child> child;
    size_t sent = 0;
    W binary, root;
    S catalog;

    void reply(const S& line) {
        Lock lock(output);
        sendBytes(GetStdHandle(STD_OUTPUT_HANDLE), line + "\n");
    }
    void pump(shared_ptr<Child> worker) {
        eachLine(worker->out, [&](const S& line) {
            if (line.rfind("idle ", 0) == 0) {
                Lock lock(gate);
                // A newer request may already be queued behind this marker.
                if (worker == child && sent == strtoull(line.c_str() + 5, nullptr, 10)) {
                    child.reset();
                    worker->in.reset();
                }
            } else
                reply(line);
            return true;
        });
        Lock lock(gate);
        // A business request must not be silently replayed on worker failure.
        if (child == worker)
            ExitProcess(32);
    }
    void forward(const S& line, bool notification) {
        shared_ptr<Child> target;
        {
            Lock lock(gate);
            if (!child) {
                if (notification)
                    return;
                child = make_shared<Child>();
                sent = 0;
                if (!child->start({binary, root + L"\\server.mjs", L"--stdio-worker"}))
                    ExitProcess(31);
                thread(&Bridge::pump, this, child).detach();
            }
            sent++;
            target = child;
        }
        if (!sendBytes(target->in, line + "\n"))
            ExitProcess(33);
    }
    void initCard(const S& params) {
        auto name = text(get(params, "clientInfo"), "name");
        transform(name.begin(), name.end(), name.begin(), [](unsigned char c) { return char(tolower(c)); });
        for (S tag : {"test", "probe", "verify", "codex-cli"})
            if (name == tag || name.rfind(tag + "-", 0) == 0 || name.rfind(tag + "_", 0) == 0)
                return;
        if (env(L"CODEX_AGY_QUOTA_WORKER") == L"1")
            return;
        Handle active(OpenMutexW(SYNCHRONIZE, FALSE, instance().c_str()));
        if (!active) {
            Child bootstrap;
            bootstrap.start({binary, root + L"\\overlay\\overlay.mjs", L"auto"}, true, false, true);
        }
    }
    int run(const vector<W>& args) {
        if (args.size() != 6)
            return 20;
        binary = args[2];
        root = args[3];
        catalog = readText(args[4]);
        SetEnvironmentVariableW(L"CODEX_AGY_SCOPE", args[5].c_str());
        if (get(catalog, "initialize").empty())
            return 21;
        eachLine(GetStdHandle(STD_INPUT_HANDLE), [&](const S& line) {
            auto method = text(line, "method"), id = get(line, "id");
            if (id.empty()) {
                forward(line, true);
                return true;
            }
            auto result = get(catalog, method);
            if (method == "initialize") {
                auto params = get(line, "params");
                initCard(params);
                S version = text(params, "protocolVersion");
                if (version == "2025-06-18" || version == "2025-03-26" || version == "2024-11-05") {
                    auto pos = result.find("2025-11-25");
                    if (pos != S::npos)
                        result.replace(pos, 10, version);
                }
            }
            if (result.empty())
                forward(line, false);
            else
                reply("{\"jsonrpc\":\"2.0\",\"id\":" + id + ",\"result\":" + result + "}");
            return true;
        });
        shared_ptr<Child> last;
        {
            Lock lock(gate);
            last = child;
            child.reset();
            if (last)
                last->in.reset();
        }
        if (last)
            WaitForSingleObject(last->process, 2000);
        return 0;
    }
};
} // namespace relay
