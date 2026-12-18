import AppKit
import ApplicationServices

protocol DockObserving: AnyObject {
    var changed: (_ recheckFocus: Bool) -> Void { get set }
    func follow(_ window: DockWindow?)
    func stop()
}

// All registration and delivery runs on the main run loop. The desktop's
// periodic follow() calls retry failed subscriptions even if no events arrive.
final class DockWindowEvents: DockObserving {
    var changed: (Bool) -> Void = { _ in }
    private typealias Subscription = (element: AXUIElement, name: String)
    private var target: (pid_t, String)?
    private var observer: AXObserver?
    private var registered = [Subscription]()
    private var pending = [Subscription]()
    private var retryAt: TimeInterval = 0
    private var backoff: TimeInterval = 0.25
    private var scheduled: DispatchWorkItem?
    private var recheckFocus = false
    private var generation: UInt64 = 0

    func follow(_ current: DockWindow?) {
        // A preview may temporarily hide the whole header. Keep observing the
        // foreground application so a switch to a clear window still wakes us.
        guard let app = NSWorkspace.shared.frontmostApplication,
              app.bundleIdentifier == "com.openai.codex", AXIsProcessTrusted(),
              current == nil || current?.pid == app.processIdentifier else { stop(); return }
        let pid = app.processIdentifier, key = current?.key ?? ""
        if let target, target != (pid,key) { stop() }
        guard ProcessInfo.processInfo.systemUptime >= retryAt else { return }
        if let observer {
            if !pending.isEmpty { subscribe(observer) }
            return
        }

        // A requested target is not proof that an observer was installed.
        target = (pid,key)
        let ax = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(ax,0.15)
        var window: AXUIElement?
        if current != nil {
            var value: CFTypeRef?
            guard AXUIElementCopyAttributeValue(ax,kAXFocusedWindowAttribute as CFString,&value) == .success,
                  let value, CFGetTypeID(value) == AXUIElementGetTypeID(),
                  String(CFHash(value)) == key else { retry(); return }
            window = (value as! AXUIElement)
        }
        var created: AXObserver?
        let callback: AXObserverCallback = { source, _, notification, context in
            guard let context else { return }
            let owner = Unmanaged<DockWindowEvents>.fromOpaque(context).takeUnretainedValue()
            guard owner.observer === source else { return }
            let geometry = [kAXMovedNotification,kAXResizedNotification,
                            kAXWindowMovedNotification,kAXWindowResizedNotification]
            owner.schedule(recheck:!geometry.contains(notification as String))
        }
        guard AXObserverCreate(pid,callback,&created) == .success, let created else { retry(); return }
        observer = created
        pending = [(ax,kAXFocusedWindowChangedNotification),(ax,kAXMainWindowChangedNotification),
                   (ax,kAXWindowCreatedNotification)]
        if let window {
            AXUIElementSetMessagingTimeout(window,0.15)
            let names = [kAXMovedNotification,kAXResizedNotification,kAXWindowMovedNotification,
                         kAXWindowResizedNotification,kAXWindowMiniaturizedNotification,
                         kAXTitleChangedNotification,kAXUIElementDestroyedNotification]
            pending += names.map { (window,$0) }
        }
        CFRunLoopAddSource(CFRunLoopGetMain(),AXObserverGetRunLoopSource(created),.commonModes)
        subscribe(created)
    }

    private func subscribe(_ source: AXObserver) {
        let context = Unmanaged.passUnretained(self).toOpaque()
        var failed = [Subscription]()
        for item in pending {
            switch AXObserverAddNotification(source,item.element,item.name as CFString,context) {
            case .success, .notificationAlreadyRegistered:
                registered.append(item)
            case .notificationUnsupported, .notImplemented:
                // Optional window notifications vary by host. Keep the others.
                continue
            case .invalidUIElement, .invalidUIElementObserver:
                detach(); retry(); return
            default:
                failed.append(item)
            }
        }
        pending = failed
        if registered.isEmpty { detach() }
        if observer == nil || !pending.isEmpty { retry() }
        else { backoff = 0.25 }
    }

    private func retry() {
        retryAt = ProcessInfo.processInfo.systemUptime + backoff
        backoff = min(8,backoff*2)
    }

    private func schedule(recheck: Bool) {
        recheckFocus = recheckFocus || recheck
        guard scheduled == nil else { return }
        let stamp = generation
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.generation == stamp, self.observer != nil else { return }
            self.scheduled = nil
            let focus = self.recheckFocus
            self.recheckFocus = false
            self.changed(focus)
        }
        scheduled = work
        DispatchQueue.main.asyncAfter(deadline:.now() + .milliseconds(20),execute:work)
    }

    private func detach() {
        generation &+= 1
        scheduled?.cancel()
        scheduled = nil
        recheckFocus = false
        if let source = observer {
            observer = nil
            CFRunLoopRemoveSource(CFRunLoopGetMain(),AXObserverGetRunLoopSource(source),.commonModes)
            for item in registered {
                AXObserverRemoveNotification(source,item.element,item.name as CFString)
            }
        }
        registered.removeAll()
        pending.removeAll()
    }

    func stop() {
        detach()
        target = nil
        retryAt = 0
        backoff = 0.25
    }
    deinit { stop() }
}
