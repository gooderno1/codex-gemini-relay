#pragma once
#include "base.h"
#include <dwmapi.h>
#include <ole2.h>
#include <uiautomation.h>
#include <wrl/client.h>

namespace relay {
using Microsoft::WRL::ComPtr;
using El = ComPtr<IUIAutomationElement>;
using Cond = ComPtr<IUIAutomationCondition>;
inline int width(RECT r) {
    return r.right - r.left;
}
inline int height(RECT r) {
    return r.bottom - r.top;
}
inline S box(RECT r) {
    return "[" + num(r.left) + "," + num(r.top) + "," + num(width(r)) + "," + num(height(r)) + "]";
}
inline RECT rect(const S& s) {
    auto a = array(s);
    LONG x = at(a, 0), y = at(a, 1);
    return {x, y, x + at(a, 2), y + at(a, 3)};
}
inline RECT client(HWND h) {
    RECT r{};
    if (h && GetClientRect(h, &r))
        MapWindowPoints(h, nullptr, (POINT*)&r, 2);
    return r;
}
struct Identity {
    HWND hwnd = nullptr;
    DWORD pid = 0;
    long long ticks = 0;
    bool valid() const { return hwnd && pid && ticks; }
    S key() const { return num(pid) + "-" + num(ticks); }
    bool load(HWND h) {
        if (!h || !IsWindowVisible(h) || GetWindow(h, GW_OWNER))
            return false;
        wchar_t cls[64] = {};
        GetClassNameW(h, cls, 64);
        if (wcscmp(cls, L"Chrome_WidgetWin_1"))
            return false;
        DWORD p = 0;
        GetWindowThreadProcessId(h, &p);
        Handle proc(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, p));
        FILETIME start, end, k, u;
        if (!proc || !GetProcessTimes(proc, &start, &end, &k, &u))
            return false;
        long long t = ((long long)start.dwHighDateTime << 32) + start.dwLowDateTime + 504911232000000000LL;
        if (pid != p || ticks != t) {
            W path(32768, 0);
            DWORD size = (DWORD)path.size();
            if (!QueryFullProcessImageNameW(proc, 0, path.data(), &size))
                return false;
            path.resize(size);
            auto exe = fs::path(path).filename().wstring();
            if ((_wcsicmp(exe.c_str(), L"ChatGPT.exe") && _wcsicmp(exe.c_str(), L"Codex.exe")) ||
                path.find(L"\\WindowsApps\\OpenAI.Codex_") == W::npos)
                return false;
            pid = p;
            ticks = t;
        }
        hwnd = h;
        return true;
    }
    static bool visibleWindow(HWND h) {
        DWORD cloaked = 0;
        return h && IsWindowVisible(h) && !IsIconic(h) &&
               SUCCEEDED(DwmGetWindowAttribute(h, DWMWA_CLOAKED, &cloaked, sizeof(cloaked))) && !cloaked;
    }
    // Prefer the actual foreground client. A detached card can cover it or
    // take focus itself. Only reuse a verified window of the same process,
    // or select a single unambiguous visible client on cold start.
    static Identity select(const Identity& previous, bool detached) {
        Identity next = previous;
        HWND fg = GetForegroundWindow();
        if (next.load(fg) && visibleWindow(fg))
            return next;
        if (!detached || !fg)
            return {};
        if (previous.valid() && visibleWindow(previous.hwnd) && next.load(previous.hwnd) &&
            next.pid == previous.pid && next.ticks == previous.ticks)
            return next;
        Identity only;
        EnumWindows([](HWND h, LPARAM data) -> BOOL {
            Identity candidate;
            if (!candidate.load(h) || !visibleWindow(h))
                return TRUE;
            auto& found = *reinterpret_cast<Identity*>(data);
            if (found.valid()) {
                found = {};
                return FALSE;
            }
            found = candidate;
            return TRUE;
        }, (LPARAM)&only);
        return only;
    }
    static bool current(HWND h, bool detached) {
        if (!visibleWindow(h))
            return false;
        HWND fg = GetForegroundWindow();
        return h == fg || (detached && fg && !Identity{}.load(fg));
    }
};
inline BOOL CALLBACK findClient(HWND h, LPARAM data) {
    return !reinterpret_cast<Identity*>(data)->load(h);
}
inline S desktopKey() {
    Identity client;
    EnumWindows(findClient, (LPARAM)&client);
    return client.valid() ? client.key() : "";
}
inline W nameOf(El e, bool classes = false) {
    if (!e)
        return {};
    BSTR str = nullptr;
    HRESULT hr = classes ? e->get_CurrentClassName(&str) : e->get_CurrentName(&str);
    if (FAILED(hr) || !str)
        return {};
    W result(str, SysStringLen(str));
    SysFreeString(str);
    return result;
}
inline bool visible(El e) {
    BOOL off = TRUE;
    return e && SUCCEEDED(e->get_CurrentIsOffscreen(&off)) && !off;
}
inline RECT boundsOf(El e) {
    RECT r{};
    if (e)
        e->get_CurrentBoundingRectangle(&r);
    return r;
}
inline bool has(const W& cls, const W& word) {
    return (L" " + cls + L" ").find(L" " + word + L" ") != W::npos;
}
inline Cond prop(IUIAutomation* ui, PROPERTYID attr, VARIANT v) {
    Cond c;
    ui->CreatePropertyCondition(attr, v, &c);
    return c;
}
struct Scan {
    ComPtr<IUIAutomation> ui;
    ComPtr<IUIAutomationTreeWalker> walker, raw;
    Cond toolbar, items, buttons, signals, headings;
    Identity host, lastActive;
    El root, bar, panel, title;
    ULONGLONG renew = 0, relocate = 0, nextHeader = 0;
    S lastHeader;
    W lastTitle;
    Cond named(initializer_list<const wchar_t*> names) {
        vector<Cond> hold;
        vector<IUIAutomationCondition*> ptr;
        for (auto name : names) {
            VARIANT v{};
            v.vt = VT_BSTR;
            v.bstrVal = SysAllocString(name);
            hold.push_back(prop(ui.Get(), UIA_NamePropertyId, v));
            ptr.push_back(hold.back().Get());
            VariantClear(&v);
        }
        Cond c;
        ui->CreateOrConditionFromNativeArray(ptr.data(), (int)ptr.size(), &c);
        return c;
    }
    Cond kind(CONTROLTYPEID type) {
        VARIANT v{};
        v.vt = VT_I4;
        v.lVal = type;
        return prop(ui.Get(), UIA_ControlTypePropertyId, v);
    }
    bool init() {
        if (FAILED(CoCreateInstance(__uuidof(CUIAutomation), nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&ui))))
            return false;
        ui->get_ControlViewWalker(&walker);
        ui->get_RawViewWalker(&raw);
        toolbar = named({L"聊天工具栏", L"Chat toolbar", L"聊天工具列"});
        buttons = kind(UIA_ButtonControlTypeId);
        Cond sub;
        ui->CreateOrCondition(buttons.Get(), kind(UIA_TextControlTypeId).Get(), &sub);
        ui->CreateOrCondition(sub.Get(), kind(UIA_ImageControlTypeId).Get(), &items);
        signals =
            named({L"显示标签页", L"顯示分頁", L"Show tabs", L"隐藏标签页", L"隱藏分頁", L"Hide tabs",
                   L"关闭图片预览", L"关闭图像预览", L"關閉圖片預覽", L"關閉圖像預覽", L"Close image preview",
                   L"图片预览", L"图像预览", L"圖片預覽", L"圖像預覽", L"Image preview"});
        auto labels = named({L"来源", L"來源", L"更改", L"变更", L"變更", L"输出内容", L"輸出內容", L"Sources",
                             L"Changes", L"Outputs"});
        ui->CreateAndCondition(buttons.Get(), labels.Get(), &headings);
        return walker && raw && toolbar && items && buttons && headings && signals;
    }
    static vector<El> all(El parent, Cond c) {
        ComPtr<IUIAutomationElementArray> list;
        vector<El> out;
        int n = 0;
        if (parent && SUCCEEDED(parent->FindAll(TreeScope_Descendants, c.Get(), &list)) && list)
            list->get_Length(&n);
        for (int i = 0; i < n; i++) {
            El e;
            if (SUCCEEDED(list->GetElement(i, &e)) && e)
                out.push_back(e);
        }
        return out;
    }
    static CONTROLTYPEID type(El e) {
        CONTROLTYPEID id = 0;
        if (e)
            e->get_CurrentControlType(&id);
        return id;
    }
    static El parent(El e, IUIAutomationTreeWalker* w) {
        El p;
        if (e)
            w->GetParentElement(e.Get(), &p);
        return p;
    }
    static W route(El document) {
        VARIANT v{};
        W result;
        if (document && SUCCEEDED(document->GetCurrentPropertyValueEx(UIA_ValueValuePropertyId, TRUE, &v)) &&
            v.vt == VT_BSTR && v.bstrVal) {
            W url(v.bstrVal);
            if (url.rfind(L"app://-/", 0) == 0) {
                if (url.rfind(L"app://-/local/", 0) == 0)
                    result = url.substr(7, url.find(L'#') - 7);
                else if (url.find(L"#/local/") != W::npos)
                    result = url.substr(url.find(L"#/local/") + 1);
            }
        }
        VariantClear(&v);
        return result;
    }
    bool picker(El doc, W& project) {
        bool found = false;
        for (auto& e : all(doc, buttons)) {
            if (!visible(e))
                continue;
            W name = nameOf(e), cls = nameOf(e, true), candidate;
            bool ok = false;
            if (has(cls, L"text-conversation-title"))
                continue;
            if (name == L"选择项目" || name == L"選擇專案" || name == L"Choose project")
                ok = true;
            for (W prefix : {L"切换项目：", L"切换项目:", L"變更專案：", L"Change project:"})
                if (name.rfind(prefix, 0) == 0) {
                    candidate = name.substr(prefix.size());
                    ok = true;
                }
            if (!ok && has(cls, L"cursor-interaction") && has(cls, L"align-baseline") &&
                has(cls, L"decoration-dotted") && has(cls, L"underline-offset-4")) {
                candidate = name;
                ok = true;
            }
            if (!ok)
                continue;
            candidate.erase(0, candidate.find_first_not_of(L" \t"));
            candidate.erase(candidate.find_last_not_of(L" \t?？") + 1);
            if (found && project != candidate) {
                project.clear();
                return false;
            }
            found = true;
            project = candidate;
        }
        return found;
    }
    S header(bool force) {
        auto now = GetTickCount64();
        if (!force && !lastHeader.empty() && now < nextHeader && visible(title) && nameOf(title) == lastTitle)
            return lastHeader;
        lastHeader.clear();
        title.Reset();
        nextHeader = now + 1200;
        if (force || !visible(bar)) {
            bar.Reset();
            for (auto& e : all(root, toolbar))
                if (visible(e)) {
                    bar = e;
                    break;
                }
        }
        El doc = bar;
        for (int i = 0; i < 40 && doc && type(doc) != UIA_DocumentControlTypeId; i++)
            doc = parent(doc, walker.Get());
        W path = route(doc), name, project;
        bool isButton = false, draft = false;
        for (auto& e : all(bar, items)) {
            if (!visible(e))
                continue;
            auto label = nameOf(e);
            auto id = type(e);
            if (id == UIA_ButtonControlTypeId) {
                auto cls = nameOf(e, true);
                if (!has(cls, L"text-conversation-title"))
                    continue;
                if (has(cls, L"text-secondary") &&
                    (label.rfind(L"返回 ", 0) == 0 || label.rfind(L"Back to ", 0) == 0))
                    continue;
                if (isButton || label.empty())
                    return "null";
                isButton = true;
            }
            if (id == UIA_ImageControlTypeId) {
                for (W prefix : {L"项目：", L"项目:", L"Project:", L"專案："})
                    if (label.rfind(prefix, 0) == 0)
                        project = label.substr(prefix.size());
            } else if (label.find_first_not_of(L" \t\r\n") != W::npos) {
                if (!name.empty() && name != label)
                    return "null";
                name = label;
                title = e;
            }
        }
        if (name.empty() && !isButton && (path.empty() || path.rfind(L"/local/client-new-thread:", 0) == 0)) {
            project.clear();
            draft = picker(doc ? doc : root, project) || !path.empty();
        }
        if (name.empty() && !draft) {
            bar.Reset();
            return "null";
        }
        lastTitle = name;
        return lastHeader = "{\"hwnd\":" + num((INT_PTR)host.hwnd) + ",\"pid\":" + num(host.pid) +
                            ",\"started\":" + num((host.ticks - 621355968000000000LL) / 10000) +
                            ",\"title\":" + q(name) + ",\"project\":" + q(project) +
                            ",\"titleButton\":" + flag(isButton) + ",\"newChat\":" + flag(draft) +
                            ",\"documentRoute\":" + (path.empty() ? "null" : q(path)) + "}";
    }

    S surface(RECT area, double scale) {
        S result = "unverified-view";
        for (auto& e : all(root, signals)) {
            RECT r = boundsOf(e), hit{};
            if (!IntersectRect(&hit, &area, &r) || !visible(e))
                continue;
            W name = nameOf(e);
            auto id = type(e);
            if (id == UIA_WindowControlTypeId || id == UIA_PaneControlTypeId || id == UIA_GroupControlTypeId) {
                if ((name == L"图片预览" || name == L"图像预览" || name == L"圖片預覽" || name == L"圖像預覽" ||
                     name == L"Image preview") &&
                    width(r) >= width(area) * .35 && height(r) >= height(area) * .35)
                    return "image-preview";
                continue;
            }
            if (id != UIA_ButtonControlTypeId && id != UIA_CheckBoxControlTypeId)
                continue;
            if (name.rfind(L"关闭", 0) == 0 || name.rfind(L"關閉", 0) == 0 || name == L"Close image preview")
                return "image-preview";
            if (r.top > area.top + 120 * scale || r.top < area.top - 2)
                continue;
            if (name == L"隐藏标签页" || name == L"隱藏分頁" || name == L"Hide tabs") {
                result = "right-panel";
                continue;
            }
            if (name != L"显示标签页" && name != L"顯示分頁" && name != L"Show tabs")
                continue;
            VARIANT v{};
            auto ok = e->GetCurrentPropertyValueEx(UIA_ToggleToggleStatePropertyId, TRUE, &v);
            if (SUCCEEDED(ok)) {
                if (v.vt == VT_I4 && v.lVal == ToggleState_On)
                    result = "right-panel";
                else if (result != "right-panel" && (v.vt != VT_I4 || v.lVal == ToggleState_Off))
                    result = "chat";
            }
            VariantClear(&v);
        }
        return result;
    }
    RECT locate(RECT area, double scale) {
        auto inside = [&](RECT r) {
            return width(r) >= 100 * scale && width(r) <= width(area) * .58 &&
                   r.right > area.left + width(area) * .55 && r.top >= area.top - 2 &&
                   r.top < area.top + min(270 * scale, height(area) * .55) && r.right <= area.right + 2 &&
                   height(r) >= 28 * scale;
        };
        auto now = GetTickCount64();
        if (now < relocate) {
            if (!panel)
                return {};
            auto r = boundsOf(panel);
            if (visible(panel) && inside(r))
                return r;
        }
        panel.Reset();
        map<S, W> seen;
        long long smallest = LLONG_MAX;
        for (auto& e : all(root, headings)) {
            auto r = boundsOf(e);
            RECT hit{};
            if (r.left + width(r) / 2 < area.left + width(area) * .5 || !IntersectRect(&hit, &r, &area) ||
                !visible(e))
                continue;
            W label = nameOf(e);
            auto child = parent(e, raw.Get());
            for (int i = 0; i < 7 && child; i++) {
                RECT b = boundsOf(child);
                if (width(b) > width(area) * .65)
                    break;
                El up = parent(child, raw.Get());
                if (up && inside(b)) {
                    auto a = boundsOf(up);
                    int tolerance = max(2, (int)ceil(scale)), gap = a.right - b.right;
                    if (abs(b.left - a.left) <= tolerance && abs(b.top - a.top) <= tolerance &&
                        abs(b.bottom - a.bottom) <= tolerance && gap >= 2 * scale && gap <= 30 * scale) {
                        panel = child;
                        relocate = now + 8000;
                        return b;
                    }
                    auto key = box(b);
                    auto size = (long long)width(b) * height(b);
                    if (seen.count(key) && seen[key] != label && size < smallest) {
                        panel = child;
                        smallest = size;
                    } else
                        seen.emplace(key, label);
                }
                child = up;
            }
        }
        relocate = now + (panel ? 8000 : 1000);
        return boundsOf(panel);
    }
    S inspect(bool force, bool detached = false) {
        // Menus can take focus before the card learns that it is detaching.
        // Preserve only the last foreground window identity, never its header.
        Identity fresh = Identity::select(lastActive, detached);
        HWND h = fresh.hwnd;
        if (!h) {
            root.Reset();
            bar.Reset();
            panel.Reset();
            title.Reset();
            host = {};
            return "{\"view\":\"inactive-window\"}";
        }
        if (h == GetForegroundWindow())
            lastActive = fresh;
        auto now = GetTickCount64();
        if (!root || h != host.hwnd || fresh.ticks != host.ticks || renew <= now || force) {
            root.Reset();
            bar.Reset();
            panel.Reset();
            title.Reset();
            host = fresh;
            renew = now + 15000;
            relocate = 0;
            if (FAILED(ui->ElementFromHandle(h, &root)) || !root)
                return "{\"view\":\"unverified-view\"}";
        }
        auto area = client(h);
        int dpi = (int)GetDpiForWindow(h);
        auto scale = dpi / 96.;
        auto view = surface(area, scale);
        auto hdr = header(force);
        auto p = view == "chat" ? locate(area, scale) : RECT{};
        if (view != "chat") {
            panel.Reset();
            relocate = 0;
        }
        if (!Identity::current(h, detached))
            return "{\"view\":\"inactive-window\"}";
        return "{\"view\":" + quote(view) + ",\"host\":" + num((INT_PTR)h) + ",\"area\":" + box(area) +
               ",\"dpi\":" + num(dpi) + ",\"panel\":" + (width(p) > 0 ? box(p) : "null") +
               ",\"header\":" + hdr + "}";
    }
};

inline int runReader(bool probe) {
    if (FAILED(CoInitializeEx(nullptr, COINIT_MULTITHREADED)))
        return 2;
    Scan scan;
    if (!scan.init())
        return 3;
    if (probe) {
        auto s = scan.inspect(true), hdr = get(s, "header");
        S summary = "{\"view\":" + get(s, "view") + ",\"panel\":" + get(s, "panel", "null") +
                    ",\"area\":" + get(s, "area", "null") + ",\"title\":" + flag(!text(hdr, "title").empty()) +
                    ",\"newChat\":" + flag(yes(hdr, "newChat")) +
                    ",\"titleButton\":" + flag(yes(hdr, "titleButton")) +
                    ",\"route\":" + flag(!text(hdr, "documentRoute").empty()) + "}\n";
        return sendBytes(GetStdHandle(STD_OUTPUT_HANDLE), summary) ? 0 : 4;
    }
    eachLine(GetStdHandle(STD_INPUT_HANDLE), [&](const S& line) {
        return sendBytes(GetStdHandle(STD_OUTPUT_HANDLE), scan.inspect(line == "force", line == "detached") + "\n");
    });
    return 0;
}
} // namespace relay
