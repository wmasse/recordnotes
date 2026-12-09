// RecordNotes: the Mac app around the RecordNotes notebook.
// - Keeps the notebook in its own Chrome instance (live listening needs Chrome). Clicking the Dock icon or
//   ⌘-Tab brings back that one window instead of opening another.
// - The Chrome instance runs with occlusion backgrounding off, so a covered window keeps listening, and the
//   display stays awake while RecordNotes is open.
// - Watches whether its Chrome instance is using the microphone (CoreAudio; it never touches the page, so
//   claude.ai's bot check isn't triggered). If the mic stops without you clicking or typing in RecordNotes
//   just before, and stays off for over a minute, or the window closes or crashes mid-recording, it alerts
//   on the Mac and texts you through Messages. Sleeping the Mac counts as you stopping it.
// - While the notebook listens, measures how loud the mic is (it opens the same input; nothing is saved). If it
//   hears nothing for 2 minutes, or the input sends no sound at all for 20 s, it alerts and texts you the same way.
//   A menu bar meter shows which mic is in use and its level.
// - Runs the filer that turns each day's saved notes into PDFs in ~/Desktop/School/<Class>/Notes.
// - Links the notebook with Semester Planner: registers the rn-bridge helper (native messaging) for the
//   planner extension and for the RecordNotes Bridge extension in its own Chrome instance (see bridge/).
// - Transcribes recordings you drop in iCloud Drive › RecordNotes Inbox (say, a voice memo from your phone) on this
//   Mac with rn-transcribe, and leaves the text for the notebook, which asks which class it was and writes that day's notes.
import Cocoa
import IOKit.pwr_mgt
import CoreAudio
import AVFoundation

let env = ProcessInfo.processInfo.environment
// RN_URL / RN_SUPPORT / RN_DEBUG are for testing only.
// Your notebook link: ./setup.sh puts it in Info.plist (RNNotebookURL).
let notebookURL = env["RN_URL"] ?? (Bundle.main.object(forInfoDictionaryKey: "RNNotebookURL") as? String ?? "")
let supportDir = env["RN_SUPPORT"].map { URL(fileURLWithPath: $0) } ?? FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Application Support/RecordNotes")
let debug = env["RN_DEBUG"] != nil
let alertAfter = Double(env["RN_ALERT_AFTER"] ?? "") ?? 60
// No-sound alerts: nothing louder than heardDb for quietAfter seconds, or no signal at all (a dead or muted
// input sends pure digital silence) for deadAfter seconds. A lecture room is never that quiet for 2 minutes.
let quietAfter = Double(env["RN_QUIET_AFTER"] ?? "") ?? 120
let deadAfter = Double(env["RN_DEAD_AFTER"] ?? "") ?? 20
let heardDb = Float(env["RN_HEARD_DB"] ?? "") ?? -50
let fakeMic = env["RN_FAKE_MIC"] != nil   // testing: act as if the notebook is listening
let profileDir = supportDir.appendingPathComponent("ChromeProfile").path
let configURL = supportDir.appendingPathComponent("config.json")
let chromeCandidates = ["/Applications/Google Chrome.app", NSHomeDirectory() + "/Applications/Google Chrome.app"]

// MARK: - Settings (your number stays in ~/Library/Application Support/RecordNotes/config.json)

struct Config: Codable { var textTo: String?; var bridgeAsked: Bool? }
func loadConfig() -> Config {
    guard let d = try? Data(contentsOf: configURL), let c = try? JSONDecoder().decode(Config.self, from: d) else { return Config() }
    return c
}
func saveConfig(_ c: Config) {
    if let d = try? JSONEncoder().encode(c) { try? d.write(to: configURL, options: .atomic) }
}

// MARK: - Microphone use by our Chrome instance

