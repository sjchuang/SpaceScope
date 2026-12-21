<p align="center"><img src="assets/icon.png" width="128" alt="SpaceScope icon" /></p>

# SpaceScope

**SpaceScope** is a beautiful, modern disk usage visualizer built with **Electron** and **React**. It transforms your file system into a vibrant, interactive sunburst chart, allowing you to intuitively explore and manage your storage space.

![SpaceScope Screenshot](assets/screenshot.png)

## ✨ Features

### Core Visualization
- **Interactive Sunburst Chart**: Powered by D3.js, navigate your folders as a galaxy of data
- **Deep Zoom & Pan**: Seamlessly zoom into sub-directories and pan across your file system
- **Rich File Previews**: Instantly preview text, images, and videos directly within the app
- **Smart Navigation**: Breadcrumbs and parent-folder navigation make exploring intuitive
- **File Details Panel**: View file metadata including creation date, modification date, and size

### File Management
- **Open in Finder / Explorer**: Open files or folders in your OS file explorer with a single click
- **Move to Trash**: Safely delete unwanted files with trash support
- **Back Navigation**: Navigate to parent folders using the back button in the details panel
- **Auto-refresh**: Panel automatically updates after file deletion

### Cross-platform & Updates
- **Runs on macOS, Windows and Linux**
- **Update notifications**: When a newer release is published, a download button appears in the title bar. You can also check manually at the bottom of the Settings panel

### 👻 Ghost File Detection (AI-Powered)
SpaceScope includes an innovative AI-powered feature to help identify and manage "ghost files" – old, unused, or unimportant files taking up space:

- **LLM-Powered Analysis**: Uses Ollama to analyze file contents with customizable LLM/VLM models
- **Smart Importance Scoring**: Each file/folder receives an importance score (0-100)
- **Content Understanding**: 
  - Text files: Content summarization
  - Images: Visual analysis using VLM
  - Videos: Multi-frame analysis with configurable frame count
  - Directories: Analysis based on name patterns and child contents
- **Quick Assessment**: Pattern-based pre-filtering skips obvious system/cache files without LLM calls
- **Cached Results**: Analysis results are cached in SQLite database for instant retrieval
- **Real-time Progress**: Granular progress updates during scanning with cancel support
- **Configurable Settings**:
  - LLM Model selection (default: `gpt-oss:20b`)
  - VLM Model selection (default: `devstral-small-2:24b`)
  - Video frame count for analysis
  - Custom importance scoring rules

## 🛠️ Tech Stack

| Category | Technology |
|----------|-----------|
| **Framework** | Electron (cross-platform desktop) |
| **Frontend** | React, TypeScript |
| **Build Tool** | Vite, esbuild |
| **Visualization** | D3.js |
| **Styling** | Tailwind CSS |
| **Animation** | Framer Motion |
| **Database** | better-sqlite3 |
| **AI Integration** | Ollama (local LLM/VLM) |
| **Video Processing** | fluent-ffmpeg |

## 📦 Installation

Install the latest release with a single command. Run the same command again to update.

### Windows

Open **PowerShell** and run:

```powershell
irm https://raw.githubusercontent.com/sjchuang/SpaceScope/main/install.ps1 | iex
```

This downloads the prebuilt app into `%LOCALAPPDATA%\Programs\SpaceScope` and adds a **SpaceScope** shortcut to the Start Menu. No administrator rights, Node.js or build tools are needed.

> The app is not code-signed, so Windows SmartScreen may ask for confirmation the first time you start it.

### macOS / Linux

```bash
curl -fsSL https://raw.githubusercontent.com/sjchuang/SpaceScope/main/install.sh | sh
```

This builds the latest release from source into `~/.spacescope` and adds a `spacescope` launcher to `~/.local/bin` (make sure that directory is on your `PATH`). It requires **git** and **Node.js 18+**.

### Installer options

Both installers read optional environment variables:

| Variable | Applies to | Purpose |
|----------|-----------|---------|
| `SPACESCOPE_VERSION` | both | Install a specific version (e.g. `0.1.0`) instead of the latest |
| `SPACESCOPE_INSTALL_DIR` | Windows | Install location |
| `SPACESCOPE_HOME` | macOS / Linux | Install location |
| `SPACESCOPE_BIN_DIR` | macOS / Linux | Where the `spacescope` launcher is placed |

