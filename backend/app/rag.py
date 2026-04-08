from sentence_transformers import SentenceTransformer
from transformers import BlipProcessor, BlipForConditionalGeneration
import whisper
from PIL import Image
import io
import faiss
import numpy as np
import ollama
import tempfile
import os
import re
import pdfplumber
from scipy import signal
from scipy.io import wavfile
import torch
from dotenv import load_dotenv

# Load environment variables from .env file
load_dotenv()

# Text embeddings model
model = SentenceTransformer("all-MiniLM-L6-v2")

# Lazy load models (only on first use)
blip_processor = None
blip_model = None
whisper_model = None

# Load configuration from environment variables
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "qwen2.5")
OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://localhost:11434")
BLIP_MODEL_NAME = os.getenv("BLIP_MODEL", "Salesforce/blip-image-captioning-base")
EMBEDDING_MODEL_NAME = os.getenv("EMBEDDING_MODEL", "all-MiniLM-L6-v2")
WHISPER_MODEL_NAME = os.getenv("WHISPER_MODEL", "base")
FAISS_DIMENSION = int(os.getenv("FAISS_INDEX_DIMENSION", "384"))

index = faiss.IndexFlatL2(FAISS_DIMENSION)
documents = []

def load_blip_models():
    """Lazy load BLIP model on first use"""
    global blip_processor, blip_model
    if blip_processor is None or blip_model is None:
        print("Loading BLIP model for image captioning...")
        blip_processor = BlipProcessor.from_pretrained("Salesforce/blip-image-captioning-base")
        blip_model = BlipForConditionalGeneration.from_pretrained("Salesforce/blip-image-captioning-base")
        print("BLIP model loaded successfully")
    return blip_processor, blip_model

def load_whisper_model():
    """Lazy load Whisper model on first use"""
    global whisper_model
    if whisper_model is None:
        print("Loading Whisper model for audio transcription...")
        whisper_model = whisper.load_model("base")
        print("Whisper model loaded successfully")
    return whisper_model

def extract_text_from_pdf(pdf_bytes):
    """
    Extract text from a PDF file.
    
    Args:
        pdf_bytes (bytes): PDF file content as bytes
    
    Returns:
        str: Extracted text from the PDF
    """
    try:
        with tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as tmp_file:
            tmp_file.write(pdf_bytes)
            tmp_path = tmp_file.name
        
        try:
            text = ""
            with pdfplumber.open(tmp_path) as pdf:
                for page_num, page in enumerate(pdf.pages):
                    page_text = page.extract_text()
                    if page_text:
                        text += f"--- Page {page_num + 1} ---\n{page_text}\n\n"
            
            print(f"Extracted {len(text)} characters from PDF")
            return text
        finally:
            # Clean up temp file
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
    except Exception as e:
        return f"Error extracting PDF text: {str(e)}"

def clear_documents():
    """Clear the FAISS index and documents list"""
    global index, documents
    index = faiss.IndexFlatL2(FAISS_DIMENSION)
    documents = []
    print("Index and documents cleared")

def add_documents(text_chunks):
    global documents
    # Skip if no chunks to add
    if not text_chunks:
        return
    
    embeddings = model.encode(text_chunks)
    # Ensure embeddings is 2D (n_samples, n_features)
    if embeddings.ndim == 1:
        embeddings = embeddings.reshape(1, -1)
    
    index.add(np.array(embeddings))
    documents.extend(text_chunks)

def search(query, k=3):
    # Return empty list if no documents indexed
    if not documents or index.ntotal == 0:
        return []
    
    # Adjust k if we have fewer documents than requested
    k = min(k, len(documents))
    
    query_vec = model.encode([query])
    D, I = index.search(np.array(query_vec), k)
    
    # Handle case where search returns invalid indices
    results = []
    for i in I[0]:
        if 0 <= i < len(documents):
            results.append(documents[i])
    
    return results

