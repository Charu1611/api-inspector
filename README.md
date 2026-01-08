# API Inspector

A Chrome extension for capturing and inspecting HTTP API calls with AI-powered explanations.

![API Inspector Screenshot](screenshot.png)

## Features

- **Real-time Network Capture** - Monitor all fetch and XHR requests as they happen
- **Smart Filtering** - Filter by method, status code, type, or search by endpoint
- **Multiple Views** - Flat timeline, waterfall, domain grouping, or endpoint grouping
- **Request Diff** - Compare two API responses side-by-side
- **Request Replay** - Re-send requests with editable headers and body
- **Performance Insights** - Detect slow requests, duplicates, and total API time
- **AI Explanations** - Get AI-powered explanations using Google Gemini
- **Privacy-First** - Automatic sanitization of sensitive data before AI analysis

## Installation

1. Clone this repository
2. Set up your Gemini API key:
   ```bash
   cp config.example.js config.js
   ```
   Edit `config.js` and add your Gemini API key
3. Open Chrome and go to `chrome://extensions/`
4. Enable **Developer mode**
5. Click **Load unpacked** and select this folder

## Usage

1. Click the API Inspector icon in your toolbar
2. Navigate to any website
3. Watch API calls appear in real-time
4. Click any request to see full details
5. Use the **Explain** tab for AI-powered insights

### Keyboard Shortcuts

- `Cmd/Ctrl + K` - Focus search
- `Escape` - Close panels

## Configuration

The extension requires a Gemini API key for AI features:

1. Get your API key from [Google AI Studio](https://makersuite.google.com/app/apikey)
2. Copy `config.example.js` to `config.js`
3. Add your API key to `config.js`

**Note:** `config.js` is gitignored and will never be committed.

## Architecture

```
Web Page → inject.js → content.js → background.js → sidepanel
```

- **inject.js** - Intercepts fetch/XHR in page context
- **content.js** - Bridges page and extension
- **background.js** - Stores requests and manages state
- **sidepanel/** - UI for viewing and analyzing requests

## Privacy

- No data is sent to external servers except when using AI Explain
- AI analysis automatically removes auth headers, tokens, and sensitive data
- No session persistence - data clears when panel closes

## Browser Support

- Chrome 114+
- Edge 114+

## License

MIT
