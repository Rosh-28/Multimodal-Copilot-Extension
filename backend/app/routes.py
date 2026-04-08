from fastapi import APIRouter, UploadFile, File, Form
from pydantic import BaseModel
from app.rag import add_documents, search, query_with_answer, query_image_with_answer, query_audio_with_answer, extract_text_from_pdf, query_selected_text_with_answer, find_similar_images_on_page, clear_documents
import json
import base64
import numpy as np

router = APIRouter()

class PageData(BaseModel):
    content: str

class Query(BaseModel):
    query: str

class SelectedTextQuery(BaseModel):
    selected_text: str
    query: str

class RawAudioData(BaseModel):
    """Raw audio data sent from frontend"""
    audioData: str  # base64 encoded float32 array
    sampleRate: int  # sample rate in Hz

@router.post("/ingest")
def ingest(data: PageData):
    try:
        if not data.content or not data.content.strip():
            return {"message": "No content to index", "warning": "Empty content provided"}
        
        # Clear old index when ingesting new page content
        clear_documents()
        
        chunks = [data.content[i:i+500] for i in range(0, len(data.content), 500)]
        # Filter out empty chunks
        chunks = [chunk for chunk in chunks if chunk.strip()]
        
        if chunks:
            add_documents(chunks)
            return {"message": f"Page indexed with {len(chunks)} chunks"}
        else:
            return {"message": "No valid chunks to index", "warning": "Content contained only whitespace"}
    except Exception as e:
        print(f"Error in ingest: {str(e)}")
        return {"error": str(e), "message": "Failed to index page"}

@router.post("/query")
def query(q: Query):
    try:
        if not q.query or not q.query.strip():
            return {"answer": "Please provide a query", "sources": []}
        
        result = query_with_answer(q.query)
        return {
            "answer": result["answer"],
            "sources": result["chunks"]
        }
    except Exception as e:
        print(f"Error in query: {str(e)}")
        return {"error": str(e), "answer": f"Error processing query: {str(e)}", "sources": []}

@router.post("/query-image")
async def query_image(file: UploadFile = File(...), prompt: str = None):
    try:
        if not file.filename:
            return {"error": "No file provided", "answer": "Please upload an image"}
        
        contents = await file.read()
        if not contents:
            return {"error": "Empty file", "answer": "File is empty"}
        
        result = query_image_with_answer(contents, prompt=prompt)
        return {
            "answer": result["answer"],
            "sources": result["chunks"]
        }
    except Exception as e:
        print(f"Error in query_image: {str(e)}")
        return {"error": str(e), "answer": f"Error processing image: {str(e)}", "sources": []}

@router.post("/query-audio")
async def query_audio(audio_input: RawAudioData):
    """Accept raw audio data and transcribe it"""
    try:
        if not audio_input.audioData:
            return {"error": "No audio data", "transcript": "No audio provided"}
        
        # Decode base64 audio data
        audio_bytes = base64.b64decode(audio_input.audioData)
        
        # Convert bytes back to float32 array
        audio_array = np.frombuffer(audio_bytes, dtype=np.float32)
        
        # Call transcription with raw audio
        result = query_audio_with_answer(audio_array, audio_input.sampleRate)
        return {
            "transcript": result["transcript"],
            "answer": result["answer"],
            "sources": result["chunks"]
        }
    except Exception as e:
        print(f"Error in query_audio: {str(e)}")
        return {
            "error": str(e),
            "transcript": f"Error processing audio: {str(e)}",
            "answer": f"Error processing audio: {str(e)}",
            "sources": []
        }

@router.post("/ingest-pdf")
async def ingest_pdf(file: UploadFile = File(...)):
    """Upload and ingest a PDF file"""
    try:
        if not file.filename or not file.filename.lower().endswith('.pdf'):
            return {"error": "Invalid file. Please upload a PDF file.", "message": ""}
        
        contents = await file.read()
        if not contents:
            return {"error": "Empty file", "message": ""}
        
        # Clear old index when ingesting new PDF
        clear_documents()
        
        # Extract text from PDF
        text = extract_text_from_pdf(contents)
        
        if text.startswith("Error"):
            return {"error": text, "message": ""}
        
        # Split into chunks and add to index
        chunks = [text[i:i+500] for i in range(0, len(text), 500)]
        chunks = [chunk for chunk in chunks if chunk.strip()]
        
        if chunks:
            add_documents(chunks)
            return {
                "message": f"PDF '{file.filename}' successfully indexed with {len(chunks)} chunks",
                "chunks_count": len(chunks),
                "file_name": file.filename
            }
        else:
            return {"error": "No valid text extracted from PDF", "message": ""}
    
    except Exception as e:
        print(f"Error in ingest_pdf: {str(e)}")
        return {"error": str(e), "message": f"Failed to ingest PDF: {str(e)}"}

@router.post("/query-selected-text")
def query_selected_text(data: SelectedTextQuery):
    """Process selected text from the page with a user query"""
    try:
        if not data.selected_text or not data.selected_text.strip():
            return {"error": "No text selected", "answer": "Please select some text on the page first."}
        
        if not data.query or not data.query.strip():
            return {"error": "No query provided", "answer": "Please provide a question or request."}
        
        result = query_selected_text_with_answer(data.selected_text, data.query)
        return {
            "answer": result["answer"]
        }
    except Exception as e:
        print(f"Error in query_selected_text: {str(e)}")
        return {"error": str(e), "answer": f"Error processing selected text: {str(e)}"}

@router.post("/find-similar")
async def find_similar(
    file: UploadFile = File(...),
    url: str = Form(...),
    tab_id: int = Form(None)
):
    """
    Find images on a webpage similar to the uploaded image.
    
    Args:
        file: The uploaded image to match
        url: The URL of the webpage to search
        tab_id: The Chrome tab ID (for reference)
    
    Returns:
        List of matching image indices with similarity scores
    """
    try:
        if not file.filename:
            return {"error": "No file provided", "matches": []}
        
        contents = await file.read()
        if not contents:
            return {"error": "Empty file", "matches": []}
        
        if not url or url.strip() == "":
            return {"error": "No URL provided. Please ensure you're on a webpage.", "matches": []}
        
        print(f"Processing image similarity search for URL: {url}")
        
        # Find similar images
        result = find_similar_images_on_page(contents, page_url=url)
        
        return result
    
    except Exception as e:
        print(f"Error in find_similar: {str(e)}")
        return {"error": str(e), "matches": []}