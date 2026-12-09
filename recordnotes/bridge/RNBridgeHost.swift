// rn-bridge: the link between Semester Planner (Chrome extension) and the RecordNotes notebook.
// Chrome starts it through native messaging (one request per run): a 4-byte length, then JSON, on stdin;
// the reply goes back the same way on stdout. It keeps the shared data in
// ~/Library/Application Support/RecordNotes/bridge/ :
//   planner.json   what the planner publishes (semester, courses, class times, deadlines, links)
//   notebook.json  what the notebook publishes (classes, and per lecture: summary, to-dos, exam mentions, tasks)
//   pending.json   "start notes for this class", left by a planner reminder for the notebook to pick up
//   imports/*.json voice memos RecordNotes transcribed from its inbox, waiting for the notebook to turn into notes
// and it lists the PDFs the filer made in ~/Desktop/School/<Class>/Notes.
//
// Requests: {op: "ping" | "get" | "putPlanner" | "putNotebook" | "open" | "launch" | "takePending" | "imports" | "doneImport", ...}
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

func writeMessage(_ obj: Any) {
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

if let req = readMessage() as? [String: Any] {
    writeMessage(handle(req))
} else {
    writeMessage(["ok": false, "error": "bad request"])
}
