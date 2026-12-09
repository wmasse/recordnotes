// rn-bridge: the link between Semester Planner (Chrome extension) and the RecordNotes notebook.
// Chrome starts it through native messaging (one request per run): a 4-byte length, then JSON, on stdin;
// the reply goes back the same way on stdout. It keeps the shared data in
// ~/Library/Application Support/RecordNotes/bridge/ :
//   planner.json   what the planner publishes (semester, courses, class times, deadlines, links)
//   notebook.json  what the notebook publishes (classes, and per lecture: summary, to-dos, exam mentions, tasks)
//   pending.json   "start notes for this class", left by a planner reminder for the notebook to pick up
//   imports/*.json voice memos RecordNotes transcribed from its inbox, waiting for the notebook to turn into notes
// and full backups of your notes in ~/Library/Application Support/RecordNotes/backups/ (see writeBackup).
// and it lists the PDFs the filer made in ~/Desktop/School/<Class>/Notes.
//
// Requests: {op: "ping" | "get" | "putPlanner" | "putNotebook" | "open" | "launch" | "takePending" | "imports" | "doneImport", ...}
// and "claude" (planner only, over a connectNative port): runs Claude Code (`claude -p`) on your Claude subscription
// and streams the answer back as several messages. See runClaude below.
// Testing overrides: RN_SUPPORT, RN_SCHOOL.
import Foundation

let env = ProcessInfo.processInfo.environment
let home = FileManager.default.homeDirectoryForCurrentUser
let support = env["RN_SUPPORT"].map { URL(fileURLWithPath: $0) } ?? home.appendingPathComponent("Library/Application Support/RecordNotes")
let dir = support.appendingPathComponent("bridge")
let school = env["RN_SCHOOL"].map { URL(fileURLWithPath: $0) } ?? home.appendingPathComponent("Desktop/School")
let maxReply = 1_000_000   // Chrome refuses replies over 1 MB

// MARK: - Wire format

func readMessage() -> Any? {
    let input = FileHandle.standardInput
    let head = input.readData(ofLength: 4)
    guard head.count == 4 else { return nil }
    let n = head.withUnsafeBytes { $0.loadUnaligned(as: UInt32.self) }   // native byte order
    guard n > 0, n < 64 * 1024 * 1024 else { return nil }
    var body = Data()
    while body.count < Int(n) {
        let part = input.readData(ofLength: Int(n) - body.count)
        if part.isEmpty { break }
        body.append(part)
    }
    return try? JSONSerialization.jsonObject(with: body)
}

let writeLock = NSLock()
func writeMessage(_ obj: Any) {
    writeLock.lock(); defer { writeLock.unlock() }
    var data = (try? JSONSerialization.data(withJSONObject: obj)) ?? Data("{\"ok\":false}".utf8)
    if data.count > maxReply { data = Data("{\"ok\":false,\"error\":\"reply too large\"}".utf8) }
    var n = UInt32(data.count)
    let out = FileHandle.standardOutput
    out.write(Data(bytes: &n, count: 4))
    out.write(data)
}

// MARK: - Files

func path(_ name: String) -> URL { dir.appendingPathComponent(name) }

func readJSON(_ name: String) -> Any? {
    guard let d = try? Data(contentsOf: path(name)) else { return nil }
    return try? JSONSerialization.jsonObject(with: d)
}

func writeJSON(_ name: String, _ obj: Any) -> Bool {
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    guard let d = try? JSONSerialization.data(withJSONObject: obj) else { return false }
    return (try? d.write(to: path(name), options: .atomic)) != nil
}

func nowISO() -> String { ISO8601DateFormatter().string(from: Date()) }

// MARK: - Notes PDFs in ~/Desktop/School/<Class>/Notes

let dateRe = try! NSRegularExpression(pattern: "(\\d{4}-\\d{2}-\\d{2})")

func scanNotes() -> [[String: Any]] {
    let fm = FileManager.default
    guard let classes = try? fm.contentsOfDirectory(at: school, includingPropertiesForKeys: nil) else { return [] }
    let cutoff = Calendar.current.date(byAdding: .day, value: -150, to: Date())!
    let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd"; f.locale = Locale(identifier: "en_US_POSIX")
    var out: [[String: Any]] = []
    for c in classes {
        let notes = c.appendingPathComponent("Notes")
        guard let files = try? fm.contentsOfDirectory(at: notes, includingPropertiesForKeys: nil) else { continue }
        for file in files where file.pathExtension.lowercased() == "pdf" {
            let name = file.deletingPathExtension().lastPathComponent
            let ns = name as NSString
            let ms = dateRe.matches(in: name, range: NSRange(location: 0, length: ns.length))
            guard let last = ms.last else { continue }
            let date = ns.substring(with: last.range)
            if let d = f.date(from: date), d < cutoff { continue }
            let kind = name.contains("Study guide") ? "guide" : name.contains("Full explanation") ? "full" : "notes"
            var e: [String: Any] = ["folder": c.lastPathComponent, "file": file.lastPathComponent, "path": file.path, "date": date, "kind": kind]
            if kind == "guide", ms.count > 1 { e["from"] = ns.substring(with: ms[0].range) }
            out.append(e)
        }
    }
    out.sort { ($0["date"] as! String) > ($1["date"] as! String) }
    return Array(out.prefix(400))
}