enum Mic {
    /// True when the default input is the Mac's own microphone (not AirPods, a headset or a USB mic).
    static func defaultIsBuiltIn() -> Bool {
        var dev = AudioDeviceID(0), transport = UInt32(0)
        guard get(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultInputDevice, &dev), dev != 0,
              get(dev, kAudioDevicePropertyTransportType, &transport) else { return false }
        return transport == kAudioDeviceTransportTypeBuiltIn
    }
    /// True when a laptop's lid is closed. A closed lid cuts off the built-in microphone in hardware.
    static func lidClosed() -> Bool {
        let root = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOPMrootDomain"))
        guard root != 0 else { return false }
        defer { IOObjectRelease(root) }
        let v = IORegistryEntryCreateCFProperty(root, "AppleClamshellState" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue()
        return (v as? Bool) ?? false
    }
    /// The name macOS shows for the current input, like "MacBook Pro Microphone" or "Alex's iPhone Microphone".
    static func defaultInputName() -> String {
        var dev = AudioDeviceID(0)
        guard get(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultInputDevice, &dev), dev != 0 else { return "no microphone" }
        var name: Unmanaged<CFString>? = nil
        guard get(dev, kAudioObjectPropertyName, &name), let n = name?.takeRetainedValue() else { return "the current microphone" }
        return n as String
    }
    static func get<T>(_ obj: AudioObjectID, _ sel: AudioObjectPropertySelector, _ v: inout T) -> Bool {
        var a = AudioObjectPropertyAddress(mSelector: sel, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var size = UInt32(MemoryLayout<T>.size)
        return withUnsafeMutableBytes(of: &v) { AudioObjectGetPropertyData(obj, &a, 0, nil, &size, $0.baseAddress!) } == noErr
    }
    static func parent(_ pid: pid_t) -> pid_t {
        var info = kinfo_proc(); var size = MemoryLayout<kinfo_proc>.size
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
        guard sysctl(&mib, 4, &info, &size, nil, 0) == 0, size > 0 else { return 0 }
        return info.kp_eproc.e_ppid
    }
    static func isDescendant(_ pid: pid_t, of root: pid_t) -> Bool {
        var p = pid
        for _ in 0..<8 { if p == root { return true }; if p <= 1 { return false }; p = parent(p) }
        return false
    }
    /// True when `root` (our Chrome) or one of its helper processes is capturing audio input.
    static func inUse(by root: pid_t) -> Bool {
        guard root > 0 else { return false }
        var a = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyProcessObjectList, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var size: UInt32 = 0
        let sys = AudioObjectID(kAudioObjectSystemObject)
        guard AudioObjectGetPropertyDataSize(sys, &a, 0, nil, &size) == noErr, size > 0 else { return false }
        var ids = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
        guard AudioObjectGetPropertyData(sys, &a, 0, nil, &size, &ids) == noErr else { return false }
        for id in ids {
            var running: UInt32 = 0, pid: pid_t = 0
            guard get(id, kAudioProcessPropertyIsRunningInput, &running), running != 0,
                  get(id, kAudioProcessPropertyPID, &pid) else { continue }
            if isDescendant(pid, of: root) { return true }
        }
        return false
    }
}

// MARK: - Sound level

/// While the notebook is listening, RecordNotes also opens the same input, only to measure how loud it is,
/// so it can tell you when the mic hears nothing. Nothing is recorded or saved.
final class LevelMeter {
    private var engine: AVAudioEngine?
    private var observer: NSObjectProtocol?
    private let lock = NSLock()
    private var loudest: Float = -160      // dBFS, loudest moment since the last take()
    private var recent: Float = -160       // dBFS, the latest moment
    private var wanted = false
    var running: Bool { engine?.isRunning == true }

    static var allowed: Bool { AVCaptureDevice.authorizationStatus(for: .audio) == .authorized }

    func start() {
        wanted = true
        guard engine == nil, LevelMeter.allowed else { return }
        let e = AVAudioEngine()
        let input = e.inputNode
        let fmt = input.outputFormat(forBus: 0)
        guard fmt.sampleRate > 0, fmt.channelCount > 0 else { if debug { print("meter: no input format"); fflush(stdout) }; return }
        input.installTap(onBus: 0, bufferSize: 4096, format: fmt) { [weak self] buf, _ in self?.measure(buf) }
        do { try e.start() } catch { input.removeTap(onBus: 0); if debug { print("meter: start failed", error); fflush(stdout) }; return }
        engine = e
        lock.lock(); loudest = -160; recent = -160; lock.unlock()
        // You picked another input (your iPhone, AirPods…): start over on that one.
        observer = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: e, queue: .main) { [weak self] _ in
            guard let self = self else { return }
            self.shutDown()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { if self.wanted { self.start() } }
        }
    }

    func stop() { wanted = false; shutDown() }

    private func shutDown() {
        if let o = observer { NotificationCenter.default.removeObserver(o); observer = nil }
        guard let e = engine else { return }
        e.inputNode.removeTap(onBus: 0); e.stop(); engine = nil
    }

    private func measure(_ buf: AVAudioPCMBuffer) {
        guard let ch = buf.floatChannelData else { return }
        let n = Int(buf.frameLength), chans = Int(buf.format.channelCount)
        guard n > 0, chans > 0 else { return }
        var sum: Float = 0
        for c in 0..<chans { let p = ch[c]; for i in 0..<n { sum += p[i] * p[i] } }
        let rms = (sum / Float(n * chans)).squareRoot()
        let db = rms > 0 ? max(-160, 20 * log10(rms)) : -160
        lock.lock(); recent = db; loudest = max(loudest, db); lock.unlock()
    }

    /// The loudest moment since the last call.
    func take() -> Float { lock.lock(); defer { loudest = -160; lock.unlock() }; return loudest }
    var latest: Float { lock.lock(); defer { lock.unlock() }; return recent }
}

// MARK: - Planner bridge

enum Bridge {
    static let hostName = "com.recordnotes.bridge"
    static let bridgeExtensionId = "mimhnpomnofpmncjdodbbmdjdghglpek"   // fixed by the key in bridge/extension/manifest.json
    static let knownPlannerIds: [String] = []   // found in your Chrome profiles by plannerIds()
    static var extensionDir: URL { supportDir.appendingPathComponent("RecordNotes Bridge") }
    static let chromeDir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/Google/Chrome")

    /// Semester Planner's id in each of your Chrome profiles (it depends on where it was loaded from).
    static func plannerIds() -> [String] {
        var ids = Set(knownPlannerIds)
        let fm = FileManager.default
        let profiles = (try? fm.contentsOfDirectory(atPath: chromeDir.path))?.filter { $0 == "Default" || $0.hasPrefix("Profile ") } ?? []
        for p in profiles {
            for f in ["Secure Preferences", "Preferences"] {
                guard let d = try? Data(contentsOf: chromeDir.appendingPathComponent(p).appendingPathComponent(f)),
                      let j = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
                      let settings = (j["extensions"] as? [String: Any])?["settings"] as? [String: Any] else { continue }
                for (id, v) in settings {
                    guard let e = v as? [String: Any] else { continue }
                    let name = (e["manifest"] as? [String: Any])?["name"] as? String ?? ""
                    let path = e["path"] as? String ?? ""
                    if name == "Semester Planner" || path.hasSuffix("/semester-planner") { ids.insert(id) }
                }
            }
        }
        return ids.sorted()
    }

    /// The Chrome profile folder (Default, Profile 1…) where Semester Planner is installed.
    static func plannerProfile() -> String {
        let fm = FileManager.default
        let profiles = (try? fm.contentsOfDirectory(atPath: chromeDir.path))?.filter { $0 == "Default" || $0.hasPrefix("Profile ") }.sorted() ?? []
        for p in profiles {
            for f in ["Secure Preferences", "Preferences"] {
                guard let s = try? String(contentsOf: chromeDir.appendingPathComponent(p).appendingPathComponent(f), encoding: .utf8) else { continue }
                if knownPlannerIds.contains(where: { s.contains($0) }) || s.contains("\"name\":\"Semester Planner\"") { return p }
            }
        }
        return "Default"
    }