```powershell
# Windows: install a specific version
$env:SPACESCOPE_VERSION = '0.1.0'; irm https://raw.githubusercontent.com/sjchuang/SpaceScope/main/install.ps1 | iex
```

```bash
# macOS / Linux: install a specific version
curl -fsSL https://raw.githubusercontent.com/sjchuang/SpaceScope/main/install.sh | SPACESCOPE_VERSION=0.1.0 sh
```

### Uninstalling

- **Windows**: delete `%LOCALAPPDATA%\Programs\SpaceScope` and the **SpaceScope** shortcut in the Start Menu
- **macOS / Linux**: `rm -rf ~/.spacescope ~/.local/bin/spacescope`

### Optional extras

- [Ollama](https://ollama.ai) for Ghost File Detection
- [ffmpeg](https://ffmpeg.org) on your `PATH` for video analysis

## 🚀 Building from Source

### Prerequisites

- Node.js (v18 or higher)
- npm
- [Ollama](https://ollama.ai) (optional, for Ghost File Detection)
- ffmpeg (optional, for video analysis)

### Setup

Clone the repository and install dependencies:

```bash
git clone https://github.com/sjchuang/SpaceScope.git
cd SpaceScope
npm install
```

### Running Locally

Start the application in development mode:

```bash
npm start
```

This command builds both the React frontend and Electron main process, then launches the app.

`npm install` also fetches the native SQLite module that matches Electron, so no compiler is needed on Windows, macOS or Linux.

### Packaging

To package the application for your OS:

```bash
npm run dist
```

The output will be available in the `release` directory.

> On Windows, packaging needs permission to create symbolic links: enable **Developer Mode** in Windows Settings, or run the command from an elevated terminal.

### Publishing a Release

Bump `version` in `package.json`, then push a matching tag. GitHub Actions builds the Windows package and publishes the release that the installers and the in-app update check use:

```bash
git tag v0.1.0
git push origin v0.1.0
```

## 🎮 How to Use

### Basic Navigation

1. **Select a Folder**: Click "Select Folder" on the welcome screen to choose a directory to analyze
2. **Explore**:
   - **Hover**: Hover over chart segments to see file/folder details
   - **Click**: Click a segment to select it and view details in the right panel
   - **Zoom/Pan**: Drag to pan, scroll to zoom in/out of the chart
   - **Double Click**: Double click a directory to open it in your file explorer
3. **Manage**:
   - Use the **Open** button to view the file/folder in Finder / Explorer
   - Use the **Trash** button to move unwanted files to trash
   - Navigate back using the **←** button in the details panel

### Ghost File Detection

1. **Enable Ghost Mode**: Click the Ghost icon (👻) in the toolbar to toggle Ghost File Detection
2. **Configure Settings**: Click the Settings gear icon to customize:
   - LLM/VLM models
   - Video analysis frame count
   - Importance scoring rules
3. **Start Scan**: Click the Scan button to analyze files in the current directory
4. **Review Results**: Files are colored by importance score, with lower scores indicating potential candidates for cleanup
5. **Clear Cache**: Use "Clear Directory Cache" if you want to re-analyze files

> **Note**: Ghost File Detection requires [Ollama](https://ollama.ai) to be installed and running locally.

## 📁 Project Structure

```
SpaceScope/
├── electron/
│   ├── main.ts          # Electron main process
│   ├── preload.ts       # Preload scripts for IPC
│   ├── scanner.ts       # File system scanner
│   ├── database.ts      # SQLite database for caching
│   └── ai-service.ts    # Ollama LLM/VLM integration
├── src/
│   ├── App.tsx          # Main React application
│   ├── components/      # React components
│   └── style.css        # Global styles
├── assets/              # Static assets and app icon
├── install.sh           # One-line installer (macOS / Linux)
├── install.ps1          # One-line installer (Windows)
├── dist-electron/       # Built Electron files
└── release/             # Packaged app (npm run dist)
```

## 📄 License

MIT License - feel free to use and modify!

---

*Visualization inspired by various disk usage tools, re-imagined with a focus on aesthetics, interactivity, and intelligent file analysis.*