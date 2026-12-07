import SwiftUI

@main
struct MupGenApp: App {
    @StateObject private var model = GeneratorViewModel()

    var body: some Scene {
        WindowGroup("mup-gen") {
            ContentView()
                .environmentObject(model)
                .frame(minWidth: 900, minHeight: 620)
        }
        .defaultSize(width: 1120, height: 760)

        Settings {
            SettingsView()
                .environmentObject(model)
        }
    }
}