    /// Registers rn-bridge with your everyday Chrome (for the planner) and with RecordNotes' own Chrome (for the notebook),
    /// and puts a copy of the bridge extension where Chrome can load it.
    static func install() {
        guard let host = Bundle.main.path(forAuxiliaryExecutable: "rn-bridge") else { return }
        let origins = ([bridgeExtensionId] + plannerIds()).map { "chrome-extension://\($0)/" }
        let manifest: [String: Any] = ["name": hostName, "description": "RecordNotes and Semester Planner bridge",
                                       "path": host, "type": "stdio", "allowed_origins": origins]
        guard let data = try? JSONSerialization.data(withJSONObject: manifest, options: [.prettyPrinted]) else { return }
        for base in [chromeDir, URL(fileURLWithPath: profileDir)] {
            let d = base.appendingPathComponent("NativeMessagingHosts")
            try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
            try? data.write(to: d.appendingPathComponent(hostName + ".json"), options: .atomic)
        }
        if let src = Bundle.main.resourceURL?.appendingPathComponent("BridgeExtension") {
            try? FileManager.default.removeItem(at: extensionDir)
            try? FileManager.default.copyItem(at: src, to: extensionDir)
        }
    }

    /// True once the bridge extension is loaded in RecordNotes' Chrome.
    static func extensionInstalled() -> Bool {
        let prefs = URL(fileURLWithPath: profileDir).appendingPathComponent("Default/Secure Preferences")
        guard let s = try? String(contentsOf: prefs, encoding: .utf8) else { return false }
        return s.contains(bridgeExtensionId)
    }
}

// MARK: - Voice memo inbox

/// Recordings saved to iCloud Drive › RecordNotes Inbox (from a phone: Share › Save to Files) are transcribed here,
/// on-device, then left in the bridge's imports folder for the notebook to turn into that day's notes.
/// Text transcripts (.txt, .vtt, .srt) dropped there go straight through. Done files move to Imported.
final class Inbox {
    static let audio: Set<String> = ["m4a", "mp3", "wav", "aac", "caf", "aif", "aiff", "mp4", "mov", "m4v", "3gp", "qta", "amr", "flac", "ogg", "opus", "webm"]
    static let text: Set<String> = ["txt", "text", "md", "vtt", "srt"]
    let dir: URL
    let importsDir = supportDir.appendingPathComponent("bridge/imports")
    var busy = false
    var sizes: [String: Int] = [:]   // file -> size at the last look: a file is taken once it stops growing (iCloud may still be syncing it)
    var onDone: ((String) -> Void)?

    init() {
        let fm = FileManager.default
        let iCloud = fm.homeDirectoryForCurrentUser.appendingPathComponent("Library/Mobile Documents/com~apple~CloudDocs")
        if let d = env["RN_INBOX"] { dir = URL(fileURLWithPath: d) }
        else if fm.fileExists(atPath: iCloud.path) { dir = iCloud.appendingPathComponent("RecordNotes Inbox") }
        else { dir = fm.homeDirectoryForCurrentUser.appendingPathComponent("Desktop/School/RecordNotes Inbox") }
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        try? fm.createDirectory(at: importsDir, withIntermediateDirectories: true)
    }

    func check() {
        guard !busy, let names = try? FileManager.default.contentsOfDirectory(atPath: dir.path) else { return }
        // Files that are still only in iCloud show up as ".Name.m4a.icloud": ask for them.
        for n in names where n.hasPrefix(".") && n.hasSuffix(".icloud") {
            try? FileManager.default.startDownloadingUbiquitousItem(at: dir.appendingPathComponent(String(n.dropFirst().dropLast(7))))
        }
        var ready: String?
        for n in names.sorted() where !n.hasPrefix(".") {
            let ext = (n as NSString).pathExtension.lowercased()
            guard Inbox.audio.contains(ext) || Inbox.text.contains(ext) else { continue }
            let size = ((try? FileManager.default.attributesOfItem(atPath: dir.appendingPathComponent(n).path))?[.size] as? NSNumber)?.intValue ?? 0
            if size > 0 && sizes[n] == size { ready = n; break }
            sizes[n] = size
        }
        guard let name = ready else { return }
        busy = true; sizes[name] = nil
        let url = dir.appendingPathComponent(name)
        DispatchQueue.global(qos: .utility).async {
            let msg = self.process(url)
            DispatchQueue.main.async {
                self.busy = false
                if debug { print("INBOX:", msg); fflush(stdout) }
                self.onDone?(msg)
                self.check()
            }
        }
    }

