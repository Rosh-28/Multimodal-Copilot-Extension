// Tab switching functionality
document.querySelectorAll(".tab-btn").forEach(btn => {
    btn.addEventListener("click", () => {
        const tabName = btn.getAttribute("data-tab");
        
        // Deactivate all tabs
        document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
        document.querySelectorAll(".tab-content").forEach(content => content.classList.remove("active"));
        
        // Activate selected tab
        btn.classList.add("active");
        document.getElementById(tabName).classList.add("active");
    });
});

// Helper function to convert markdown to HTML
function markdownToHtml(text) {
    // Clean up LaTeX notation - convert to code format for better display
    text = text.replace(/\\\(/g, '`');  // \( -> `
    text = text.replace(/\\\)/g, '`');  // \) -> `
    
    // Clean up random backslashes that might appear
    text = text.replace(/\\([^\\])/g, '$1');  // Remove stray backslashes
    
    // Handle multiple line breaks
    text = text.replace(/\n{3,}/g, '\n\n');
    
    if (typeof marked === 'undefined') {
        // If marked is not loaded, just escape HTML and add basic formatting
        return text
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/\n\n/g, '</p><p>')
            .replace(/\n/g, '<br>');
    }
    
    marked.setOptions({
        breaks: true,
        gfm: true,
        pedantic: false
    });
    
    let html = marked.parse(text);
    
    // Clean up any remaining LaTeX-like patterns
    html = html.replace(/&\(.*?\)/g, (match) => {
        return match.replace(/&\(/g, '<code>').replace(/\)/g, '</code>');
    });
    
    return html;
}

let isRecording = false;

// Text query handler
document.getElementById("ask").addEventListener("click", async () => {
    const query = document.getElementById("query").value;
    if (!query.trim()) return;
    
    const responseDiv = document.getElementById("response");
    responseDiv.classList.add("show", "loading");
    responseDiv.innerHTML = "";

    try {
        const response = await fetch("http://localhost:8000/query", {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify({query})
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const data = await response.json();
        responseDiv.classList.remove("loading");
        
        // Check if response contains an error
        if (data.error) {
            responseDiv.innerHTML = `<strong>Error:</strong> ${data.error}`;
        } else {
            responseDiv.innerHTML = markdownToHtml(data.answer || "No answer received");
        }
    } catch (error) {
        responseDiv.classList.remove("loading");
        console.error("Query error:", error);
        responseDiv.innerHTML = `<strong>Error:</strong> ${error.message}. Make sure the backend is running on http://localhost:8000`;
    }
});

// Voice recording handler
document.getElementById("recordBtn").addEventListener("click", async () => {
    const recordBtn = document.getElementById("recordBtn");
    const recordingIndicator = document.getElementById("recordingIndicator");
    
    if (!isRecording) {
        // Start recording
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            chrome.tabs.sendMessage(tabs[0].id, { action: "startRecording" }, (response) => {
                if (response && response.success) {
                    isRecording = true;
                    recordBtn.classList.add("recording");
                    recordBtn.querySelector(".voice-text").innerText = "Stop Recording";
                    recordingIndicator.classList.add("active");
                } else {
                    alert("Microphone access denied. Please allow microphone access for this site.");
                }
            });
        });
    } else {
        // Stop recording
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            chrome.tabs.sendMessage(tabs[0].id, { action: "stopRecording" }, (response) => {
                if (response && response.success && response.audioData) {
                    isRecording = false;
                    recordBtn.classList.remove("recording");
                    recordBtn.querySelector(".voice-text").innerText = "Start Recording";
                    recordingIndicator.classList.remove("active");
                    
                    // Send raw audio data
                    sendAudio(response.audioData, response.sampleRate);
                } else {
                    alert("Error stopping recording");
                }
            });
        });
    }
});