def hybrid_search(primary_query, secondary_query=None, k=3):
    """
    Perform hybrid search using multiple queries and combine results.
    Useful when you have multiple pieces of information to search (e.g., image caption + user question).
    
    Args:
        primary_query (str): Main query to search for
        secondary_query (str): Optional secondary query to search for
        k (int): Number of results to retrieve per query
    
    Returns:
        list: Combined unique search results, prioritizing primary query matches
    """
    if not documents or index.ntotal == 0:
        return []
    
    # Search with primary query
    primary_results = search(primary_query, k=min(k * 2, len(documents)))
    
    # If no secondary query, just return primary results
    if not secondary_query or not secondary_query.strip():
        return primary_results[:k]
    
    # Search with secondary query
    secondary_results = search(secondary_query, k=min(k * 2, len(documents)))
    
    # Combine results, avoiding duplicates while preserving order
    # Primary results take precedence, then secondary results
    combined = []
    seen = set()
    
    for result in primary_results + secondary_results:
        result_hash = hash(result)
        if result_hash not in seen:
            combined.append(result)
            seen.add(result_hash)
            if len(combined) >= k:
                break
    
    return combined

def cleanup_response(text):
    """
    Clean up LLM response by removing markdown and LaTeX formatting.
    Converts to readable plain text with proper Unicode symbols.
    
    Args:
        text (str): Raw response from LLM with markdown/LaTeX
    
    Returns:
        str: Cleaned up response
    """
    # Remove markdown bold (**text**)
    text = text.replace("**", "")
    
    # Convert LaTeX math commands to Unicode symbols
    replacements = {
        r"\lceil": "⌈",
        r"\rceil": "⌉",
        r"\lfloor": "⌊",
        r"\rfloor": "⌋",
        r"\times": "×",
        r"\cdot": "·",
        r"\div": "÷",
        r"\leq": "≤",
        r"\geq": "≥",
        r"\neq": "≠",
        r"\approx": "≈",
        r"\infty": "∞",
        r"\sum": "∑",
        r"\prod": "∏",
        r"\sqrt": "√",
        r"\pi": "π",
        r"frac{": "(",  # Remove the \frac{ part
    }
    
    for latex_cmd, unicode_symbol in replacements.items():
        text = text.replace(latex_cmd, unicode_symbol)
    
    # Clean up stray backslashes and braces from LaTeX
    # Remove remaining backslashes before non-whitespace
    text = re.sub(r'\\([^\\s])', r'\1', text)
    
    # Clean up nested braces (common in LaTeX fractions like frac{n}{a} -> (n)(a))
    text = re.sub(r'[{}]', '', text)
    
    return text

def generate_answer(query, chunks):
    """
    Generate an answer using Ollama based on retrieved chunks.
    
    Args:
        query (str): The user's query
        chunks (list): Retrieved document chunks for context
    
    Returns:
        str: Generated answer from the LLM
    """
    # Handle empty chunks
    if not chunks:
        return "I don't have any indexed content to answer your question. Please ingest a page or document first."
    
    context = "\n".join([f"- {chunk}" for chunk in chunks])
    
    prompt = f"""Based on the following context, answer the question concisely and accurately.

Context:
{context}

Question: {query}

Answer:"""
    
    try:
        response = ollama.generate(
            model=OLLAMA_MODEL,
            prompt=prompt,
            stream=False,
        )
        cleaned_response = cleanup_response(response["response"].strip())
        return cleaned_response
    except Exception as e:
        return f"Error generating answer: {str(e)}"

def query_with_answer(query, k=3):
    """
    Retrieve chunks and generate an answer using LLM.
    
    Returns:
        dict: Contains both the retrieved chunks and the generated answer
    """
    chunks = search(query, k)
    answer = generate_answer(query, chunks)
    return {
        "chunks": chunks,
        "answer": answer
    }

def generate_image_answer(image_caption, user_question, chunks):
    """
    Generate an answer for image queries with emphasis on webpage context.
    This is specialized for image analysis to leverage webpage content.
    
    Args:
        image_caption (str): Auto-generated caption/description of the image
        user_question (str): User's question about the image
        chunks (list): Retrieved webpage chunks for context
    
    Returns:
        str: Generated answer from the LLM
    """
    # Handle empty chunks
    if not chunks:
        return "I don't have any indexed webpage content to help interpret this image. Please ingest a webpage first."
    
    # Format context more explicitly for the LLM
    context = "\n".join([f"- {chunk}" for chunk in chunks])
    
    if user_question and user_question.strip():
        prompt = f"""You are analyzing an image in the context of a webpage. Use the webpage information provided to give a comprehensive answer.

Image Description: {image_caption}

Webpage Context (relevant sections):
{context}

User's Question: {user_question}

Based on the image and the webpage context above, answer the question. Reference specific information from the webpage when relevant to help explain what's in the image."""
    else:
        prompt = f"""You are analyzing an image in the context of a webpage. Use the webpage information to describe what this image shows and its relevance.

Image Description: {image_caption}

Webpage Context (relevant sections):
{context}

Describe what this image shows and how it relates to the webpage content above."""
    
    try:
        response = ollama.generate(
            model=OLLAMA_MODEL,
            prompt=prompt,
            stream=False,
        )
        cleaned_response = cleanup_response(response["response"].strip())
        return cleaned_response
    except Exception as e:
        return f"Error generating answer: {str(e)}"

