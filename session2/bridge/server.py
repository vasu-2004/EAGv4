"""Loopback-only provider bridge. Never returns cloud credentials to the extension."""
import json
import re

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse, JSONResponse
from pydantic import BaseModel, Field
from bridge.engine import generate
from bridge.config import ConfigurationError, get_model, public_config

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
    model: str | None = Field(default=None, min_length=1, max_length=120)


@app.get('/health')
def health():
    return {'status': 'ready'}


@app.get('/models')
def models():
    try:
        return public_config()
    except ConfigurationError as exc:
        raise HTTPException(503, str(exc)) from None


@app.post('/generate')
def stream(body: GenerateRequest):
    if len(body.passage.strip()) < 20:
        raise HTTPException(422, 'Passage needs at least 20 non-padding characters')
    try:
        if body.model is not None:
            get_model(body.model)
        else:
            public_config()
    except ConfigurationError as exc:
        raise HTTPException(400, str(exc)) from None
    def events():
        for event in generate(body.passage, body.count, body.model):
            yield json.dumps(event, ensure_ascii=False) + '\n'
    return StreamingResponse(events(), media_type='application/x-ndjson', headers={'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no'})
