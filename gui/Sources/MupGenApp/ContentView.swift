import AppKit
import MupGenCore
import SwiftUI
import UniformTypeIdentifiers

struct ContentView: View {
    @EnvironmentObject private var model: GeneratorViewModel
    @State private var overwriteDialog = false
    @State private var uncheckedDialog = false

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                InputPane()
                    .frame(width: 300)
                Divider()
                AssetPane()
                    .frame(minWidth: 380, maxWidth: .infinity)
                Divider()
                PreviewPane(
                    onSave: saveTapped,
                    onChooseDirectory: chooseDirectory,
                    onCopy: copyJSON,
                    onDryRun: { model.runDryRun() },
                    onSubmit: { model.submitPullRequest() }
                )
                .frame(minWidth: 360, maxWidth: .infinity)
            }
            Divider()
            StatusBar()
        }
        .background(Color(nsColor: .windowBackgroundColor))
        .alert("错误", isPresented: errorPresented) {
            Button("好", role: .cancel) { model.errorMessage = nil }
        } message: {
            Text(model.errorMessage ?? "")
        }
        .confirmationDialog("目标文件已存在", isPresented: $overwriteDialog) {
            Button("覆盖", role: .destructive) { attemptSave(overwrite: true) }
            Button("取消", role: .cancel) {}
        } message: {
            Text(model.saveDirectoryURL.appendingPathComponent("manifests/" + model.fields.id + ".json").path)
        }
        .confirmationDialog("字段未经资产检查", isPresented: $uncheckedDialog) {
            Button("仍然保存") { attemptSave(overwrite: false) }
            Button("取消", role: .cancel) {}
        } message: {
            Text("bundleId、版本或架构来自文件名推断，尚未读取 Info.plist。保存的 manifest 会带“字段未经资产检查”说明。")
        }
        .confirmationDialog("资产超过大小上限", isPresented: oversizePresented) {
            Button("继续下载") { model.confirmOversizeDownload() }
            Button("取消", role: .cancel) { model.cancelOversizeDownload() }
        } message: {
            Text("该资产超过设置中的 " + String(model.maxDownloadMB) + " MB 上限。可继续下载，或在设置中调高上限。")
        }
    }

    private var errorPresented: Binding<Bool> {
        Binding(
            get: { model.errorMessage != nil },
            set: { value in if !value { model.errorMessage = nil } }
        )
    }

    private var oversizePresented: Binding<Bool> {
        Binding(
            get: { model.pendingOversizeAsset != nil },
            set: { value in if !value { model.cancelOversizeDownload() } }
        )
    }

    private func saveTapped() {
        if model.unchecked {
            uncheckedDialog = true
        } else {
            attemptSave(overwrite: false)
        }
    }

    private func attemptSave(overwrite: Bool) {
        do {
            _ = try model.save(to: model.saveDirectoryURL, overwrite: overwrite)
        } catch let error as MupGenError where error.code == "E23" {
            overwriteDialog = true
        } catch {
            model.errorMessage = (error as? MupGenError)?.errorDescription ?? error.localizedDescription
        }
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
            attemptSave(overwrite: false)
        }
    }

    private func copyJSON() {
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        pasteboard.setString(model.manifestJSON, forType: .string)
        model.statusText = "已复制 JSON 到剪贴板"
    }
}

// MARK: - 左栏

private struct InputPane: View {
    @EnvironmentObject private var model: GeneratorViewModel

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text("输入")
                    .font(.headline)
                Text(model.mode.subtitle)
                    .font(.caption2)
                    .foregroundStyle(.secondary)

                Picker("输入方式", selection: $model.mode) {
                    Text("GitHub").tag(InputMode.github)
                    Text("本地 .app").tag(InputMode.localApp)
                    Text("下载链接").tag(InputMode.directUrl)
                }
                .pickerStyle(.segmented)
                .labelsHidden()

                if model.mode == .github {
                    githubInput
                } else if model.mode == .directUrl {
                    directURLInput
                } else {
                    LocalDropView()
                }