    /// Transcribes (or reads) one file and leaves it for the notebook. Returns what to tell you.
    func process(_ url: URL) -> String {
        let name = url.deletingPathExtension().lastPathComponent
        let ext = url.pathExtension.lowercased()
        var text = "", duration = 0.0, recorded = ""
        if Inbox.text.contains(ext) {
            guard let d = try? Data(contentsOf: url) else { return "Couldn't read “\(name)”." }
            text = String(data: d, encoding: .utf8) ?? String(data: d, encoding: .isoLatin1) ?? ""
            if let c = (try? url.resourceValues(forKeys: [.creationDateKey]))?.creationDate { recorded = ISO8601DateFormatter().string(from: c) }
        } else {
            guard let tool = Bundle.main.path(forAuxiliaryExecutable: "rn-transcribe") ?? env["RN_TRANSCRIBE"] else { return "RecordNotes is missing its transcriber. Rebuild it with ./build-app.sh." }
            let p = Process(); p.executableURL = URL(fileURLWithPath: tool); p.arguments = [url.path]
            let out = Pipe(); p.standardOutput = out; p.standardError = FileHandle.nullDevice
            do { try p.run() } catch { return "Couldn't start transcribing “\(name)”." }
            let data = out.fileHandleForReading.readDataToEndOfFile()
            p.waitUntilExit()
            let j = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
            guard j["ok"] as? Bool == true else {
                moveAside(url, to: "Couldn't transcribe")
                return "Couldn't transcribe “\(name)”: \(j["error"] as? String ?? "unknown error"). It's in RecordNotes Inbox › Couldn't transcribe."
            }
            text = j["text"] as? String ?? ""
            duration = j["duration"] as? Double ?? 0
            recorded = j["recorded"] as? String ?? ""
        }
        text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.split(whereSeparator: { $0.isWhitespace }).count < 20 {
            moveAside(url, to: "Couldn't transcribe")
            return "No speech found in “\(name)”. It's in RecordNotes Inbox › Couldn't transcribe."
        }
        let f = DateFormatter(); f.dateFormat = "yyyyMMdd-HHmmss"; f.locale = Locale(identifier: "en_US_POSIX")
        let id = "memo-" + f.string(from: Date()) + "-" + String(UUID().uuidString.prefix(6))
        let entry: [String: Any] = ["name": name, "file": url.lastPathComponent, "recorded": recorded, "duration": duration,
                                    "text": text, "at": ISO8601DateFormatter().string(from: Date()), "source": Inbox.text.contains(ext) ? "text" : "memo"]
        guard let d = try? JSONSerialization.data(withJSONObject: entry),
              (try? d.write(to: importsDir.appendingPathComponent(id + ".json"), options: .atomic)) != nil else {
            return "Couldn't save the transcript of “\(name)”."
        }
        moveAside(url, to: "Imported")
        let mins = Int((duration / 60).rounded())
        return "Transcribed “\(name)”\(mins > 0 ? " (\(mins) min)" : ""). Pick its class in RecordNotes to make the notes."
    }

    func moveAside(_ url: URL, to folder: String) {
        let fm = FileManager.default
        let d = dir.appendingPathComponent(folder)
        try? fm.createDirectory(at: d, withIntermediateDirectories: true)
        let base = url.deletingPathExtension().lastPathComponent, ext = url.pathExtension
        var target = d.appendingPathComponent(url.lastPathComponent), n = 2
        while fm.fileExists(atPath: target.path) { target = d.appendingPathComponent("\(base) \(n).\(ext)"); n += 1 }
        try? fm.moveItem(at: url, to: target)
    }
}

/// Seconds since the last click or key press anywhere (no permission needed).
func secondsSinceInput() -> Double {
    let types: [CGEventType] = [.leftMouseDown, .keyDown]
    return types.map { CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: $0) }.min() ?? 1e9
}

// MARK: - App

final class AppDelegate: NSObject, NSApplicationDelegate {
    var chromePid: pid_t = 0
    var micTimer: Timer?
    var filer: Process?
    var awake: IOPMAssertionID = 0
    var noWindowSince: Date?
    var timer: Timer?
    var launchedAt: Date?
    var modal = false
    var config = loadConfig()

    // Alert state
    var wantRecording = false     // listening, or stopped without you doing it
    var lastClass = ""            // not known without reading the page; kept for the alert wording
    var micOn = false
    var micOnSince: Date?
    var downSince: Date?
    var alerted = false
    var lidWarned = false
    var quitting = false

    // Sound level
    let meter = LevelMeter()
    var lastHeard = Date()        // last time the mic heard something louder than a silent room
    var lastSignal = Date()       // last time the input sent anything at all
    var quietWarned = false
    var inputName = Mic.defaultInputName()
    var shownDb: Float = -160     // the menu bar meter, falling back slowly so it doesn't flicker
    var levelChecks = 0
    var statusItem: NSStatusItem?
    var uiTimer: Timer?
    let micLine = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    let levelLine = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    var ourWindowFront = false
    let inbox = Inbox()

