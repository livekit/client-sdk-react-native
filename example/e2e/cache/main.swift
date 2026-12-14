import Foundation

let args = Array(CommandLine.arguments.dropFirst())
let root = URL(fileURLWithPath: args[0], isDirectory: true)
let store = LKBatchStore(directory: root.appendingPathComponent("queue"),
                         purgeMarker: root.appendingPathComponent("purge"),
                         maxBytes: 16, maxBatches: 4, maxAgeSeconds: 86400)
switch args[1] {
case "put":
    _ = try store.put(id: args[2], body: Data(args[3].utf8))
case "list":
    print(store.pending().joined(separator: ","))
case "read":
    print(store.read(id: args[2]).flatMap { String(data: $0, encoding: .utf8) } ?? "-")
case "replace":
    print(store.replace(id: args[2], parts: [args[3]: Data(args[4].utf8), args[5]: Data(args[6].utf8)]))
case "clear":
    print(store.clear())
default:
    fatalError("Unknown cache test operation")
}