// MARK: - Transcribed voice memos (written by RecordNotes from its inbox folder)

let importsDir = dir.appendingPathComponent("imports")

func listImports() -> [[String: Any]] {
    let files = (try? FileManager.default.contentsOfDirectory(at: importsDir, includingPropertiesForKeys: nil)) ?? []
    var out: [[String: Any]] = []
    for f in files where f.pathExtension == "json" {
        guard let d = try? Data(contentsOf: f), var j = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { continue }
        j["id"] = f.deletingPathExtension().lastPathComponent
        // Chrome caps a reply at 1 MB: about 15 hours of speech, so only a runaway file is cut.
        if let t = j["text"] as? String, t.utf8.count > 900_000 { j["text"] = String(t.prefix(800_000)); j["cut"] = true }
        out.append(j)
    }
    return out.sorted { ($0["at"] as? String ?? "") < ($1["at"] as? String ?? "") }
}

// MARK: - Full backups of your notes
// Once a day the notebook sends everything it has saved in your claude.ai account: every lecture with its transcript,
// your classes (the index) and imported course materials. Each day gets its own file, notebook-YYYY-MM-DD.json.
// A copy with fewer lectures never replaces a fuller one from the same day (it gets a timestamped name instead), and
// old copies are thinned out, never all removed: the newest 30, plus the newest of each earlier month.

let backupsDir = support.appendingPathComponent("backups")

func lectureCount(_ url: URL) -> Int {
    guard let d = try? Data(contentsOf: url), let j = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { return -1 }
    return (j["lectures"] as? [Any])?.count ?? -1
}

func writeBackup(_ b: [String: Any]) -> [String: Any] {
    guard let lectures = b["lectures"] as? [Any], JSONSerialization.isValidJSONObject(b),
          let data = try? JSONSerialization.data(withJSONObject: b, options: [.sortedKeys]) else { return ["ok": false, "error": "bad backup"] }
    let fm = FileManager.default
    try? fm.createDirectory(at: backupsDir, withIntermediateDirectories: true)
    let day = DateFormatter(); day.dateFormat = "yyyy-MM-dd"; day.locale = Locale(identifier: "en_US_POSIX")
    let stamp = DateFormatter(); stamp.dateFormat = "yyyy-MM-dd-HHmmss"; stamp.locale = Locale(identifier: "en_US_POSIX")
    var target = backupsDir.appendingPathComponent("notebook-\(day.string(from: Date())).json")
    if fm.fileExists(atPath: target.path), lectureCount(target) > lectures.count {
        target = backupsDir.appendingPathComponent("notebook-\(stamp.string(from: Date())).json")
    }
    guard (try? data.write(to: target, options: .atomic)) != nil else { return ["ok": false, "error": "couldn't write the backup"] }
    pruneBackups()
    return ["ok": true, "backup": true, "file": target.lastPathComponent, "lectures": lectures.count, "bytes": data.count]
}

func pruneBackups() {
    let fm = FileManager.default
    let files = ((try? fm.contentsOfDirectory(at: backupsDir, includingPropertiesForKeys: nil)) ?? [])
        .filter { $0.lastPathComponent.hasPrefix("notebook-") && $0.pathExtension == "json" }
        .sorted { $0.lastPathComponent > $1.lastPathComponent }          // newest first (names start with the date)
    guard files.count > 30 else { return }
    let month = { (f: URL) in String(f.lastPathComponent.dropFirst("notebook-".count).prefix(7)) }   // yyyy-MM
    var monthsKept = Set(files.prefix(30).map(month))
    for f in files.dropFirst(30) {
        if monthsKept.insert(month(f)).inserted { continue }                  // keep the newest copy of each older month
        try? fm.removeItem(at: f)
    }
}

// MARK: - Merging what the notebook sends

