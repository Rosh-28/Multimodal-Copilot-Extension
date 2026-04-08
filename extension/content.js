function getPageContent() {
    // Check if this is a PDF
    const isPDF = document.contentType === 'application/pdf' || 
                  window.location.href.toLowerCase().includes('.pdf') ||
                  document.body.innerText === '' || 
                  (document.querySelector('embed[type="application/pdf"]') || 
                   document.querySelector('iframe[src*=".pdf"]'));
    
    if (isPDF) {
        console.log("PDF detected. Attempting to extract text...");
        
        // Try to get text from PDF.js viewer if available
        if (window.pdfViewer && window.pdfViewer.pdfDocument) {
            return "PDF detected - Please save the PDF text or use the image query feature to analyze the PDF content.";
        }
        
        // Try to extract from any text overlays or embedded content
        const pdfText = document.body.innerText;
        if (pdfText.trim().length > 0) {
            return pdfText;
        }
        
        return "PDF detected - PDF extraction requires special handling. Please use the Image Query feature to upload a screenshot of the PDF.";
    }
    
    return document.body.innerText;
}

async function sendPageToBackend() {
    const content = getPageContent();
    
    console.log("Content to ingest:", {
        length: content.length,
        preview: content.substring(0, 100)
    });
    
    try {
        const response = await fetch("http://localhost:8000/ingest", {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify({content})
        });
        
        if (!response.ok) {
            console.error(`Backend error: ${response.status}`);
            return;
        }
        
        const result = await response.json();
        console.log("Page successfully sent to backend for indexing:", result);
    } catch (error) {
        console.error("Failed to connect to backend:", error.message);
        console.log("Make sure the backend is running: python -m uvicorn app.main:app --reload");
    }
}

// Wait a moment before sending to ensure backend is ready
setTimeout(sendPageToBackend, 3000);

// Audio recording variables
let mediaRecorder = null;
let audioChunks = [];

// Resample audio data from one sample rate to another
function resampleAudio(audioData, originalSampleRate, targetSampleRate) {
    if (originalSampleRate === targetSampleRate) {
        return audioData;
    }
    
    const ratio = originalSampleRate / targetSampleRate;
    const newLength = Math.round(audioData.length / ratio);
    const resampled = new Float32Array(newLength);
    
    // Linear interpolation resampling with safety checks
    for (let i = 0; i < newLength; i++) {
        const position = i * ratio;
        const index = Math.floor(position);
        const fraction = position - index;
        
        if (index + 1 < audioData.length) {
            // Linear interpolation between samples
            const val1 = audioData[index] || 0;
            const val2 = audioData[index + 1] || 0;
            resampled[i] = val1 * (1 - fraction) + val2 * fraction;
        } else if (index < audioData.length) {
            resampled[i] = audioData[index] || 0;
        } else {
            resampled[i] = 0;
        }
        
        // Safety: if result is invalid (NaN/Infinity), set to 0
        if (!isFinite(resampled[i])) {
            console.warn(`Invalid resampled value at index ${i}, setting to 0`);
            resampled[i] = 0;
        }
    }
    
    console.log(`Resampled audio: ${audioData.length} samples @ ${originalSampleRate}Hz -> ${resampled.length} samples @ ${targetSampleRate}Hz`);
    return resampled;
}

// Convert float32 array to base64 string for transmission
function float32ToBase64(float32Array) {
    const uint8Array = new Uint8Array(float32Array.buffer);
    let binary = '';
    for (let i = 0; i < uint8Array.length; i++) {
        binary += String.fromCharCode(uint8Array[i]);
    }
    return btoa(binary);
}


