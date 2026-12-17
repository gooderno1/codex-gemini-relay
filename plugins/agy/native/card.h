#pragma once
#include "data.h"
namespace relay {
struct Card {
    HWND dispatcher = nullptr, host = nullptr;
    Window window;
    Sensor sensor;
    Changes changes;
    S options = "{}", scan, header = "null", prior = "null", cache = "null", mode = "{}", data = "null";
    S previousState, requested, reason = "starting";
    bool fetching = false, reading = false, clicking = false, painting = false, help = false, settings = false,
         menu = false;
    bool showAfter = false, saveInFlight = false, checkingDock = false;
    function<void(S)> dockReply;
    unsigned dockAttempt = 0;
    S dockError, rejectedLayout;
    unsigned epoch = 0, theme = 0;
    atomic<DWORD> settingsId{0};
    ULONGLONG refresh = 0, probe = 0, saveAt = 0, dockUntil = 0, lastReport = 0, readAt = 0, redrawAt = 0;
    RECT lastPanel{};
    ULONGLONG panelAt = 0, switchAt = 0, dialogAt = 0;
    void emit(const S& msg) { sendBytes(GetStdHandle(STD_OUTPUT_HANDLE), msg + "\n"); }
    void warn(const S& s) { emit("{\"warning\":" + quote(s) + "}"); }
    void reset() {
        epoch++;
        prior = "null";
        mode = "{}";
        header = "null";
        probe = 0;
        reading = clicking = false;
    }
    void invalidate() {
        theme++;
        redrawAt = GetTickCount64() + 55;
    }
    void refreshMode(S action = "") {
        if (header == "null" || clicking)
            return;
        if (!action.empty()) {
            epoch++;
            reading = false;
        }
        if (reading)
            return;
        bool write = modeAction(action);
        if (write && (prior == "null" || !yes(mode, "available") || yes(mode, "readOnly") ||
                      text(prior, "token").empty()))
            return;
        reading = true;
        clicking = write;
        auto gen = epoch;
        thread(inspectMode, dispatcher, header, prior, cache, action, [this, gen, write](S result) {
            if (epoch != gen)
                return;
            bool partial = yes(result, "partial");
            if (!partial) {
                reading = clicking = false;
                prior = get(result, "prior", "null");
                cache = get(result, "cache", "null");
                auto next = get(result, "mode");
                if (yes(next, "stale") && write)
                    warn("聊天已切换，请重新操作");
                else if (write && !text(next, "warning").empty())
                    warn(text(next, "warning"));
                int wait = yes(next, "available") || yes(next, "newChat") ? 30000 : 1500;
                if (text(next, "hookState") == "unknown")
                    wait = 3000;
                probe = GetTickCount64() + wait;
            }
            if (!partial || !yes(mode, "available")) {
                auto next = get(result, "mode", "{}");
                // Tokens never enter status replies, renderer inputs or snapshots.
                if (get(next, "token") != "")
                    next = setField(next, "token", "null");
                mode = next;
            }
        }).detach();
    }
    void beginDock(function<void(S)> reply) {
        dockReply = move(reply);
        dockAttempt++;
        rejectedLayout.clear();
        dockUntil = GetTickCount64() + 4500;
        dockError = "请先切回要吸附的 Codex 聊天，再选择吸附";
        sensor.detached = true;
        sensor.wake = true;
    }
    void finishDock(const S& error) {
        auto reply = move(dockReply);
        dockReply = nullptr;
        rejectedLayout.clear();
        sensor.detached = window.separate && !window.tucked;
        if (error.empty() && GetForegroundWindow() != host)
            SetForegroundWindow(host);
        reply(error);
    }
    // Probe and render with the same panel coordinates and actual row counts.
    S layoutRequest(RECT area, int dpi, bool detached, const S& displayMode) const {
        auto pane = detached ? "null" : get(scan, "panel", "null");
        if (pane != "null") {
            auto bounds = rect(pane);
            OffsetRect(&bounds, -area.left, -area.top);
            pane = box(bounds);
        }
        OffsetRect(&area, -area.left, -area.top);
        return "{\"dpi\":" + num(dpi) + ",\"area\":" + box(area) + ",\"panel\":" + pane +
               ",\"data\":" + data + ",\"mode\":" + displayMode;
    }
    void checkDock(HWND h) {
        if (!dockReply || checkingDock || saveInFlight)
            return;
        auto view = text(scan, "view");
        if (!h || view != "chat") {
            rejectedLayout.clear();
            dockError = view == "right-panel" ? "请收起 Codex 右侧栏后重试吸附" :
                        view == "image-preview" ? "请关闭图片预览后重试吸附" :
                                                  "请先切回要吸附的 Codex 聊天，再选择吸附";
            return;
        }
        auto area = client(h);
        auto dpi = (int)GetDpiForWindow(h);
        auto request = layoutRequest(area, dpi, false, mode) + "}";
        if (request == rejectedLayout)
            return;
        dockError = "Codex 聊天窗口空间不足，请放大后重试吸附";
        if (!dpi || width(area) <= 0 || height(area) <= 0)
            return;
        checkingDock = true;
        thread([this, h, request, attempt = dockAttempt] {
            Frame f;
            bool ok = f.make(request);
            post(dispatcher, [this, h, ok, empty = f.empty, attempt, request] {
                checkingDock = false;
                if (!dockReply || attempt != dockAttempt || h != host || !Identity::current(h, true) ||
                    text(scan, "view") != "chat" || saveInFlight ||
                    request != layoutRequest(client(h), GetDpiForWindow(h), false, mode) + "}")
                    return;
                if (!ok)
                    finishDock("未能检查吸附位置，请重试");
                else if (empty)
                    rejectedLayout = request;
                else
                    finishDock("");
            });
        }).detach();
    }
    // The display menu and preferences are separate WinForms processes.
    // Only keep an already visible dock behind our own UI, never another app.
    bool dockBehindDialog() const {
        if (window.separate || !host || !IsWindowVisible(window.card))
            return false;
        HWND fg = GetForegroundWindow();
        if (fg == host) {
            // Settings hides itself before committing the selection. On
            // return, keep the last dock until a fresh scan or the reply.
            return menu || (dialogAt && readAt < dialogAt && GetTickCount64() - dialogAt < 1200);
        }
        if (!Identity::visibleWindow(host))
            return false;
        if (!fg)
            return menu || settings;
        DWORD pid = 0;
        GetWindowThreadProcessId(fg, &pid);
        if (pid && pid == settingsId.load())
            return true;
        Handle process(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid));
        W path(32768, 0);
        DWORD size = (DWORD)path.size();
        return process && QueryFullProcessImageNameW(process, 0, path.data(), &size) &&
               !_wcsicmp(path.c_str(), visual().c_str());
    }
    void readScan(const S& next) {
        auto h = (HWND)(INT_PTR)_strtoi64(get(next, "host").c_str(), nullptr, 10);
        if (!h && dockBehindDialog())
            return;
        if (h && !Identity::current(h, window.separate))
            return;
        readAt = GetTickCount64();
        if (h != host) {
            reset();
            lastPanel = {};
            panelAt = 0;
            host = h;
        }
        scan = next;
        auto hdr = get(scan, "header", "null");
        if (!h || (!window.separate && text(scan, "view") != "chat"))
            hdr = "null";
        if (header != hdr) {
            reset();
            header = hdr;
            if (!window.separate && !h)
                help = false;
            if (hdr != "null")
                mode = "{\"locating\":true}";
        }
        if (hdr == "null" && window.separate && !h)
            mode = "{\"label\":\"打开 Codex 聊天后检查\"}";
        if (!clicking && header != "null" && changes.poll(header)) {
            epoch++;
            reading = false;
            prior = "null";
            probe = 0;
        }
        auto p = get(scan, "panel");
        if (p != "null" && !p.empty()) {
            panelAt = readAt;
            lastPanel = rect(p);
        }
        if (h && text(scan, "view") == "chat" && p == "null" && readAt - panelAt < 1900)
            scan = setField(scan, "panel", box(lastPanel));
        if (!window.tucked && !help && GetTickCount64() >= probe)
            refreshMode();
        checkDock(h);
    }
    void refreshData() {
        if (fetching || GetTickCount64() < refresh)
            return;
        fetching = true;
        refresh = GetTickCount64() + 120000;
        thread(quota, dispatcher, [this](S next) {
            fetching = false;
            if (!get(next, "groups").empty())
                data = next;
            else {
                refresh = GetTickCount64() + 15000;
                warn("额度读取失败，稍后重试");
            }
        }).detach();
    }
    void restore() {
        POINT mouse;
        GetCursorPos(&mouse);
        pair<W, HMONITOR> m = {wide(text(options, "screen")), nullptr};
        if (yes(options, "placed") && yes(options, "remember"))
            EnumDisplayMonitors(nullptr, nullptr, screenByName, (LPARAM)&m);
        auto a = screenInfo(m.second ? m.second : MonitorFromPoint(mouse, MONITOR_DEFAULTTONEAREST)).rcWork;
        window.logical = m.second ? clamp(number(options, "width"), 260, 4000) : 302;
        window.loc = {a.right - 360, a.top + 24};
        window.arranging = true;
        SetWindowPos(window.card, nullptr, window.loc.x, window.loc.y, 10, 10, pin | SWP_NOZORDER);
        int dpi = GetDpiForWindow(window.card);
        if (!dpi)
            dpi = 96;
        double ratio = dpi / double(max(1, number(options, "dpi")));
        window.loc.x = m.second ? a.left + int(round(number(options, "x") * ratio))
                                : a.right - px(window.logical, dpi) - 20;
        if (m.second)
            window.loc.y = a.top + int(round(number(options, "y") * ratio));
        window.arranging = false;
    }
    void apply(S next, bool preview = false, bool resetSize = false, bool open = false) {
        bool was = window.separate;
        options = next;
        window.preview = preview;
        window.top = yes(options, "top");
        bool det = preview || yes(options, "detached");
        if (det != was) {
            help = false;
            switchAt = GetTickCount64();
            if (!det || !Identity::current(host, false))
                reset();
            window.scroll = 0;
        }
        if (!det || open)
            window.tucked = false;
        window.setup(det);
        if (det && (!was || resetSize))
            restore();
        if (det && open && IsIconic(window.card))
            ShowWindow(window.card, SW_RESTORE);
        showAfter = det && open;
        emit("{\"options\":" + options + "}");
        sensor.detached = det && !window.tucked;
        sensor.wake = true;
    }
    void savePosition() {
        saveAt = 0;
        if (!window.separate || !yes(options, "remember") || window.busy() || !IsWindowVisible(window.card))
            return;
        auto info = screenInfo(MonitorFromWindow(window.card, MONITOR_DEFAULTTONEAREST));
        auto r = windowBounds(window.card);
        options = setField(options, "x", num(r.left - info.rcWork.left));
        options = setField(options, "y", num(r.top - info.rcWork.top));
        options = setField(options, "width", num(window.logical));
        options = setField(options, "dpi", num(window.dpi));
        options = setField(options, "screen", q(info.szDevice));
        options = setField(options, "placed", "true");
        auto current = options;
        if (saveInFlight) {
            saveAt = GetTickCount64() + 350;
            return;
        }
        saveInFlight = true;
        thread([this, current] {
            auto result = visualCall(L"save", "{\"settings\":" + current + "}");
            post(dispatcher, [this, result] {
                saveInFlight = false;
                if (result != "ok")
                    warn("未能保存独立窗口位置");
            });
        }).detach();
    }
    void choose(bool detached) {
        if (saveInFlight) {
            warn("正在保存窗口位置，请稍后再试");
            return;
        }
        auto next = setField(options, "detached", flag(detached));
        if (visualCall(L"save", "{\"settings\":" + next + "}") != "ok") {
            warn("无法保存当前显示方式");
            return;
        }
        apply(next, false, false, detached);
    }
    void preferences() {
        if (settings) {
            DWORD id = settingsId.load();
            if (id) {
                AllowSetForegroundWindow(id);
                EnumWindows(restoreDialog, (LPARAM)id);
            }
            return;
        }
        if (dockReply) {
            showAfterSettings = true;
            return;
        }
        settings = true;
        auto request = "{\"settings\":" + options + ",\"detached\":" + flag(window.separate) + "}\n";
        thread([this, request] {
            auto p = make_shared<Child>();
            S result;
            if (p->start({visual(), L"--native-view", L"settings"}, false)) {
                settingsId = p->id;
                AllowSetForegroundWindow(p->id);
                sendBytes(p->in, request);
                eachLine(p->out, [&](const S& line) {
                    if (line == "dock") {
                        post(dispatcher, [this, p] {
                            beginDock([p](const S& error) {
                                sendBytes(p->in, (error.empty() ? "ok" : error) + "\n");
                            });
                        });
                    } else
                        result = line;
                    return true;
                });
            }
            post(dispatcher, [this, result] {
                settings = false;
                settingsId = 0;
                sensor.wake = true;
                if (!get(result, "settings").empty())
                    apply(get(result, "settings"), false, yes(result, "reset"), true);
            });
        }).detach();
    }
    bool showAfterSettings = false;
    void action(S op) {
        if (op == "update") {
            updater();
            return;
        }
        if (op == "settings") {
            preferences();
            return;
        }
        if (op == "open") {
            apply(options, !yes(options, "detached"), false, true);
            return;
        }
        if (op == "close") {
            savePosition();
            window.tucked = true;
            sensor.detached = false;
            window.hide();
            reset();
            if (window.preview)
                apply(options);
            return;
        }
        if (op == "kiroUsage") {
            if ((INT_PTR)ShellExecuteW(nullptr, L"open", L"https://app.kiro.dev/account/usage",
                                       nullptr, nullptr, SW_SHOWNORMAL) <= 32)
                warn("无法打开浏览器，请在 Kiro 账户页面查看用量");
            return;
        }
        if ((op == "display" || op == "models") && !menu) {
            const bool models = op == "models";
            if (models && (!yes(mode, "kiro") || clicking || get(window.drawing.request, "mode") != mode))
                return;
            menu = true;
            RECT where{};
            for (auto& b : window.drawing.buttons)
                if (b.action == op)
                    where = windowBounds(b.handle);
            S request = "{\"x\":" + num(where.left) + ",\"y\":" + num(where.bottom + px(3, window.dpi)) +
                        ",\"dpi\":" + num(window.dpi) + ",\"preview\":" + flag(window.preview) +
                        ",\"detached\":" + flag(window.separate) + ",\"mode\":" + (models ? mode : "null") + "}";
            thread([this, request, models, original = prior] {
                auto result = visualCall(models ? L"models" : L"display", request);
                post(dispatcher, [this, result, models, original] {
                    menu = false;
                    sensor.wake = true;
                    if (models && !result.empty() && (prior != original || !modeAction(result))) {
                        warn("聊天已切换，请重新选择模型");
                        return;
                    }
                    if (!result.empty())
                        action(result);
                });
            }).detach();
            return;
        }
        if (op == "dock" || op == "detach") {
            if (dockReply || (!window.preview && window.separate == (op == "detach")))
                return;
            if (settings) {
                preferences();
                return;
            }
            if (op == "dock" && window.separate) {
                beginDock([this](const S& error) {
                    if (error.empty())
                        choose(false);
                    else
                        warn(error);
                });
                return;
            }
            choose(op == "detach");
            return;
        }
        if (op == "help" || (op == "hook" && text(mode, "hookState") == "action_required")) {
            help = !help;
            window.scroll = 0;
            if (!help)
                refreshMode("refreshHooks");
            return;
        }
        if (op == "hook") {
            if (yes(mode, "locating") || (yes(mode, "newChat") && text(mode, "hookState").empty()))
                return;
            cache = "null";
            probe = 0;
            refreshMode("refreshHooks");
            return;
        }
        if (modeAction(op)) {
            if (!host || get(window.drawing.request, "mode") != mode)
                return;
            // A background scan is useful for display only. A click from our
            // own active card must return focus before both fresh write checks.
            if (window.separate && GetForegroundWindow() == window.card && Identity::current(host, true) &&
                SetForegroundWindow(host) && GetForegroundWindow() != host) {
                // Activation crosses input queues. Give the client a bounded
                // chance to process it before the mandatory foreground check.
                SendMessageTimeoutW(host, WM_NULL, 0, 0, SMTO_ABORTIFHUNG | SMTO_BLOCK, 200, nullptr);
            }
            if (host == GetForegroundWindow())
                refreshMode(op);
            else
                warn("请先切回目标 Codex 聊天，再操作开关");
        }
    }

