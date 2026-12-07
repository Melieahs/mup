import AppKit
import MupGenCore
import SwiftUI

struct SettingsView: View {
    @EnvironmentObject private var model: GeneratorViewModel
    @State private var saved = false

    var body: some View {
        Form {
            Section("输出") {
                TextField("保存目录", text: $model.saveDirectory)
                HStack {
                    Text("manifest 写入 <保存目录>/manifests/<id>.json")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button("选择…") { chooseDirectory() }
                }
            }
            Section("下载与架构") {
                Stepper(value: $model.maxDownloadMB, in: 50...5000, step: 50) {
                    Text("资产大小上限：" + String(model.maxDownloadMB) + " MB")
                }
                Picker("目标架构", selection: $model.targetArch) {
                    Text("x86_64").tag(Arch.x86_64)
                    Text("arm64").tag(Arch.arm64)
                    Text("universal").tag(Arch.universal)
                }
                .pickerStyle(.segmented)
            }
            Section("GitHub") {
                SecureField("Personal access token（可选）", text: $model.token)
                Text("token 只保存在钥匙串（service " + Keychain.service + "），不写入 UserDefaults、日志或导出文件。读取公开仓库可不填；提交 PR 需要 repo 权限。")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            HStack {
                Button("保存设置") {
                    model.saveSettings()
                    saved = true
                }
                Button("删除 token", role: .destructive) {
                    model.token = ""
                    Keychain.deleteToken()
                }
                Spacer()
                if saved { Text("已保存").font(.caption).foregroundStyle(.secondary) }
            }
        }
        .formStyle(.grouped)
        .padding(20)
        .frame(width: 560)
    }

    private func chooseDirectory() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.allowsMultipleSelection = false
        if panel.runModal() == .OK, let url = panel.url {
            model.saveDirectory = url.path
            model.saveSettings()
        }
    }
}
