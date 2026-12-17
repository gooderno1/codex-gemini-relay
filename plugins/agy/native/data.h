#pragma once
#include "window.h"

namespace relay {
inline S setField(S obj, const S& name, const S& val) {
    auto pos = obj.find(quote(name) + ":");
    if (pos == S::npos) {
        obj.insert(1, quote(name) + ":" + val + (obj == "{}" ? "" : ","));
        return obj;
    }
    pos += name.size() + 3;
    auto end = valueEnd(obj, pos);
    obj.replace(pos, end - pos, val);
    return obj;
}
inline ULONGLONG stamp(const fs::path& p) {
    WIN32_FILE_ATTRIBUTE_DATA data{};
    if (!GetFileAttributesExW(p.c_str(), GetFileExInfoStandard, &data))
        return 0;
    return ((ULONGLONG)data.ftLastWriteTime.dwHighDateTime << 32) | data.ftLastWriteTime.dwLowDateTime;
}
// A log change can wake a read, never authorize a write. Selection still goes
// through chat-mode.mjs, including its same-title and attached-chat rules.
struct Changes {
    W home = env(L"CODEX_AGY_HOME"), logs = env(L"CODEX_AGY_LOGS"), data = env(L"CODEX_AGY_DATA");
    map<W, long long> offsets;
    ULONGLONG index = 0, mode = 0, global = 0, lastScan = 0;
    int pid = 0;
    bool poll(const S& header) {
        int id = number(header, "pid");
        auto now = GetTickCount64();
        if (!id || now - lastScan < 250)
            return false;
        lastScan = now;
        bool fresh = pid != id;
        pid = id;
        if (fresh)
            offsets.clear();
        auto i = stamp(home + L"\\session_index.jsonl");
        auto m = stamp((data.empty() ? fs::path(folder()).parent_path() : fs::path(data)) / L"mode-changed");
        auto g = yes(header, "newChat") ? stamp(home + L"\\.codex-global-state.json") : 0;
        bool change = i != index || mode != m || global != g;
        index = i;
        mode = m;
        global = g;
        if (text(header, "documentRoute").empty() && !logs.empty()) {
            SYSTEMTIME st{}, utc{};
            GetLocalTime(&st);
            GetSystemTime(&utc);
            for (int j = 0; j < 2; j++) {
                if (j && st.wDay == utc.wDay)
                    continue;
                auto d = j ? utc : st;
                wchar_t part[96];
                swprintf_s(part, L"\\%04u\\%02u\\%02u\\", d.wYear, d.wMonth, d.wDay);
                W prefix = logs + part;
                WIN32_FIND_DATAW info{};
                auto h = FindFirstFileW((prefix + L"*-" + to_wstring(id) + L"-t0-*.log").c_str(), &info);
                if (h == INVALID_HANDLE_VALUE)
                    continue;
                do {
                    W file = prefix + info.cFileName;
                    auto end = ((long long)info.nFileSizeHigh << 32) | info.nFileSizeLow;
                    if (fresh) {
                        offsets[file] = end;
                        continue;
                    }
                    auto& off = offsets[file];
                    if (end == off)
                        continue;
                    if (end < off || end - off > 262144) {
                        off = end;
                        change = true;
                        continue;
                    }
                    ifstream f(file, ios::binary);
                    if (!f)
                        continue;
                    f.seekg(off);
                    S buf((size_t)(end - off), 0);
                    f.read(buf.data(), (streamsize)buf.size());
                    buf.resize((size_t)f.gcount());
                    auto n = buf.rfind('\n');
                    if (n != S::npos) {
                        off += n + 1;
                        if (buf.find("IAB_LIFECYCLE received browser sidebar owner sync ") <= n)
                            change = true;
                    }
                } while (FindNextFileW(h, &info));
                FindClose(h);
            }
        }
        return !fresh && change;
    }
};
struct Sensor {
    HWND dest = nullptr;
    mutex guard;
    shared_ptr<Child> current;
    atomic<ULONGLONG> started{0};
    atomic<bool> wake{false}, detached{false};
    function<void(const S&)> receive;
    void watch() {
        for (;;) {
            auto child = make_shared<Child>();
            if (!child->start({self(), L"--reader"})) {
                Sleep(1000);
                continue;
            }
            {
                Lock lock(guard);
                current = child;
            }
            bool sentDetached = false;
            auto request = [&] {
                started = GetTickCount64();
                sentDetached = detached.load();
                return sendBytes(child->in, sentDetached ? "detached\n" : "scan\n");
            };
            request();
            eachLine(child->out, [&](const S& line) {
                started = 0;
                // An in-flight foreground-only scan can report "inactive"
                // after our popup has closed and the card has taken focus.
                post(dest, [this, line, sentDetached] {
                    if (sentDetached == detached.load())
                        receive(line);
                });
                int n = get(line, "host").empty() ? 15 : 5;
                for (int i = 0; i < n && !wake.exchange(false); i++)
                    Sleep(45);
                return request();
            });
            started = 0;
            child->in.reset();
            Sleep(300);
        }
    }
    void check() {
        auto t = started.load();
        if (t && GetTickCount64() > t + 12000) {
            Lock lock(guard);
            if (current && current->running() && started.load() == t)
                TerminateProcess(current->process, 3);
        }
    }
};
inline bool sameForeground(const S& header) {
    auto h = (HWND)(INT_PTR)_strtoi64(get(header, "hwnd").c_str(), nullptr, 10);
    if (!h || h != GetForegroundWindow())
        return false;
    auto actual = call({self(), L"--reader"}, "force");
    return get(actual, "header") == header && GetForegroundWindow() == h;
}
inline bool modeAction(const S& control) {
    return control == "reception" || control == "fullExecution" || control == "kiro" ||
           control == "kiroFull" || control == "kiroModels" || control.rfind("kiroModel:", 0) == 0;
}
inline void inspectMode(HWND dest, const S& header, const S& prior, const S& cache, const S& control,
                        function<void(S)> done) {
    auto token = modeAction(control) ? get(prior, "token", "null") : "null";
    auto data = "{\"header\":" + header + ",\"prior\":" + prior + ",\"cache\":" + cache +
                ",\"token\":" + token + ",\"control\":" + quote(control) + "}\n";
    bool final = false;
    Child worker;
    if ((token == "null" || sameForeground(header)) &&
        worker.start({node(), (fs::path(entry()).parent_path() / L"native-data.mjs").wstring()})) {
        sendBytes(worker.in, data);
        eachLine(worker.out, [&](const S& line) {
            if (yes(line, "confirm"))
                return sendBytes(worker.in, sameForeground(header) ? "{\"ok\":true}\n" : "{\"ok\":false}\n");
            if (get(line, "mode").empty())
                return true;
            final = !yes(line, "partial");
            post(dest, [done, line] { done(line); });
            if (final)
                worker.in.reset();
            return true;
        });
    }
    if (!final)
        post(dest, [done] { done("{\"mode\":{\"available\":false,\"stale\":true}}"); });
}
inline void quota(HWND dest, function<void(S)> done) {
    auto data = call({node(), (fs::path(entry()).parent_path() / L"native-data.mjs").wstring()},
                     "{\"kind\":\"quota\"}");
    post(dest, [done, data] { done(data); });
}
inline BOOL CALLBACK screenByName(HMONITOR screen, HDC, LPRECT, LPARAM arg) {
    auto p = (pair<W, HMONITOR>*)arg;
    MONITORINFOEXW info{};
    info.cbSize = sizeof(info);
    GetMonitorInfoW(screen, &info);
    if (p->first == info.szDevice) {
        p->second = screen;
        return FALSE;
    }
    return TRUE;
}
inline MONITORINFOEXW screenInfo(HMONITOR m) {
    MONITORINFOEXW info{};
    info.cbSize = sizeof(info);
    GetMonitorInfoW(m, &info);
    return info;
}
inline BOOL CALLBACK restoreDialog(HWND h, LPARAM pid) {
    DWORD owner = 0;
    GetWindowThreadProcessId(h, &owner);
    if (owner != (DWORD)pid || GetWindow(h, GW_OWNER))
        return TRUE;
    wchar_t title[128] = {};
    GetWindowTextW(h, title, 128);
    if (!wcsstr(title, L"窗口设置"))
        return TRUE;
    ShowWindow(h, SW_RESTORE);
    auto r = windowBounds(h);
    auto area = screenInfo(MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST)).rcWork;
    if (r.left < area.left || r.top < area.top || r.right > area.right || r.bottom > area.bottom)
        SetWindowPos(h, nullptr, area.left + (width(area) - width(r)) / 2,
                     area.top + (height(area) - height(r)) / 2, 0, 0, SWP_NOSIZE | SWP_NOZORDER);
    SetForegroundWindow(h);
    return FALSE;
}
} // namespace relay
