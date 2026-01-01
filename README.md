# SpaceScope 🌌

**SpaceScope** is a beautiful, modern disk usage visualizer built with **Electron** and **React**. It transforms your file system into a vibrant, interactive sunburst chart, allowing you to intuitively explore and manage your storage space.

![SpaceScope Screenshot](https://via.placeholder.com/1200x600?text=SpaceScope+Preview) *[Replace with actual screenshot]*

## ✨ Features

- **Interactive Sunburst Visualization**: Powered by D3.js, navigate your folders as a galaxy of data.
- **Deep Zoom & Pan**: Seamlessly zoom into sub-directories and pan across your file system universe.
- **Rich File Previews**: Instantly preview text, images, and videos directly within the app.
- **Smart Navigation**: Breadcrumbs and parent-folder navigation make exploring easy.
- **File Management**: Open files or move them to trash with a single click.
- **Responsive Design**: A fluid UI built with Tailwind CSS that looks great on any screen size.

## 🛠️ Tech Stack

- **Electron**: Cross-platform desktop application framework.
- **React**: Component-based UI library.
- **Vite**: Next-generation frontend tooling for lightning-fast builds.
- **D3.js**: Powerful library for producing dynamic, interactive data visualizations.
- **Tailwind CSS**: Utility-first CSS framework for rapid and beautiful UI development.
- **TypeScript**: Static typing for robust and maintainable code.

## 🚀 Getting Started

### Prerequisites

- Node.js (v16 or higher)
- npm or yarn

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

This command runs both the React dev server (Vite) and the Electron main process.

### Building for Production

To build the application for your OS:

```bash
npm run build
```

The output executables will be available in the `release` or `dist` directory (depending on configuration).

## 🎮 How to Use

1.  **Select a Folder**: Click "Select Folder" on the welcome screen to choose a directory to analyze.
2.  **Explore**:
    *   **Hover**: Hover over chart segments to see file/folder details.
    *   **Click**: Click a segment to select it and view robust details in the right panel.
    *   **Zoom/Pan**: Drag to pan, scroll to zoom in/out of the chart.
    *   **Double Cick**: Double click a directory in the chart or list to open it externally.
3.  **Manage**:
    *   Use the **Open** button to view the file in your OS explorer.
    *   Use the **Trash** button to move unwanted files to the trash.
    *   Navigate back using the **<** button in the details panel.

## 📄 License

MIT License - feel free to use and modify!

---

*Visualization inspired by various disk usage tools, re-imagined with a focus on aesthetics and interactivity.*