                if let repo = model.repo {
                    Divider()
                    VStack(alignment: .leading, spacing: 4) {
                        Text(repo.fullName).font(.subheadline).bold()
                        if let description = repo.description, !description.isEmpty {
                            Text(description).font(.caption).foregroundStyle(.secondary).lineLimit(4)
                        }
                        if let release = model.release {
                            Text("Release " + release.tagName).font(.caption).foregroundStyle(.secondary)
                        }
                        Text("默认架构 " + model.targetArch.rawValue + "，可在设置中修改")
                            .font(.caption2).foregroundStyle(.tertiary)
                    }
                }

                if let url = model.localAppURL {
                    Divider()
                    Text(url.path).font(.caption2).foregroundStyle(.secondary).textSelection(.enabled)
                }

                Spacer(minLength: 0)
            }
            .padding(16)
        }
        .background(Color(nsColor: .controlBackgroundColor))
    }

    private var githubInput: some View {
        VStack(alignment: .leading, spacing: 8) {
            TextField("owner/repo 或 GitHub 链接", text: $model.githubText)
                .textFieldStyle(.roundedBorder)
                .onSubmit { model.loadGitHub() }
            Button {
                model.loadGitHub()
            } label: {
                Label("载入 Release", systemImage: "arrow.down.circle")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .disabled(model.busy)
            Text("支持仓库页、/releases/latest、/releases/tag/<tag> 与资产直链。")
                .font(.caption2)
                .foregroundStyle(.secondary)
        }
    }

    private var directURLInput: some View {
        VStack(alignment: .leading, spacing: 8) {
            TextField("https://example.com/App.dmg", text: $model.directURLText)
                .textFieldStyle(.roundedBorder)
                .onSubmit { model.loadDirectURL() }
            Button {
                model.loadDirectURL()
            } label: {
                Label("下载并读取应用信息", systemImage: "arrow.down.circle")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .disabled(model.busy || model.directURLText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            Text("只接受 .dmg / .zip / .tar.gz / .iso 的 https 直链；下载后会计算 SHA-256 并读取 Info.plist。")
                .font(.caption2)
                .foregroundStyle(.secondary)
            if model.busy, model.mode == .directUrl {
                HStack(spacing: 8) {
                    ProgressView(value: model.downloadProgress ?? 0)
                    Text(String(Int((model.downloadProgress ?? 0) * 100)) + "%")
                        .font(.caption2)
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                    Button("取消") { model.cancelDownload() }
                        .controlSize(.mini)
                }
            }
        }
    }
}

private struct LocalDropView: View {
    @EnvironmentObject private var model: GeneratorViewModel
    @State private var targeted = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            RoundedRectangle(cornerRadius: 10)
                .strokeBorder(style: StrokeStyle(lineWidth: 1.5, dash: [5]))
                .foregroundStyle(targeted ? Color.accentColor : Color.secondary.opacity(0.5))
                .frame(height: 150)
                .overlay {
                    VStack(spacing: 8) {
                        Image(systemName: "app.badge.checkmark")
                            .font(.system(size: 30))
                            .foregroundStyle(.secondary)
                        Text("拖入 .app 应用包")
                            .font(.callout)
                        Text("或点下方按钮选择")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                .background(
                    RoundedRectangle(cornerRadius: 10)
                        .fill(targeted ? Color.accentColor.opacity(0.08) : Color.clear)
                )
                .onDrop(of: [.fileURL], isTargeted: $targeted) { providers in
                    handleDrop(providers)
                }

            Button {
                chooseApp()
            } label: {
                Label("选择 .app…", systemImage: "folder")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            Text("本地模式需要填写应用的 HTTPS 下载链接；可只读 Info.plist 生成 manifest。")
                .font(.caption2)
                .foregroundStyle(.secondary)
        }
    }

    private func handleDrop(_ providers: [NSItemProvider]) -> Bool {
        guard !providers.isEmpty else { return false }
        if providers.count > 1 {
            model.errorMessage = MupGenError.multipleApps("一次只能拖入一个 .app").errorDescription
            return true
        }
        guard let provider = providers.first else { return false }
        provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { item, _ in
            var url: URL?
            if let data = item as? Data {
                url = URL(dataRepresentation: data, relativeTo: nil)
            } else if let itemURL = item as? URL {
                url = itemURL
            }
            guard let url else { return }
            Task { @MainActor in
                model.loadLocalApp(url)
            }
        }
        return true
    }

    private func chooseApp() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.allowedContentTypes = [.applicationBundle]
        if panel.runModal() == .OK, let url = panel.url {
            model.loadLocalApp(url)
        }
    }
}

// MARK: - 中栏

private struct AssetPane: View {
    @EnvironmentObject private var model: GeneratorViewModel

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if model.mode == .github {
                    assetsSection
                } else if model.mode == .directUrl {
                    directURLSection
                } else {
                    localSection
                }
                Divider()
                FieldEditor()
                Divider()
                ValidationList()
            }
            .padding(16)
        }
        .background(Color(nsColor: .textBackgroundColor))
    }

    private var assetsSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Release 资产").font(.headline)
                Spacer()
                Toggle("显示全部", isOn: $model.showAllAssets)
                    .toggleStyle(.switch)
                    .controlSize(.mini)
            }

            if model.candidates.isEmpty {
                Text("先载入 GitHub Release，资产会列在这里。")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.vertical, 12)
            } else {
                VStack(spacing: 0) {
                    ForEach(model.visibleCandidates) { asset in
                        AssetRow(asset: asset, selected: model.selectedAssetID == asset.id)
                        Divider()
                    }
                }
                .background(Color(nsColor: .controlBackgroundColor))
                .clipShape(RoundedRectangle(cornerRadius: 8))

                if model.showAllAssets == false, model.candidates.allSatisfy({ !$0.eligibility.isEligible }) {
                    Text("没有可用资产。打开“显示全部”查看 pkg 或架构不匹配的原因，或到 release 页面手动下载。")
                        .font(.caption)
                        .foregroundStyle(.orange)
                }

                HStack(spacing: 8) {
                    if model.busy {
                        ProgressView(value: model.downloadProgress ?? 0)
                            .frame(maxWidth: 160)
                        Button("取消") { model.cancelDownload() }
                    } else {
                        Button {
                            model.inspectSelectedAsset()
                        } label: {
                            Label("检查资产并读取应用信息", systemImage: "checkmark.seal")
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(model.selectedCandidate?.eligibility.isEligible != true)
                    }
                    Spacer()
                }
                Text("下载 dmg/zip/tar 后解包读取 Info.plist，并用 lipo 检测架构。")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
    }


    private var directURLSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("下载链接").font(.headline)
            if model.directURLText.isEmpty {
                Text("在左栏粘贴应用安装包的 https 深链，然后点“下载并读取应用信息”。")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            } else {
                Text(model.directURLText)
                    .font(.caption)
                    .textSelection(.enabled)
                    .lineLimit(3)
                    .truncationMode(.middle)
            }
            if let inspected = model.inspected, model.mode == .directUrl {
                Divider()
                LabeledContent("应用", value: inspected.bundleName)
                if let bundleId = inspected.bundleId {
                    LabeledContent("bundleId", value: bundleId)
                }
                LabeledContent("版本", value: inspected.shortVersion ?? inspected.bundleVersion ?? "—")
                LabeledContent("架构", value: inspected.architecture?.rawValue ?? "未检测")
                LabeledContent("format", value: model.fields.format.rawValue)
                if (model.fields.size ?? 0) > 0 {
                    LabeledContent("大小", value: ByteCountFormatter.string(fromByteCount: model.fields.size ?? 0, countStyle: .file))
                }
                if !model.fields.sha256.isEmpty {
                    Text(model.fields.sha256)
                        .font(.caption2)
                        .monospaced()
                        .textSelection(.enabled)
                }
            }
            if let error = model.errorMessage, model.mode == .directUrl {
                Text(error).font(.caption).foregroundStyle(.red).textSelection(.enabled)
            }
        }
    }
    private var localSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("本地应用").font(.headline)
            Text(model.inspected?.appPath.path ?? "尚未选择 .app")
                .font(.caption)
                .foregroundStyle(.secondary)
                .textSelection(.enabled)
            Text("id、版本、bundleId 与架构已从 Info.plist 读取；请补全下载 URL 与 SHA-256。")
                .font(.caption2)
                .foregroundStyle(.secondary)
        }
    }
}

