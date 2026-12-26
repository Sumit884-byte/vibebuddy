// swift-tools-version:5.9
// VibeBuddy for Mac: a native app around the local VibeBuddy engine (vibebuddy.py).
// Build with ../scripts/make_native_app.sh, which wraps the binary into VibeBuddy.app.
import PackageDescription

let package = Package(
    name: "VibeBuddy",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(
            name: "VibeBuddy",
            path: "Sources/VibeBuddy",
            linkerSettings: [.linkedFramework("Carbon")]
        ),
    ]
)
