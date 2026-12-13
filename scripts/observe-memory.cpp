// One-day passive Windows sample. Takes the exact installed executable name
// and current session, with no UI access or changes to the observed processes.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <psapi.h>
#include <tlhelp32.h>
#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <map>
#include <set>
#include <string>
#include <vector>

struct Memory {
    PROCESS_MEMORY_COUNTERS_EX counters;
    SIZE_T privateWorkingSet, sharedCommit;
};
double readMemory(DWORD pid) {
    const auto handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!handle)
        return 0;
    Memory m{};
    auto ok = GetProcessMemoryInfo(handle, reinterpret_cast<PROCESS_MEMORY_COUNTERS*>(&m), sizeof(m));
    CloseHandle(handle);
    return ok ? m.privateWorkingSet / 1048576. : 0;
}
int wmain(int argc, wchar_t** argv) {
    if (argc != 3 || wcslen(argv[1]) != 34 || _wcsnicmp(argv[1], L"Relay-", 6))
        return 1;
    auto seconds = std::clamp(_wtoi(argv[2]), 1, 86400);
    DWORD session = 0;
    ProcessIdToSessionId(GetCurrentProcessId(), &session);
    FILE* file = nullptr;
    if (_wfopen_s(&file, L"daily.csv", L"wx") || !file)
        return 2;
    fprintf(file, "utc,elapsed_seconds,native_processes,resident_MiB,all_MiB,unreadable\n");
    unsigned samples = 0, active = 0, over = 0;
    double peak = 0, totalPeak = 0, sum = 0, totalSum = 0;
    auto start = GetTickCount64();
    do {
        const auto snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if (snap == INVALID_HANDLE_VALUE) {
            Sleep(1000);
            continue;
        }
        PROCESSENTRY32W e{};
        e.dwSize = sizeof(e);
        std::map<DWORD, DWORD> parents;
        std::set<DWORD> native, conhost;
        if (Process32FirstW(snap, &e))
            do {
                parents[e.th32ProcessID] = e.th32ParentProcessID;
                if (!_wcsicmp(e.szExeFile, argv[1])) {
                    DWORD local;
                    if (ProcessIdToSessionId(e.th32ProcessID, &local) && local == session)
                        native.insert(e.th32ProcessID);
                }
                if (!_wcsicmp(e.szExeFile, L"conhost.exe"))
                    conhost.insert(e.th32ProcessID);
            } while (Process32NextW(snap, &e));
        CloseHandle(snap);
        auto tree = native;
        for (size_t size = 0; size != tree.size();) {
            size = tree.size();
            for (auto pair : parents)
                if (tree.count(pair.second))
                    tree.insert(pair.first);
        }
        double resident = 0, total = 0;
        int missing = 0;
        for (auto id : tree) {
            double size = readMemory(id);
            total += size;
            if (native.count(id) || (conhost.count(id) && native.count(parents[id]))) {
                resident += size;
                if (!size)
                    missing++;
            }
        }
        auto elapsed = (GetTickCount64() - start) / 1000.;
        SYSTEMTIME utc;
        GetSystemTime(&utc);
        fprintf(file, "%04d-%02d-%02dT%02d:%02d:%02dZ,%.3f,%zu,%.3f,%.3f,%d\n", utc.wYear, utc.wMonth, utc.wDay,
                utc.wHour, utc.wMinute, utc.wSecond, elapsed, native.size(), resident, total, missing);
        samples++;
        if (!native.empty() && !missing) {
            active++;
            sum += resident;
            totalSum += total;
            over += resident > 30;
            peak = std::max(peak, resident);
            totalPeak = std::max(totalPeak, total);
        }
        bool done = elapsed >= seconds;
        if (done || samples % 60 == 1) {
            fflush(file);
            FILE* summary = nullptr;
            if (!_wfopen_s(&summary, L"status.json", L"w") && summary) {
                fprintf(summary,
                        "{\"finished\":%s,\"elapsedSeconds\":%.2f,\"samples\":%u,\"activeSamples\":%u,"
                        "\"residentOver30MiB\":%u,\"meanResidentMiB\":%.3f,\"peakResidentMiB\":%.3f,"
                        "\"meanAllMiB\":%.3f,\"peakAllMiB\":%.3f}\n",
                        done ? "true" : "false", elapsed, samples, active, over, active ? sum / active : 0.,
                        peak, active ? totalSum / active : 0., totalPeak);
                fclose(summary);
            }
        }
        if (done)
            break;
        Sleep(1000);
    } while (true);
    fclose(file);
    return 0;
}
