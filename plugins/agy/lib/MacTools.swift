// Built into a versioned helper by the installer. No shell, working-directory
// lookup, file contents on argv, or temporary image files.
import Foundation
import Darwin
import ImageIO
import CoreGraphics

enum Refusal: Error { case unsafe, changed, unsupported, io }
func require(_ ok: Bool, _ error: Refusal = .unsafe) throws {
    if !ok { throw error }
}
let stdinPipe = FileHandle.standardInput
let stdoutPipe = FileHandle.standardOutput
let textLimit = 256 * 1024

func preview() throws {
    let bytes = stdinPipe.readDataToEndOfFile()
    try require(bytes.count <= 12 * 1024 * 1024)
    let metadataOnly = [kCGImageSourceShouldCache: false] as CFDictionary
    guard let src = CGImageSourceCreateWithData(bytes as CFData, metadataOnly),
          CGImageSourceGetCount(src) == 1, CGImageSourceGetStatus(src) == .statusComplete,
          let type = CGImageSourceGetType(src),
          ["public.png","public.jpeg"].contains(type as String),
          let info = CGImageSourceCopyPropertiesAtIndex(src, 0, metadataOnly) as? [CFString: Any],
          let width = info[kCGImagePropertyPixelWidth] as? Int,
          let height = info[kCGImagePropertyPixelHeight] as? Int,
          width > 0, height > 0, max(width,height) > 1280, width <= 32_000_000 / height,
          (info[kCGImagePropertyOrientation] as? Int ?? 1) == 1 else { throw Refusal.unsupported }
    let opts: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceThumbnailMaxPixelSize: 1280,
        kCGImageSourceShouldCacheImmediately: true
    ]
    let output = NSMutableData()
    guard let thumb = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary),
          max(thumb.width,thumb.height) == 1280,
          let dst = CGImageDestinationCreateWithData(output, type, 1, nil) else { throw Refusal.unsupported }
    // Encode the decoded pixels only. Never copy source metadata or attachments.
    CGImageDestinationAddImage(dst, thumb, nil)
    try require(CGImageDestinationFinalize(dst) && output.length <= 2 * 1024 * 1024)
    try stdoutPipe.write(contentsOf: output as Data)
}

struct Request: Decodable {
    let target: String
    let op: String
    let length: Int
}

// Retain open directory descriptors across the host's permission request.
// Use only single components relative to these descriptors, never a pathname
// lookup through a mutable prefix after authorization.
final class Handle {
    let fd: Int32
    let path: String

    init(_ fd: Int32, _ path: String) throws {
        try require(fd >= 0)
        self.fd = fd
        self.path = path
    }
    deinit { close(fd) }

    func verify(_ kind: mode_t) throws -> stat {
        var info = stat(), fs = statfs()
        var name = [CChar](repeating: 0, count: Int(MAXPATHLEN))
        try require(fstat(fd, &info) == 0 && info.st_mode & S_IFMT == kind &&
                    fstatfs(fd,&fs) == 0 && fs.f_flags & UInt32(MNT_LOCAL) != 0)
        try require(fcntl(fd, F_GETPATH, &name) == 0 && String(validatingUTF8: name) == path, .changed)
        if kind == S_IFREG {
            try require(info.st_nlink == 1 && info.st_size >= 0 && info.st_size <= textLimit)
        }
        return info
    }

    func snapshot(_ name: String) throws -> stat? {
        var info = stat()
        if fstatat(fd,name,&info,AT_SYMLINK_NOFOLLOW) == 0 {
            try require(info.st_mode & S_IFMT == S_IFREG && info.st_nlink == 1 &&
                        info.st_size >= 0 && info.st_size <= textLimit)
            return info
        }
        try require(errno == ENOENT)
        return nil
    }

    func readText() throws -> Data {
        let info = try verify(S_IFREG)
        var bytes = Data(count: Int(info.st_size))
        if !bytes.isEmpty {
            let count = bytes.count
            try bytes.withUnsafeMutableBytes { raw in
                try require(pread(fd,raw.baseAddress,count,0) == count, .io)
            }
        }
        try require(String(data: bytes, encoding: .utf8) != nil, .unsupported)
        return bytes
    }