    void paint() {
        auto now = GetTickCount64();
        auto& w = window;
        if (dockBehindDialog()) {
            if (GetForegroundWindow() != host)
                dialogAt = now;
            return;
        }
        // A long menu visit can outlive the last foreground scan. Leave the
        // inert dock in place briefly while the new reader request completes.
        if (w.previousDock && now - switchAt < 1200 && now - readAt > 3200 &&
            Identity::current(host, false))
            return;
        auto view = text(scan, "view");
        if (host && (!Identity::current(host, w.separate) || now - readAt > 3200)) {
            reset();
            host = nullptr;
            sensor.wake = true;
            if (w.separate)
                mode = "{\"label\":\"打开 Codex 聊天后检查\"}";
        }
        HWND fg = GetForegroundWindow();
        bool focus = host && host == fg;
        if (w.tucked || IsIconic(w.card)) {
            reason = w.tucked ? "tray" : "minimized";
            return;
        }
        if (!w.separate && (!focus || view != "chat" || now - readAt > 2200)) {
            reason = !focus ? "inactive-window" : view == "chat" ? "unverified-view" : view;
            if (IsWindowVisible(w.card))
                w.hide();
            return;
        }
        if (w.drag)
            return;
        RECT area =
            w.separate ? screenInfo(MonitorFromPoint(w.loc, MONITOR_DEFAULTTONEAREST)).rcWork : client(host);
        int dpi = GetDpiForWindow(w.separate ? w.card : host);
        if (!dpi || width(area) < 180 || height(area) < 150) {
            w.hide();
            reason = "no-free-space";
            return;
        }
        w.dpi = dpi;
        refreshData();
        S displayMode = mode;
        if (w.separate && !focus && fg != w.card && yes(mode, "available")) {
            displayMode = setField(displayMode, "readOnly", "true");
            displayMode = setField(displayMode, "background", "true");
        }
        S request = layoutRequest(area, dpi, w.separate, displayMode) + ",\"theme\":" + num(theme) +
                    ",\"changing\":" + flag(clicking) +
                    ",\"settings\":{\"top\":" + flag(w.top) + "},\"help\":" + flag(help) +
                    ",\"detached\":" + flag(w.separate) + ",\"preview\":" + flag(w.preview) +
                    ",\"width\":" + num(w.logical) + ",\"scroll\":" + num(w.scroll) + "}";
        requested = request;
        if (request != w.drawing.request && now >= redrawAt && !painting) {
            painting = true;
            thread([this, request] {
                auto frame = make_shared<Frame>();
                bool ok = frame->make(request);
                post(dispatcher, [this, ok, frame] {
                    painting = false;
                    if (!ok) {
                        window.releaseDock();
                        redrawAt = GetTickCount64() + 3000;
                        warn("额度窗口暂不可用，请检查更新");
                        return;
                    }
                    if (frame->request != requested || yes(frame->request, "detached") != window.separate) {
                        paint();
                        return;
                    }
                    if (yes(frame->request, "help") == help)
                        help = frame->help;
                    window.scroll = min(window.scroll, frame->maxScroll);
                    window.assign(move(*frame));
                    paint();
                });
            }).detach();
        }
        if (w.drawing.empty) {
            reason = w.drawing.request.empty() ? "locating-panel" : "no-free-space";
            return;
        }
        auto r = w.drawing.bounds;
        if (w.separate) {
            w.loc.x = max(area.left, min(w.loc.x, area.right - width(r)));
            w.loc.y = max(area.top, min(w.loc.y, area.bottom - height(r)));
        }
        w.arrange(host, w.separate ? w.loc : POINT{area.left, area.top});
        if (showAfter && w.separate) {
            showAfter = false;
            if (!focus) {
                // The first detached frame can precede the first reader reply.
                SetWindowPos(w.card, HWND_TOP, 0, 0, 0, 0, pin | SWP_NOMOVE | SWP_NOSIZE);
                if (fg && !Identity{}.load(fg))
                    SetForegroundWindow(w.card);
            }
        }
        reason = "";
    }
    void report() {
        auto& w = window;
        auto now = GetTickCount64();
        bool visible = IsWindowVisible(w.card) && !IsIconic(w.card);
        bool switching = w.previousDock && IsWindowVisible(w.previousDock);
        bool shown = reason.empty() && visible;
        S line = "{\"kind\":\"window\",\"mode\":" + quote(switching ? "switching" : shown ? "visible" : "hidden") +
                 ",\"nativeVisible\":" + flag(visible || switching) + ",\"detached\":" + flag(w.separate) +
                 ",\"preview\":" + flag(w.preview) + ",\"data\":" + data;
        if (!shown)
            line += ",\"reason\":" + quote(reason);
        else {
            auto target = [&w](S action) {
                for (auto& b : w.drawing.buttons)
                    if (b.action == action)
                        return flag(IsWindowVisible(b.handle) != FALSE);
                return flag(false);
            };
            auto m = get(w.drawing.request, "mode");
            auto r = windowBounds(w.card);
            auto pane = get(scan, "panel", "null");
            auto mid = WindowFromPoint(POINT{r.left + width(r) / 2, r.top + height(r) / 2});
            line +=
                ",\"bounds\":" + box(r) + ",\"layout\":" + quote(w.drawing.compact ? "compact" : "full") +
                ",\"hostBounds\":" + get(scan, "area", "null") + ",\"dpi\":" + num(w.dpi) +
                ",\"panelBounds\":" + pane +
                ",\"anchorMode\":" + quote(pane == "null" ? "calibrated" : "accessibility") +
                ",\"foregroundMatches\":" + flag(host && host == GetForegroundWindow()) +
                ",\"ownerMatches\":" + flag(host && GetWindow(w.card, GW_OWNER) == host) +
                ",\"aboveOwner\":" + flag(host && above(w.card, host)) +
                ",\"systemTopmost\":" + flag(GetWindowLongPtrW(w.card, GWL_EXSTYLE) & WS_EX_TOPMOST) +
                ",\"clickThrough\":" + flag(host && GetAncestor(mid, GA_ROOT) == host) +
                ",\"helpOpen\":" + flag(w.drawing.help) + ",\"helpTargetVisible\":" + target("help") +
                ",\"settingsVisible\":" + target("settings") + ",\"displayVisible\":" + target("display") +
                ",\"newChat\":" + flag(yes(m, "newChat")) + ",\"modeAvailable\":" + flag(yes(m, "available")) +
                ",\"modeActive\":" + flag(yes(m, "active")) + ",\"modeReadOnly\":" + flag(yes(m, "readOnly")) +
                ",\"hookState\":" + get(m, "hookState", "null") + ",\"hookVisible\":" + target("hook") +
                ",\"fullExecution\":" + flag(yes(m, "fullExecution")) +
                ",\"kiro\":" + flag(yes(m, "kiro")) +
                ",\"fullExecutionVisible\":" + target(yes(m, "kiro") ? "kiroFull" : "fullExecution") +
                ",\"paintedAt\":" + get(get(w.drawing.request, "data"), "checked", "null");
        }
        line += "}";
        if (previousState != line || now - lastReport >= 2500) {
            emit(line);
            previousState = line;
            lastReport = now;
        }
    }
    void tick() {
        auto now = GetTickCount64();
        if (dockReply && now > dockUntil)
            finishDock(dockError);
        if (!dockReply && showAfterSettings) {
            showAfterSettings = false;
            preferences();
        }
        if (saveAt && now >= saveAt)
            savePosition();
        sensor.check();
        paint();
        report();
    }
    static LRESULT CALLBACK events(HWND h, UINT m, WPARAM wp, LPARAM lp) {
        if (m == WM_NCCREATE)
            SetWindowLongPtrW(h, GWLP_USERDATA, (LONG_PTR)((CREATESTRUCTW*)lp)->lpCreateParams);
        auto app = (Card*)GetWindowLongPtrW(h, GWLP_USERDATA);
        if (m == dispatch)
            return perform(lp);
        if (m == WM_TIMER && app) {
            app->tick();
            return 0;
        }
        return DefWindowProcW(h, m, wp, lp);
    }
    int run() {
        dispatcher = create(L"CodexRelayActions", events, WS_EX_TOOLWINDOW, WS_POPUP, nullptr, this);
        sensor.dest = dispatcher;
        sensor.receive = [this](const S& s) { readScan(s); };
        window.click = [this](S op) { action(op); };
        window.key = [this] { return num(epoch) + text(prior, "token"); };
        window.resize = [this] { invalidate(); };
        window.moved = [this] { saveAt = GetTickCount64() + 350; };
        window.setup(false);
        thread([this] { sensor.watch(); }).detach();
        thread([this] {
            eachLine(GetStdHandle(STD_INPUT_HANDLE), [&](S line) {
                post(dispatcher, [this, line] {
                    if (line == "snapshot") {
                        bool ok =
                            reason.empty() && !window.drawing.empty &&
                            visualCall(L"frame", setField(window.drawing.request, "snapshot", "true")) == "ok";
                        emit("{\"capture\":" + flag(ok) + "}");
                    } else if (!line.empty() && line[0] == '{')
                        apply(line, false, true);
                    else
                        action(line);
                });
                return true;
            });
            PostMessageW(dispatcher, WM_QUIT, 0, 0);
        }).detach();
        SetTimer(dispatcher, 1, 100, nullptr);
        return messages();
    }
};
} // namespace relay