// Handle messages from popup for audio recording
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "startRecording") {
        navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } })
            .then(stream => {
                const audioContext = new (window.AudioContext || window.webkitAudioContext)();
                const source = audioContext.createMediaStreamSource(stream);
                
                // Add a gain node to amplify the input
                const gainNode = audioContext.createGain();
                gainNode.gain.value = 1.0; // No initial gain, let input be natural
                
                const processor = audioContext.createScriptProcessor(4096, 1, 1);
                
                const chunks = [];
                let totalSamples = 0;
                const sampleRate = audioContext.sampleRate;
                
                processor.onaudioprocess = (event) => {
                    const inputBuffer = event.inputBuffer;
                    const inputData = inputBuffer.getChannelData(0);
                    
                    // Check if we're getting audio
                    let hasAudio = false;
                    for (let i = 0; i < inputData.length; i++) {
                        if (Math.abs(inputData[i]) > 0.001) {
                            hasAudio = true;
                            break;
                        }
                    }
                    
                    if (hasAudio) {
                        console.log("Audio detected, max sample:", Math.max(...inputData.map(Math.abs)));
                    }
                    
                    // Make a copy of the data
                    chunks.push(new Float32Array(inputData));
                    totalSamples += inputData.length;
                };
                
                // Connect with gain
                source.connect(gainNode);
                gainNode.connect(processor);
                processor.connect(audioContext.destination);
                
                // Store context and stream for later use
                window.recordingState = {
                    audioContext,
                    source,
                    gainNode,
                    processor,
                    stream,
                    chunks,
                    sampleRate
                };
                
                console.log("Recording started, sample rate:", sampleRate);
                sendResponse({ success: true });
            })
            .catch(error => {
                console.error("Microphone access denied:", error);
                sendResponse({ success: false, error: error.message });
            });
        
        return true;
    }
    
    if (request.action === "stopRecording") {
        if (window.recordingState) {
            const { audioContext, source, gainNode, processor, stream, chunks, sampleRate } = window.recordingState;
            
            // Stop recording - clear callback FIRST before disconnecting
            processor.onaudioprocess = null;
            
            try {
                source.disconnect();
                gainNode.disconnect();
                processor.disconnect();
                stream.getTracks().forEach(track => track.stop());
            } catch (e) {
                console.error("Error stopping audio context:", e);
            }
            
            // Combine all chunks into one array
            const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
            console.log("Total samples collected:", totalLength);
            
            if (totalLength < sampleRate * 0.2) {
                // Less than 0.2 seconds of audio
                sendResponse({ success: false, error: "Recording too short (less than 200ms). Try speaking longer." });
                window.recordingState = null;
                return;
            }
            
            const audioData = new Float32Array(totalLength);
            let offset = 0;
            for (const chunk of chunks) {
                audioData.set(chunk, offset);
                offset += chunk.length;
            }
            
            console.log("Recording stopped. Total samples:", audioData.length, "Sample rate:", sampleRate);
            
            // Send raw audio data to backend (let Python handle encoding)
            try {
                // Convert float32 to base64 for transmission
                const audioBase64 = float32ToBase64(audioData);
                
                console.log("Sending raw audio data:", audioData.length, "samples @ ", sampleRate, "Hz");
                
                sendResponse({
                    success: true,
                    audioData: audioBase64,
                    sampleRate: sampleRate
                });
            } catch (e) {
                console.error("Error encoding audio:", e);
                sendResponse({ success: false, error: "Failed to encode audio: " + e.message });
            }
            
            window.recordingState = null;
        } else {
            sendResponse({ success: false, error: "No active recording" });
        }
        
        return true;
    }
    
    // ===== TEXT SELECTION HANDLERS =====
    if (request.action === "enableSelectionMode") {
        enableSelectionMode();
        sendResponse({ success: true });
        return true;
    }
    
    if (request.action === "disableSelectionMode") {
        disableSelectionMode();
        sendResponse({ success: true });
        return true;
    }

    // ===== IMAGE HIGHLIGHTING HANDLERS =====
    if (request.action === "highlightMatches") {
        highlightMatchingImages(request.matchIndices);
        sendResponse({ success: true });
        return true;
    }

    if (request.action === "clearHighlights") {
        clearImageHighlights();
        sendResponse({ success: true });
        return true;
    }
});

// ===== TEXT SELECTION MODE IMPLEMENTATION =====

let selectionModeEnabled = false;
let currentSelectedText = "";
const HIGHLIGHT_CLASS = "copilot-selection-highlight";
const SELECTION_MODE_CLASS = "copilot-selection-mode";
const WIDGET_ID = "copilot-selection-widget";

