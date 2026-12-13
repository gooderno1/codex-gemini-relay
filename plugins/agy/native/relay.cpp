#include "bridge.h"
#include "card.h"
#include "tray.h"
using namespace relay;

int WINAPI wWinMain(HINSTANCE, HINSTANCE, LPWSTR, int) {
    if (__argc < 2)
        return 1;
    vector<W> args(__wargv, __wargv + __argc);
    if (args[1] == L"--check")
        return 0;
    if (args[1] == L"--mcp") {
        Bridge bridge;
        ExitProcess(bridge.run(args));
    }
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    if (args[1] == L"--reader" || args[1] == L"--probe")
        return runReader(args[1] == L"--probe");
    if (args[1] == L"--card") {
        Card card;
        ExitProcess(card.run());
    }
    if (args[1] == L"--tray") {
        Tray tray;
        ExitProcess(tray.run(find(args.begin(), args.end(), L"--session") != args.end(),
                             find(args.begin(), args.end(), L"--auto") != args.end()));
    }
    return 1;
}