private struct AssetRow: View {
    @EnvironmentObject private var model: GeneratorViewModel
    let asset: AssetCandidate
    let selected: Bool

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: selected ? "largecircle.fill.circle" : "circle")
                .foregroundStyle(selected ? Color.accentColor : Color.secondary)
                .padding(.top, 2)
            VStack(alignment: .leading, spacing: 3) {
                Text(asset.name)
                    .font(.callout)
                    .lineLimit(1)
                    .truncationMode(.middle)
                HStack(spacing: 8) {
                    Text(asset.format.rawValue)
                    if let architecture = asset.architecture {
                        Text(architecture.rawValue)
                    }
                    Text(ByteCountFormatter.string(fromByteCount: asset.size, countStyle: .file))
                }
                .font(.caption2)
                .foregroundStyle(.secondary)
                if let reason = asset.eligibility.reason {
                    Text(reason).font(.caption2).foregroundStyle(.orange)
                } else if let digest = asset.digest, digest.hasPrefix("sha256:") {
                    Text("digest " + String(digest.dropFirst(7).prefix(12)) + "…")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .monospaced()
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .contentShape(Rectangle())
        .onTapGesture {
            if asset.eligibility.isEligible {
                model.selectAsset(asset.id)
            }
        }
        .opacity(asset.eligibility.isEligible ? 1 : 0.55)
    }
}