def generate_image_caption(image_bytes):
    """
    Generate a caption for an image using BLIP.
    
    Args:
        image_bytes (bytes): Image file bytes
    
    Returns:
        str: Generated caption
    """
    try:
        blip_processor, blip_model = load_blip_models()
        image = Image.open(io.BytesIO(image_bytes))
        inputs = blip_processor(image, return_tensors="pt")
        outputs = blip_model.generate(**inputs, max_length=100)
        caption = blip_processor.decode(outputs[0], skip_special_tokens=True)
        return caption
    except Exception as e:
        return f"Error processing image: {str(e)}"

def query_image_with_answer(image_bytes, k=5, prompt=None):
    """
    Generate an image caption, search for relevant chunks using both caption and user prompt,
    and generate an answer with rich webpage context.
    
    Args:
        image_bytes (bytes): Image file bytes
        k (int): Number of chunks to retrieve (default 5 for richer context than text queries)
        prompt (str): Optional user prompt/question about the image
    
    Returns:
        dict: Contains the image caption, relevant chunks, and generated answer
    """
    # Generate caption for the image
    caption = generate_image_caption(image_bytes)
    
    # Use hybrid search: search for both caption AND user's question if provided
    # We retrieve more chunks (k=5) to give the LLM richer webpage context for image interpretation
    if prompt and prompt.strip():
        # Search using both caption (primary) and user's question (secondary)
        chunks = hybrid_search(caption, secondary_query=prompt, k=k)
    else:
        # No user question provided, search just with caption
        chunks = search(caption, k=k)
    
    # Use specialized image answer generation with emphasis on webpage context
    answer = generate_image_answer(caption, prompt or "", chunks)
    
    return {
        "chunks": chunks,
        "answer": answer
    }

def transcribe_audio(audio_array, sample_rate):
    """
    Transcribe audio using Whisper.
    
    Args:
        audio_array (np.ndarray): Audio data as float32 array
        sample_rate (int): Sample rate of the audio
    
    Returns:
        str: Transcribed text
    """
    try:
        wmodel = load_whisper_model()
        
        # Resample to 16000 Hz if needed (Whisper standard)
        if sample_rate != 16000:
            num_samples = int(len(audio_array) * 16000 / sample_rate)
            audio_array = signal.resample(audio_array, num_samples)
            print(f"Resampled audio from {sample_rate}Hz to 16000Hz: {len(audio_array)} samples")
        
        # Normalize audio to prevent clipping (use 0.95 as max to avoid hard clipping)
        max_val = np.max(np.abs(audio_array))
        if max_val > 0:
            # Scale to 0.95 to prevent clipping
            audio_array = audio_array * (0.95 / max_val)
        
        # Save to temporary WAV file using scipy (more reliable than manual WAV encoding)
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp_file:
            tmp_path = tmp_file.name
        
        try:
            # Convert to int16 for WAV file
            audio_int16 = np.int16(audio_array * 32767)
            wavfile.write(tmp_path, 16000, audio_int16)
            print(f"Wrote audio to {tmp_path}: {len(audio_int16)} samples @ 16000Hz")
            
            # Transcribe using Whisper
            result = wmodel.transcribe(tmp_path)
            transcript = result["text"].strip()
            print(f"Transcription successful: {transcript[:100]}")
        finally:
            # Clean up temp file
            if os.path.exists(tmp_path):
                os.unlink(tmp_path)
        
        return transcript
    except Exception as e:
        print(f"Error transcribing audio: {str(e)}")
        return f"Error transcribing audio: {str(e)}"

