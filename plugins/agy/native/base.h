#pragma once
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <shellapi.h>
#include <windowsx.h>
#include <algorithm>
#include <atomic>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace relay {
using namespace std;
namespace fs = std::filesystem;
using W = wstring;
using S = string;
using Lock = lock_guard<mutex>;
inline W wide(const S& s) {
    int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, s.data(), int(s.size()), nullptr, 0);
    W r(n, 0);
    if (n)
        MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, s.data(), int(s.size()), r.data(), n);
    return r;
}
inline S utf(const W& w) {
    int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), int(w.size()), nullptr, 0, nullptr, nullptr);
    S r(n, 0);
    if (n)
        WideCharToMultiByte(CP_UTF8, 0, w.data(), int(w.size()), r.data(), n, nullptr, nullptr);
    return r;
}
inline W env(const wchar_t* name) {
    DWORD n = GetEnvironmentVariableW(name, nullptr, 0);
    if (!n)
        return {};
    W s(n, 0);
    s.resize(GetEnvironmentVariableW(name, s.data(), n));
    return s;
}
inline S quote(const S& s) {
    S out = "\"";
    for (unsigned char c : s) {
        if (c == '\\' || c == '"')
            out += '\\';
        if (c < 32) {
            char code[8];
            sprintf_s(code, "\\u%04x", c);
            out += code;
        } else
            out += c;
    }
    return out + '"';
}
inline S q(const W& w) {
    return quote(utf(w));
}
inline S flag(bool b) {
    return b ? "true" : "false";
}
inline S num(long long n) {
    return to_string(n);
}

