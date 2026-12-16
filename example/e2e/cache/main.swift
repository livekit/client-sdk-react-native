import Foundation

let args = Array(CommandLine.arguments.dropFirst())
let root = URL(fileURLWithPath: args[0], isDirectory: true)
let store = LKBatchStore(directory: root.appendingPathComponent("queue"),
                         purgeMarker: root.appendingPathComponent("purge"),
                         maxBytes: 16, maxBatches: 4, maxAgeSeconds: 86400)
do {
    switch args[1] {
    case "put":
        print(try store.put(id: args[2], body: Data(args[3].utf8)).joined(separator: ","))
    case "list":
        print(try store.pending().joined(separator: ","))
    case "read":
        print(try store.read(id: args[2]).flatMap { String(data: $0, encoding: .utf8) } ?? "-")
    case "replace":
        print(store.replace(id: args[2], parts: [args[3]: Data(args[4].utf8), args[5]: Data(args[6].utf8)]))
    case "remove":
        try store.remove(id: args[2])
        print("ok")
    case "clear":
        print(store.clear())
    default:
        fatalError("Unknown cache test operation")
    }
} catch {
    print("unavailable")
}
