// yuri-temps: prints the Mac's temperature sensors as one JSON object, {"<sensor>": <°C>}.
//
// Built by scripts/build-temps.mjs into dist/yuri-temps, run by src/home/system-stats.ts for the Home
// "This Mac" card. Node cannot reach these sensors, and Apple silicon exposes no temperature through
// sysctl/ioreg; IOHIDEventSystemClient (what menu-bar monitors use) needs no root. These are private
// IOKit symbols: if a macOS update removes them, this prints {} or fails, and the card falls back to the
// OS thermal state.
import Foundation
import IOKit

@_silgen_name("IOHIDEventSystemClientCreate")
func IOHIDEventSystemClientCreate(_ allocator: CFAllocator?) -> Unmanaged<AnyObject>?
@_silgen_name("IOHIDEventSystemClientSetMatching")
func IOHIDEventSystemClientSetMatching(_ client: AnyObject, _ matching: CFDictionary) -> Int32
@_silgen_name("IOHIDEventSystemClientCopyServices")
func IOHIDEventSystemClientCopyServices(_ client: AnyObject) -> Unmanaged<CFArray>?
@_silgen_name("IOHIDServiceClientCopyProperty")
func IOHIDServiceClientCopyProperty(_ service: AnyObject, _ key: CFString) -> Unmanaged<AnyObject>?
@_silgen_name("IOHIDServiceClientCopyEvent")
func IOHIDServiceClientCopyEvent(_ service: AnyObject, _ type: Int64, _ options: Int32, _ timestamp: Int64) -> Unmanaged<AnyObject>?
@_silgen_name("IOHIDEventGetFloatValue")
func IOHIDEventGetFloatValue(_ event: AnyObject, _ field: Int32) -> Double

let kIOHIDEventTypeTemperature: Int64 = 15
// Apple's vendor usage page / temperature-sensor usage.
let matching = ["PrimaryUsagePage": 0xff00, "PrimaryUsage": 5] as CFDictionary

var out: [String: Double] = [:]
if let client = IOHIDEventSystemClientCreate(kCFAllocatorDefault)?.takeRetainedValue() {
  _ = IOHIDEventSystemClientSetMatching(client, matching)
  let services = IOHIDEventSystemClientCopyServices(client)?.takeRetainedValue() as? [AnyObject] ?? []
  for service in services {
    guard let name = IOHIDServiceClientCopyProperty(service, "Product" as CFString)?.takeRetainedValue() as? String,
          let event = IOHIDServiceClientCopyEvent(service, kIOHIDEventTypeTemperature, 0, 0)?.takeRetainedValue()
    else { continue }
    let celsius = IOHIDEventGetFloatValue(event, Int32(kIOHIDEventTypeTemperature << 16))
    // Unpowered sensors read 0 or junk; keep plausible values only.
    if celsius > 0 && celsius < 150 { out[name] = (celsius * 10).rounded() / 10 }
  }
}
let data = (try? JSONSerialization.data(withJSONObject: out, options: [.sortedKeys])) ?? Data("{}".utf8)
FileHandle.standardOutput.write(data)
FileHandle.standardOutput.write(Data("\n".utf8))