def query_audio_with_answer(audio_array, sample_rate, k=3):
    """
    Transcribe audio, search for relevant chunks, and generate an answer.
    Audio transcript is usually specific enough, but we enhance with broader context matching.
    
    Args:
        audio_array (np.ndarray): Raw audio data as float32 array
        sample_rate (int): Sample rate of the audio in Hz
        k (int): Number of chunks to retrieve
    
    Returns:
        dict: Contains the transcript, relevant chunks, and generated answer
    """
    # Transcribe audio
    transcript = transcribe_audio(audio_array, sample_rate)
    
    # Search for relevant chunks using the transcript
    # Note: Audio transcripts are usually specific, so we don't need hybrid search typically
    # but we use it to potentially capture related concepts
    chunks = search(transcript, k=k)
    
    # Generate an answer
    answer = generate_answer(transcript, chunks)
    
    return {
        "transcript": transcript,
        "chunks": chunks,
        "answer": answer
    }

def generate_answer_for_text(selected_text, query):
    """
    Generate an answer using Ollama based on selected text.
    This doesn't use RAG - it directly processes the selected text with the query.
    
    Args:
        selected_text (str): The user-selected text from the page
        query (str): The user's question or request
    
    Returns:
        str: Generated answer from the LLM
    """
    if not selected_text or not selected_text.strip():
        return "No text was selected. Please select some text on the page first."
    
    if not query or not query.strip():
        return "Please provide a query or request."
    
    prompt = f"""You are a helpful assistant. Based on the following selected text from a webpage, answer the question or fulfill the request.

Selected Text:
{selected_text}

Question/Request: {query}

Answer:"""
    
    try:
        response = ollama.generate(
            model=OLLAMA_MODEL,
            prompt=prompt,
            stream=False,
        )
        cleaned_response = cleanup_response(response["response"].strip())
        return cleaned_response
    except Exception as e:
        return f"Error generating answer: {str(e)}"

def query_selected_text_with_answer(selected_text, query):
    """
    Process selected text and generate an answer based on user query.
    
    Args:
        selected_text (str): The user-selected text from the page
        query (str): The user's question or request
    
    Returns:
        dict: Contains the generated answer
    """
    answer = generate_answer_for_text(selected_text, query)
    return {
        "answer": answer
    }

def get_image_embedding(image_bytes):
    """
    Get embedding for an image using BLIP.
    
    Args:
        image_bytes (bytes): Image file bytes
    
    Returns:
        np.ndarray: Image embedding vector
    """
    try:
        blip_processor, blip_model = load_blip_models()
        image = Image.open(io.BytesIO(image_bytes))
        
        # Get image features
        inputs = blip_processor(image, return_tensors="pt")
        
        # Extract image embedding from BLIP
        with torch.no_grad():
            image_features = blip_model.vision_model(**inputs)
            # Get pooled output (CLS token embedding)
            image_embedding = image_features.pooler_output
        
        return image_embedding.numpy().flatten()
    except Exception as e:
        print(f"Error getting image embedding: {str(e)}")
        return None