func mergeNotebook(_ req: [String: Any]) -> [String: Any] {
    var cur = readJSON("notebook.json") as? [String: Any] ?? [:]
    if let classes = req["classes"] as? [[String: Any]] { cur["classes"] = classes }
    var lectures = cur["lectures"] as? [String: Any] ?? [:]
    for l in req["lectures"] as? [[String: Any]] ?? [] {
        // Field by field, so a short update (date, title) keeps the summary and to-dos sent earlier.
        guard let id = l["id"] as? String else { continue }
        var merged = lectures[id] as? [String: Any] ?? [:]
        for (k, v) in l { merged[k] = v }
        lectures[id] = merged
    }
    for id in req["deleted"] as? [String] ?? [] { lectures.removeValue(forKey: id) }
    // Keep the newest 400 lectures.
    if lectures.count > 400 {
        let keep = lectures.sorted { (($0.value as? [String: Any])?["date"] as? String ?? "") > (($1.value as? [String: Any])?["date"] as? String ?? "") }.prefix(400)
        lectures = Dictionary(uniqueKeysWithValues: keep.map { ($0.key, $0.value) })
    }
    cur["lectures"] = lectures
    if let rec = req["recording"] { cur["recording"] = rec }
    cur["updated"] = nowISO()
    return cur
}

// MARK: - Requests

func run(_ cmd: String, _ args: [String]) {
    let p = Process(); p.executableURL = URL(fileURLWithPath: cmd); p.arguments = args
    p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice
    try? p.run(); p.waitUntilExit()
}

func handle(_ req: [String: Any]) -> [String: Any] {
    let op = req["op"] as? String ?? ""
    switch op {
    case "ping":
        return ["ok": true, "version": 1]

    case "get":
        let want = Set(req["want"] as? [String] ?? ["planner", "notebook", "notes"])
        var r: [String: Any] = ["ok": true]
        if want.contains("planner") { r["planner"] = readJSON("planner.json") ?? NSNull() }
        if want.contains("notebook") { r["notebook"] = readJSON("notebook.json") ?? NSNull() }
        if want.contains("notes") { r["notes"] = scanNotes() }
        if want.contains("pending") { r["pending"] = readJSON("pending.json") ?? NSNull() }
        return r

    case "putPlanner":
        guard var data = req["data"] as? [String: Any] else { return ["ok": false, "error": "no data"] }
        data["updated"] = nowISO()
        return ["ok": writeJSON("planner.json", data)]

    case "putNotebook":
        // A full backup rides on putNotebook, which the bridge extension already allows.
        if let backup = req["backup"] as? [String: Any] { return writeBackup(backup) }
        return ["ok": writeJSON("notebook.json", mergeNotebook(req))]

    case "open":
        // Only files the filer made under ~/Desktop/School.
        guard let p = req["path"] as? String else { return ["ok": false, "error": "no path"] }
        let target = URL(fileURLWithPath: p).standardizedFileURL.resolvingSymlinksInPath().path
        let root = school.standardizedFileURL.resolvingSymlinksInPath().path + "/"
        guard target.hasPrefix(root), FileManager.default.fileExists(atPath: target) else { return ["ok": false, "error": "not a notes file"] }
        run("/usr/bin/open", [target])
        return ["ok": true]

    case "reveal":
        guard let p = req["path"] as? String else { return ["ok": false, "error": "no path"] }
        let target = URL(fileURLWithPath: p).standardizedFileURL.resolvingSymlinksInPath().path
        let root = school.standardizedFileURL.resolvingSymlinksInPath().path + "/"
        guard target.hasPrefix(root), FileManager.default.fileExists(atPath: target) else { return ["ok": false, "error": "not a notes folder"] }
        run("/usr/bin/open", ["-R", target])
        return ["ok": true]

    case "launch":
        // A planner reminder asked for notes in a class, or an assignment asked to open a lecture: leave it for the notebook, then open RecordNotes.
        var pending: [String: Any] = ["at": nowISO()]
        for k in ["courseId", "code", "title", "lectureId", "date", "section"] { if let v = req[k] as? String { pending[k] = String(v.prefix(300)) } }
        _ = writeJSON("pending.json", pending)
        run("/usr/bin/open", ["-b", "local.recordnotes.launcher"])
        return ["ok": true]

    case "imports":
        // The oldest transcribed voice memo (with its text), skipping ones the notebook set aside for now, and how many wait.
        let skip = Set(req["skip"] as? [String] ?? [])
        let all = listImports()
        let next = all.first { !skip.contains($0["id"] as? String ?? "") }
        return ["ok": true, "count": all.count, "next": next ?? NSNull()]

    case "doneImport":
        guard let id = req["id"] as? String, id.range(of: "^[A-Za-z0-9_-]{1,80}$", options: .regularExpression) != nil else { return ["ok": false, "error": "bad id"] }
        try? FileManager.default.removeItem(at: importsDir.appendingPathComponent(id + ".json"))
        return ["ok": true]

    case "takePending":
        let p = readJSON("pending.json")
        try? FileManager.default.removeItem(at: path("pending.json"))
        return ["ok": true, "pending": p ?? NSNull()]

    default:
        return ["ok": false, "error": "unknown op \(op)"]
    }
}

