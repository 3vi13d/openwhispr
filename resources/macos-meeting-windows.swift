/**
 * Lists on-screen windows for meeting screenshots: id, owner, bundle id, title, size.
 *
 * CoreGraphics reports owners and bounds without Accessibility. Window titles of
 * other apps can be blank until Screen Recording is granted; the bundle id is
 * still enough to find Zoom, Teams, and Webex. Prints a JSON array on stdout.
 *
 * Compile: swiftc -O -framework AppKit macos-meeting-windows.swift -o macos-meeting-windows
 */

import AppKit
import CoreGraphics
import Foundation

struct ListedWindow: Codable {
    let windowId: Int
    let ownerPid: Int32
    let ownerName: String
    let bundleId: String
    let title: String
    let layer: Int
    let width: Double
    let height: Double
    let onScreen: Bool
}

let info = CGWindowListCopyWindowInfo(
    [.optionOnScreenOnly, .excludeDesktopElements],
    kCGNullWindowID
) as? [[String: Any]] ?? []

var windows: [ListedWindow] = []
windows.reserveCapacity(info.count)

func metric(_ value: Any?) -> Double {
    if let number = value as? NSNumber { return number.doubleValue }
    if let number = value as? Double { return number }
    if let number = value as? Int { return Double(number) }
    return 0
}

for entry in info {
    let windowId = Int(metric(entry[kCGWindowNumber as String]))
    let ownerPid = Int32(metric(entry[kCGWindowOwnerPID as String]))
    let ownerName = entry[kCGWindowOwnerName as String] as? String ?? ""
    let title = entry[kCGWindowName as String] as? String ?? ""
    let layer = Int(metric(entry[kCGWindowLayer as String]))
    let bounds = entry[kCGWindowBounds as String] as? [String: Any] ?? [:]
    let width = metric(bounds["Width"])
    let height = metric(bounds["Height"])
    if windowId == 0 || width < 2 || height < 2 { continue }
    let bundleId = NSRunningApplication(processIdentifier: ownerPid)?.bundleIdentifier ?? ""
    windows.append(
        ListedWindow(
            windowId: windowId,
            ownerPid: ownerPid,
            ownerName: ownerName,
            bundleId: bundleId,
            title: title,
            layer: layer,
            width: width,
            height: height,
            onScreen: true
        )
    )
}

let encoder = JSONEncoder()
encoder.outputFormatting = [.sortedKeys]
if let data = try? encoder.encode(windows) {
    FileHandle.standardOutput.write(data)
}
