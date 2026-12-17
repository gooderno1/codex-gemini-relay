import AppKit
import ApplicationServices

// Register on the focused window only. The one-second timer still detects
// focus changes, sidebar changes and hosts that don't support AX notifications.
final class DockWindowEvents {
    var changed: () -> Void = {}
    private var target: (pid_t, String)?
    private var observer: AXObserver?
    private var scheduled = false

    func follow(pid: pid_t, key: String) {
        if let target, target == (pid,key) { return }
        stop()
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app,0.15)
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app,kAXFocusedWindowAttribute as CFString,&value) == .success,
              let value, CFGetTypeID(value) == AXUIElementGetTypeID(),
              String(CFHash(value)) == key else { return }
        target = (pid,key)
        var created: AXObserver?
        let callback: AXObserverCallback = { _, _, _, context in
            guard let context else { return }
            Unmanaged<DockWindowEvents>.fromOpaque(context).takeUnretainedValue().schedule()
        }
        guard AXObserverCreate(pid,callback,&created) == .success, let created else { return }
        let context = Unmanaged.passUnretained(self).toOpaque()
        for name in [kAXMovedNotification,kAXResizedNotification] {
            AXObserverAddNotification(created,value as! AXUIElement,name as CFString,context)
        }
        observer = created
        CFRunLoopAddSource(CFRunLoopGetMain(),AXObserverGetRunLoopSource(created),.commonModes)
    }
    private func schedule() {
        guard !scheduled else { return }
        scheduled = true
        DispatchQueue.main.asyncAfter(deadline:.now()+0.06) { [weak self] in
            guard let self else { return }
            self.scheduled = false
            if self.observer != nil { self.changed() }
        }
    }
    func stop() {
        if let observer {
            CFRunLoopRemoveSource(CFRunLoopGetMain(),AXObserverGetRunLoopSource(observer),.commonModes)
        }
        observer = nil
        target = nil
    }
    deinit { stop() }
}