// Send audio to backend
async function sendAudio(audioDataBase64, sampleRate) {
    const responseDiv = document.getElementById("response");
    const transcriptDiv = document.getElementById("transcriptText");
    
    responseDiv.classList.add("show", "loading");
    responseDiv.innerHTML = "";
    transcriptDiv.classList.remove("show");

    try {
        const response = await fetch("http://localhost:8000/query-audio", {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify({
                audioData: audioDataBase64,
                sampleRate: sampleRate
            })
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const data = await response.json();
        
        // Check for error in response
        if (data.error) {
            responseDiv.classList.remove("loading");
            responseDiv.innerHTML = `<strong>Error:</strong> ${data.error}`;
            return;
        }
        
        // Show transcribed text
        if (data.transcript) {
            transcriptDiv.innerText = "Transcribed: " + data.transcript;
            transcriptDiv.classList.add("show");
        }
        
        responseDiv.classList.remove("loading");
        responseDiv.innerHTML = markdownToHtml(data.answer || "No answer received");
    } catch (error) {
        responseDiv.classList.remove("loading");
        console.error("Audio error:", error);
        responseDiv.innerHTML = `<strong>Error:</strong> ${error.message}. Make sure the backend is running on http://localhost:8000`;
    }
}

// Image upload preview
document.getElementById("imageInput").addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;
    
    const reader = new FileReader();
    reader.onload = (event) => {
        const preview = document.getElementById("imagePreview");
        preview.innerHTML = `<img src="${event.target.result}" alt="Preview">`;
    };
    reader.readAsDataURL(file);
});

// Image query handler
document.getElementById("askImage").addEventListener("click", async () => {
    const file = document.getElementById("imageInput").files[0];
    if (!file) {
        alert("Please select an image");
        return;
    }
    
    const prompt = document.getElementById("imagePrompt").value || "";
    const responseDiv = document.getElementById("response");
    responseDiv.classList.add("show", "loading");
    responseDiv.innerHTML = "";

    try {
        const formData = new FormData();
        formData.append("file", file);
        if (prompt.trim()) {
            formData.append("prompt", prompt);
        }

        const response = await fetch("http://localhost:8000/query-image", {
            method: "POST",
            body: formData
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const data = await response.json();
        responseDiv.classList.remove("loading");
        
        // Check for error in response
        if (data.error) {
            responseDiv.innerHTML = `<strong>Error:</strong> ${data.error}`;
        } else {
            responseDiv.innerHTML = markdownToHtml(data.answer || "No answer received");
        }
    } catch (error) {
        responseDiv.classList.remove("loading");
        console.error("Image query error:", error);
        responseDiv.innerHTML = `<strong>Error:</strong> ${error.message}. Make sure the backend is running on http://localhost:8000`;
    }
});

// Similar image upload preview
document.getElementById("similarImageInput").addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;
    
    const reader = new FileReader();
    reader.onload = (event) => {
        const preview = document.getElementById("similarImagePreview");
        preview.innerHTML = `<img src="${event.target.result}" alt="Preview">`;
    };
    reader.readAsDataURL(file);
});