    func store(_ data: Data) throws {
        try require(data.count <= textLimit)
        _ = try verify(S_IFREG)
        if !data.isEmpty {
            try data.withUnsafeBytes { raw in
                try require(pwrite(fd,raw.baseAddress,data.count,0) == data.count, .io)
            }
        }
        try require(ftruncate(fd,off_t(data.count)) == 0 && fsync(fd) == 0, .io)
    }
}

func same(_ a: stat?, _ b: stat?) -> Bool {
    guard let a = a, let b = b else { return a == nil && b == nil }
    return a.st_dev == b.st_dev && a.st_ino == b.st_ino &&
           a.st_ctimespec.tv_sec == b.st_ctimespec.tv_sec &&
           a.st_ctimespec.tv_nsec == b.st_ctimespec.tv_nsec && a.st_size == b.st_size
}

func scopedText() throws {
    guard let line = readLine(), let request = try? JSONDecoder().decode(Request.self,from:Data(line.utf8)),
          ["read","write"].contains(request.op), request.target.first == "/" else { throw Refusal.unsafe }
    let writing = request.op == "write"
    let components = request.target.dropFirst().split(separator:"/",omittingEmptySubsequences:false).map(String.init)
    try require(components.count >= 2 && components.count < 256 &&
                components.allSatisfy { !$0.isEmpty && $0 != "." && $0 != ".." && !$0.utf8.contains(0) })
    let flag = O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK
    var parents = [try Handle(open("/",flag | O_DIRECTORY | O_RDONLY),"/")]
    var prefix = ""
    for part in components.dropLast() {
        prefix += "/" + part
        let next = try Handle(openat(parents.last!.fd, part, flag | O_DIRECTORY | O_RDONLY),prefix)
        _ = try next.verify(S_IFDIR)
        parents.append(next)
    }
    let parent = parents.last!, name = components.last!
    let before = try parent.snapshot(name)
    try require(writing || before != nil)
    // O_EVTONLY cannot read file data. Validate spelling and identity even
    // on a case-insensitive volume before presenting this particular target.
    let metadata = try before.map { _ in
        try Handle(openat(parent.fd,name,flag | O_EVTONLY),request.target)
    }
    if let meta = metadata { try require(same(before,try meta.verify(S_IFREG)), .changed) }
    // Only metadata has been inspected. EOF, interruption or rejection cancels.
    try stdoutPipe.write(contentsOf: Data("ready\n".utf8))
    let approval = stdinPipe.readDataToEndOfFile()
    let run = Data("run\n".utf8)
    try require(approval.starts(with:run))
    let data = Data(approval.dropFirst(run.count))
    try require(data.count == request.length && data.count <= textLimit && String(data:data,encoding:.utf8) != nil)
    for directory in parents { _ = try directory.verify(S_IFDIR) }
    try require(same(before,try parent.snapshot(name)), .changed)
    if let meta = metadata { try require(same(before,try meta.verify(S_IFREG)), .changed) }
    let create = before == nil
    let file = try Handle(openat(parent.fd,name,flag | (writing ? O_RDWR : O_RDONLY) |
                                 (create ? O_CREAT | O_EXCL : 0),0o600), request.target)
    try require(flock(file.fd, LOCK_NB | (writing ? LOCK_EX : LOCK_SH)) == 0, .changed)
    let opened = try file.verify(S_IFREG)
    if !create { try require(same(before,opened), .changed) }
    let old = try file.readText()
    try require(same(opened,try parent.snapshot(name)), .changed)
    var result = old
    if writing {
        do {
            try file.store(data)
            result = try file.readText()
            try require(result == data, .io)
        } catch {
            if !create { try? file.store(old) }
            throw error
        }
    }
    let end = try file.verify(S_IFREG)
    try require(same(end,try parent.snapshot(name)) && (writing || same(opened,end)), .changed)
    try stdoutPipe.write(contentsOf: result)
}

do {
    switch CommandLine.arguments.dropFirst().first {
    case "preview": try preview()
    case "text": try scopedText()
    default: throw Refusal.unsupported
    }
} catch {
    // No user paths or document contents on the diagnostic channel.
    exit(1)
}
