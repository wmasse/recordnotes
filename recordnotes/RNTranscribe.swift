// rn-transcribe: turns a recording (a voice memo from your phone, any audio or video file) into text, on this Mac.
// Uses Apple's on-device SpeechTranscriber (the long-form model made for lectures and meetings); nothing is uploaded.
// The first run may download the English speech model (once, about a minute).
//
// Usage: rn-transcribe <audio file> [locale, default en-US]
// Prints one line of JSON: {"ok": true, "text": "...", "duration": seconds, "recorded": "ISO date or empty"}
// or {"ok": false, "error": "..."} and exits 1.
import AVFoundation
import Foundation
import Speech

func emit(_ obj: [String: Any]) -> Never {
    let d = (try? JSONSerialization.data(withJSONObject: obj)) ?? Data("{\"ok\":false,\"error\":\"couldn't write the result\"}".utf8)
    FileHandle.standardOutput.write(d)
    FileHandle.standardOutput.write(Data("\n".utf8))
    exit((obj["ok"] as? Bool) == true ? 0 : 1)
}

/// When the recording was made: the creation date stored in the file (Voice Memos and the Camera write it),
/// else the file's own creation date. Saving a memo to Files keeps the first and resets the second.
func recordedDate(_ url: URL) async -> Date? {
    let asset = AVURLAsset(url: url)
    if let item = try? await asset.load(.creationDate) {
        if let d = try? await item.load(.dateValue) { return d }
        if let s = try? await item.load(.stringValue), let d = ISO8601DateFormatter().date(from: s) { return d }
    }
    return (try? url.resourceValues(forKeys: [.creationDateKey]))?.creationDate
}

func run() async {
    let args = CommandLine.arguments
    guard args.count >= 2 else { emit(["ok": false, "error": "usage: rn-transcribe <audio file> [locale]"]) }
    let url = URL(fileURLWithPath: args[1])
    let want = Locale(identifier: args.count >= 3 ? args[2] : "en-US")

    guard SpeechTranscriber.isAvailable else { emit(["ok": false, "error": "On-device transcription isn't available on this Mac."]) }
    guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: want) else {
        emit(["ok": false, "error": "No on-device speech model for \(want.identifier)."])
    }
    let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [], attributeOptions: [.audioTimeRange])
    do {
        if let req = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
            try await req.downloadAndInstall()
        }
    } catch {
        emit(["ok": false, "error": "Couldn't get the speech model: \(error.localizedDescription)"])
    }

    let file: AVAudioFile
    if let f = try? AVAudioFile(forReading: url) { file = f }
    else {
        // A video or a format Core Audio can't open directly: pull its sound out as M4A first.
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".m4a")
        defer { try? FileManager.default.removeItem(at: tmp) }
        do {
            guard let ex = AVAssetExportSession(asset: AVURLAsset(url: url), presetName: AVAssetExportPresetAppleM4A) else {
                emit(["ok": false, "error": "That file has no sound RecordNotes can read."])
            }
            // Some formats (Ogg, for one) make the export wait forever instead of failing.
            let watchdog = DispatchWorkItem { try? FileManager.default.removeItem(at: tmp); emit(["ok": false, "error": "RecordNotes can't read that kind of file. Save the memo as M4A, MP3 or WAV."]) }
            DispatchQueue.global().asyncAfter(deadline: .now() + (Double(ProcessInfo.processInfo.environment["RN_EXPORT_TIMEOUT"] ?? "") ?? 120), execute: watchdog)
            try await ex.export(to: tmp, as: .m4a)
            watchdog.cancel()
            file = try AVAudioFile(forReading: tmp)
        } catch {
            emit(["ok": false, "error": "Couldn't read that recording: \(error.localizedDescription)"])
        }
    }
    let duration = Double(file.length) / file.processingFormat.sampleRate
    // Transcribing runs many times faster than real time. If it's still going long after it should be done
    // (some formats open but never finish decoding), give up instead of hanging the inbox.
    let limit = Double(ProcessInfo.processInfo.environment["RN_TIMEOUT"] ?? "") ?? min(4 * 3600, max(180, (duration.isFinite ? duration : 0) * 0.75 + 120))
    DispatchQueue.global().asyncAfter(deadline: .now() + limit) {
        emit(["ok": false, "error": "Transcribing took too long, so RecordNotes stopped. Try saving the memo as M4A."])
    }

    // Collect the finished phrases. A pause of 2 s or more starts a new paragraph, so the notes can see where thoughts end.
    let collector = Task { () throws -> String in
        var out = ""
        var lastEnd = -1.0
        for try await r in transcriber.results {
            let piece = String(r.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
            if piece.isEmpty { continue }
            let start = r.range.start.seconds, end = r.range.end.seconds
            if !out.isEmpty { out += (lastEnd >= 0 && start.isFinite && start - lastEnd >= 2) ? "\n\n" : " " }
            out += piece
            if end.isFinite { lastEnd = end }
        }
        return out
    }

    let analyzer = SpeechAnalyzer(modules: [transcriber])
    do {
        if let last = try await analyzer.analyzeSequence(from: file) {
            try await analyzer.finalizeAndFinish(through: last)
        } else {
            await analyzer.cancelAndFinishNow()
        }
    } catch {
        collector.cancel()
        emit(["ok": false, "error": "Transcription failed: \(error.localizedDescription)"])
    }
    let text: String
    do { text = try await collector.value } catch {
        emit(["ok": false, "error": "Transcription failed: \(error.localizedDescription)"])
    }
    let rec = await recordedDate(url).map { ISO8601DateFormatter().string(from: $0) } ?? ""
    emit(["ok": true, "text": text, "duration": duration.isFinite ? duration.rounded() : 0, "recorded": rec, "locale": locale.identifier])
}

Task { await run() }
dispatchMain()
