// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "mup-gen-app",
    defaultLocalization: "zh-Hans",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "MupGenCore", targets: ["MupGenCore"]),
        .executable(name: "mup-gen", targets: ["MupGenApp"]),
    ],
    targets: [
        .target(
            name: "MupGenCore",
            path: "Sources/MupGenCore",
            resources: [.copy("VERSION")]
        ),
        .executableTarget(
            name: "MupGenApp",
            dependencies: ["MupGenCore"],
            path: "Sources/MupGenApp"
        ),
        .testTarget(
            name: "MupGenCoreTests",
            dependencies: ["MupGenCore"],
            path: "Tests/MupGenCoreTests"
        ),
    ]
)
