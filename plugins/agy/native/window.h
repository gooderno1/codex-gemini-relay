#pragma once
#include "base.h"
#include "scanner.h"
#include <commctrl.h>

namespace relay {
constexpr UINT dispatch = WM_APP + 21;
constexpr UINT pin = SWP_NOACTIVATE | SWP_NOOWNERZORDER;
// Window messages carry an index, never a pointer supplied by the sender.
inline mutex pendingLock;
inline map<LPARAM, function<void()>> pending;
inline void post(HWND h, function<void()> job) {
    Lock lock(pendingLock);
    static LPARAM seq = 0;
    pending[++seq] = move(job);
    if (!PostMessageW(h, dispatch, 0, seq))
        pending.erase(seq);
}
inline LRESULT perform(LPARAM arg) {
    function<void()> fn;
    {
        Lock lock(pendingLock);
        auto it = pending.find(arg);
        if (it == pending.end())
            return 0;
        fn = move(it->second);
        pending.erase(it);
    }
    fn();
    return 0;
}
// Each GUI process uses a single UI thread. Share the loaded sizes across
// window recreations, including the tray, taskbar and Alt+Tab icons.
inline HICON relayIcon(int metric, UINT dpi) {
    static map<int, HICON> sizes;
    int pixels = GetSystemMetricsForDpi(metric, dpi ? dpi : GetDpiForSystem());
    auto& h = sizes[pixels];
    if (!h)
        h = (HICON)LoadImageW(GetModuleHandleW(nullptr), MAKEINTRESOURCEW(1), IMAGE_ICON, pixels, pixels, 0);
    return h;
}
inline HWND create(const wchar_t* cls, WNDPROC fn, DWORD extended, DWORD style, HWND owner, void* param) {
    WNDCLASSEXW wc{};
    wc.cbSize = sizeof(wc);
    wc.lpszClassName = cls;
    wc.hInstance = GetModuleHandleW(nullptr);
    wc.lpfnWndProc = fn;
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    wc.hIcon = relayIcon(SM_CXICON, 0);
    wc.hIconSm = relayIcon(SM_CXSMICON, 0);
    RegisterClassExW(&wc);
    return CreateWindowExW(extended, cls, L"", style, 0, 0, 0, 0, owner, nullptr, wc.hInstance, param);
}
inline int messages() {
    MSG m;
    while (GetMessageW(&m, nullptr, 0, 0) > 0) {
        TranslateMessage(&m);
        DispatchMessageW(&m);
    }
    return int(m.wParam);
}
inline S visualCall(const W& op, const S& data) {
    return call({visual(), L"--native-view", op}, data);
}
inline void updater() {
    Child p;
    if (p.start({visual(), L"--update-dialog"}, false, false))
        AllowSetForegroundWindow(p.id);
}
inline int px(double val, int dpi) {
    return (int)nearbyint(val * dpi / 96.0);
}
inline RECT windowBounds(HWND h) {
    RECT r{};
    GetWindowRect(h, &r);
    return r;
}
inline bool above(HWND top, HWND base) {
    for (HWND h = GetWindow(top, GW_HWNDNEXT); h; h = GetWindow(h, GW_HWNDNEXT))
        if (h == base)
            return true;
    return false;
}
inline void moveWindow(HWND h, RECT r, HWND base, bool top, bool owned) {
    auto old = windowBounds(h);
    bool pos = !EqualRect(&old, &r), hidden = !IsWindowVisible(h);
    if (owned && (HWND)GetWindowLongPtrW(h, GWLP_HWNDPARENT) != base)
        SetWindowLongPtrW(h, GWLP_HWNDPARENT, (LONG_PTR)base);
    bool pinned = GetWindowLongPtrW(h, GWL_EXSTYLE) & WS_EX_TOPMOST;
    if (pinned != top)
        SetWindowPos(h, top ? HWND_TOPMOST : HWND_NOTOPMOST, 0, 0, 0, 0, pin | SWP_NOMOVE | SWP_NOSIZE);
    if (hidden || pos)
        SetWindowPos(h, nullptr, r.left, r.top, width(r), height(r), pin | SWP_NOZORDER | SWP_SHOWWINDOW);
    // Keep a normal standalone window above the active Codex window without
    // assigning an owner (which would also minimize it) or pinning it globally.
    if (base && !above(h, base) && (top || !(GetWindowLongPtrW(base, GWL_EXSTYLE) & WS_EX_TOPMOST))) {
        HWND previous = GetWindow(base, GW_HWNDPREV);
        if (previous && (GetWindowLongPtrW(previous, GWL_EXSTYLE) & WS_EX_TOPMOST) && !top)
            previous = HWND_TOP;
        SetWindowPos(h, previous, 0, 0, 0, 0, pin | SWP_NOMOVE | SWP_NOSIZE);
    }
}
struct Button {
    RECT box{};
    W name, hint;
    S action;
    bool enabled = false, hover = false, down = false;
    HWND handle = nullptr;
    size_t hot = 0;
};
struct Frame {
    S request, pixels;
    vector<Button> buttons;
    RECT bounds{};
    int maxScroll = 0;
    bool compact = false, help = false, empty = true;
    bool make(const S& src) {
        Child job;
        if (!job.start({visual(), L"--native-view", L"frame"}) || !sendBytes(job.in, src + "\n"))
            return false;
        job.in.reset();
        S line;
        DWORD n;
        char buffer[16384];
        bool body = false;
        while (ReadFile(job.out, buffer, sizeof(buffer), &n, nullptr) && n) {
            if (!body) {
                line.append(buffer, n);
                size_t pos = line.find('\n');
                if (pos == S::npos) {
                    if (line.size() > 262144)
                        return false;
                    continue;
                }
                pixels = line.substr(pos + 1);
                line.resize(pos);
                body = true;
            } else
                pixels.append(buffer, n);
            if (pixels.size() > 64000000)
                return false;
        }
        if (!body)
            return false;
        request = src;
        if (yes(line, "empty"))
            return true;
        bounds = rect(get(line, "layout"));
        if (width(bounds) <= 0 || height(bounds) <= 0)
            return false;
        compact = yes(line, "compact");
        help = yes(line, "help");
        maxScroll = number(line, "scrollLimit");
        size_t offset = (size_t)width(bounds) * height(bounds) * 4;
        for (auto& item : array(get(line, "targets"))) {
            Button b;
            b.box = rect(get(item, "box"));
            b.action = text(item, "action");
            b.name = wide(text(item, "label"));
            if (b.action == "settings" || b.action == "display" || b.action == "help" || b.action == "close")
                b.name = wide(text(item, "name"));
            b.enabled = yes(item, "enabled");
            b.hint = wide(text(item, "hint"));
            b.hot = offset;
            if (width(b.box) <= 0 || height(b.box) <= 0)
                return false;
            offset += (size_t)width(b.box) * height(b.box) * 4;
            buttons.push_back(move(b));
        }
        empty = false;
        return pixels.size() == offset;
    }
    void paint(HDC dc, Button* target = nullptr) {
        if (empty)
            return;
        BITMAPINFO info{};
        auto& hdr = info.bmiHeader;
        hdr.biSize = sizeof(hdr);
        hdr.biPlanes = 1;
        hdr.biBitCount = 32;
        hdr.biCompression = BI_RGB;
        bool hot = target && target->hover && target->enabled;
        RECT b = hot ? target->box : bounds;
        int x = target && !hot ? -target->box.left : 0, y = target && !hot ? -target->box.top : 0;
        hdr.biWidth = width(b);
        hdr.biHeight = -height(b);
        StretchDIBits(dc, x, y, width(b), height(b), 0, 0, width(b), height(b),
                      pixels.data() + (hot ? target->hot : 0), &info, DIB_RGB_COLORS, SRCCOPY);
    }
};
struct Window {
    HWND card = nullptr, tip = nullptr;
    Frame drawing;
    // While the standalone renderer starts, the old click-through HWND can
    // keep displaying its bitmap. Its button windows are already gone.
    HWND previousDock = nullptr;
    Frame previousFrame;
    bool separate = false, preview = false, top = false, tucked = false, arranging = false, drag = false;
    int dpi = 96, logical = 302, scroll = 0;
    POINT loc{}, edge{};
    RECT startBox{};
    bool leftGrip = false;
    S pressed;
    function<void(S)> click;
    function<void()> resize;
    function<void()> moved;
    function<S()> key;
    function<void()> quit;
    void releaseDock() {
        if (previousDock) {
            DestroyWindow(previousDock);
            previousDock = nullptr;
            previousFrame = Frame();
        }
    }
    void hide() {
        releaseDock();
        for (auto& b : drawing.buttons)
            if (b.handle)
                ShowWindow(b.handle, SW_HIDE);
        if (card && IsWindowVisible(card))
            ShowWindow(card, SW_HIDE);
    }
    void clear() {
        if (tip) {
            DestroyWindow(tip);
            tip = nullptr;
        }
        for (auto& b : drawing.buttons)
            if (b.handle) {
                DestroyWindow(b.handle);
                b.handle = nullptr;
            }
    }
    bool busy() { return drag || IsIconic(card); }
    void setIcons(UINT scale) {
        SendMessageW(card, WM_SETICON, ICON_BIG, (LPARAM)relayIcon(SM_CXICON, scale));
        SendMessageW(card, WM_SETICON, ICON_SMALL, (LPARAM)relayIcon(SM_CXSMICON, scale));
    }
    void setup(bool detached) {
        if (card && separate == detached)
            return;
        arranging = true;
        releaseDock();
        if (card) {
            clear();
            if (detached && !drawing.empty && IsWindowVisible(card)) {
                previousDock = card;
                previousFrame = move(drawing);
            } else
                DestroyWindow(card);
        }
        separate = detached;
        DWORD ex = WS_EX_LAYERED |
                   (separate ? WS_EX_APPWINDOW : WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE);
        card = create(L"CodexAgyQuota", windowProc, ex,
                      WS_POPUP | (separate ? (WS_SYSMENU | WS_MINIMIZEBOX) : 0), nullptr, this);
        SetWindowTextW(card, separate ? L"Codex Gemini Relay" : L"Codex · 订阅额度");
        if (separate)
            setIcons(GetDpiForWindow(card));
        SetLayeredWindowAttributes(card, RGB(255, 0, 255), 255, LWA_COLORKEY);
        drawing = Frame();
        arranging = false;
    }
    void assign(Frame&& frame) {
        clear();
        drawing = move(frame);
        if (drawing.empty) {
            hide();
            return;
        }
        tip = CreateWindowExW(WS_EX_TOPMOST | WS_EX_NOACTIVATE, TOOLTIPS_CLASS, nullptr,
                              WS_POPUP | TTS_ALWAYSTIP | TTS_NOPREFIX, 0, 0, 0, 0, card, nullptr,
                              GetModuleHandleW(nullptr), nullptr);
        SendMessageW(tip, TTM_SETMAXTIPWIDTH, 0, px(420, dpi));
        for (auto& b : drawing.buttons) {
            b.handle = CreateWindowExW(WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW, L"BUTTON", b.name.c_str(),
                                       WS_POPUP | BS_PUSHBUTTON, 0, 0, width(b.box), height(b.box), card,
                                       nullptr, GetModuleHandleW(nullptr), nullptr);
            SetWindowSubclass(b.handle, buttonProc, 1, (DWORD_PTR)this);
            if (!b.hint.empty()) {
                TOOLINFOW ti{};
                ti.cbSize = sizeof(ti);
                ti.uFlags = TTF_IDISHWND | TTF_SUBCLASS;
                ti.hwnd = card;
                ti.uId = (UINT_PTR)b.handle;
                ti.lpszText = b.hint.data();
                SendMessageW(tip, TTM_ADDTOOLW, 0, (LPARAM)&ti);
            }
        }
        InvalidateRect(card, nullptr, FALSE);
    }
    void arrange(HWND parent, POINT origin) {
        if (tucked || drawing.empty || IsIconic(card) || drag)
            return;
        arranging = true;
        RECT r = drawing.bounds;
        OffsetRect(&r, origin.x, origin.y);
        bool pinned = separate ? top : !!(GetWindowLongPtrW(parent, GWL_EXSTYLE) & WS_EX_TOPMOST);
        HWND fg = GetForegroundWindow();
        HWND anchor = !separate || parent == fg ? parent : nullptr;
        // A fresh layout can be ready before the accessibility reader answers.
        // Only use this fast check for stacking, never for a chat binding.
        if (separate && !parent && Identity{}.load(fg))
            anchor = fg;
        moveWindow(card, r, anchor, pinned, !separate);
        for (auto& b : drawing.buttons) {
            RECT p = b.box;
            OffsetRect(&p, r.left, r.top);
            moveWindow(b.handle, p, card, pinned, true);
        }
        UpdateWindow(card);
        if (previousDock && IsWindowVisible(card) && !IsIconic(card))
            releaseDock();
        arranging = false;
    }
    static LRESULT CALLBACK buttonProc(HWND h, UINT m, WPARAM wp, LPARAM lp, UINT_PTR, DWORD_PTR ref) {
        auto& w = *(Window*)ref;
        auto it = find_if(w.drawing.buttons.begin(), w.drawing.buttons.end(),
                          [&](const Button& b) { return b.handle == h; });
        if (it == w.drawing.buttons.end())
            return DefSubclassProc(h, m, wp, lp);
        auto& b = *it;
        switch (m) {
        case WM_MOUSEACTIVATE:
            return MA_NOACTIVATE;
        case WM_ERASEBKGND:
            return 1;
        case WM_PAINT: {
            PAINTSTRUCT ps;
            auto dc = BeginPaint(h, &ps);
            w.drawing.paint(dc, &b);
            EndPaint(h, &ps);
            return 0;
        }
        case WM_PRINTCLIENT:
            w.drawing.paint((HDC)wp, &b);
            return 0;
        case WM_MOUSEMOVE:
            if (!b.hover) {
                b.hover = true;
                TRACKMOUSEEVENT t = {sizeof(t), TME_LEAVE, h, 0};
                TrackMouseEvent(&t);
                InvalidateRect(h, nullptr, FALSE);
            }
            return 0;
        case WM_MOUSELEAVE:
            b.hover = false;
            InvalidateRect(h, nullptr, FALSE);
            return 0;
        case WM_SETCURSOR:
            SetCursor(LoadCursorW(nullptr, b.enabled ? IDC_HAND : IDC_ARROW));
            return TRUE;
        case WM_LBUTTONDOWN:
        case WM_LBUTTONDBLCLK:
            if (b.enabled) {
                w.pressed = w.key();
                b.down = true;
                SetCapture(h);
            }
            return 0;
        case WM_CAPTURECHANGED:
        case WM_CANCELMODE:
            b.down = false;
            return 0;
        case WM_LBUTTONUP: {
            auto p = POINT{GET_X_LPARAM(lp), GET_Y_LPARAM(lp)};
            RECT r;
            GetClientRect(h, &r);
            bool ok = b.down && PtInRect(&r, p) && w.pressed == w.key();
            b.down = false;
            if (GetCapture() == h)
                ReleaseCapture();
            if (ok && b.enabled)
                w.click(b.action);
            return 0;
        }
        case BM_CLICK:
            if (b.enabled)
                w.click(b.action);
            return 0;
        }
        return DefSubclassProc(h, m, wp, lp);
    }
    static LRESULT CALLBACK windowProc(HWND h, UINT m, WPARAM wp, LPARAM lp) {
        if (m == WM_NCCREATE)
            SetWindowLongPtrW(h, GWLP_USERDATA, (LONG_PTR)((CREATESTRUCTW*)lp)->lpCreateParams);
        Window* p = (Window*)GetWindowLongPtrW(h, GWLP_USERDATA);
        if (!p)
            return DefWindowProcW(h, m, wp, lp);
        Window& w = *p;
        if (h == w.previousDock) {
            if (m == WM_NCHITTEST)
                return HTTRANSPARENT;
            if (m == WM_PAINT) {
                PAINTSTRUCT ps;
                auto dc = BeginPaint(h, &ps);
                w.previousFrame.paint(dc);
                EndPaint(h, &ps);
                return 0;
            }
            if (m == WM_NCDESTROY) {
                w.previousDock = nullptr;
                w.previousFrame = Frame();
            }
            return DefWindowProcW(h, m, wp, lp);
        }
        switch (m) {
        case WM_ERASEBKGND:
            return 1;
        case WM_PAINT: {
            PAINTSTRUCT ps;
            auto dc = BeginPaint(h, &ps);
            w.drawing.paint(dc);
            EndPaint(h, &ps);
            return 0;
        }
        case WM_PRINTCLIENT:
            w.drawing.paint((HDC)wp);
            return 0;
        case WM_CLOSE:
            if (w.separate)
                w.click("close");
            return 0;
        case WM_NCHITTEST: {
            if (!w.separate)
                return HTTRANSPARENT;
            POINT pt{GET_X_LPARAM(lp), GET_Y_LPARAM(lp)};
            ScreenToClient(h, &pt);
            if (pt.x >= px(6, w.dpi) && pt.x < width(windowBounds(h)) - px(w.drawing.help ? 62 : 193, w.dpi) &&
                pt.y >= px(4, w.dpi) && pt.y < px(30, w.dpi))
                return HTCAPTION;
            return HTCLIENT;
        }
        case WM_MOUSEWHEEL:
            if (w.separate && w.drawing.maxScroll) {
                w.scroll =
                    clamp(w.scroll - (GET_WHEEL_DELTA_WPARAM(wp) > 0 ? 42 : -42), 0, w.drawing.maxScroll);
                w.resize();
            }
            return 0;
        case WM_MOUSEMOVE:
        case WM_LBUTTONDOWN:
            if (w.separate) {
                int x = GET_X_LPARAM(lp), margin = px(4, w.dpi);
                bool edge = x < margin || x >= width(windowBounds(h)) - margin;
                if (edge || w.drag)
                    SetCursor(LoadCursorW(nullptr, IDC_SIZEWE));
                if (m == WM_LBUTTONDOWN && edge) {
                    w.leftGrip = x < margin;
                    w.drag = true;
                    GetCursorPos(&w.edge);
                    w.startBox = windowBounds(h);
                    SetCapture(h);
                }
                if (w.drag) {
                    POINT at;
                    GetCursorPos(&at);
                    int n =
                        max(px(260, w.dpi), int(width(w.startBox) + (at.x - w.edge.x) * (w.leftGrip ? -1 : 1)));
                    w.logical = (int)round(n * 96. / w.dpi);
                    if (w.leftGrip)
                        w.loc.x = w.startBox.right - n;
                    SetWindowPos(h, nullptr, w.loc.x, w.loc.y, n, height(w.startBox), pin | SWP_NOZORDER);
                }
            }
            break;
        case WM_LBUTTONUP:
        case WM_CAPTURECHANGED:
            if (w.drag) {
                w.drag = false;
                if (GetCapture() == h)
                    ReleaseCapture();
                w.resize();
                w.moved();
            }
            break;
        case WM_SIZE:
            if (wp == SIZE_MINIMIZED)
                for (auto& b : w.drawing.buttons)
                    if (b.handle)
                        ShowWindow(b.handle, SW_HIDE);
            break;
        case WM_MOVE:
            if (!w.arranging && w.separate && IsWindowVisible(h) && !IsIconic(h)) {
                auto r = windowBounds(h);
                w.loc = {r.left, r.top};
                if (!w.drag)
                    w.arrange(nullptr, w.loc);
                w.moved();
            }
            break;
        case WM_DPICHANGED:
            if (w.separate)
                w.setIcons(LOWORD(wp));
            [[fallthrough]];
        case WM_SETTINGCHANGE:
        case WM_THEMECHANGED:
            if (!w.arranging && w.resize)
                w.resize();
            break;
        }
        return DefWindowProcW(h, m, wp, lp);
    }
};
} // namespace relay