private struct FieldEditor: View {
    @EnvironmentObject private var model: GeneratorViewModel

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Manifest 字段").font(.headline)
            Grid(alignment: .leading, horizontalSpacing: 8, verticalSpacing: 6) {
                row("id", .id, \.id)
                row("name", .name, \.name)
                row("version", .version, \.version)
                row("description", .description, \.description)
                row("homepage", .homepage, \.homepage)
                row("license", .license, \.license)
                row("vendor", .vendor, \.vendor)
                row("bundleId", .bundleId, \.bundleId)
                row("bundleName", .bundleName, \.bundleName)
                row("os.min", .minOS, \.minOS)
                GridRow {
                    label("arch", .arch)
                    Picker("", selection: model.pickerBinding(.arch, \.arch)) {
                        Text("x86_64").tag("x86_64")
                        Text("arm64").tag("arm64")
                        Text("universal").tag("universal")
                    }
                    .labelsHidden()
                    .pickerStyle(.segmented)
                }
                row("url", .url, \.url)
                row("sha256", .sha256, \.sha256)
                GridRow {
                    label("install.dir", .installDir)
                    TextField("", text: model.binding(.installDir, \.installDir))
                        .textFieldStyle(.roundedBorder)
                }
                GridRow {
                    label("update", .strategy)
                    Picker("", selection: model.pickerBinding(.strategy, \.strategy)) {
                        Text("managed").tag("managed")
                        Text("self").tag("self")
                        Text("manual").tag("manual")
                    }
                    .labelsHidden()
                }
                GridRow {
                    label("format", .format)
                    Picker("", selection: model.formatBinding()) {
                        Text("dmg").tag("dmg")
                        Text("zip").tag("zip")
                        Text("tar").tag("tar")
                        Text("iso").tag("iso")
                    }
                    .labelsHidden()
                    .pickerStyle(.menu)
                }
            }
        }
    }

    private func row(_ title: String, _ key: FieldKey, _ keyPath: WritableKeyPath<GenFields, String>) -> some View {
        GridRow {
            label(title, key)
            TextField("", text: model.binding(key, keyPath))
                .textFieldStyle(.roundedBorder)
                .font(key == .url || key == .sha256 ? .system(size: 11, design: .monospaced) : .body)
        }
    }

    private func label(_ title: String, _ key: FieldKey) -> some View {
        HStack(spacing: 4) {
            Text(title)
                .font(.caption)
                .foregroundStyle(.secondary)
                .frame(width: 74, alignment: .leading)
            Text(model.sourceLabel(key))
                .font(.system(size: 8))
                .padding(.horizontal, 4)
                .padding(.vertical, 1)
                .background(Color.secondary.opacity(0.15))
                .clipShape(Capsule())
        }
    }
}