// MARK: - Claude, on your Claude subscription (through Claude Code)
// The planner's guides, semester summaries and course-site reading. The request carries what the Claude API would get
// (system prompt, content blocks with PDFs and images, JSON schema, effort); Claude Code sends the same thing to the
// same model, signed in with your Claude account instead of a paid API key. Replies stream back:
//   {type: "delta", text}  (answer text as it's written; for JSON answers, the JSON so far)
//   {type: "done", text, json?} | {type: "error", code: "signin" | "noclaude" | "limit" | "failed", error}
// The planner sends {op: "cancel"} or closes the port to stop it.

let bridgeExtensionId = "mimhnpomnofpmncjdodbbmdjdghglpek"   // the RecordNotes Bridge extension (notebook): it may not run Claude
let callerOrigin = CommandLine.arguments.dropFirst().first { $0.hasPrefix("chrome-extension://") } ?? ""

func findClaude() -> String? {
    let h = home.path
    let cands = [env["RN_CLAUDE"], "\(h)/.local/bin/claude", "/opt/homebrew/bin/claude", "/usr/local/bin/claude", "\(h)/.claude/local/claude", "\(h)/.npm-global/bin/claude"]
    return cands.compactMap { $0 }.first { FileManager.default.isExecutableFile(atPath: $0) }
}

/// Environment for Claude Code: a usable PATH, and no API key, so it always uses your subscription (never paid usage).
func claudeEnv(maxTokens: Int = 0) -> [String: String] {
    var e = env
    if maxTokens > 0 { e["CLAUDE_CODE_MAX_OUTPUT_TOKENS"] = String(min(maxTokens, 128000)) }
    for k in ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"] { e.removeValue(forKey: k) }
    e["PATH"] = "\(home.path)/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    return e
}

func errorCode(_ text: String) -> String {
    let t = text.lowercased()
    if t.contains("authenticate") || t.contains("not logged in") || t.contains("login") || t.contains("oauth") || t.contains("sign in") { return "signin" }
    if t.contains("usage limit") || t.contains("rate limit") || t.contains("limit reached") || t.contains("hit your limit") { return "limit" }
    return "failed"
}

/// Is Claude Code installed and signed in to a Claude account?
func claudeStatus() -> [String: Any] {
    guard let bin = findClaude() else { return ["ok": true, "installed": false, "signedIn": false] }
    let p = Process(); p.executableURL = URL(fileURLWithPath: bin); p.arguments = ["auth", "status"]
    p.environment = claudeEnv()
    let out = Pipe(); p.standardOutput = out; p.standardError = FileHandle.nullDevice
    guard (try? p.run()) != nil else { return ["ok": true, "installed": true, "signedIn": false] }
    let data = out.fileHandleForReading.readDataToEndOfFile(); p.waitUntilExit()
    let j = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    let method = j["authMethod"] as? String ?? ""
    // Signed in with a Claude account (subscription), not Console API billing.
    return ["ok": true, "installed": true, "signedIn": (j["loggedIn"] as? Bool ?? false) && !method.lowercased().contains("console") && !method.lowercased().contains("api"), "method": method]
}

