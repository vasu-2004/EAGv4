"""Loopback-only extension bridge using desktop Google ADC. Never distributes cloud credentials."""
import json
import re

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse, JSONResponse
from pydantic import BaseModel, Field
from typing import Literal
from bridge.engine import generate

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(CORSMiddleware, allow_origin_regex=r'chrome-extension://[a-p]{32}',
                   allow_methods=['POST', 'GET'], allow_headers=['X-Recall-Client', 'Content-Type'])


@app.middleware('http')
async def boundary(request: Request, call_next):
    if request.headers.get('host') not in ('127.0.0.1:8765', 'localhost:8765', 'testserver'):
        return JSONResponse({'detail': 'Invalid host'}, status_code=403)
    origin = request.headers.get('origin')
    if origin and not re.fullmatch(r'chrome-extension://[a-p]{32}', origin):
        return JSONResponse({'detail': 'Extension origins only'}, status_code=403)
    if request.method == 'POST' and (not origin or request.headers.get('x-recall-client') != 'recall-extension'):
        return JSONResponse({'detail': 'Recall extension requests only'}, status_code=403)
    if int(request.headers.get('content-length', '0')) > 32000:
        return JSONResponse({'detail': 'Request too large'}, status_code=413)
    return await call_next(request)


class GenerateRequest(BaseModel):
    passage: str = Field(min_length=20, max_length=6000)
    count: int = Field(default=2, ge=1, le=3, strict=True)
    model: Literal['gemini-2.5-flash', 'gemini-2.5-flash-lite'] = 'gemini-2.5-flash'


@app.get('/health')
def health():
    return {'status': 'ready'}


@app.post('/generate')
def stream(body: GenerateRequest):
    if len(body.passage.strip()) < 20:
        raise HTTPException(422, 'Passage needs at least 20 non-padding characters')
    def events():
        for event in generate(body.passage, body.count, body.model):
            yield json.dumps(event, ensure_ascii=False) + '\n'
    return StreamingResponse(events(), media_type='application/x-ndjson', headers={'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no'})
