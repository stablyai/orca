#include <windows.h>
#include <cstdio>
#include <cwchar>
#include <string>

int Failure(const wchar_t* step, DWORD code = GetLastError()) {
  std::fwprintf(stderr, L"%ls failed (%lu)\n", step, code);
  return 2;
}

int wmain(int argc, wchar_t** argv) {
  // Benign stand-in for an explicitly selected batch interpreter.
  if (argc > 1 && std::wstring(argv[1]) == L"/d") {
    wchar_t path[32768];
    const DWORD count = GetModuleFileNameW(nullptr, path, 32768);
    if (count == 0 || count == 32768) return Failure(L"GetModuleFileNameW");
    const std::wstring image(path, count);
    std::wprintf(L"fixture interpreter %ls\n", image.substr(image.find_last_of(L"\\/") + 1).c_str());
    return 29;
  }
  if (argc != 4) return Failure(L"usage: nested-job <compatible|refused> <node> <fixture>", 0);
  const bool refused = std::wstring(argv[1]) == L"refused";
  HANDLE job = CreateJobObjectW(nullptr, nullptr);
  if (!job) return Failure(L"CreateJobObjectW");
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits))) {
    return Failure(L"SetInformationJobObject");
  }
  if (refused) {
    JOBOBJECT_BASIC_UI_RESTRICTIONS ui{};
    ui.UIRestrictionsClass = JOB_OBJECT_UILIMIT_HANDLES;
    if (!SetInformationJobObject(job, JobObjectBasicUIRestrictions, &ui, sizeof(ui))) {
      return Failure(L"SetInformationJobObject (UI restrictions)");
    }
  }

  std::wstring command = L"\"" + std::wstring(argv[2]) + L"\" \"" + argv[3] + L"\" " + argv[1];
  STARTUPINFOW startup{};
  startup.cb = sizeof(startup);
  startup.dwFlags = STARTF_USESTDHANDLES;
  startup.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
  startup.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
  startup.hStdError = GetStdHandle(STD_ERROR_HANDLE);
  PROCESS_INFORMATION child{};
  if (!CreateProcessW(argv[2], &command[0], nullptr, nullptr, TRUE,
                      CREATE_SUSPENDED | CREATE_NO_WINDOW, nullptr, nullptr, &startup, &child)) {
    return Failure(L"CreateProcessW");
  }
  if (!AssignProcessToJobObject(job, child.hProcess) || ResumeThread(child.hThread) != 1) {
    const DWORD code = GetLastError();
    TerminateProcess(child.hProcess, 1);
    WaitForSingleObject(child.hProcess, 5000);
    return Failure(L"place fixture host in outer job before resume", code);
  }
  CloseHandle(child.hThread);
  DWORD code = 0;
  if (WaitForSingleObject(child.hProcess, 20000) != WAIT_OBJECT_0 ||
      !GetExitCodeProcess(child.hProcess, &code)) {
    CloseHandle(job);
    return Failure(L"wait for nested fixture host");
  }
  CloseHandle(job);
  CloseHandle(child.hProcess);
  return static_cast<int>(code);
}