function createFloatingWidget() {
    // Remove existing widget if any
    const existing = document.getElementById(WIDGET_ID);
    if (existing) existing.remove();
    
    // Create widget container
    const widget = document.createElement("div");
    widget.id = WIDGET_ID;
    widget.innerHTML = `
        <div style="
            position: fixed;
            bottom: 20px;
            right: 20px;
            width: 380px;
            background: white;
            border-radius: 12px;
            box-shadow: 0 4px 20px rgba(0, 0, 0, 0.15);
            z-index: 2147483647;
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Roboto', sans-serif;
            overflow: hidden;
            display: flex;
            flex-direction: column;
        ">
            <!-- Header -->
            <div style="
                background: linear-gradient(135deg, #0066cc 0%, #0052a3 100%);
                color: white;
                padding: 16px;
                display: flex;
                justify-content: space-between;
                align-items: center;
            ">
                <div style="font-weight: 600; font-size: 14px;">🎯 Selection Mode Active</div>
                <button id="copilot-close-btn" style="
                    background: none;
                    border: none;
                    color: white;
                    font-size: 20px;
                    cursor: pointer;
                    padding: 0;
                    width: 24px;
                    height: 24px;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                ">×</button>
            </div>
            
            <!-- Content -->
            <div style="
                padding: 16px;
                overflow-y: auto;
                max-height: 400px;
                flex: 1;
            ">
                <!-- Selected Text Preview -->
                <div id="copilot-selected-preview" style="
                    background: #f5f7fa;
                    padding: 12px;
                    border-radius: 8px;
                    border-left: 3px solid #0066cc;
                    margin-bottom: 16px;
                    font-size: 13px;
                    line-height: 1.5;
                    color: #333;
                    display: none;
                    max-height: 100px;
                    overflow-y: auto;
                "></div>
                
                <!-- Query Input -->
                <div style="margin-bottom: 12px;">
                    <label style="
                        display: block;
                        font-size: 13px;
                        font-weight: 500;
                        color: #333;
                        margin-bottom: 6px;
                    ">Ask about the selected text:</label>
                    <textarea id="copilot-query-input" placeholder="e.g., Summarize this... List pros and cons... Explain in simple terms..." style="
                        width: 100%;
                        padding: 10px;
                        border: 1px solid #e1e8ed;
                        border-radius: 6px;
                        font-size: 13px;
                        font-family: inherit;
                        resize: vertical;
                        min-height: 60px;
                        max-height: 100px;
                        box-sizing: border-box;
                    "></textarea>
                </div>
                
                <!-- Submit Button -->
                <button id="copilot-submit-btn" style="
                    width: 100%;
                    padding: 10px;
                    background: linear-gradient(135deg, #0066cc 0%, #0052a3 100%);
                    color: white;
                    border: none;
                    border-radius: 6px;
                    font-size: 14px;
                    font-weight: 500;
                    cursor: pointer;
                    transition: all 0.2s ease;
                    margin-bottom: 12px;
                ">Analyze</button>
                
                <!-- Response Area -->
                <div id="copilot-response" style="
                    display: none;
                    background: #f5f7fa;
                    padding: 12px;
                    border-radius: 8px;
                    font-size: 13px;
                    line-height: 1.6;
                    color: #333;
                    max-height: 150px;
                    overflow-y: auto;
                "></div>
                
                <!-- Loading Indicator -->
                <div id="copilot-loading" style="
                    display: none;
                    text-align: center;
                    padding: 12px;
                    color: #666;
                    font-size: 12px;
                ">
                    <div style="animation: spin 1s linear infinite; display: inline-block;">⏳</div>
                    <div>Processing...</div>
                </div>
            </div>
        </div>
    `;
    
    document.body.appendChild(widget);
    
    // Add styles for animation
    if (!document.getElementById("copilot-widget-styles")) {
        const styles = document.createElement("style");
        styles.id = "copilot-widget-styles";
        styles.textContent = `
            @keyframes spin {
                0% { transform: rotate(0deg); }
                100% { transform: rotate(360deg); }
            }
            #${WIDGET_ID} textarea:focus {
                outline: none;
                border-color: #0066cc;
                box-shadow: 0 0 0 3px rgba(0, 102, 204, 0.1);
            }
            #copilot-submit-btn:hover {
                box-shadow: 0 4px 12px rgba(0, 102, 204, 0.3);
                transform: translateY(-1px);
            }
            #copilot-submit-btn:active {
                transform: translateY(0);
            }
        `;
        document.head.appendChild(styles);
    }
    
    // Setup event listeners
    document.getElementById("copilot-close-btn").addEventListener("click", disableSelectionMode);
    document.getElementById("copilot-submit-btn").addEventListener("click", submitQuery);
}