private struct ValidationList: View {
    @EnvironmentObject private var model: GeneratorViewModel

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("校验").font(.headline)
                Spacer()
                Text(String(model.validation.errors.count) + " 错误 · " + String(model.validation.warnings.count) + " 警告")
                    .font(.caption)
                    .foregroundStyle(model.validation.hasErrors ? .red : .secondary)
            }
            if model.validation.issues.isEmpty {
                Label("L1-L13 全部通过", systemImage: "checkmark.circle.fill")
                    .font(.callout)
                    .foregroundStyle(.green)
            } else {
                ForEach(model.validation.issues) { issue in
                    HStack(alignment: .top, spacing: 6) {
                        Image(systemName: issue.severity == .error ? "xmark.octagon.fill" : "exclamationmark.triangle.fill")
                            .foregroundStyle(issue.severity == .error ? .red : .orange)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(issue.rule + " " + (issue.field?.rawValue ?? "-")).font(.caption).bold()
                            Text(issue.message).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
    }
}

// MARK: - 右栏

private struct PreviewPane: View {
    @EnvironmentObject private var model: GeneratorViewModel
    let onSave: () -> Void
    let onChooseDirectory: () -> Void
    let onCopy: () -> Void
    let onDryRun: () -> Void
    let onSubmit: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("JSON 预览").font(.headline)
                Spacer()
                Text(String(model.manifestJSON.split(separator: "\n").count) + " 行")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                Button {
                    onCopy()
                } label: {
                    Image(systemName: "doc.on.doc")
                }
                .help("复制 JSON（⌘⇧C）")
                .keyboardShortcut("c", modifiers: [.command, .shift])
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)

            Divider()

            ScrollView([.vertical, .horizontal]) {
                Text(model.manifestJSON)
                    .font(.system(size: 13, design: .monospaced))
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(12)
            }
            .background(Color(nsColor: .textBackgroundColor))

            Divider()

            VStack(alignment: .leading, spacing: 8) {
                if let dryRun = model.dryRun {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(dryRun.canSubmit ? "dry-run 通过" : (dryRun.state == .equivalent ? "已存在且等价（无需提交）" : "dry-run 未通过"))
                            .font(.caption).bold()
                            .foregroundStyle(dryRun.canSubmit || dryRun.state == .equivalent ? .green : .red)
                        ForEach(dryRun.checks) { check in
                            HStack(spacing: 4) {
                                Image(systemName: check.passed ? "checkmark.circle" : "xmark.circle")
                                    .foregroundStyle(check.passed ? .green : .red)
                                Text(check.title + "：" + check.detail)
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                        }
                        if dryRun.state == .conflict || dryRun.state == .overwrite {
                            Toggle("覆盖已有 manifest（update）", isOn: Binding(
                                get: { model.allowOverwrite },
                                set: { value in
                                    model.allowOverwrite = value
                                    onDryRun()
                                }
                            ))
                            .toggleStyle(.checkbox)
                            .font(.caption2)
                        }
                        if dryRun.canSubmit {
                            Button("创建 PR") { onSubmit() }
                                .buttonStyle(.bordered)
                                .disabled(model.isSubmitting)
                        }
                    }
                }

                HStack(spacing: 8) {
                    Button {
                        onSave()
                    } label: {
                        Label("保存", systemImage: "square.and.arrow.down")
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(model.validation.hasErrors || model.fields.id.isEmpty || model.saveBlocked)

                    Button("选择目录…") { onChooseDirectory() }
                        .disabled(model.validation.hasErrors)

                    Button {
                        onDryRun()
                    } label: {
                        Label("提交 dry-run", systemImage: "arrow.triangle.branch")
                    }
                    .disabled(model.validation.hasErrors || model.isSubmitting || model.saveBlocked)
                    Spacer()
                }
                .font(.caption)

                Text("保存到 " + model.saveDirectoryURL.path + "/manifests")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)

                Divider().padding(.vertical, 2)

                DirectImportPanel()
            }
            .padding(12)
        }
    }
}

