#pragma once
#include "window.h"
#include <gdiplus.h>
#include <condition_variable>

namespace relay {
struct Tray {
    HWND hwnd = nullptr;
    NOTIFYICONDATAW icon{};
    ULONGLONG closingSince = 0, pulse = 0;
    UINT created = 0;
    S desktop, options = "{}";
    fs::path paused;
    shared_ptr<Child> card;
    bool closing = false, inMenu = false, retried = false;
    mutex guard;
    condition_variable captured;
    int finished = 0;
    bool saved = false;
    S status = "{\"mode\":\"starting\"}";
    void publish(S state) {
        auto value = "{\"version\":" + q(env(L"CODEX_AGY_RELEASE")) +
                     ",\"trayPid\":" + num(GetCurrentProcessId()) + ",\"cardPid\":" + num(card ? card->id : 0) +
                     ",\"lifetime\":" + quote(yes(options, "resident") ? "windows-session" : "plugin") + "," +
                     state.substr(1);
        Lock lock(guard);
        status = move(value);
    }
    void listen() {
        W name = env(L"CODEX_AGY_PIPE");
        if (name.rfind(L"\\\\.\\pipe\\codex-agy-quota-", 0) != 0)
            return;
        for (;;) {
            Handle client(
                CreateNamedPipeW(name.c_str(), PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
                                 PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                                 1, 65536, 512, 1500, nullptr));
            if (!client) {
                Sleep(100);
                continue;
            }
            if (!ConnectNamedPipe(client, nullptr) && GetLastError() != ERROR_PIPE_CONNECTED)
                continue;
            char b[64];
            DWORD n = 0;
            for (int i = 0; i < 150 && PeekNamedPipe(client, nullptr, 0, nullptr, &n, nullptr) && !n; i++)
                Sleep(10);
            if (!n || !ReadFile(client, b, sizeof(b), &n, nullptr) || !n)
                continue;
            S cmd(b, n);
            cmd.resize(cmd.find_last_not_of("\r\n ") + 1);
            S reply = "{\"error\":\"unknown command\"}";
            if (cmd == "status") {
                Lock lock(guard);
                reply = status;
            }
            if (cmd == "stop")
                reply = "{\"stopping\":true}";
            if (cmd == "snapshot") {
                unique_lock<mutex> lock(guard);
                auto before = finished;
                post(hwnd, [this] { send("snapshot"); });
                bool ok = captured.wait_for(lock, chrono::milliseconds(1550), [&] {
                    return finished != before;
                }) && saved;
                reply = S("{\"file\":") + (ok ? q(folder() + L"\\quota-card.png") : "null") + "}";
            }
            sendBytes(client, reply);
            FlushFileBuffers(client);
            if (cmd == "stop") {
                post(hwnd, [this] { quit(false); });
                return;
            }
        }
    }
    void makeIcon() {
        icon.cbSize = sizeof(icon);
        icon.hWnd = hwnd;
        icon.uID = 1;
        icon.uFlags = NIF_ICON | NIF_MESSAGE | NIF_TIP;
        icon.uCallbackMessage = WM_APP + 4;
        wcscpy_s(icon.szTip, L"Codex Gemini Relay · 订阅额度");
        using namespace Gdiplus;
        GdiplusStartupInput input;
        ULONG_PTR token = 0;
        GdiplusStartup(&token, &input, nullptr);
        {
            int n = max(16, GetSystemMetrics(SM_CXSMICON));
            Bitmap img(n, n);
            Graphics g(&img);
            g.SetSmoothingMode(SmoothingModeAntiAlias);
            g.ScaleTransform(n / 32.f, n / 32.f);
            Pen pen(Color(255, 10, 107, 220), 4);
            pen.SetStartCap(LineCapRound);
            pen.SetEndCap(LineCapRound);
            g.DrawArc(&pen, 3, 11, 16, 16, 10, 300);
            pen.SetColor(Color(255, 0, 181, 164));
            g.DrawArc(&pen, 13, 5, 16, 16, 190, 300);
            img.GetHICON(&icon.hIcon);
        }
        GdiplusShutdown(token);
        Shell_NotifyIconW(NIM_ADD, &icon);
    }
    void warn(const S& message) {
        auto notice = icon;
        notice.uFlags = NIF_INFO;
        notice.dwInfoFlags = NIIF_INFO;
        wcscpy_s(notice.szInfoTitle, L"订阅额度");
        wcsncpy_s(notice.szInfo, wide(message).c_str(), _TRUNCATE);
        Shell_NotifyIconW(NIM_MODIFY, &notice);
    }
    void send(const S& line) {
        if (card)
            sendBytes(card->in, line + "\n");
    }
    void launch() {
        if (closing)
            return;
        if (card && card->running())
            return;
        auto p = make_shared<Child>();
        if (!p->start({self(), L"--card"})) {
            publish("{\"mode\":\"tray-only\"}");
            warn("额度窗口暂不可用，请检查更新");
            return;
        }
        card = p;
        pulse = GetTickCount64();
        send(options);
        thread([this, p] {
            eachLine(p->out, [this, p](const S& line) {
                post(hwnd, [this, line, p] {
                    if (card != p)
                        return;
                    pulse = GetTickCount64();
                    if (get(line, "options") != "")
                        options = get(line, "options");
                    else if (get(line, "capture") != "") {
                        Lock lock(guard);
                        saved = yes(line, "capture");
                        finished++;
                        captured.notify_all();
                    } else if (get(line, "warning") != "")
                        warn(text(line, "warning"));
                    else if (text(line, "kind") == "window")
                        publish(line);
                });
                return true;
            });
            post(hwnd, [this, p] {
                if (card != p || closing)
                    return;
                card.reset();
                publish("{\"mode\":\"tray-only\"}");
                if (!retried) {
                    retried = true;
                    launch();
                } else
                    warn("额度窗口暂不可用，请检查更新");
            });
        }).detach();
    }
    void quit(bool manual) {
        if (closing)
            return;
        closing = true;
        if (manual) {
            auto key = desktopKey();
            if (!key.empty())
                ofstream(paused, ios::binary) << key;
        }
        Shell_NotifyIconW(NIM_DELETE, &icon);
        if (card) {
            card->in.reset();
            if (WaitForSingleObject(card->process, 2500) == WAIT_TIMEOUT)
                TerminateProcess(card->process, 0);
        }
        DestroyIcon(icon.hIcon);
        PostQuitMessage(0);
    }
    void invoke(S action) {
        if (action == "update") {
            updater();
            return;
        }
        if (action == "quit") {
            quit(true);
            return;
        }
        if (action.empty())
            return;
        if (!card) {
            retried = false;
            launch();
        }
        if (card) {
            AllowSetForegroundWindow(card->id);
            send(action);
        }
    }
    void menu() {
        if (inMenu)
            return;
        inMenu = true;
        POINT pt;
        GetCursorPos(&pt);
        SetForegroundWindow(hwnd);
        auto request = "{\"settings\":" + options + ",\"x\":" + num(pt.x) + ",\"y\":" + num(pt.y) +
                       ",\"dpi\":" + num(GetDpiForWindow(hwnd)) + "}";
        thread([this, request] {
            auto result = visualCall(L"menu", request);
            post(hwnd, [this, result] {
                inMenu = false;
                invoke(result);
            });
        }).detach();
    }
    void tick() {
        auto now = GetTickCount64();
        if (card && now > pulse + 14500 && card->running()) {
            TerminateProcess(card->process, 2);
            pulse = now;
        }
        if (yes(options, "resident") || !desktopKey().empty())
            closingSince = 0;
        else if (!closingSince)
            closingSince = now;
        else if (now - closingSince >= 12000)
            quit(false);
    }
    static LRESULT CALLBACK events(HWND h, UINT msg, WPARAM wp, LPARAM lp) {
        if (msg == WM_NCCREATE)
            SetWindowLongPtrW(h, GWLP_USERDATA, (LONG_PTR)((CREATESTRUCTW*)lp)->lpCreateParams);
        auto app = (Tray*)GetWindowLongPtrW(h, GWLP_USERDATA);
        if (msg == dispatch)
            return perform(lp);
        if (app && msg == WM_TIMER) {
            app->tick();
            return 0;
        }
        if (app && msg == WM_APP + 4) {
            if (lp == WM_LBUTTONUP)
                app->invoke("open");
            if (lp == WM_RBUTTONUP)
                app->menu();
            return 0;
        }
        if (app && msg && msg == app->created) {
            Shell_NotifyIconW(NIM_ADD, &app->icon);
            return 0;
        }
        if (app && msg == WM_CLOSE) {
            app->quit(false);
            return 0;
        }
        return DefWindowProcW(h, msg, wp, lp);
    }
    int run(bool resident, bool automatic) {
        if (env(L"CODEX_AGY_SCOPE").empty() || visual().empty() || entry().empty())
            return 1;
        paused = fs::path(folder()) / (L"paused-" + to_wstring(session()) + L".txt");
        if (automatic) {
            desktop = desktopKey();
            for (int i = 0; i < 24 && desktop.empty() && !env(L"CODEX_APP_RUNTIME_CLI_PATH").empty(); i++) {
                Sleep(500);
                desktop = desktopKey();
            }
            if (desktop.empty() || readText(paused) == desktop)
                return 0;
        }
        Handle owner(CreateMutexW(nullptr, FALSE, instance().c_str()));
        auto acquired = WaitForSingleObject(owner, automatic ? 0 : 4500);
        if (acquired != WAIT_OBJECT_0 && acquired != WAIT_ABANDONED)
            return 0;
        DeleteFileW(paused.c_str());
        hwnd = create(L"CodexGeminiRelayTray", events, WS_EX_TOOLWINDOW, WS_POPUP, nullptr, this);
        created = RegisterWindowMessageW(L"TaskbarCreated");
        makeIcon();
        options = "{\"resident\":" + flag(resident) + "}";
        publish("{\"mode\":\"starting\"}");
        thread([this] { listen(); }).detach();
        options = visualCall(L"options", "{\"session\":" + flag(resident) + "}");
        if (options.empty() || options.front() != '{')
            options = "{\"resident\":" + flag(resident) + ",\"remember\":true,\"width\":302}";
        launch();
        SetTimer(hwnd, 1, 1000, nullptr);
        return messages();
    }
};
} // namespace relay