function enableSelectionMode() {
    selectionModeEnabled = true;
    console.log("Selection mode enabled");
    
    // Create floating widget
    createFloatingWidget();
    
    // Add selection event listeners
    document.addEventListener("mouseup", handleTextSelection);
    document.addEventListener("touchend", handleTextSelection);
}

function disableSelectionMode() {
    selectionModeEnabled = false;
    currentSelectedText = "";
    
    // Remove widget
    const widget = document.getElementById(WIDGET_ID);
    if (widget) widget.remove();
    
    // Remove highlight elements
    document.querySelectorAll(`.${HIGHLIGHT_CLASS}`).forEach(el => {
        const parent = el.parentNode;
        while (el.firstChild) {
            parent.insertBefore(el.firstChild, el);
        }
        parent.removeChild(el);
    });
    
    // Remove event listeners
    document.removeEventListener("mouseup", handleTextSelection);
    document.removeEventListener("touchend", handleTextSelection);
    
    // Notify popup
    chrome.runtime.sendMessage({
        action: "selectionModeDisabled"
    }, (response) => {
        if (chrome.runtime.lastError) {
            console.log("Popup not responding");
        }
    });
    
    console.log("Selection mode disabled");
}

function handleTextSelection() {
    if (!selectionModeEnabled) return;
    
    const selection = window.getSelection();
    
    if (selection.toString().length > 0) {
        const selectedText = selection.toString();
        currentSelectedText = selectedText;
        console.log("Text selected:", selectedText.substring(0, 100));
        
        // Clear previous highlights
        document.querySelectorAll(`.${HIGHLIGHT_CLASS}`).forEach(el => {
            const parent = el.parentNode;
            while (el.firstChild) {
                parent.insertBefore(el.firstChild, el);
            }
            parent.removeChild(el);
        });
        
        // Highlight selected text
        highlightSelection(selection);
        
        // Update widget with selected text
        const preview = document.getElementById("copilot-selected-preview");
        if (preview) {
            preview.textContent = selectedText.length > 300 ? selectedText.substring(0, 300) + "..." : selectedText;
            preview.style.display = "block";
        }
        
        // Clear previous response
        const responseDiv = document.getElementById("copilot-response");
        if (responseDiv) {
            responseDiv.innerHTML = "";
            responseDiv.style.display = "none";
        }
    }
}

function highlightSelection(selection) {
    if (selection.rangeCount === 0) return;
    
    const range = selection.getRangeAt(0);
    const span = document.createElement("span");
    span.className = HIGHLIGHT_CLASS;
    span.style.backgroundColor = "#FFFF00";
    span.style.opacity = "0.7";
    span.style.paddingLeft = "2px";
    span.style.paddingRight = "2px";
    span.style.borderRadius = "3px";
    
    try {
        range.surroundContents(span);
    } catch (e) {
        // If surroundContents fails (e.g., complex selection), manually wrap
        const contents = range.extractContents();
        span.appendChild(contents);
        range.insertNode(span);
    }
}