// Find similar items handler
document.getElementById("findSimilar").addEventListener("click", async () => {
    const file = document.getElementById("similarImageInput").files[0];
    if (!file) {
        alert("Please select an image");
        return;
    }
    
    const resultsDiv = document.getElementById("similarResults");
    resultsDiv.innerHTML = "<p style='font-size: 12px; color: #666;'>🔍 Searching for similar items on the page...</p>";
    resultsDiv.style.display = "block";

    try {
        // Get the current tab
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        const currentTab = tabs[0];
        
        const formData = new FormData();
        formData.append("file", file);
        formData.append("tab_id", currentTab.id);
        formData.append("url", currentTab.url);

        const response = await fetch("http://localhost:8000/find-similar", {
            method: "POST",
            body: formData
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const data = await response.json();
        
        if (data.error) {
            resultsDiv.innerHTML = `<p style="color: #d32f2f; font-size: 12px;"><strong>Error:</strong> ${data.error}</p>`;
        } else if (data.matches && data.matches.length > 0) {
            resultsDiv.innerHTML = `<p style="color: #388e3c; font-size: 12px;"><strong>✅ Found ${data.matches.length} similar item(s)!</strong></p>
                <p style="font-size: 11px; color: #666;">Items are highlighted in yellow on the page.</p>`;
            
            // Send message to content script to highlight matches
            const matchIndices = data.matches.map(m => m.index);
            chrome.tabs.sendMessage(currentTab.id, {
                action: "highlightMatches",
                matchIndices: matchIndices
            }, (response) => {
                if (chrome.runtime.lastError) {
                    console.log("Could not send message to content script");
                }
            });
        } else {
            resultsDiv.innerHTML = `<p style="color: #f57c00; font-size: 12px;">No similar items found on this page.</p>`;
        }
    } catch (error) {
        console.error("Find similar error:", error);
        resultsDiv.innerHTML = `<p style="color: #d32f2f; font-size: 12px;"><strong>Error:</strong> ${error.message}. Make sure the backend is running on http://localhost:8000</p>`;
    }
});

// PDF upload preview
document.getElementById("pdfInput").addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;
    
    const preview = document.getElementById("pdfPreview");
    preview.innerHTML = `<div class="pdf-info">
        <div>📄 ${file.name}</div>
        <div class="file-size">${(file.size / 1024 / 1024).toFixed(2)} MB</div>
    </div>`;
});

// PDF ingest handler
document.getElementById("ingestPdf").addEventListener("click", async () => {
    const file = document.getElementById("pdfInput").files[0];
    if (!file) {
        alert("Please select a PDF file");
        return;
    }
    
    const responseDiv = document.getElementById("response");
    responseDiv.classList.add("show", "loading");
    responseDiv.innerHTML = "";

    try {
        const formData = new FormData();
        formData.append("file", file);

        const response = await fetch("http://localhost:8000/ingest-pdf", {
            method: "POST",
            body: formData
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const data = await response.json();
        responseDiv.classList.remove("loading");
        
        // Check for error in response
        if (data.error) {
            responseDiv.innerHTML = `<strong>Error:</strong> ${data.error}`;
        } else {
            responseDiv.innerHTML = `<strong>✅ Success!</strong><br>${data.message}<br><br>You can now ask questions about the PDF in the Text tab.`;
        }
    } catch (error) {
        responseDiv.classList.remove("loading");
        console.error("PDF ingest error:", error);
        responseDiv.innerHTML = `<strong>Error:</strong> ${error.message}. Make sure the backend is running on http://localhost:8000`;
    }
});

// ===== SELECT TEXT FUNCTIONALITY =====
let selectionModeActive = false;

// Enable selection mode
document.getElementById("selectTextBtn").addEventListener("click", () => {
    selectionModeActive = !selectionModeActive;
    const btn = document.getElementById("selectTextBtn");
    
    if (selectionModeActive) {
        // Enable selection mode
        btn.classList.add("active");
        btn.querySelector(".btn-text").innerText = "Disable Selection Mode";
        
        // Send message to content.js to enable selection mode
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            if (tabs[0]) {
                chrome.tabs.sendMessage(tabs[0].id, { action: "enableSelectionMode" }, (response) => {
                    console.log("Selection mode enabled on page with floating widget");
                });
            }
        });
    } else {
        // Disable selection mode
        btn.classList.remove("active");
        btn.querySelector(".btn-text").innerText = "Enable Selection Mode";
        
        // Send message to content.js to disable selection mode
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            if (tabs[0]) {
                chrome.tabs.sendMessage(tabs[0].id, { action: "disableSelectionMode" }, (response) => {
                    console.log("Selection mode disabled on page");
                });
            }
        });
    }
});

// Listen for selection mode disabled from content.js
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "selectionModeDisabled") {
        selectionModeActive = false;
        const btn = document.getElementById("selectTextBtn");
        btn.classList.remove("active");
        btn.querySelector(".btn-text").innerText = "Enable Selection Mode";
    }
});