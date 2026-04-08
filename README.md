# Multimodal Browser Copilot

A browser extension powered by generative AI that enables users to interact with web content using text, voice, images, and documents. Leveraging advanced LLMs, vision-language models, and retrieval-augmented generation (RAG), this tool provides intelligent question-answering and content analysis directly from your browser.

## Problem Statement

Modern web users interact with diverse content types—text, images, audio, and documents—across browsers and applications. However, extracting meaningful information, generating concise answers, and providing context-aware assistance from such multimodal data remains a challenge. This project solves this by providing a seamless browser-integrated solution that leverages state-of-the-art generative AI models to:

- **Ingest and process** diverse data types (text, images, audio, PDFs) directly from the browser.
- **Generate relevant answers, summaries, and captions** using advanced LLMs and vision-language models.
- **Enable retrieval-augmented generation (RAG)** to ground responses in user-provided or indexed content for accuracy and context.

## Features

### 1. **Text-based AI Q&A**
Ask questions about the current page or previously ingested documents and receive AI-generated answers.

### 2. **Voice Query (Speech-to-Text)**
Record your voice directly from the extension, transcribe audio to text, and get AI-generated answers to your spoken questions.

### 3. **Image Understanding**
Upload images to generate captions and ask context-aware questions about them, grounded in your indexed content.

### 4. **PDF Ingestion & Q&A**
Upload PDF files, extract and index their text, and ask questions about the content.

### 5. **Select Text from Webpages**
Enable selection mode to highlight and extract specific text from any webpage for further AI-powered queries.

### 6. **Multimodal Support**
Seamlessly handle text, images, audio, and PDF documents for information extraction and intelligent Q&A.

## Tech Stack

### Backend
- **Python** — Core language
- **FastAPI** — REST API framework with CORS support
- **SentenceTransformers** — Text embeddings (all-MiniLM-L6-v2)
- **FAISS** — Vector search and indexing
- **Transformers** — BLIP for image captioning, Whisper for audio transcription
- **Ollama** — Local LLM inference (Qwen2.5)
- **pdfplumber** — PDF text extraction
- **NumPy, SciPy, PIL** — Image and audio processing

### Frontend (Browser Extension)
- **JavaScript** — Content scripts and popup logic
- **HTML/CSS** — UI for popup interface
- **Manifest V3** — Modern browser extension standard

## Backend REST API Endpoints

- **POST /ingest** — Accepts raw text content and stores FAISS-indexed semantic embeddings for retrieval.
- **POST /query** — Accepts a user query, performs RAG retrieval over indexed content, and returns an LLM-generated answer with sources.
- **POST /query-image** — Accepts an image file and optional prompt, generates a BLIP-based caption, performs retrieval, and returns an LLM-generated answer.
- **POST /query-audio** — Accepts raw audio data (base64 float32 + sample rate), transcribes using Whisper, performs retrieval, and returns an LLM-generated answer with transcript.
- **POST /ingest-pdf** — Accepts a PDF file, extracts text, indexes it for retrieval, and confirms ingestion.
- **POST /query-selected-text** — Accepts selected text and a user query, performs context-aware LLM answering based on the selection.
- **POST /find-similar** — Accepts an image and a webpage URL, finds and returns images on the page similar to the uploaded image.

## Installation & Setup

### Prerequisites
- Python 3.8+
- Node.js (for extension development)
- Ollama (for local LLM inference)
- Chrome/Chromium-based browser

### Backend Setup

1. **Navigate to backend directory:**
   ```bash
   cd backend
   ```

2. **Install dependencies:**
   ```bash
   pip install -r requirements.txt
   ```

3. **Ensure Ollama is running** (on localhost:11434):
   ```bash
   ollama run qwen2.5
   ```

4. **Start the FastAPI server:**
   ```bash
   python -m uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
   ```

### Browser Extension Setup

1. **Navigate to extension directory:**
   ```bash
   cd extension
   ```

2. **Load the extension in Chrome:**
   - Open `chrome://extensions/`
   - Enable "Developer mode"
   - Click "Load unpacked"
   - Select the `extension` folder

3. **Verify the backend is running** at `http://localhost:8000`

## Usage

### Text Query
1. Open any webpage
2. Click the extension popup
3. Go to the **Text** tab
4. Type a question and click "Ask"

### Voice Query
1. Click the extension popup
2. Go to the **Voice** tab
3. Click "Start Recording" and speak your question
4. Click "Stop Recording" to get the answer

### Image Analysis
1. Go to the **Image** tab
2. Upload an image
3. Optionally provide a custom prompt
4. Click "Analyze Image"

### PDF Q&A
1. Go to the **PDF** tab
2. Upload a PDF file
3. Click "Ingest PDF"
4. Switch to **Text** tab and ask questions about the PDF

### Select Text from Page
1. Click "Enable Selection Mode" in the extension
2. Select text on the webpage
3. Ask questions about the selected content

## Project Structure

```
Multimodal Browser Copilot/
├── README.md
├── backend/
│   ├── requirements.txt
│   └── app/
│       ├── main.py           # FastAPI app setup
│       ├── models.py         # Data models
│       ├── rag.py            # RAG and multimodal processing
│       ├── routes.py         # API endpoints
│       └── utils.py          # Utility functions
└── extension/
    ├── manifest.json        # Extension manifest
    ├── popup.html          # Popup UI
    ├── popup.js            # Popup logic
    ├── background.js       # Background script
    ├── content.js          # Content script for page interaction
    └── styles.css          # Popup styling
```

## Configuration

### LLM Model
To use a different Ollama model, edit `backend/app/rag.py`:
```python
OLLAMA_MODEL = "qwen2.5"  # Change to your preferred model
```

Available models: `neural-chat`, `orca-mini`, `mistral`, etc.

### CORS Settings
To restrict extension access, modify `backend/app/main.py`:
```python
allow_origins=["*"]  # Specify extension URL instead of "*"
```

## Future Enhancements

- [ ] Multi-document RAG with document metadata
- [ ] Persistent vector database instead of in-memory FAISS
- [ ] Fine-tuned LLM for domain-specific queries
- [ ] Real-time collaborative Q&A features
- [ ] Support for more media types (video, audio files)
- [ ] Advanced caching and performance optimization

## Contributing

Contributions are welcome! Please feel free to submit issues and pull requests.

## License

This project is open-source and available under the MIT License.

---