function submitQuery() {
    const query = document.getElementById("copilot-query-input").value.trim();
    
    if (!query) {
        alert("Please enter a question or request");
        return;
    }
    
    if (!currentSelectedText.trim()) {
        alert("Please select some text first");
        return;
    }
    
    // Show loading
    const loadingDiv = document.getElementById("copilot-loading");
    const responseDiv = document.getElementById("copilot-response");
    const submitBtn = document.getElementById("copilot-submit-btn");
    
    loadingDiv.style.display = "block";
    responseDiv.style.display = "none";
    submitBtn.disabled = true;
    submitBtn.style.opacity = "0.6";
    
    // Send request
    fetch("http://localhost:8000/query-selected-text", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            selected_text: currentSelectedText,
            query: query
        })
    })
        .then(res => res.json())
        .then(data => {
            loadingDiv.style.display = "none";
            submitBtn.disabled = false;
            submitBtn.style.opacity = "1";
            
            if (data.error) {
                responseDiv.innerHTML = `<strong>Error:</strong> ${data.error}`;
            } else {
                responseDiv.innerHTML = markdownToHtmlInWidget(data.answer || "No answer received");
            }
            responseDiv.style.display = "block";
        })
        .catch(error => {
            loadingDiv.style.display = "none";
            submitBtn.disabled = false;
            submitBtn.style.opacity = "1";
            responseDiv.innerHTML = `<strong>Error:</strong> ${error.message}`;
            responseDiv.style.display = "block";
        });
}