/// 直接导入到源仓库：一次 commit 写 manifest（+索引），不建分支、不开 PR。
private struct DirectImportPanel: View {
    @EnvironmentObject private var model: GeneratorViewModel
    @State private var expanded = false
    @State private var pendingDelete: SourcePackage?

    var body: some View {
        DisclosureGroup(isExpanded: $expanded) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Text("仓库").font(.caption2).foregroundStyle(.secondary)
                    TextField("owner/repo", text: $model.directTargetRepo)
                        .textFieldStyle(.roundedBorder)
                        .frame(maxWidth: 200)
                    Text("分支").font(.caption2).foregroundStyle(.secondary)
                    TextField("main", text: $model.directBranch)
                        .textFieldStyle(.roundedBorder)
                        .frame(width: 70)
                    Text("目录").font(.caption2).foregroundStyle(.secondary)
                    TextField("manifests", text: $model.directDirectory)
                        .textFieldStyle(.roundedBorder)
                        .frame(width: 90)
                }
                .font(.caption2)

                Toggle("同时更新 index.json", isOn: $model.directUpdateIndex)
                    .toggleStyle(.checkbox)
                    .font(.caption2)

                if let dryRun = model.directDryRun {
                    Text(stateText(dryRun))
                        .font(.caption).bold()
                        .foregroundStyle(stateColor(dryRun))

                    ForEach(dryRun.checks) { check in
                        HStack(spacing: 4) {
                            Image(systemName: check.passed ? "checkmark.circle" : "xmark.circle")
                                .foregroundStyle(check.passed ? .green : .red)
                            Text(check.title + "：" + check.detail)
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                    }

                    if dryRun.state == .conflict || dryRun.state == .overwrite {
                        Toggle("覆盖已有 manifest（update）", isOn: Binding(
                            get: { model.allowOverwrite },
                            set: { value in
                                model.allowOverwrite = value
                                model.runDirectDryRun()
                            }
                        ))
                        .toggleStyle(.checkbox)
                        .font(.caption2)
                    }

                    ForEach(dryRun.files, id: \.path) { file in
                        Text(actionLabel(file.action) + " " + file.path)
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }

                    if dryRun.state == .conflict && !model.allowOverwrite {
                        Text("目标 manifest 已存在且内容不同：勾选上方的「覆盖已有 manifest（update）」即可覆盖（勾选后自动重新预检）。")
                            .font(.caption2)
                            .foregroundStyle(.orange)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }

                if let text = model.directResultText {
                    Text(text)
                        .font(.caption2)
                        .foregroundStyle(.green)
                        .textSelection(.enabled)
                        .lineLimit(2)
                }

                HStack(spacing: 8) {
                    Button("导入预检") { model.runDirectDryRun() }
                        .disabled(model.validation.hasErrors || model.isImporting || model.saveBlocked || model.fields.id.isEmpty)
                    Button("直接导入") { model.importDirect() }
                        .buttonStyle(.borderedProminent)
                        .disabled(model.isImporting || !(model.directDryRun?.canImport ?? false))
                    if model.isImporting {
                        ProgressView().controlSize(.small)
                    }
                    Spacer()
                }
                .font(.caption2)
                Divider().padding(.vertical, 2)

                HStack(spacing: 8) {
                    Text("源包").font(.caption2).foregroundStyle(.secondary)
                    Button("刷新列表") { model.refreshSourcePackages() }
                        .disabled(model.isLoadingPackages || model.isImporting)
                    if model.isLoadingPackages { ProgressView().controlSize(.small) }
                    Spacer()
                }
                .font(.caption2)

                if let message = model.sourceManageMessage {
                    Text(message)
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                        .lineLimit(2)
                }

                if !model.sourcePackages.isEmpty {
                    ForEach(model.sourcePackages.prefix(40)) { package in
                        HStack(spacing: 6) {
                            Text(package.id)
                                .font(.caption2)
                                .lineLimit(1)
                                .truncationMode(.middle)
                            Spacer()
                            Button("删除", role: .destructive) { pendingDelete = package }
                                .buttonStyle(.borderless)
                                .font(.caption2)
                        }
                    }
                    if model.sourcePackages.count > 40 {
                        Text("还有 " + String(model.sourcePackages.count - 40) + " 个包…")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .padding(.top, 4)
        } label: {
            Label("直接导入到源仓库", systemImage: "arrow.up.doc")
                .font(.caption)
        }
        .confirmationDialog(
            pendingDelete.map { "删除 \($0.id)？" } ?? "删除包",
            isPresented: Binding(
                get: { pendingDelete != nil },
                set: { if !$0 { pendingDelete = nil } }
            ),
            presenting: pendingDelete
        ) { package in
            Button("删除 " + package.id, role: .destructive) {
                model.deleteSourcePackage(package)
                pendingDelete = nil
            }
            Button("取消", role: .cancel) { pendingDelete = nil }
        } message: { package in
            let target = model.directTargetRepo
            let directory = model.directDirectory
            Text("将从 \(target) 的 \(directory) 删除 \(package.path)，并从 index.json 移除条目。此操作会创建一个提交。")
        }
    }

    private func stateText(_ dryRun: DirectImportDryRun) -> String {
        switch dryRun.state {
        case .equivalent: return "已存在且等价（无需导入）"
        case .conflict: return "冲突：目标 manifest 内容不同"
        case .overwrite: return "将覆盖已有 manifest"
        case .new: return dryRun.canImport ? "预检通过，可以导入" : "预检未通过"
        }
    }

    private func stateColor(_ dryRun: DirectImportDryRun) -> Color {
        if dryRun.state == .equivalent { return .green }
        return dryRun.canImport ? .green : .red
    }

    private func actionLabel(_ action: String) -> String {
        switch action {
        case "create": return "新建"
        case "update": return "更新"
        default: return "不变"
        }
    }
}

// MARK: - 状态栏

private struct StatusBar: View {
    @EnvironmentObject private var model: GeneratorViewModel

    private var color: Color {
        if model.errorMessage != nil { return .red }
        if model.busy { return .orange }
        return .green
    }

    var body: some View {
        HStack(spacing: 8) {
            Circle().fill(color).frame(width: 8, height: 8)
            Text(model.statusLine)
                .font(.caption)
                .lineLimit(1)
                .truncationMode(.middle)
            Spacer()
            if let progress = model.downloadProgress {
                ProgressView(value: progress).frame(width: 120)
            }
            Text(String(model.validation.errors.count) + " 错误 · " + String(model.validation.warnings.count) + " 警告")
                .font(.caption2)
                .foregroundStyle(model.validation.hasErrors ? .red : .secondary)
            Text("mup-gen " + MupGenVersion.current)
                .font(.caption2)
                .foregroundStyle(.tertiary)
        }
        .padding(.horizontal, 16)
        .frame(height: 28)
        .background(Color(nsColor: .controlBackgroundColor))
    }
}
