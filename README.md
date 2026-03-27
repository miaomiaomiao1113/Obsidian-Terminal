# Obsidian Terminal Plugin

在 Obsidian 中嵌入一个原生的全功能终端（基于 `xterm.js` 和 `node-pty`）。支持完整的 PowerShell / Bash 交互环境。

## 特性 (Features)
- 🖥️ **完整的终端体验**：支持命令行彩色输出、快捷键支持。
- 📋 **便捷的剪贴板交互**：支持右键单击复制/粘贴，支持 `Ctrl+C` 和 `Ctrl+V`。
- 🎨 **主题匹配**：与 Obsidian 深色模式完美融合。
- ⚙️ **自动缩放**：拖拽或最大化面板时，终端自动匹配其行列数。

## 安装指南 (Installation)

### 手动安装 (Manual Installation)
1. 在 GitHub 的 [Releases](../../releases) 页面下载最新的 `main.js`，`styles.css`，`manifest.json`。
2. 在你的 Obsidian 库的 `.obsidian/plugins/` 目录下创建一个名为 `obsidian-terminal` 的新文件夹。
3. 将下载的这三个文件放入该文件夹中。
4. 重启 Obsidian 并在**第三方插件**设置中启用它。
*注意：本插件依赖底层原生 Node 模块（node-pty）。若你的操作系统无法直接运行，可能需要在插件目录下手动执行 `npm install` 与重构。*

## 开发者构建 (Development)

```bash
npm install
npm run build
```

## 开源协议
[MIT License](./LICENSE)
