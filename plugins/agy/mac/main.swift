import AppKit
import Darwin

signal(SIGPIPE,SIG_IGN)
guard let relay = Relay() else { fputs("Mac 看板缺少安装配置。\n",stderr); exit(1) }
let lockFile = relay.home.appendingPathComponent("board.lock")
let descriptor = open(lockFile.path,O_CREAT|O_RDWR|O_CLOEXEC|O_NOFOLLOW,0o600)
guard descriptor >= 0 else { exit(1) }
guard flock(descriptor,LOCK_EX|LOCK_NB) == 0 else {
    if !CommandLine.arguments.contains("--auto") {
        for app in NSRunningApplication.runningApplications(withBundleIdentifier:Bundle.main.bundleIdentifier ?? "")
          where app.processIdentifier != getpid() && app.bundleURL == Bundle.main.bundleURL { kill(app.processIdentifier,SIGUSR1) }
    }
    exit(0)
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let desktop = Desktop(relay)
app.delegate = desktop
app.run()