def find_similar_images_on_page(uploaded_image_bytes, page_url=None):
    """
    Find images on a webpage that are similar to the uploaded image.
    Uses Selenium to extract images from the page and compares them.
    
    Args:
        uploaded_image_bytes (bytes): The uploaded image to compare
        page_url (str): The URL of the page to search
    
    Returns:
        dict: Contains list of matching image indices and metadata
    """
    try:
        from selenium import webdriver
        from selenium.webdriver.common.by import By
        from selenium.webdriver.chrome.options import Options
        import base64
        
        if not page_url:
            return {
                "error": "Page URL is required",
                "matches": []
            }
        
        # Setup Chrome options
        chrome_options = Options()
        chrome_options.add_argument("--no-sandbox")
        chrome_options.add_argument("--disable-dev-shm-usage")
        chrome_options.add_argument("--headless")
        
        # Start Selenium driver
        driver = webdriver.Chrome(options=chrome_options)
        
        try:
            # Navigate to page
            driver.get(page_url)
            driver.implicitly_wait(5)
            
            # Extract all images
            image_elements = driver.find_elements(By.TAG_NAME, "img")
            
            print(f"Found {len(image_elements)} images on page: {page_url}")
            
            if len(image_elements) == 0:
                return {
                    "error": "No images found on page",
                    "matches": []
                }
            
            # Get embedding for uploaded image
            uploaded_embedding = get_image_embedding(uploaded_image_bytes)
            if uploaded_embedding is None:
                return {
                    "error": "Failed to process uploaded image",
                    "matches": []
                }
            
            # Get caption for uploaded image for better filtering
            uploaded_caption = generate_image_caption(uploaded_image_bytes)
            print(f"Uploaded image caption: {uploaded_caption}")
            
            # Compare with page images
            matches = []
            for idx, img_element in enumerate(image_elements):
                try:
                    # Get image src
                    src = img_element.get_attribute("src")
                    if not src:
                        continue
                    
                    # Skip data URLs for now
                    if src.startswith("data:"):
                        continue
                    
                    # Try to load and process image
                    if src.startswith("http"):
                        import requests
                        response = requests.get(src, timeout=5)
                        if response.status_code == 200:
                            img_bytes = response.content
                        else:
                            continue
                    else:
                        continue
                    
                    # Get embedding
                    img_embedding = get_image_embedding(img_bytes)
                    if img_embedding is None:
                        continue
                    
                    # Calculate similarity (cosine similarity)
                    similarity = np.dot(uploaded_embedding, img_embedding) / (
                        np.linalg.norm(uploaded_embedding) * np.linalg.norm(img_embedding) + 1e-8
                    )
                    
                    # Higher threshold for stricter matching (0.68 instead of 0.5)
                    # This ensures only truly similar images match
                    if similarity > 0.68:
                        # Optional: Get caption for additional filtering
                        try:
                            page_image_caption = generate_image_caption(img_bytes)
                            caption_similarity = compute_caption_similarity(uploaded_caption, page_image_caption)
                            print(f"Image {idx}: visual_sim={similarity:.2f}, caption_sim={caption_similarity:.2f}, uploaded='{uploaded_caption}', page='{page_image_caption}'")
                        except:
                            caption_similarity = 0
                            page_image_caption = ""
                        
                        matches.append({
                            "index": idx,
                            "similarity": float(similarity),
                            "caption_similarity": float(caption_similarity),
                            "uploaded_caption": uploaded_caption,
                            "page_caption": page_image_caption,
                            "src": src[:100]  # Truncate long URLs
                        })
                        print(f"Found similar image at index {idx} with similarity {similarity:.2f}")
                    
                except Exception as e:
                    print(f"Error processing image at index {idx}: {str(e)}")
                    continue
            
            # Sort by similarity with optional caption boost
            matches.sort(key=lambda x: (x["similarity"] * 0.7 + x.get("caption_similarity", 0) * 0.3), reverse=True)
            
            return {
                "matches": matches,
                "total_images": len(image_elements),
                "matched_count": len(matches)
            }
        
        finally:
            driver.quit()
    
    except Exception as e:
        print(f"Error in find_similar_images_on_page: {str(e)}")
        return {
            "error": str(e),
            "matches": []
        }

def compute_caption_similarity(caption1, caption2):
    """
    Compute semantic similarity between two image captions using embeddings.
    
    Args:
        caption1 (str): First caption
        caption2 (str): Second caption
    
    Returns:
        float: Similarity score 0-1
    """
    try:
        if not caption1 or not caption2:
            return 0
        
        # Use the sentence transformer model to embed captions
        embeddings = model.encode([caption1, caption2])
        
        # Compute cosine similarity
        similarity = np.dot(embeddings[0], embeddings[1]) / (
            np.linalg.norm(embeddings[0]) * np.linalg.norm(embeddings[1]) + 1e-8
        )
        
        return float(similarity)
    except Exception as e:
        print(f"Error computing caption similarity: {str(e)}")
        return 0

def find_similar_images_simple(uploaded_image_bytes, page_html=None):
    """
    Simple version that finds similar images without Selenium.
    Uses image caption similarity instead of visual similarity.
    
    Args:
        uploaded_image_bytes (bytes): The uploaded image to compare
        page_html (str): Raw HTML of the page (fallback method)
    
    Returns:
        dict: Contains list of matching image indices
    """
    try:
        # Generate caption for uploaded image
        uploaded_caption = generate_image_caption(uploaded_image_bytes)
        print(f"Uploaded image caption: {uploaded_caption}")
        
        # For now, just use caption-based matching
        # This is a simpler approach that doesn't require image downloads
        return {
            "caption": uploaded_caption,
            "matches": [],
            "note": "Use find_similar_images_on_page for more accurate visual matching"
        }
    
    except Exception as e:
        print(f"Error in find_similar_images_simple: {str(e)}")
        return {
            "error": str(e),
            "matches": []
        }