    func applicationDidFinishLaunching(_ note: Notification) {
        try? FileManager.default.createDirectory(at: supportDir, withIntermediateDirectories: true)
        guard chromeBinary() != nil else {
            let a = NSAlert(); a.messageText = "RecordNotes needs Google Chrome"
            a.informativeText = "Live listening works in Chrome. Install Chrome, then open RecordNotes again."
            a.runModal(); NSApp.terminate(nil); return
        }
        guard notebookURL.hasPrefix("https://") else {
            let a = NSAlert(); a.messageText = "RecordNotes needs your notebook link"
            a.informativeText = "Publish lecture-notebook.html as your own claude.ai artifact, then run ./setup.sh with its link (see the README)."
            a.runModal(); NSApp.terminate(nil); return
        }
        IOPMAssertionCreateWithName(kIOPMAssertionTypePreventUserIdleDisplaySleep as CFString,
                                    IOPMAssertionLevel(kIOPMAssertionLevelOn),
                                    "RecordNotes is recording a lecture" as CFString, &awake)
        if !debug { startFiler() }
        Bridge.install()
        showNotebook()
        inbox.onDone = { [weak self] msg in self?.notifyMac(msg) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in self?.inbox.check() }
        timer = Timer.scheduledTimer(withTimeInterval: debug ? 4 : 20, repeats: true) { [weak self] _ in self?.tick() }
        micTimer = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in self?.checkMic() }
        let ws = NSWorkspace.shared.notificationCenter
        ws.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: .main) { [weak self] _ in self?.stoppedByYou("Mac going to sleep") }
        ws.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in self?.stoppedByYou("Mac woke up") }
        // Ask once for the mic, so the level check works in class (it only measures loudness; nothing is saved).
        if AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined {
            DispatchQueue.main.asyncAfter(deadline: .now() + (debug ? 1 : 10)) {
                AVCaptureDevice.requestAccess(for: .audio) { ok in if debug { print("mic access:", ok); fflush(stdout) } }
            }
        }
        if debug { print("mic access status:", AVCaptureDevice.authorizationStatus(for: .audio).rawValue, "input:", inputName); fflush(stdout) }
        if config.textTo == nil && !debug {
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { self.setupTexts(firstRun: true) }
        } else if config.bridgeAsked != true && !debug {
            // Once, a few seconds after the notebook opens: offer to link it with Semester Planner.
            DispatchQueue.main.asyncAfter(deadline: .now() + 6) {
                if !Bridge.extensionInstalled() { self.setupBridge(firstRun: true) }
                self.config.bridgeAsked = true; saveConfig(self.config)
            }
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !modal { showNotebook() }; return false
    }
    func applicationDidBecomeActive(_ note: Notification) { if !modal { showNotebook() } }

    func applicationWillTerminate(_ note: Notification) {
        quitting = true
        timer?.invalidate(); micTimer?.invalidate(); meter.stop()
        if chromePid > 0, let app = NSRunningApplication(processIdentifier: chromePid) { app.terminate() }
        filer?.terminate()
        if awake != 0 { IOPMAssertionRelease(awake) }
    }

    func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
        let m = NSMenu()
        m.addItem(NSMenuItem(title: "Microphone: \(Mic.defaultInputName())", action: nil, keyEquivalent: ""))
        m.addItem(NSMenuItem(title: "Change Microphone…", action: #selector(menuSound), keyEquivalent: ""))
        m.addItem(.separator())
        m.addItem(NSMenuItem(title: config.textTo == nil ? "Set Up Text Alerts…" : "Text Alerts: \(config.textTo!)…", action: #selector(menuSetup), keyEquivalent: ""))
        if config.textTo != nil { m.addItem(NSMenuItem(title: "Send a Test Text", action: #selector(menuTest), keyEquivalent: "")) }
        m.addItem(.separator())
        m.addItem(NSMenuItem(title: Bridge.extensionInstalled() ? "Planner Link: On (Reinstall…)" : "Link with Semester Planner…", action: #selector(menuBridge), keyEquivalent: ""))
        m.addItem(NSMenuItem(title: "Open Semester Planner", action: #selector(menuPlanner), keyEquivalent: ""))
        m.addItem(NSMenuItem(title: "Assignments and Guides", action: #selector(menuGuides), keyEquivalent: ""))
        m.addItem(NSMenuItem(title: "Semester Summaries", action: #selector(menuSummaries), keyEquivalent: ""))
        m.addItem(.separator())
        m.addItem(NSMenuItem(title: "Open Voice Memo Inbox", action: #selector(menuInbox), keyEquivalent: ""))
        m.addItem(NSMenuItem(title: "Show Notes Backups", action: #selector(menuBackups), keyEquivalent: ""))
        return m
    }
    @objc func menuSetup() { setupTexts(firstRun: false) }
    @objc func menuTest() { sendText("RecordNotes test: text alerts are working.") }
    @objc func menuBridge() { setupBridge(firstRun: false) }
    @objc func menuShow() { showNotebook() }
    @objc func menuInbox() { NSWorkspace.shared.open(inbox.dir) }
    // Daily full copies of your notes, written by the bridge helper (see writeBackup in bridge/RNBridgeHost.swift).
    @objc func menuBackups() {
        let dir = supportDir.appendingPathComponent("backups")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        NSWorkspace.shared.open(dir)
    }
    @objc func menuSound() {
        for u in ["x-apple.systempreferences:com.apple.Sound-Settings.extension?input", "x-apple.systempreferences:com.apple.preference.sound?input"] {
            if let url = URL(string: u), NSWorkspace.shared.open(url) { return }
        }
    }
    @objc func menuMicAccess() {
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone") { NSWorkspace.shared.open(url) }
    }
    @objc func menuPlanner() { openPlanner("dashboard") }
    /// Each assignment there has a Make guide button (step-by-step guide, see semester-planner/guide.js).
    @objc func menuGuides() { openPlanner("assignments") }
    /// Settings → Semesters lists each semester's end-of-semester summary.
    @objc func menuSummaries() { openPlanner("settings?s=semesters") }
    func openPlanner(_ page: String) {
        // The planner lives in your everyday Chrome, not in RecordNotes' own window.
        // Started through Chrome itself with your profile, so it can't land in RecordNotes' own Chrome window.
        guard let id = Bridge.plannerIds().first else { return }
        _ = spawnChrome(["--profile-directory=\(Bridge.plannerProfile())", "chrome-extension://\(id)/app.html#\(page)"], pipe: false)
    }

    // MARK: Planner link setup (one time)

    func setupBridge(firstRun: Bool) {
        modal = true
        defer { modal = false }
        Bridge.install()
        NSApp.activate(ignoringOtherApps: true)
        let a = NSAlert()
        a.messageText = "Link RecordNotes with Semester Planner"
        a.informativeText = """
        This lets your notes and your planner share data: RecordNotes picks the class you're in, shows what's due, and sends deadlines the professor mentions to the planner's inbox.

        Chrome only lets you add it by hand, once:
        1. With the RecordNotes window in front, choose Window → Extensions in the menu bar.
        2. Turn on Developer mode (top right).
        3. Click Load unpacked, press ⌘⇧G, paste (⌘V), press Return, then click Select.

        The folder's location is already copied for you.
        """
        a.addButton(withTitle: "Copy Folder and Show RecordNotes")
        a.addButton(withTitle: firstRun ? "Not Now" : "Cancel")
        guard a.runModal() == .alertFirstButtonReturn else { showNotebook(); return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(Bridge.extensionDir.path, forType: .string)
        // Chrome won't open its Extensions page for another app, so bring the RecordNotes window forward for Window → Extensions.
        showNotebook()
    }

    // MARK: Chrome instance

    func chromeBinary() -> String? {
        for c in chromeCandidates {
            let bin = c + "/Contents/MacOS/Google Chrome"
            if FileManager.default.isExecutableFile(atPath: bin) { return bin }
        }
        return nil
    }

    func instance() -> NSRunningApplication? {
        if chromePid > 0, let a = NSRunningApplication(processIdentifier: chromePid), !a.isTerminated { return a }
        // An instance from an earlier run of RecordNotes (we can show it, but can't watch it until it restarts).
        for app in NSWorkspace.shared.runningApplications where app.bundleIdentifier == "com.google.Chrome" {
            if commandLine(app.processIdentifier).contains(profileDir) { return app }
        }
        return nil
    }

    func commandLine(_ pid: pid_t) -> String {
        let p = Process(); p.executableURL = URL(fileURLWithPath: "/bin/ps")
        p.arguments = ["-o", "command=", "-p", String(pid)]
        let pipe = Pipe(); p.standardOutput = pipe
        do { try p.run(); p.waitUntilExit() } catch { return "" }
        return String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
    }

    func windowCount(_ pid: pid_t) -> Int {
        guard let list = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return 0 }
        return list.filter {
            ($0[kCGWindowOwnerPID as String] as? pid_t) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 &&
            (($0[kCGWindowBounds as String] as? [String: Any])?["Height"] as? CGFloat ?? 0) > 200
        }.count
    }

    func onScreen(_ pid: pid_t) -> Bool {
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return true }
        return list.contains {
            ($0[kCGWindowOwnerPID as String] as? pid_t) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 &&
            (($0[kCGWindowBounds as String] as? [String: Any])?["Height"] as? CGFloat ?? 0) > 200
        }
    }

    func showNotebook() {
        if let app = instance(), windowCount(app.processIdentifier) > 0 {
            app.activate(options: [.activateAllWindows]); return
        }
        launchWindow()
    }

    var chromeArgs: [String] {
        ["--user-data-dir=\(profileDir)", "--app=\(notebookURL)", "--window-size=1320,900",
         "--no-first-run", "--no-default-browser-check",
         "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
         "--disable-background-timer-throttling"]
    }

    func launchWindow() {
        if let t = launchedAt, Date().timeIntervalSince(t) < 10 { return }
        launchedAt = Date()
        if let existing = instance() {
            // Running already (window closed): this hands the window request to that instance and exits.
            _ = spawnChrome(chromeArgs, pipe: false)
            existing.activate(options: [.activateAllWindows])
            return
        }
        quietDownloads()
        // No DevTools connection: claude.ai's Cloudflare check treats a DevTools-driven browser as a bot.
        guard let (pid, _, _) = spawnChrome(chromeArgs, pipe: false) else { return }
        chromePid = pid
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { NSRunningApplication(processIdentifier: pid)?.activate(options: [.activateAllWindows]) }
    }

    // The notebook hands Chrome an .html file that the filer turns into a PDF a few seconds later. Keep Chrome's
    // downloads popup from showing it (clicking it there would open the HTML in Chrome). Only while Chrome is closed.
    func quietDownloads() {
        let url = URL(fileURLWithPath: profileDir).appendingPathComponent("Default/Preferences")
        guard let d = try? Data(contentsOf: url),
              var prefs = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { return }
        var bubble = prefs["download_bubble"] as? [String: Any] ?? [:]
        bubble["partial_view_enabled"] = false
        prefs["download_bubble"] = bubble
        var dl = prefs["download"] as? [String: Any] ?? [:]
        dl["prompt_for_download"] = false
        prefs["download"] = dl
        if let out = try? JSONSerialization.data(withJSONObject: prefs) { try? out.write(to: url, options: .atomic) }
    }

    // Starts Chrome directly so the DevTools pipe (fds 3 and 4) belongs only to this app.
    func spawnChrome(_ args: [String], pipe usePipe: Bool) -> (pid_t, FileHandle?, FileHandle?)? {
        guard let bin = chromeBinary() else { return nil }
        var fa: posix_spawn_file_actions_t? = nil
        posix_spawn_file_actions_init(&fa)
        defer { posix_spawn_file_actions_destroy(&fa) }
        var toChrome: [Int32] = [-1, -1], fromChrome: [Int32] = [-1, -1]
        if usePipe {
            guard pipe(&toChrome) == 0, pipe(&fromChrome) == 0 else { return nil }
            // Move the child's ends out of the way of 3/4 before mapping them there.
            let cRead = fcntl(toChrome[0], F_DUPFD, 10), cWrite = fcntl(fromChrome[1], F_DUPFD, 10)
            close(toChrome[0]); close(fromChrome[1])
            toChrome[0] = cRead; fromChrome[1] = cWrite
            for fd in [toChrome[1], fromChrome[0]] { _ = fcntl(fd, F_SETFD, FD_CLOEXEC) }
            posix_spawn_file_actions_adddup2(&fa, cRead, 3)
            posix_spawn_file_actions_adddup2(&fa, cWrite, 4)
            posix_spawn_file_actions_addclose(&fa, cRead)
            posix_spawn_file_actions_addclose(&fa, cWrite)
        }
        posix_spawn_file_actions_addopen(&fa, 0, "/dev/null", O_RDONLY, 0)
        posix_spawn_file_actions_addopen(&fa, 1, "/dev/null", O_WRONLY, 0)
        posix_spawn_file_actions_addopen(&fa, 2, "/dev/null", O_WRONLY, 0)
        let argv = [bin] + args
        var cargs: [UnsafeMutablePointer<CChar>?] = argv.map { strdup($0) } + [nil]
        defer { cargs.forEach { free($0) } }
        var pid: pid_t = 0
        let rc = posix_spawn(&pid, bin, &fa, nil, &cargs, environ)
        if debug { print("spawn rc=\(rc) pid=\(pid) pipe=\(usePipe) fds=\(toChrome) \(fromChrome)"); fflush(stdout) }
        if usePipe { close(toChrome[0]); close(fromChrome[1]) }
        guard rc == 0 else { if usePipe { close(toChrome[1]); close(fromChrome[0]) }; return nil }
        let child = pid
        DispatchQueue.global().async { var st: Int32 = 0; waitpid(child, &st, 0) }
        if !usePipe { return (pid, nil, nil) }
        return (pid, FileHandle(fileDescriptor: toChrome[1], closeOnDealloc: true), FileHandle(fileDescriptor: fromChrome[0], closeOnDealloc: true))
    }

    // MARK: Watching

    func tick() {
        if filer?.isRunning != true && !debug { startFiler() }
        inbox.check()
        guard let app = instance() else {
            if wantRecording && !quitting { alert("RecordNotes closed while recording\(lastClass.isEmpty ? "" : " \(lastClass)"). Reopen it to keep taking notes. (If you quit it yourself, ignore this.)") }
            NSApp.terminate(nil); return
        }
        if windowCount(app.processIdentifier) == 0 {
            if noWindowSince == nil { noWindowSince = Date() }
            else if Date().timeIntervalSince(noWindowSince!) > 60 {
                if wantRecording { alert("The RecordNotes window closed while recording\(lastClass.isEmpty ? "" : " \(lastClass)"). Reopen it to keep taking notes.") }
                quitting = true; NSApp.terminate(nil); return
            }
        } else { noWindowSince = nil }
    }

    func stoppedByYou(_ why: String) {
        if debug { print("stopped by you:", why); fflush(stdout) }
        wantRecording = false; downSince = nil; alerted = false
        micOn = false; micOnSince = nil
        listening(false)
    }

    /// Starts or stops the level meter and the menu bar meter with the notebook's listening.
    func listening(_ on: Bool) {
        if on {
            guard statusItem == nil else { return }
            meter.start()
            lastHeard = Date(); lastSignal = Date(); quietWarned = false; shownDb = -160
            showStatus(true)
            if debug { print("meter on:", meter.running, "input:", inputName); fflush(stdout) }
        } else {
            meter.stop(); quietWarned = false
            showStatus(false)
        }
    }

    /// The no-sound check, every 1.5 s while listening.
    func checkLevel(_ now: Date) {
        if !meter.running { meter.start(); lastHeard = now; lastSignal = now; return }   // just allowed, or the input changed
        let db = meter.take()
        if db > -100 { lastSignal = now }
        if db > heardDb {
            lastHeard = now
            if quietWarned { quietWarned = false; notifyMac("RecordNotes can hear the lecture again.") }
        }
        levelChecks += 1
        if debug, levelChecks % 2 == 0 { print(String(format: "level %.0f dB, quiet %.0fs, no signal %.0fs", db, now.timeIntervalSince(lastHeard), now.timeIntervalSince(lastSignal))); fflush(stdout) }
        if quietWarned || lidWarned { return }   // the lid message already explains the silence
        if now.timeIntervalSince(lastSignal) >= deadAfter {
            quietWarned = true
            warn("RecordNotes is getting no sound at all from \(inputName). Check that it's connected and not muted, or pick another mic in System Settings > Sound > Input.")
        } else if now.timeIntervalSince(lastHeard) >= quietAfter {
            quietWarned = true
            let mins = Int((quietAfter / 60).rounded())
            warn("RecordNotes hasn't heard anything for \(mins) minute\(mins == 1 ? "" : "s") (mic: \(inputName)). If class is going on, check the mic in System Settings > Sound > Input and that it isn't covered or too far away.")
        }
    }

    // MARK: Menu bar meter (only while listening)

    func showStatus(_ on: Bool) {
        if on, statusItem == nil {
            let s = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
            let m = NSMenu()
            m.addItem(micLine); m.addItem(levelLine); m.addItem(.separator())
            let change = NSMenuItem(title: "Change Microphone…", action: #selector(menuSound), keyEquivalent: ""); change.target = self
            let show = NSMenuItem(title: "Show RecordNotes", action: #selector(menuShow), keyEquivalent: ""); show.target = self
            m.addItem(change); m.addItem(show)
            if !LevelMeter.allowed {
                let allow = NSMenuItem(title: "Allow Mic Access for the Level Check…", action: #selector(menuMicAccess), keyEquivalent: ""); allow.target = self
                m.addItem(allow)
            }
            s.menu = m; statusItem = s
            uiTimer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in self?.drawStatus() }
            drawStatus()
            if debug { print("menu bar item:", s.isVisible, s.button?.window?.frame ?? .zero); fflush(stdout) }
        } else if !on, let s = statusItem {
            uiTimer?.invalidate(); uiTimer = nil
            NSStatusBar.system.removeStatusItem(s); statusItem = nil
        }
    }

    func drawStatus() {
        guard let s = statusItem else { return }
        let live = meter.running
        shownDb = live ? max(meter.latest, shownDb - 4) : -160
        // A silent room is about -60 dB, a professor across the room about -35.
        let bars = live ? max(0, min(5, Int(((shownDb + 60) / 7).rounded(.up)))) : 0
        s.button?.image = meterImage(bars: bars, off: !live || quietWarned)
        s.button?.toolTip = "RecordNotes is listening with \(inputName)"
        micLine.title = "Listening with \(inputName)"
        levelLine.title = !LevelMeter.allowed ? "Sound level: unknown (no mic access)"
            : !live ? "Sound level: starting…"
            : quietWarned ? "Sound level: hearing nothing"
            : shownDb > -42 ? "Sound level: good" : shownDb > heardDb ? "Sound level: quiet" : "Sound level: very quiet"
    }

    func meterImage(bars: Int, off: Bool) -> NSImage {
        let img = NSImage(size: NSSize(width: 34, height: 18), flipped: false) { _ in
            let cfg = NSImage.SymbolConfiguration(pointSize: 13, weight: .regular)
            if let mic = NSImage(systemSymbolName: off ? "mic.slash" : "mic.fill", accessibilityDescription: nil)?.withSymbolConfiguration(cfg) {
                let sz = mic.size
                mic.draw(in: NSRect(x: (14 - sz.width) / 2, y: (18 - sz.height) / 2, width: sz.width, height: sz.height))
            }
            for i in 0..<5 {
                let h = CGFloat(4 + i * 2)
                NSColor.black.withAlphaComponent(i < bars ? 1 : 0.25).setFill()
                NSBezierPath(roundedRect: NSRect(x: 16 + CGFloat(i) * 3.6, y: (18 - h) / 2, width: 2.4, height: h), xRadius: 1, yRadius: 1).fill()
            }
            return true
        }
        img.isTemplate = true
        img.accessibilityDescription = "RecordNotes microphone level"
        return img
    }

    func checkMic() {
        let now = Date()
        guard let app = instance() else { return }
        let pid = app.processIdentifier
        let on = fakeMic || Mic.inUse(by: pid)
        // Note whether our window was in front, sampled before the mic state can change.
        let front = NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
        defer { ourWindowFront = front }

        if on {
            if !micOn { micOnSince = now; if debug { print("mic on"); fflush(stdout) } }
            micOn = true
            if let s = micOnSince, now.timeIntervalSince(s) >= 15 { wantRecording = true }
            if downSince != nil {
                if alerted { notifyMac("RecordNotes is listening again.") }
                downSince = nil; alerted = false
            }
            // Lid closed (say with Amphetamine keeping the Mac awake): the built-in mic hears nothing, so say so once.
            inputName = Mic.defaultInputName()
            listening(true)
            checkLevel(now)
            if Mic.lidClosed() && Mic.defaultIsBuiltIn() {
                if !lidWarned { lidWarned = true; warn("Your Mac's lid is closed, so its built-in mic is off and RecordNotes hears silence. Open the lid, or switch the input to your iPhone, AirPods or a wired mic in System Settings > Sound > Input.") }
            } else if lidWarned {
                lidWarned = false; alerted = false
            }
            return
        }

        if micOn {
            micOn = false; micOnSince = nil
            listening(false)
            let idle = secondsSinceInput()
            if debug { print("mic off; last input \(Int(idle))s ago, ours in front: \(front || ourWindowFront)"); fflush(stdout) }
            // You clicked Stop (or switched class, or typed a shortcut) in RecordNotes just now.
            // (Not if the window just got minimized or hidden: that stops listening too, but you didn't mean it.)
            if idle < 5 && (front || ourWindowFront) && onScreen(pid) { stoppedByYou("you stopped it"); return }
            if wantRecording { downSince = now }
            return
        }

        if let d = downSince, wantRecording, !alerted, now.timeIntervalSince(d) > alertAfter {
            alert("RecordNotes stopped listening at \(time(d)). Click anywhere in the RecordNotes window to resume.")
        }
    }

    func time(_ d: Date) -> String {
        let f = DateFormatter(); f.timeStyle = .short; f.dateStyle = .none; return f.string(from: d)
    }

    /// For "listening stopped" and "window closed": also marks that we alerted, so we say when it's back.
    func alert(_ text: String) {
        alerted = true
        warn(text)
    }

    /// Mac notification, sound and text, without touching the stopped-listening state.
    func warn(_ text: String) {
        if debug { print("ALERT:", text); fflush(stdout); return }
        notifyMac(text)
        NSSound(named: "Sosumi")?.play()
        sendText(text)
    }

    func notifyMac(_ text: String) {
        let src = "display notification \"\(esc(text))\" with title \"RecordNotes\""
        var err: NSDictionary?
        NSAppleScript(source: src)?.executeAndReturnError(&err)
    }

    func esc(_ s: String) -> String { s.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"") }

    @discardableResult
    func sendText(_ text: String) -> String? {
        guard let to = config.textTo, !to.isEmpty else { return "No number set" }
        let src = """
        tell application "Messages"
          try
            set svc to 1st account whose service type = iMessage
            send "\(esc(text))" to participant "\(esc(to))" of svc
          on error
            set svc to 1st account whose service type = SMS
            send "\(esc(text))" to participant "\(esc(to))" of svc
          end try
        end tell
        """
        var err: NSDictionary?
        NSAppleScript(source: src)?.executeAndReturnError(&err)
        if let e = err { return (e[NSAppleScript.errorMessage] as? String) ?? "Messages couldn't send it" }
        return nil
    }

    // MARK: Text alert setup

    func setupTexts(firstRun: Bool) {
        modal = true
        defer { modal = false }
        NSApp.activate(ignoringOtherApps: true)
        let a = NSAlert()
        a.messageText = "Text me if recording stops"
        a.informativeText = "If listening stops without you pressing Stop, RecordNotes will text you through Messages on this Mac. Enter your phone number (or the Apple ID email your phone uses for iMessage). It's saved only on this Mac."
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 260, height: 24))
        field.placeholderString = "+1 555 123 4567"
        field.stringValue = config.textTo ?? ""
        a.accessoryView = field
        a.addButton(withTitle: "Save and Send Test Text")
        a.addButton(withTitle: firstRun ? "Not Now" : "Cancel")
        if !firstRun && config.textTo != nil { a.addButton(withTitle: "Turn Off Texts") }
        a.window.initialFirstResponder = field
        let r = a.runModal()
        if r == .alertFirstButtonReturn {
            let v = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !v.isEmpty else { return }
            config.textTo = v; saveConfig(config)
            if let problem = sendText("RecordNotes: text alerts are on. You'll get a text like this if listening stops during a lecture.") {
                let e = NSAlert(); e.messageText = "The test text didn't send"
                e.informativeText = "\(problem)\n\nMake sure Messages is signed in, and allow RecordNotes to control Messages if macOS asks (System Settings › Privacy & Security › Automation)."
                e.runModal()
            }
        } else if r == .alertThirdButtonReturn {
            config.textTo = nil; saveConfig(config)
        }
        showNotebook()
    }

    // MARK: Filer

    func startFiler() {
        guard let script = Bundle.main.path(forResource: "filer", ofType: "sh") else { return }
        // A converter left over from an older copy of the app can hold the lock without being able to read
        // Downloads anymore, so PDFs never get made. Replace it with this copy's.
        if filer == nil {
            let k = Process(); k.executableURL = URL(fileURLWithPath: "/usr/bin/pkill")
            k.arguments = ["-f", "RecordNotes.app/Contents/Resources/filer.sh"]
            try? k.run(); k.waitUntilExit()
            try? FileManager.default.removeItem(at: supportDir.appendingPathComponent("filer.pid"))
        }
        let p = Process(); p.executableURL = URL(fileURLWithPath: "/bin/bash"); p.arguments = [script]
        try? p.run(); filer = p
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