function markdownToHtmlInWidget(text) {
    // Simple markdown-like formatting for widget
    if (!text) return "";
    
    // Escape HTML
    text = text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
    
    // Basic formatting
    text = text
        .replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>")
        .replace(/\*(.*?)\*/g, "<em>$1</em>")
        .replace(/^### (.*)/gm, "<strong>$1</strong>")
        .replace(/^## (.*)/gm, "<strong>$1</strong>")
        .replace(/^# (.*)/gm, "<strong>$1</strong>")
        .replace(/\n- /g, "<br>• ")
        .replace(/\n\n/g, "<br><br>");
    
    return text;
}

// ===== IMAGE MATCHING IMPLEMENTATION =====

const IMAGE_HIGHLIGHT_CLASS = "copilot-image-highlight";
let highlightedImageIndices = [];

function highlightMatchingImages(matchIndices) {
    // Clear previous highlights
    clearImageHighlights();
    
    // Get all images on the page
    const images = document.querySelectorAll("img");
    
    console.log(`Found ${images.length} images on page, highlighting ${matchIndices.length} matches`);
    
    matchIndices.forEach((index) => {
        if (index < images.length) {
            const img = images[index];
            highlightedImageIndices.push(index);
            
            // Create highlight wrapper with strong styles
            const wrapper = document.createElement("div");
            wrapper.className = IMAGE_HIGHLIGHT_CLASS;
            wrapper.setAttribute("data-copilot-match", "true");
            
            // Use !important for maximum visibility - override site CSS
            wrapper.style.cssText = `
                position: relative !important;
                display: inline-block !important;
                border: 5px solid #FFD700 !important;
                border-radius: 12px !important;
                padding: 8px !important;
                box-shadow: 
                    0 0 15px rgba(255, 215, 0, 0.9) !important,
                    0 0 30px rgba(255, 215, 0, 0.7) !important,
                    inset 0 0 15px rgba(255, 215, 0, 0.4) !important,
                    0 0 0 3px rgba(255, 215, 0, 0.5) !important !important;
                animation: copilot-pulse-strong 1.5s ease-in-out infinite !important;
                background: rgba(255, 215, 0, 0.1) !important;
                z-index: 10000 !important;
                transition: all 0.3s ease !important;
            `;
            
            // Also mark the image itself
            img.style.cssText = `
                ${img.style.cssText || ''}
                filter: brightness(1.15) contrast(1.1) !important;
                animation: copilot-img-glow 1.5s ease-in-out infinite !important;
            `;
            
            // Create a "✓ Match" badge on top
            const badge = document.createElement("div");
            badge.className = "copilot-match-badge";
            badge.innerHTML = "✓ Match";
            badge.style.cssText = `
                position: absolute !important;
                top: 5px !important;
                right: 5px !important;
                background: linear-gradient(135deg, #FFD700, #FFA500) !important;
                color: #333 !important;
                padding: 6px 12px !important;
                border-radius: 20px !important;
                font-size: 12px !important;
                font-weight: bold !important;
                z-index: 10001 !important;
                box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3) !important;
                animation: copilot-badge-bounce 0.6s ease-out !important;
            `;
            
            // Insert highlight wrapper
            img.parentNode.insertBefore(wrapper, img);
            wrapper.appendChild(img);
            wrapper.appendChild(badge);
            
            console.log(`Highlighted image at index ${index}`);
            
            // Scroll to first match
            if (matchIndices[0] === index) {
                setTimeout(() => {
                    img.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }, 200);
            }
        }
    });
    
    // Add comprehensive animation styles
    if (!document.getElementById("copilot-image-styles")) {
        const styles = document.createElement("style");
        styles.id = "copilot-image-styles";
        styles.textContent = `
            /* Main pulse animation */
            @keyframes copilot-pulse-strong {
                0% { 
                    box-shadow: 
                        0 0 15px rgba(255, 215, 0, 0.9),
                        0 0 30px rgba(255, 215, 0, 0.7),
                        inset 0 0 15px rgba(255, 215, 0, 0.4),
                        0 0 0 3px rgba(255, 215, 0, 0.5);
                }
                50% { 
                    box-shadow: 
                        0 0 25px rgba(255, 215, 0, 1),
                        0 0 50px rgba(255, 215, 0, 0.9),
                        inset 0 0 25px rgba(255, 215, 0, 0.6),
                        0 0 0 6px rgba(255, 215, 0, 0.7);
                    transform: scale(1.02);
                }
                100% { 
                    box-shadow: 
                        0 0 15px rgba(255, 215, 0, 0.9),
                        0 0 30px rgba(255, 215, 0, 0.7),
                        inset 0 0 15px rgba(255, 215, 0, 0.4),
                        0 0 0 3px rgba(255, 215, 0, 0.5);
                }
            }
            
            /* Image glow */
            @keyframes copilot-img-glow {
                0%, 100% { 
                    filter: brightness(1.15) contrast(1.1) drop-shadow(0 0 5px rgba(255, 215, 0, 0.6));
                }
                50% { 
                    filter: brightness(1.25) contrast(1.2) drop-shadow(0 0 15px rgba(255, 215, 0, 0.9));
                }
            }
            
            /* Badge bounce animation */
            @keyframes copilot-badge-bounce {
                0% { 
                    transform: scale(0) rotate(-45deg);
                    opacity: 0;
                }
                50% { 
                    transform: scale(1.2) rotate(0deg);
                }
                100% { 
                    transform: scale(1) rotate(0deg);
                    opacity: 1;
                }
            }
            
            /* Hover effect */
            .${IMAGE_HIGHLIGHT_CLASS}:hover {
                transform: scale(1.05) !important;
                box-shadow: 
                    0 0 35px rgba(255, 215, 0, 1) !important,
                    0 0 60px rgba(255, 215, 0, 0.9) !important,
                    inset 0 0 20px rgba(255, 215, 0, 0.7) !important !important;
            }
            
            /* Badge styling */
            .copilot-match-badge {
                animation: copilot-badge-bounce 0.6s ease-out !important;
            }
        `;
        document.head.appendChild(styles);
    }
    
    console.log(`Image highlighting complete - ${matchIndices.length} images highlighted`);
}

function clearImageHighlights() {
    // Remove all highlight wrappers and restore images
    document.querySelectorAll(`.${IMAGE_HIGHLIGHT_CLASS}`).forEach(wrapper => {
        const img = wrapper.querySelector("img");
        if (img) {
            // Remove highlight filter from image
            img.style.filter = img.style.filter.replace(/brightness.*?drop-shadow.*?\)/g, '') || '';
            img.style.animation = '';
            
            // Remove wrapper but keep image
            wrapper.parentNode.insertBefore(img, wrapper);
            wrapper.remove();
        }
    });
    
    // Remove any orphaned badges
    document.querySelectorAll(".copilot-match-badge").forEach(badge => {
        badge.remove();
    });
    
    highlightedImageIndices = [];
    console.log("Image highlights cleared");
}