func runClaude(_ req: [String: Any]) {
    guard !callerOrigin.contains(bridgeExtensionId) else { writeMessage(["type": "error", "code": "failed", "error": "not allowed"]); return }
    guard let bin = findClaude() else { writeMessage(["type": "error", "code": "noclaude", "error": "Claude Code isn't installed on this Mac."]); return }
    let efforts: Set<String> = ["low", "medium", "high", "xhigh", "max"]
    let effort = (req["effort"] as? String).flatMap { efforts.contains($0) ? $0 : nil } ?? "medium"
    let model = (req["model"] as? String).flatMap { $0.range(of: "^claude-[a-z0-9.-]{1,40}$", options: .regularExpression) != nil ? $0 : nil } ?? "claude-opus-5-5"
    var args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--include-partial-messages", "--verbose",
                "--model", model, "--effort", effort, "--tools", "", "--safe-mode", "--strict-mcp-config",
                "--no-session-persistence", "--disable-slash-commands", "--system-prompt", req["system"] as? String ?? ""]
    if let schema = req["schema"], JSONSerialization.isValidJSONObject(schema), let d = try? JSONSerialization.data(withJSONObject: schema) {
        args += ["--json-schema", String(decoding: d, as: UTF8.self)]
    }
    let content: Any = req["content"] ?? ""
    guard let line = try? JSONSerialization.data(withJSONObject: ["type": "user", "message": ["role": "user", "content": content]]) else {
        writeMessage(["type": "error", "code": "failed", "error": "bad request"]); return
    }
    // An empty folder to run in, so nothing of any project is picked up.
    let work = FileManager.default.temporaryDirectory.appendingPathComponent("rn-claude-\(UUID().uuidString)")
    try? FileManager.default.createDirectory(at: work, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: work) }

    let p = Process(); p.executableURL = URL(fileURLWithPath: bin); p.arguments = args
    p.currentDirectoryURL = work; p.environment = claudeEnv(maxTokens: req["maxTokens"] as? Int ?? 32000)
    let inPipe = Pipe(), outPipe = Pipe(), errPipe = Pipe()
    p.standardInput = inPipe; p.standardOutput = outPipe; p.standardError = errPipe
    do { try p.run() } catch { writeMessage(["type": "error", "code": "failed", "error": "Couldn't start Claude Code: \(error.localizedDescription)"]); return }
    inPipe.fileHandleForWriting.write(line); inPipe.fileHandleForWriting.write(Data("\n".utf8))
    try? inPipe.fileHandleForWriting.close()

    // The planner closed the port (tab closed) or asked to cancel: stop Claude Code and quit.
    Thread.detachNewThread {
        while let m = readMessage() as? [String: Any] { if m["op"] as? String == "cancel" { break } }
        if p.isRunning {
            p.terminate()
            for _ in 0..<30 where p.isRunning { usleep(100_000) }
            if p.isRunning { kill(p.processIdentifier, SIGKILL) }
        }
        exit(0)
    }
    var errTail = Data()
    Thread.detachNewThread { while true { let d = errPipe.fileHandleForReading.availableData; if d.isEmpty { break }; errTail.append(d); if errTail.count > 8000 { errTail = errTail.suffix(4000) } } }

    var buf = Data(), pending = "", last = Date(), finished = false
    func flush(force: Bool = false) {
        guard !pending.isEmpty, force || Date().timeIntervalSince(last) > 0.25 else { return }
        writeMessage(["type": "delta", "text": pending]); pending = ""; last = Date()
    }
    let out = outPipe.fileHandleForReading
    while !finished {
        let d = out.availableData
        if d.isEmpty { break }
        buf.append(d)
        while let nl = buf.firstIndex(of: 0x0A) {
            let lineData = buf[buf.startIndex..<nl]; buf = Data(buf[buf.index(after: nl)...])
            guard let ev = (try? JSONSerialization.jsonObject(with: lineData)) as? [String: Any] else { continue }
            switch ev["type"] as? String {
            case "stream_event":
                guard let e = ev["event"] as? [String: Any], e["type"] as? String == "content_block_delta", let delta = e["delta"] as? [String: Any] else { break }
                if let t = delta["text"] as? String, delta["type"] as? String == "text_delta" { pending += t }
                else if let t = delta["partial_json"] as? String { pending += t }
                flush()
            case "result":
                flush(force: true)
                let text = ev["result"] as? String ?? ""
                if ev["is_error"] as? Bool == true || (ev["subtype"] as? String ?? "success") != "success" {
                    let msg = text.isEmpty ? (ev["subtype"] as? String ?? "Claude Code stopped") : text
                    writeMessage(["type": "error", "code": errorCode(msg), "error": msg])
                } else {
                    // A JSON answer comes back parsed, without repeating it as text, so a long guide stays under Chrome's 1 MB reply limit.
                    var done: [String: Any] = ["type": "done"]
                    if let so = ev["structured_output"], !(so is NSNull) { done["json"] = so } else { done["text"] = text }
                    writeMessage(done)
                }
                finished = true
            default: break
            }
        }
    }
    p.waitUntilExit()
    if !finished {
        flush(force: true)
        let tail = String(decoding: errTail, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        writeMessage(["type": "error", "code": errorCode(tail), "error": tail.isEmpty ? "Claude Code stopped without an answer." : String(tail.suffix(600))])
    }
}

if let req = readMessage() as? [String: Any] {
    switch req["op"] as? String {
    case "claude": runClaude(req)
    case "claudeStatus": writeMessage(claudeStatus())
    default: writeMessage(handle(req))
    }
} else {
    writeMessage(["ok": false, "error": "bad request"])
}