// Read individual members without reserializing RPC payloads (including IDs).
// All request bodies go to the JS implementation byte-for-byte.
inline size_t spaces(const S& s, size_t i) {
    return s.find_first_not_of(" \r\n\t", i);
}
inline size_t valueEnd(const S& s, size_t i) {
    if (i >= s.size())
        return S::npos;
    if (s[i] != '{' && s[i] != '[' && s[i] != '"')
        return s.find_first_of(" \t\r\n,]}", i);
    int d = 0;
    bool str = false;
    for (; i < s.size(); i++) {
        char c = s[i];
        if (str && c == '\\') {
            ++i;
            continue;
        }
        if (c == '"')
            str = !str;
        else if (!str) {
            if (c == '{' || c == '[')
                d++;
            if (c == '}' || c == ']')
                d--;
        }
        if (!str && !d)
            return i + 1;
    }
    return S::npos;
}
inline S decode(const S& raw) {
    if (raw.size() < 2 || raw.front() != '"' || raw.back() != '"')
        return {};
    W s = wide(raw), v;
    for (size_t i = 1; i + 1 < s.size(); i++) {
        if (s[i] != '\\') {
            v += s[i];
            continue;
        }
        wchar_t c = s[++i];
        if (c == 'u' && i + 4 < s.size()) {
            v += wchar_t(wcstoul(s.substr(i + 1, 4).c_str(), nullptr, 16));
            i += 4;
        } else
            v += c == 't' ? '\t' : c == 'n' ? '\n' : c == 'r' ? '\r' : c == 'b' ? '\b' : c == 'f' ? '\f' : c;
    }
    return utf(v);
}
inline S get(const S& s, const S& name, const S& def = "") {
    size_t i = spaces(s, 0);
    if (i >= s.size() || s[i] != '{')
        return def;
    while ((i = spaces(s, i + 1)) < s.size() && s[i] == '"') {
        auto end = valueEnd(s, i);
        if (end >= s.size())
            break;
        bool matches = decode(s.substr(i, end - i)) == name;
        i = spaces(s, end);
        if (i >= s.size() || s[i] != ':')
            break;
        i = spaces(s, i + 1);
        end = valueEnd(s, i);
        if (end == S::npos)
            break;
        if (matches)
            return s.substr(i, end - i);
        i = spaces(s, end);
        if (i >= s.size() || s[i] != ',')
            break;
    }
    return def;
}
inline vector<S> array(const S& s) {
    vector<S> out;
    for (size_t i = 0; i < s.size() && (s[i] == '[' || s[i] == ',');) {
        auto start = spaces(s, i + 1), end = valueEnd(s, start);
        if (end == S::npos || end <= start)
            break;
        out.push_back(s.substr(start, end - start));
        i = spaces(s, end);
    }
    return out;
}
inline S text(const S& s, const char* k) {
    return decode(get(s, k));
}
inline bool yes(const S& s, const char* k) {
    return get(s, k) == "true";
}
inline int number(const S& s, const char* k) {
    return atoi(get(s, k).c_str());
}
inline int at(const vector<S>& a, size_t i) {
    return i < a.size() ? atoi(a[i].c_str()) : 0;
}
inline S readText(const fs::path& path) {
    ifstream f(path, ios::binary);
    return S(istreambuf_iterator<char>(f), {});
}
struct Handle {
    HANDLE h = nullptr;
    Handle() = default;
    Handle(HANDLE h) : h(h) {}
    ~Handle() { reset(); }
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
    operator HANDLE() const { return h; }
    explicit operator bool() const { return h != nullptr && h != INVALID_HANDLE_VALUE; }
    void reset(HANDLE p = nullptr) {
        if (*this)
            CloseHandle(h);
        h = p;
    }
};
inline bool sendBytes(HANDLE h, const S& msg) {
    for (size_t pos = 0; pos < msg.size();) {
        DWORD n = 0;
        if (!WriteFile(h, msg.data() + pos, (DWORD)min<size_t>(msg.size() - pos, 65536), &n, nullptr) || !n)
            return false;
        pos += n;
    }
    return true;
}
template <class F> void eachLine(HANDLE h, F fn) {
    char block[8192];
    S buf;
    DWORD n;
    while (ReadFile(h, block, sizeof(block), &n, nullptr) && n) {
        buf.append(block, n);
        size_t i = 0, j;
        while ((j = buf.find('\n', i)) != S::npos) {
            auto line = buf.substr(i, j - i);
            if (!line.empty() && line.back() == '\r')
                line.pop_back();
            if (!fn(line))
                return;
            i = j + 1;
        }
        if (i)
            buf.erase(0, i);
    }
    if (!buf.empty())
        fn(buf);
}
inline W argument(const W& s) {
    W r = L"\"";
    size_t slash = 0;
    for (wchar_t c : s) {
        if (c == '\\') {
            slash++;
            continue;
        }
        r.append(c == '"' ? slash * 2 + 1 : slash, '\\');
        slash = 0;
        r += c;
    }
    r.append(slash * 2, '\\');
    return r + L"\"";
}
inline W self() {
    W p(32768, 0);
    p.resize(GetModuleFileNameW(nullptr, p.data(), (DWORD)p.size()));
    return p;
}
inline DWORD session() {
    DWORD s = 0;
    ProcessIdToSessionId(GetCurrentProcessId(), &s);
    return s;
}
struct Child {
    Handle process, in, out;
    DWORD id = 0;
    bool start(const vector<W>& args, bool hidden = true, bool pipe = true, bool detach = false) {
        if (args.empty() || args.front().empty())
            return false;
        W cmd;
        for (auto& arg : args) {
            if (!cmd.empty())
                cmd += ' ';
            cmd += argument(arg);
        }
        STARTUPINFOEXW info = {};
        info.StartupInfo.cb = sizeof(info);
        Handle input, output, err;
        vector<char> storage;
        if (pipe) {
            SECURITY_ATTRIBUTES sa = {sizeof(sa), nullptr, TRUE};
            if (!CreatePipe(&input.h, &in.h, &sa, 0) || !CreatePipe(&out.h, &output.h, &sa, 0))
                return false;
            SetHandleInformation(in, HANDLE_FLAG_INHERIT, 0);
            SetHandleInformation(out, HANDLE_FLAG_INHERIT, 0);
            err.reset(CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_WRITE | FILE_SHARE_READ, &sa, OPEN_EXISTING,
                                  0, nullptr));
            HANDLE handles[] = {input, output, err};
            SIZE_T size = 0;
            InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
            storage.resize(size);
            info.lpAttributeList = (LPPROC_THREAD_ATTRIBUTE_LIST)storage.data();
            if (!InitializeProcThreadAttributeList(info.lpAttributeList, 1, 0, &size))
                return false;
            if (!UpdateProcThreadAttribute(info.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles,
                                           sizeof(handles), nullptr, nullptr)) {
                DeleteProcThreadAttributeList(info.lpAttributeList);
                return false;
            }
            info.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            info.StartupInfo.hStdInput = input;
            info.StartupInfo.hStdOutput = output;
            info.StartupInfo.hStdError = err;
        }
        PROCESS_INFORMATION p = {};
        DWORD flags = EXTENDED_STARTUPINFO_PRESENT | (detach   ? DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
                                                      : hidden ? CREATE_NO_WINDOW
                                                               : 0);
        bool ok = CreateProcessW(args[0].c_str(), cmd.data(), nullptr, nullptr, pipe, flags, nullptr, nullptr,
                                 &info.StartupInfo, &p) != 0;
        if (pipe)
            DeleteProcThreadAttributeList(info.lpAttributeList);
        if (!ok)
            return false;
        process.reset(p.hProcess);
        id = p.dwProcessId;
        CloseHandle(p.hThread);
        return true;
    }
    bool running() const { return process && WaitForSingleObject(process, 0) == WAIT_TIMEOUT; }
};
inline S call(const vector<W>& args, const S& data) {
    Child child;
    if (!child.start(args))
        return {};
    if (!sendBytes(child.in, data + "\n"))
        return {};
    child.in.reset();
    S reply;
    eachLine(child.out, [&](const S& line) {
        reply += line;
        return true;
    });
    return reply;
}
inline W node() {
    return env(L"CODEX_AGY_CARD_NODE");
}
inline W entry() {
    return env(L"CODEX_AGY_ENTRY");
}
inline W visual() {
    return env(L"CODEX_AGY_CARD_EXE");
}
inline W folder() {
    return fs::path(visual()).parent_path();
}
inline W instance() {
    return L"Local\\CodexGeminiRelay-Native-" + env(L"CODEX_AGY_SCOPE");
}
} // namespace relay
