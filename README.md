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
- **Open in Finder**: Open files or folders in your OS file explorer with a single click
- **Move to Trash**: Safely delete unwanted files with trash support
- **Back Navigation**: Navigate to parent folders using the back button in the details panel
- **Auto-refresh**: Panel automatically updates after file deletion

### � Ghost File Detection (AI-Powered)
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

## 🚀 Getting Started

### Prerequisites

- Node.js (v16 or higher)
- npm or yarn
- [Ollama](https://ollama.ai) (optional, for Ghost File Detection)
- ffmpeg (optional, for video analysis)

### Installation

Clone the repository and install dependencies:

```bash
git clone https://github.com/yourusername/SpaceScope.git
cd SpaceScope
npm install
```

### Running Locally

Start the application in development mode:

```bash
npm start
```

This command builds both the React frontend and Electron main process, then launches the app.

### Building for Production

To build the application for your OS:

```bash
npm run build
```

The output will be available in the `dist-electron` directory.

## 🎮 How to Use

### Basic Navigation

1. **Select a Folder**: Click "Select Folder" on the welcome screen to choose a directory to analyze
2. **Explore**:
   - **Hover**: Hover over chart segments to see file/folder details
   - **Click**: Click a segment to select it and view details in the right panel
   - **Zoom/Pan**: Drag to pan, scroll to zoom in/out of the chart
   - **Double Click**: Double click a directory to open it in your file explorer
3. **Manage**:
   - Use the **Open** button to view the file/folder in Finder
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
├── assets/              # Static assets
└── dist-electron/       # Built Electron files
```

## 📄 License

MIT License - feel free to use and modify!

---

*Visualization inspired by various disk usage tools, re-imagined with a focus on aesthetics, interactivity, and intelligent file analysis.*